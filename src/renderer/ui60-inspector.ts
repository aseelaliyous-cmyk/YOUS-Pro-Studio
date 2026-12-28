// YOUS-PRO Studio 6.0.1: five-tab Inspector (الخصائص).
//
// The Inspector used to be one long scroll: main.ts fields grouped by
// propertiesGroups59, then clipFeatureSection, Features51 (with the
// Inspector54 slider sections embedded), Features52 and the keyframe
// diamonds. This module reorganizes those EXISTING controls — moved,
// never recreated or dropped — into five horizontal tabs:
//
//   basic      أساسي    name/timing, position/size/rotation, align/lock/show
//   appearance المظهر   opacity/blend, stroke/shadow/fill/gradient,
//                       crop/mask, visual effects
//   motion     الحركة   animation/transition, anchor, keyframes/easing,
//                       motion presets, copy/paste motion
//   color      الألوان  grade sliders + tonal ranges; wheels/curves/LUT/
//                       chroma/scopes stay in the color workspace, which
//                       this tab opens (documented choice: the drawer is
//                       wider than the inspector and already hosts them)
//   advanced   متقدم    speed/reverse/freeze, clip audio, compositing /
//                       layer order, type-specific options, technical
//
// Classification is by the control's own label (Arabic UI strings, plus
// the English bulk-edit labels), with the enclosing section heading as
// context. Units may pin themselves with data-tab60/data-group60.
// Every unit lands somewhere: the fallback is advanced/type options,
// so a future control can never silently vanish from the panel.
import type {
  AnimatableProp, Clip, ClipAnimation, ClipKeyframes, ClipKind,
} from '../core/model.js';
import { iconElement55, type IconName55 } from './ui55-icons.js';
import { el } from './panelContext.js';

export type InspectorTab60 =
  | 'basic' | 'appearance' | 'motion' | 'color' | 'advanced';

export const INSPECTOR_TABS_60: readonly {
  id: InspectorTab60; titleAr: string; titleEn: string; icon: IconName55;
}[] = [
  { id: 'basic', titleAr: 'أساسي', titleEn: 'Basic', icon: 'sliders' },
  { id: 'appearance', titleAr: 'المظهر', titleEn: 'Appearance', icon: 'eye' },
  { id: 'motion', titleAr: 'الحركة', titleEn: 'Motion', icon: 'activity' },
  { id: 'color', titleAr: 'الألوان', titleEn: 'Color', icon: 'palette' },
  { id: 'advanced', titleAr: 'متقدم', titleEn: 'Advanced', icon: 'layers' },
];

export function parseInspectorTab60(value: unknown): InspectorTab60 {
  return INSPECTOR_TABS_60.some((t) => t.id === value)
    ? value as InspectorTab60 : 'basic';
}

/** Collapsible groups inside each tab, in display order. */
export const INSPECTOR_GROUPS_60: Record<InspectorTab60,
  readonly { id: string; titleAr: string }[]> = {
  basic: [
    { id: 'identity', titleAr: 'الهوية والتوقيت' },
    { id: 'transform', titleAr: 'الموضع والحجم والدوران' },
    { id: 'align', titleAr: 'المحاذاة والقفل والإظهار' },
  ],
  appearance: [
    { id: 'blend', titleAr: 'الشفافية والدمج' },
    { id: 'style', titleAr: 'الحدود والظل والتعبئة والتدرج' },
    { id: 'crop-mask', titleAr: 'القص والقناع' },
    { id: 'effects', titleAr: 'المؤثرات البصرية' },
  ],
  motion: [
    { id: 'animation', titleAr: 'الحركة والانتقال' },
    { id: 'keyframes', titleAr: 'الكي فريم والتخفيف' },
    { id: 'presets', titleAr: 'قوالب الحركة والكاميرا' },
  ],
  color: [
    { id: 'grade', titleAr: 'تصحيح اللون' },
    { id: 'color-tools', titleAr: 'العجلات والمنحنيات وLUT والكروما' },
  ],
  advanced: [
    { id: 'speed', titleAr: 'السرعة والزمن' },
    { id: 'audio', titleAr: 'صوت العنصر' },
    { id: 'compositing', titleAr: 'التركيب وترتيب الطبقات' },
    { id: 'kind', titleAr: 'خيارات حسب النوع' },
    { id: 'technical', titleAr: 'تقني وعمليات' },
  ],
};

