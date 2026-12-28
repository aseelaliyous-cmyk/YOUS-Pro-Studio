// YOUS-PRO Studio 6.0.1: five-tab Inspector + library-scroll root fix.
//
// Covers: tab definitions/persistence parsing, the property
// distribution map (every existing control family lands in its tab),
// copy/paste motion filtering, DOM tab shell (move-not-recreate,
// active tab, click callback), tonal color ranges (CPU reference),
// rounded mask corners, preferences backward compatibility, and the
// library virtual-window clamp + deactivate/activate scroll behavior
// that caused other library sections to empty on wheel scroll.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  INSPECTOR_GROUPS_60, INSPECTOR_TABS_60, buildInspectorTabs60,
  classifyInspectorUnit60, copyMotion60, inspector54SectionPlacement60,
  parseInspectorTab60, pasteMotion60,
} from '../src/renderer/ui60-inspector.js';
import {
  Library54, virtualWindow, type Library54Host,
} from '../src/renderer/ui54-library.js';
import {
  applyGradePixel, defaultColorGrade, isIdentityGrade,
} from '../src/core/color.js';
import { maskAlphaAt } from '../src/core/mask.js';
import {
  defaultPreferences, parsePreferencesJson, serializePreferences,
  validateUiState58,
} from '../src/core/preferences.js';
import { validateGrade } from '../src/core/validate.js';
import type { Clip, MediaAsset } from '../src/core/model.js';
import { makeAsset } from './helpers.js';

const read = (rel: string): string =>
  readFileSync(join(__dirname, '..', '..', rel), 'utf8');