export interface InspectorPlacement60 { tab: InspectorTab60; group: string; }

const place = (tab: InspectorTab60, group: string): InspectorPlacement60 =>
  ({ tab, group });

/**
 * Where one existing control belongs, from its label + section heading.
 * Pure and unit-tested: the distribution map in the release report is
 * generated from these rules, not maintained by hand.
 */
export function classifyInspectorUnit60(
  label: string, heading = '',
): InspectorPlacement60 {
  const text = `${heading} ${label}`.trim();
  const has = (re: RegExp): boolean => re.test(text);
  const labelHas = (re: RegExp): boolean => re.test(label);

  // --- section-level units (details summaries / whole sections) ---
  if (has(/مؤثرات المقطع|فلاتر النص|تمويه\/حدة/)) return place('appearance', 'effects');
  if (has(/قناع حر ومنظور|ربط طبقات/)) return place('advanced', 'compositing');
  if (has(/منحنى السرعة والعكس/)) return place('advanced', 'speed');
  if (has(/صوت المقطع: طبقة|مؤثرات صوت/)) return place('advanced', 'audio');
  if (has(/قوالب حركة وكاميرا/)) return place('motion', 'presets');
  if (has(/بيانات عنصر الموشن|معاملات المؤثر البصري|نقاط المسار/)) {
    return place('advanced', 'kind');
  }
  if (has(/محاذاة وتوزيع|Align & distribute/)) return place('basic', 'align');
  if (has(/نقل جماعي|Group move/)) return place('advanced', 'compositing');
  if (has(/قص جماعي|Bulk trim/)) return place('basic', 'identity');
  if (has(/عمليات على المحدد|Selection operations/)) {
    return place('advanced', 'technical');
  }
  if (has(/مساحة اللون|فتح مساحة اللون/)) return place('color', 'color-tools');
  if (has(/مساحة الحركة/)) return place('motion', 'keyframes');
  if (has(/مساحة الكابشن/)) return place('advanced', 'kind');
  if (has(/فتح المركّب|المصدر:/)) return place('advanced', 'technical');

  // Keyframe diamond rows are labelled «الخاصية (عدد)» with no other
  // text; they belong to Motion whatever the animated property is.
  if (/^(الموضع|المقياس|الدوران|الشفافية|ارتكاز X|ارتكاز Y|التعريض|السطوع|التباين|التشبع|كسب الصوت|توازن الصوت|حجم الخط|لون النص|عرض الشكل|ارتفاع الشكل|لون الخلفية|موضع القناع X|موضع القناع Y|عرض القناع|ارتفاع القناع|تنعيم حواف القناع) \(\d+\)$/.test(label.trim())) {
    return place('motion', 'keyframes');
  }

  // --- motion: animation presets, transitions, fades, keyframes ---
  if (labelHas(/حركة الدخول|حركة الخروج|مدة الدخول|مدة الخروج|تخفيف الدخول|تخفيف الخروج|انتقال|اتجاه الانتقال|تلاشي الدخول|تلاشي الخروج/)) {
    return place('motion', 'animation');
  }
  if (labelHas(/كي فريم|ارتكاز/)) return place('motion', 'keyframes');

  // --- color grade (adjustment-clip fields + tonal + chroma) ---
  if (labelHas(/^(السطوع|التباين|التشبع|التعريض|الحرارة|الصبغة|حيوية اللون|إزاحة الصبغة|تعتيم الحواف)|الإضاءات|الظلال|البياض|السواد|الكروما|إعادة ضبط اللون|تصفير اللون/)) {
    return place('color', 'grade');
  }
  if (labelHas(/Brightness|Contrast|Saturation/)) return place('color', 'grade');

  // --- appearance: opacity/blend, layer style, text style visuals ---
  if (labelHas(/الشفافية|وضع الدمج|Opacity/)) return place('appearance', 'blend');
  if (labelHas(/خيارات الدمج|لون النص|لون الحد|سماكة الحد|لون الظل|تمويه الظل|لون الخلفية|شفافية الخلفية|الحشوة|استدارة الزوايا|نوع الخلفية|اللون الأول|اللون الثاني|زاوية التدرج|أشرطة سينمائية|حركة الخلفية|فرشاة|تضبيب/)) {
    return place('appearance', 'style');
  }
  if (labelHas(/قناع|القص|قص |عرض القص|ارتفاع القص/)) {
    return place('appearance', 'crop-mask');
  }
  if (labelHas(/تمويه|حدة|توهج|حبيبات|انحراف لوني|بكسلة|مؤثر سينمائي|إزالة المؤثر/)) {
    return place('appearance', 'effects');
  }

  // --- advanced: speed/freeze, audio ---
  if (labelHas(/السرعة|تجميد|Speed/)) return place('advanced', 'speed');
  if (labelHas(/الكسب|التوازن|^الصوت$|كتم صوت|مستوى الصوت|Gain/)) {
    return place('advanced', 'audio');
  }

  // --- basic: identity/timing, transform, enable ---
  if (labelHas(/^الاسم$|البداية|دخول المصدر|خروج المصدر|مدة العنصر|نهاية العنصر|المقطع مفعّل|تفعيل المقطع/)) {
    return place('basic', 'identity');
  }
  if (labelHas(/^(X|Y) \(بكسل\)|الموضع X|الموضع Y|المقياس|إطالة|الدوران|عرض الشكل|ارتفاع الشكل|عرض الصندوق|ارتفاع الصندوق|العرض الفعلي|الارتفاع الفعلي|Scale/)) {
    return place('basic', 'transform');
  }
  if (labelHas(/محاذاة|توسيط|توزيع|قفل المسار|إخفاء المسار|إظهار العنصر/)) {
    return place('basic', 'align');
  }

  // --- everything else is type-specific (text/shape/motion/caption/
  // vector/particles options, bulk copy, notes): advanced/kind, so no
  // existing control is ever dropped by the reorganization.
  return place('advanced', 'kind');
}