// ------------------------------------------------------------- fake DOM
type Listener = (ev: Record<string, unknown>) => void;
class FakeElement {
  tagName: string;
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  className = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  listeners = new Map<string, Listener[]>();
  value = ''; checked = false; disabled = false; hidden = false;
  draggable = false; tabIndex = -1; width = 0; height = 0;
  clientWidth = 0; clientHeight = 0; offsetHeight = 0; scrollTop = 0;
  open = false; id = ''; type = ''; title = '';
  private text = '';
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get parentElement(): FakeElement | null { return this.parent; }
  get classList() {
    const self = this;
    return {
      add(...c: string[]): void {
        for (const x of c) if (!self.classList.contains(x)) {
          self.className = self.className ? `${self.className} ${x}` : x;
        }
      },
      remove(...c: string[]): void {
        self.className = self.className.split(' ')
          .filter((x) => x && !c.includes(x)).join(' ');
      },
      toggle(c: string, force?: boolean): boolean {
        const next = force ?? !self.classList.contains(c);
        if (next) self.classList.add(c); else self.classList.remove(c);
        return next;
      },
      contains(c: string): boolean {
        return self.className.split(' ').includes(c);
      },
    };
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) { this.text = v; this.children = []; }
  append(...nodes: FakeElement[]): void {
    for (const n of nodes) { n.parent = this; this.children.push(n); }
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this.children = []; this.text = ''; this.append(...nodes);
  }
  remove(): void {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  before(...nodes: FakeElement[]): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    nodes.forEach((n, i) => {
      n.parent = this.parent;
      this.parent!.children.splice(idx + i, 0, n);
    });
  }
  after(...nodes: FakeElement[]): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    nodes.forEach((n, i) => {
      n.parent = this.parent;
      this.parent!.children.splice(idx + 1 + i, 0, n);
    });
  }
  replaceWith(node: FakeElement): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    node.parent = this.parent;
    this.parent.children[idx] = node;
    this.parent = null;
  }
  closest(sel: string): FakeElement | null {
    let node: FakeElement | null = this;
    while (node) {
      if (sel.split(',').some((part) => {
        const p = part.trim();
        return p.startsWith('.')
          ? node!.classList.contains(p.slice(1))
          : node!.tagName.toLowerCase() === p;
      })) return node;
      node = node.parent;
    }
    return null;
  }
  setAttribute(k: string, v: string): void { this.attributes.set(k, v); }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  dispatchEvent(ev: Record<string, unknown>): boolean {
    const event = {
      ...ev, target: this,
      preventDefault: () => undefined, stopPropagation: () => undefined,
    };
    for (const fn of this.listeners.get(String(ev.type)) ?? []) fn(event);
    return true;
  }
  click(): void { this.dispatchEvent({ type: 'click' }); }
  querySelector(sel: string): FakeElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  querySelectorAll(sel: string): FakeElement[] {
    const clean = sel.replace(':scope > ', '');
    const out: FakeElement[] = [];
    const match = (n: FakeElement): boolean => {
      if (clean.startsWith('.')) {
        return clean.slice(1).split('.')
          .every((c) => n.classList.contains(c));
      }
      if (clean.includes('.')) {
        const [tag, ...classes] = clean.split('.');
        return n.tagName.toLowerCase() === tag
          && classes.every((c) => n.classList.contains(c));
      }
      return n.tagName.toLowerCase() === clean;
    };
    const walk = (n: FakeElement): void => {
      for (const c of n.children) {
        if (match(c)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  getContext(): null { return null; }
  focus(): void { /* noop */ }
}

const memoryStorage = new Map<string, string>();
function installDom(): void {
  const g = globalThis as Record<string, unknown>;
  if (g.__ui60dom) return;
  g.__ui60dom = true;
  g.document = {
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => {
      const n = new FakeElement('#text');
      n.textContent = text;
      return n;
    },
    importNode: (node: unknown) => node,
    activeElement: null,
    documentElement: { dir: 'rtl', lang: 'ar' },
    body: new FakeElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  g.DOMParser = class {
    parseFromString(): { documentElement: FakeElement } {
      return { documentElement: new FakeElement('svg') };
    }
  };
  g.window = g;
  g.localStorage = {
    getItem: (k: string) => memoryStorage.get(k) ?? null,
    setItem: (k: string, v: string) => { memoryStorage.set(k, v); },
    removeItem: (k: string) => { memoryStorage.delete(k); },
  };
  g.requestAnimationFrame = (cb: (ts: number) => void) =>
    setTimeout(() => cb(Date.now()), 0) as unknown as number;
  g.cancelAnimationFrame = (id: number) =>
    clearTimeout(id as unknown as NodeJS.Timeout);
}
installDom();
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => { setTimeout(resolve, ms); });

// ------------------------------------------------------------- tabs
test('inspector tabs: five tabs with icons, titles, groups', () => {
  assert.deepEqual(INSPECTOR_TABS_60.map((t) => t.id),
    ['basic', 'appearance', 'motion', 'color', 'advanced']);
  assert.deepEqual(INSPECTOR_TABS_60.map((t) => t.titleAr),
    ['أساسي', 'المظهر', 'الحركة', 'الألوان', 'متقدم']);
  assert.deepEqual(INSPECTOR_TABS_60.map((t) => t.titleEn),
    ['Basic', 'Appearance', 'Motion', 'Color', 'Advanced']);
  for (const tab of INSPECTOR_TABS_60) {
    assert.ok(tab.icon.length > 0, `${tab.id} has an SVG icon`);
    assert.ok(INSPECTOR_GROUPS_60[tab.id].length >= 2,
      `${tab.id} has collapsible groups`);
  }
});

test('inspector tab persistence: parse + preferences round-trip + old files', () => {
  assert.equal(parseInspectorTab60('color'), 'color');
  assert.equal(parseInspectorTab60('motion'), 'motion');
  assert.equal(parseInspectorTab60('nope'), 'basic');
  assert.equal(parseInspectorTab60(undefined), 'basic');
  const prefs = defaultPreferences();
  assert.equal(prefs.uiState.inspectorTab, 'basic');
  prefs.uiState.inspectorTab = 'advanced';
  const round = parsePreferencesJson(serializePreferences(prefs));
  assert.equal(round.uiState.inspectorTab, 'advanced');
  // A preferences file written before 6.0.1 (no inspectorTab) loads.
  const old = JSON.parse(serializePreferences(defaultPreferences()));
  delete old.uiState.inspectorTab;
  assert.equal(
    parsePreferencesJson(JSON.stringify(old)).uiState.inspectorTab, 'basic');
  // Garbage tab values are rejected by validation, not silently kept.
  assert.throws(() => validateUiState58({
    ...defaultPreferences().uiState, inspectorTab: 'bogus',
  }));
});

test('property distribution: existing controls land in their tabs', () => {
  const cases: [string, string, string][] = [
    // label, heading, expected tab
    ['الاسم', '', 'basic'],
    ['البداية (إطار)', '', 'basic'],
    ['X (بكسل)', '', 'basic'],
    ['المقياس', '', 'basic'],
    ['الدوران °', '', 'basic'],
    ['عرض الشكل', '', 'basic'],
    ['الشفافية 0–1', '', 'appearance'],
    ['وضع الدمج', '', 'appearance'],
    ['خيارات الدمج: حد خارجي Stroke', '', 'appearance'],
    ['خيارات الدمج: تراكب متدرج', '', 'appearance'],
    ['لون النص', '', 'appearance'],
    ['نوع القناع', 'القناع', 'appearance'],
    ['موضع القناع X', 'القناع', 'appearance'],
    ['مؤثرات المقطع: تمويه/حدة/توهج/حبيبات/لوني/بكسلة', '', 'appearance'],
    ['حركة الدخول', '', 'motion'],
    ['مدة الخروج (إطار)', '', 'motion'],
    ['انتقال الدخول', '', 'motion'],
    ['تلاشي الدخول (ثانية)', '', 'motion'],
    ['ارتكاز X', '', 'motion'],
    ['الموضع (3)', '', 'motion'], // keyframe diamond row label family
    ['قوالب حركة وكاميرا جاهزة (قابلة للتحرير)', '', 'motion'],
    ['السطوع -1..1', '', 'color'],
    ['التباين 0..2', '', 'color'],
    ['الإضاءات Highlights', '', 'color'],
    ['فتح مساحة اللون', '', 'color'],
    ['السرعة ×', '', 'advanced'],
    ['تجميد الإطار', '', 'advanced'],
    ['منحنى السرعة والعكس', '', 'advanced'],
    ['الكسب dB', '', 'advanced'],
    ['التوازن -1..1', '', 'advanced'],
    ['صوت المقطع: طبقة/صدى/تنقية/صفير/طنين/عكس', '', 'advanced'],
    ['قناع حر ومنظور وربط طبقات وعمق', '', 'advanced'],
    ['الخط', '', 'advanced'], // type-specific
    ['نص الكابشن', '', 'advanced'],
    ['بيانات عنصر الموشن', '', 'advanced'],
    ['محاذاة وتوزيع', '', 'basic'],
    ['نقل جماعي', '', 'advanced'],
  ];
  for (const [label, heading, tab] of cases) {
    assert.equal(classifyInspectorUnit60(label, heading).tab, tab,
      `${label} -> ${tab}`);
  }
  // Inspector54 slider sections distribute by section id.
  assert.equal(inspector54SectionPlacement60('transform').tab, 'basic');
  assert.equal(inspector54SectionPlacement60('opacity').tab, 'appearance');
  assert.equal(inspector54SectionPlacement60('crop').tab, 'appearance');
  assert.equal(inspector54SectionPlacement60('mask').tab, 'appearance');
  assert.equal(inspector54SectionPlacement60('effects').tab, 'appearance');
  assert.equal(inspector54SectionPlacement60('color').tab, 'color');
  assert.equal(inspector54SectionPlacement60('audio').tab, 'advanced');
  assert.equal(inspector54SectionPlacement60('speed').tab, 'advanced');
  assert.equal(inspector54SectionPlacement60('keyframes').tab, 'motion');
});

test('tab shell moves existing controls, keeps active tab, reports clicks', () => {
  const field = (label: string): FakeElement => {
    const wrap = new FakeElement('div');
    wrap.className = 'field';
    const lab = new FakeElement('label');
    lab.textContent = label;
    const input = new FakeElement('input');
    wrap.append(lab, input);
    return wrap;
  };
  const name = field('الاسم');
  const opacity = field('الشفافية 0–1');
  const speed = field('السرعة ×');
  const unknown = field('خاصية مستقبلية');
  let changed = '';
  const root = buildInspectorTabs60(
    [name, opacity, speed, unknown] as unknown as HTMLElement[],
    {
      activeTab: 'appearance',
      onTabChange: (tab) => { changed = tab; },
    },
  ) as unknown as FakeElement;
  const tabs = root.querySelectorAll('.insp60-tab');
  assert.equal(tabs.length, 5);
  assert.deepEqual(tabs.map((t) => t.dataset.tab60),
    ['basic', 'appearance', 'motion', 'color', 'advanced']);
  const panels = root.querySelectorAll('.insp60-panel');
  assert.equal(panels.length, 5);
  const visible = panels.filter((p) => !p.hidden);
  assert.equal(visible.length, 1);
  assert.equal(visible[0]!.dataset.panel60, 'appearance',
    'saved tab is the visible one');
  // Same node objects moved, not recreated; unknown controls survive.
  const basic = panels.find((p) => p.dataset.panel60 === 'basic')!;
  assert.ok(basic.querySelectorAll('.field').includes(name));
  const advanced = panels.find((p) => p.dataset.panel60 === 'advanced')!;
  assert.ok(advanced.querySelectorAll('.field').includes(speed));
  assert.ok(advanced.querySelectorAll('.field').includes(unknown),
    'unclassified controls are kept, never dropped');
  // Groups are collapsible details with headers.
  assert.ok(root.querySelectorAll('.insp60-group').length >= 3);
  // Clicking a tab switches panels and reports for persistence.
  tabs.find((t) => t.dataset.tab60 === 'motion')!.click();
  assert.equal(changed, 'motion');
  assert.equal(panels.find((p) => p.dataset.panel60 === 'motion')!.hidden,
    false);
  assert.equal(panels.find((p) => p.dataset.panel60 === 'appearance')!.hidden,
    true);
});

// ------------------------------------------------------------- motion copy
test('copy/paste motion filters by kind and clamps frames', () => {
  const clip = {
    kind: 'text',
    keyframes: {
      position: [{ frame: 0, value: [0, 0], easing: 'bezier' }],
      fontSize: [{ frame: 90, value: 80, easing: 'linear' }],
      shapeWidth: [{ frame: 10, value: 200, easing: 'linear' }],
    },
    animation: {
      in: { preset: 'rise', durationFrames: 15, easing: 'ease-out' },
      out: { preset: 'fade', durationFrames: 10, easing: 'ease-in' },
    },
  } as unknown as Clip;
  const copied = copyMotion60(clip);
  const pasted = pasteMotion60('media', copied, 60);
  assert.ok(pasted.keyframes.position, 'position applies to media');
  assert.equal(pasted.keyframes.fontSize, undefined,
    'font size does not paste onto media');
  assert.equal(pasted.keyframes.shapeWidth, undefined);
  assert.equal(pasted.animation?.in.preset, 'rise');
  const pastedText = pasteMotion60('text', copied, 60);
  assert.equal(pastedText.keyframes.fontSize?.[0]?.frame, 59,
    'frames clamp inside the target duration');
  const pastedCaption = pasteMotion60('caption', copied, 60);
  assert.equal(pastedCaption.animation, undefined,
    'captions keep their own styling path');
});

// ------------------------------------------------------------- color/mask
test('tonal ranges: highlights/shadows/whites/blacks are real and bounded', () => {
  const base = defaultColorGrade();
  assert.ok(isIdentityGrade(base));
  const bright: [number, number, number] = [230, 230, 230];
  const dark: [number, number, number] = [25, 25, 25];
  const mid: [number, number, number] = [128, 128, 128];
  const hiDown = applyGradePixel(bright,
    { ...base, highlights: -1 });
  assert.ok(hiDown[0] < bright[0] - 20, `highlights recover: ${hiDown[0]}`);
  const shUp = applyGradePixel(dark, { ...base, shadows: 1 });
  assert.ok(shUp[0] > dark[0] + 20, `shadows lift: ${shUp[0]}`);
  const blDown = applyGradePixel(dark, { ...base, blacks: -1 });
  assert.ok(blDown[0] < dark[0], 'blacks deepen the darkest quarter');
  const whUp = applyGradePixel(bright, { ...base, whites: 1 });
  assert.ok(whUp[0] > bright[0], 'whites lift the brightest quarter');
  // Midtones barely move from blacks/whites (quarter-limited weights).
  const midBlacks = applyGradePixel(mid, { ...base, blacks: 1 });
  assert.ok(Math.abs(midBlacks[0] - mid[0]) < 2);
  assert.ok(!isIdentityGrade({ ...base, shadows: 0.5 }));
  // Validation: optional on read, range-checked when present.
  const grade = validateGrade(
    JSON.parse(JSON.stringify({ ...base, highlights: 0.5 })), 'grade');
  assert.equal(grade.highlights, 0.5);
  assert.throws(() => validateGrade(
    JSON.parse(JSON.stringify({ ...base, whites: 2 })), 'grade'));
  const legacy = validateGrade(JSON.parse(JSON.stringify(base)), 'grade');
  assert.equal(legacy.highlights, undefined, 'old projects stay neutral');
});

test('rounded mask corners cut the corner, keep the center', () => {
  const sharp = {
    type: 'rect' as const, x: 0, y: 0, w: 1, h: 1,
    feather: 0, invert: false,
  };
  const rounded = { ...sharp, cornerRadius: 0.25 };
  assert.equal(maskAlphaAt(sharp, 0.01, 0.01, 400, 400), 1);
  assert.equal(maskAlphaAt(rounded, 0.01, 0.01, 400, 400), 0,
    'corner is cut');
  assert.equal(maskAlphaAt(rounded, 0.5, 0.5, 400, 400), 1, 'center kept');
  assert.equal(maskAlphaAt(rounded, 0.5, 0.01, 400, 400), 1,
    'edge midpoint kept');
});

// ------------------------------------------------------------- library
test('virtual window never empties past the end of the list', () => {
  for (const scrollTop of [0, 500, 5000, 28800, 999999]) {
    const win = virtualWindow(300, 96, 1, scrollTop, 500);
    assert.ok(win.end > win.start, `scrollTop ${scrollTop} has rows`);
    assert.ok(win.end <= 300);
  }
  const grid = virtualWindow(300, 248, 1, 999999, 500);
  assert.equal(grid.end, 300, 'last rows shown at the bottom');
  const shrunk = virtualWindow(5, 96, 1, 20000, 500);
  assert.deepEqual(shrunk, { start: 0, end: 5 },
    'filter shrink shows the remaining items');
});

function libraryHost60(assets: MediaAsset[]): Library54Host {
  return {
    getAssets: () => assets,
    selectedAssetId: () => null,
    selectAsset: () => undefined,
    addAssetToTimeline: () => undefined,
    relinkAsset: () => undefined,
    ensureProxy: () => undefined,
    cancelProxy: () => undefined,
    cachedThumbnail: () => undefined,
    fetchThumbnail: async () => null,
    cachedWaveform: () => undefined,
    fetchWaveform: async () => null,
    proxyBadge: () => null,
    proxyAction: () => null,
    status: () => undefined,
  };
}

test('library: scrolling another section cannot wipe its content', async () => {
  const assets = Array.from({ length: 300 }, (_, i) =>
    makeAsset({ id: `m${i}`, name: `clip-${String(i).padStart(3, '0')}.mp4` }));
  const container = new FakeElement('div');
  container.clientWidth = 340;
  container.clientHeight = 500;
  const library = new Library54(
    container as unknown as HTMLElement, libraryHost60(assets));
  library.render(true);
  assert.ok(container.querySelector('.lib54-spacer')!.children.length > 0);
  container.scrollTop = 5000;
  container.dispatchEvent({ type: 'scroll' });
  await sleep(30);
  assert.ok(container.querySelector('.lib54-spacer')!.children.length > 0,
    'media window follows scroll');

  // Another section (shapes) takes the shared container, as in main.ts.
  library.deactivate60();
  container.classList.remove('lib54-virtual', 'lib54-grid-mode', 'lib54-list-mode');
  container.classList.remove('lib54-virtual', 'lib54-grid-mode',
    'lib54-list-mode');
  const shapes = new FakeElement('div');
  shapes.className = 'shape-grid';
  for (let i = 0; i < 137; i++) {
    const cell = new FakeElement('button');
    cell.className = 'shape-cell';
    shapes.append(cell);
  }
  container.replaceChildren(shapes);
  container.scrollTop = 400;
  container.dispatchEvent({ type: 'scroll' });
  await sleep(30);
  assert.equal(container.children.length, 1,
    'scroll did not replace the shapes section');
  assert.equal(container.querySelectorAll('.shape-cell').length, 137,
    'all shapes survive wheel scroll (the reported bug)');

  // Returning to media restores its scroll position.
  library.activate60();
  container.classList.add('lib54-virtual');
  library.render();
  assert.equal(container.scrollTop, 5000,
    'media scroll position restored across sections');
  assert.ok(container.querySelector('.lib54-spacer')!.children.length > 0);
});

test('library: grid/list switch keeps the anchored item in view', async () => {
  const assets = Array.from({ length: 300 }, (_, i) =>
    makeAsset({ id: `m${i}`, name: `clip-${String(i).padStart(3, '0')}.mp4` }));
  const container = new FakeElement('div');
  container.clientWidth = 340;
  container.clientHeight = 500;
  const library = new Library54(
    container as unknown as HTMLElement, libraryHost60(assets));
  library.render(true);
  container.scrollTop = 248 * 40; // grid row 40 (1 column at 340px)
  container.dispatchEvent({ type: 'scroll' });
  await sleep(30);
  library.setViewMode('list');
  assert.ok(container.scrollTop > 0, 'list does not jump to the top');
  assert.ok(Math.abs(container.scrollTop - 96 * 40) <= 96,
    `anchored near item 40: scrollTop=${container.scrollTop}`);
  assert.ok(container.querySelector('.lib54-spacer')!.children.length > 0);
});

test('source guards: tab shell, teal active, flex scroll areas', () => {
  const css = read('src/renderer/styles.css');
  assert.ok(css.includes('.insp60-tab.active'));
  assert.ok(css.includes('#00c2a8'), 'active tab uses identity teal');
  assert.ok(css.includes('#library-list { flex: 1 1 auto; min-height: 0; }'));
  assert.ok(css.includes('#inspector-body { flex: 1 1 auto; min-height: 0; }'));
  const main = read('src/renderer/main.ts');
  assert.ok(main.includes('tabifyInspector60(body, 2)'));
  assert.ok(main.includes('library54?.deactivate60()'));
  assert.ok(main.includes('library54?.activate60()'));
  assert.ok(main.includes("syncUiState58({ inspectorTab: tab })"));
  const compositor = read('src/renderer/compositor.ts');
  assert.ok(compositor.includes('uTonal'), 'shader mirrors tonal ranges');
  assert.ok(compositor.includes('uMaskRadius'),
    'shader mirrors rounded corners');
});