/** Inspector54 slider sections -> tab/group (by data-section id). */
export function inspector54SectionPlacement60(
  sectionId: string,
): InspectorPlacement60 {
  switch (sectionId) {
    case 'transform': return place('basic', 'transform');
    case 'opacity': return place('appearance', 'blend');
    case 'crop': case 'mask': return place('appearance', 'crop-mask');
    case 'effects': return place('appearance', 'effects');
    case 'color': return place('color', 'grade');
    case 'audio': return place('advanced', 'audio');
    case 'speed': return place('advanced', 'speed');
    case 'keyframes': return place('motion', 'keyframes');
    default: return place('advanced', 'kind');
  }
}

// ---------------------------------------------------------- copy/paste motion
export interface MotionClipboard60 {
  keyframes: ClipKeyframes;
  animation?: ClipAnimation;
}

/** Keyframe props that mean something on a clip kind (paste filter). */
export function applicableMotionProps60(kind: ClipKind): AnimatableProp[] {
  const common: AnimatableProp[] = [
    'position', 'scale', 'scaleX', 'scaleY', 'rotation', 'opacity',
    'anchorX', 'anchorY',
  ];
  if (kind === 'caption') return common;
  if (kind === 'adjustment') {
    return [...common, 'exposure', 'brightness', 'contrast', 'saturation'];
  }
  const visual: AnimatableProp[] = [
    ...common, 'exposure', 'brightness', 'contrast', 'saturation',
    'audioGainDb', 'audioPan', 'maskX', 'maskY', 'maskW', 'maskH',
    'maskFeather', 'fxBlur', 'fxSharpen', 'fxGlow', 'fxGrain',
    'fxChromatic', 'fxPixelate', 'depth',
  ];
  if (kind === 'text') visual.push('fontSize', 'fillColor');
  if (kind === 'shape') visual.push('shapeWidth', 'shapeHeight');
  if (kind === 'background') visual.push('fillColor');
  return visual;
}

const clone60 = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value)) as T;

/** Snapshot a clip's motion (keyframes + in/out animation preset). */
export function copyMotion60(clip: Clip): MotionClipboard60 {
  return {
    keyframes: clone60(clip.keyframes ?? {}),
    ...(clip.animation ? { animation: clone60(clip.animation) } : {}),
  };
}

/**
 * Motion to apply to a target clip: keyframes filtered to props that
 * apply to its kind (a text font-size track pasted on media would be
 * dead data), frames clamped inside the target duration.
 */
export function pasteMotion60(
  kind: ClipKind, data: MotionClipboard60, durationFrames: number,
): MotionClipboard60 {
  const allowed = new Set(applicableMotionProps60(kind));
  const keyframes: ClipKeyframes = {};
  for (const [prop, track] of Object.entries(data.keyframes)) {
    if (!allowed.has(prop as AnimatableProp) || !track?.length) continue;
    const clamped = track
      .map((kf) => ({
        ...clone60(kf),
        frame: Math.max(0, Math.min(Math.max(0, durationFrames - 1),
          Math.round(kf.frame))),
      }))
      .sort((a, b) => a.frame - b.frame)
      .filter((kf, i, arr) => i === 0 || kf.frame !== arr[i - 1]!.frame);
    if (clamped.length) keyframes[prop as AnimatableProp] = clamped;
  }
  return {
    keyframes,
    ...(data.animation && kind !== 'caption' && kind !== 'adjustment'
      ? { animation: clone60(data.animation) } : {}),
  };
}

// ---------------------------------------------------------- DOM distribution
interface Unit60 { node: HTMLElement; placement: InspectorPlacement60; }

function unitLabel60(node: HTMLElement): string {
  const label = node.querySelector('label')?.textContent?.trim();
  if (label) return label;
  const summary = node.querySelector('summary')?.textContent?.trim();
  if (summary) return summary;
  const aria = node.getAttribute('aria-label')?.trim();
  if (aria) return aria;
  const button = node.querySelector('button')?.textContent?.trim();
  if (button) return button;
  return (node.textContent ?? '').trim().slice(0, 80);
}

function collectUnits60(nodes: readonly HTMLElement[]): Unit60[] {
  const units: Unit60[] = [];
  const push = (node: HTMLElement, heading = ''): void => {
    const pinnedTab = node.dataset.tab60 as InspectorTab60 | undefined;
    if (pinnedTab && INSPECTOR_TABS_60.some((t) => t.id === pinnedTab)) {
      units.push({
        node,
        placement: place(pinnedTab, node.dataset.group60 ?? 'kind'),
      });
      return;
    }
    units.push({
      node, placement: classifyInspectorUnit60(unitLabel60(node), heading),
    });
  };
  const walk = (node: HTMLElement, heading: string): void => {
    if (node.dataset.tab60) { push(node, heading); return; }
    // 5.9 property groups: distribute their fields individually.
    if (node.classList.contains('grp59')) {
      const body = node.querySelector<HTMLElement>('.grp59-body');
      for (const child of [...(body?.children ?? [])] as HTMLElement[]) {
        push(child, heading);
      }
      return;
    }
    // Inspector54 embedded slider sections.
    if (node.classList.contains('ui54-inspector')) {
      for (const child of [...node.children] as HTMLElement[]) {
        if (child.tagName === 'H3') continue; // duplicate panel title
        if (child.classList.contains('ui55-insp-head')) {
          units.push({ node: child, placement: place('basic', 'align') });
        } else if (child.dataset.section) {
          units.push({
            node: child,
            placement: inspector54SectionPlacement60(child.dataset.section),
          });
        } else push(child, heading);
      }
      return;
    }
    const isSection = node.classList.contains('feature-section')
      || node.classList.contains('inspector52')
      || node.classList.contains('bulk59');
    if (isSection) {
      let currentHeading = heading;
      for (const child of [...node.children] as HTMLElement[]) {
        if (child.tagName === 'H3' || child.tagName === 'H4') {
          currentHeading = child.textContent?.trim() ?? currentHeading;
          continue;
        }
        if (child.classList.contains('field-grid')) {
          for (const field of [...child.children] as HTMLElement[]) {
            push(field, currentHeading);
          }
        } else if (child.classList.contains('ui54-inspector')) {
          walk(child, currentHeading);
        } else {
          push(child, currentHeading);
        }
      }
      return;
    }
    if (node.classList.contains('field-grid')) {
      for (const field of [...node.children] as HTMLElement[]) {
        push(field, heading);
      }
      return;
    }
    push(node, heading);
  };
  for (const node of nodes) walk(node, '');
  return units;
}

export interface InspectorTabsHost60 {
  activeTab: InspectorTab60;
  onTabChange(tab: InspectorTab60): void;
}

/**
 * Build the five-tab shell and move `nodes` (existing inspector
 * controls, already wired) into collapsible groups inside the tabs.
 * The active tab's panel is the only visible one; tab buttons carry
 * SVG icons + titles and full tablist keyboard support.
 */
export function buildInspectorTabs60(
  nodes: readonly HTMLElement[], host: InspectorTabsHost60,
): HTMLElement {
  const units = collectUnits60(nodes);
  const root = el('div', 'insp60');
  const tablist = el('div', 'insp60-tabs');
  tablist.setAttribute('role', 'tablist');
  tablist.setAttribute('aria-label', 'الخصائص');
  const panels = el('div', 'insp60-panels');
  const buttons = new Map<InspectorTab60, HTMLButtonElement>();
  const panelEls = new Map<InspectorTab60, HTMLElement>();

  const activate = (tab: InspectorTab60, focus = false): void => {
    for (const def of INSPECTOR_TABS_60) {
      const on = def.id === tab;
      const btn = buttons.get(def.id)!;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', String(on));
      btn.tabIndex = on ? 0 : -1;
      panelEls.get(def.id)!.hidden = !on;
      if (on && focus) btn.focus();
    }
  };

  for (const def of INSPECTOR_TABS_60) {
    const btn = el('button', 'insp60-tab');
    btn.type = 'button';
    btn.dataset.tab60 = def.id;
    btn.setAttribute('role', 'tab');
    btn.id = `insp60-tab-${def.id}`;
    btn.setAttribute('aria-controls', `insp60-panel-${def.id}`);
    btn.title = `${def.titleAr} ${def.titleEn}`;
    btn.append(iconElement55(def.icon, 16),
      el('span', 'insp60-tab-label', def.titleAr));
    btn.addEventListener('click', () => {
      activate(def.id);
      host.onTabChange(def.id);
    });
    btn.addEventListener('keydown', (ev) => {
      const ids = INSPECTOR_TABS_60.map((t) => t.id);
      const at = ids.indexOf(def.id);
      const rtl = document.documentElement.dir === 'rtl';
      let next: InspectorTab60 | null = null;
      if (ev.key === 'Home') next = ids[0]!;
      else if (ev.key === 'End') next = ids[ids.length - 1]!;
      else if (ev.key === 'ArrowRight') {
        next = ids[(at + (rtl ? -1 : 1) + ids.length) % ids.length]!;
      } else if (ev.key === 'ArrowLeft') {
        next = ids[(at + (rtl ? 1 : -1) + ids.length) % ids.length]!;
      }
      if (next) {
        ev.preventDefault();
        activate(next, true);
        host.onTabChange(next);
      }
    });
    buttons.set(def.id, btn);
    tablist.append(btn);

    const panel = el('section', 'insp60-panel');
    panel.id = `insp60-panel-${def.id}`;
    panel.dataset.panel60 = def.id;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', btn.id);
    panelEls.set(def.id, panel);
    panels.append(panel);
  }

  for (const def of INSPECTOR_TABS_60) {
    const panel = panelEls.get(def.id)!;
    const tabUnits = units.filter((u) => u.placement.tab === def.id);
    if (tabUnits.length === 0) {
      panel.append(el('p', 'hint insp60-empty',
        'لا خصائص من هذا النوع لهذا العنصر.'));
      continue;
    }
    const groupDefs = [...INSPECTOR_GROUPS_60[def.id]];
    for (const u of tabUnits) {
      if (!groupDefs.some((g) => g.id === u.placement.group)) {
        groupDefs.push({ id: u.placement.group, titleAr: 'خيارات إضافية' });
      }
    }
    let first = true;
    for (const group of groupDefs) {
      const groupUnits = tabUnits.filter((u) => u.placement.group === group.id);
      if (groupUnits.length === 0) continue;
      const details = el('details', 'grp59 insp60-group');
      details.dataset.group60 = group.id;
      // First group of each tab starts open; the rest stay one click
      // away with their control count on the header (no stacked wall).
      if (first) details.open = true;
      first = false;
      const summary = el('summary', 'grp59-head');
      summary.append(
        el('span', 'grp59-title', group.titleAr),
        el('span', 'grp59-sum', `${groupUnits.length}`),
      );
      const body = el('div', 'insp60-group-body');
      body.append(...groupUnits.map((u) => u.node));
      details.append(summary, body);
      panel.append(details);
    }
  }

  root.append(tablist, panels);
  activate(parseInspectorTab60(host.activeTab));
  return root;
}
