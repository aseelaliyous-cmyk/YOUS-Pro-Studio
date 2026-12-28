// Phase-4 color workspace: grade sliders, lift/gamma/gain wheels, curve
// editor, LUT import/presets, chroma key and live scopes. Every control
// writes through host.applyGrade (a core command, undoable); scopes are
// computed from real preview pixels via core computeScopes.
//
// 5.5 Premium (same grade math, richer surface): larger keyboard-operable
// wheels with RGB readouts + per-wheel reset, bigger curve editor with
// graticule labels, searchable LUT browser, scopes with % graticule,
// section hints, double-click slider reset, Arabic/English labels via
// ui54-i18n (host.locale / setLocale; Arabic default preserves 5.4).
import {
  computeScopes, defaultColorGrade, evaluateCurve, generatedLutPresets,
  hslMaskWeight, HSL_RANGES, lutPresetWarning,
  type ColorGrade, type CurvePoint, type GradeCurves, type HslRangeId,
  type LutData, type RgbTriplet,
} from '../core/color.js';
import type { CurvePreset61 } from '../core/preferences.js';
import type { Clip, Track } from '../core/model.js';
import {
  currentReducedMotion55, t54, REDUCED_MOTION_CLASS55, type Ui54Locale,
} from './ui54-i18n.js';

/**
 * Pure wheel geometry (5.5, exported for tests): chroma offset of a
 * lift/gamma/gain triplet as a unit-disc position + common (master) part.
 * Identical math to the 5.4 wheel rendering.
 */
export function wheelOffset55(
  triplet: RgbTriplet, base: number, scale: number,
): { x: number; y: number; common: number } {
  const offset = { r: triplet.r - base, g: triplet.g - base, b: triplet.b - base };
  const common = (offset.r + offset.g + offset.b) / 3;
  const chroma = { r: offset.r - common, g: offset.g - common, b: offset.b - common };
  return {
    x: (chroma.r - 0.5 * chroma.g - 0.5 * chroma.b) / (1.5 * scale),
    y: (0.866 * chroma.g - 0.866 * chroma.b) / (1.5 * scale),
    common,
  };
}

/** Inverse of wheelOffset55: triplet for a unit-disc position. */
export function wheelTriplet55(
  nx: number, ny: number, base: number, common: number, scale: number,
): RgbTriplet {
  const len = Math.hypot(nx, ny);
  const cx = len > 1 ? nx / len : nx;
  const cy = len > 1 ? ny / len : ny;
  return {
    r: base + common + scale * cx,
    g: base + common + scale * (-0.5 * cx + 0.866 * cy),
    b: base + common + scale * (-0.5 * cx - 0.866 * cy),
  };
}

/**
 * 6.1 numeric wheel fields: hue = angle of the chroma puck on the wheel
 * (degrees, green up = 90), saturation = puck radius in wheel units
 * (0 = centre), luminance = common (master) offset from the base.
 * Pure + exported for tests; inverse of tripletFromWheelHsl61.
 */
export function wheelHsl61(
  triplet: RgbTriplet, base: number, scale: number,
): { hue: number; saturation: number; luminance: number } {
  const { x, y, common } = wheelOffset55(triplet, base, scale);
  const saturation = Math.hypot(x, y);
  const hue = saturation <= 1e-9 ? 0 : (Math.atan2(y, x) * 180) / Math.PI;
  return { hue, saturation, luminance: common };
}

/** Inverse of wheelHsl61; channels clamp to the validate range [min, max]
 *  so numeric entry can reach the full range the drag puck cannot. */
export function tripletFromWheelHsl61(
  hue: number, saturation: number, luminance: number,
  base: number, scale: number, min: number, max: number,
): RgbTriplet {
  const rad = (hue * Math.PI) / 180;
  const nx = saturation * Math.cos(rad);
  const ny = saturation * Math.sin(rad);
  const clampCh = (v: number): number => Math.min(max, Math.max(min, v));
  return {
    r: clampCh(base + luminance + scale * nx),
    g: clampCh(base + luminance + scale * (-0.5 * nx + 0.866 * ny)),
    b: clampCh(base + luminance + scale * (-0.5 * nx - 0.866 * ny)),
  };
}

export interface ColorPanelHost {
  getClip(): { track: Track; clip: Clip } | undefined;
  applyGrade(label: string, grade: ColorGrade, coalesceKey?: string): boolean;
  status(message: string, isError?: boolean): void;
  importLut(): Promise<LutData | null>;
  getPreviewPixels(): { data: Uint8ClampedArray; width: number; height: number } | null;
  setPickMode(enabled: boolean): void;
  setAlphaPreview(enabled: boolean): void;
  setBypass(enabled: boolean): void;
  refreshPreview(): void;
  /** 6.2 LUT Browser over the managed library in main: opaque ids +
   *  display names only — no filesystem path ever reaches the renderer.
   *  Absent in the browser trial (no main process), where the honest
   *  hint + presets + import remain. */
  listLutFiles?: () => Promise<{ id: string; name: string; sizeBytes?: number }[]>;
  loadLutFile?: (id: string) => Promise<LutData | null>;
  /** 5.5 UI locale; defaults to Arabic when the host does not provide one. */
  locale?: () => Ui54Locale;
  /** 6.1 LUT hover preview: show this grade on the selected clip in the
   *  preview only (no document change, no undo entry); null clears it. */
  previewGrade?: (grade: ColorGrade | null) => void;
  /** 6.1 saved curve presets (Preferences-backed in main.ts). */
  curvePresets?: {
    list(): CurvePreset61[];
    save(name: string, curves: GradeCurves): void;
    remove(name: string): void;
  };
}

type ScopeKind = 'histogram' | 'waveform' | 'parade' | 'vectorscope';
type CurveChannel = 'master' | 'red' | 'green' | 'blue';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, className?: string, text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function cloneGrade(g: ColorGrade): ColorGrade {
  return JSON.parse(JSON.stringify(g)) as ColorGrade;
}

export class ColorPanel {
  private scopeKind: ScopeKind = 'histogram';
  private scopesOn = true;
  private curveChannel: CurveChannel = 'master';
  private copied: ColorGrade | null = null;
  private bypass = false;
  private alphaPreview = false;
  private picking = false;
  private scopeCanvas: HTMLCanvasElement | null = null;
  private hslRange: HslRangeId = 'red';
  private hslMaskCanvas: HTMLCanvasElement | null = null;
  private curveSelectedPoint = -1;
  private lastScopeDraw = 0;
  private lutListToken = 0;

  private locale: Ui54Locale;

  constructor(private root: HTMLElement, private host: ColorPanelHost) {
    this.locale = host.locale?.() ?? 'ar';
  }

  /** 5.5: switch panel language live; project/grade state is untouched. */
  setLocale(locale: Ui54Locale): void {
    this.locale = locale;
    this.render(true);
  }

  private t(key: string): string {
    return t54(this.locale, key);
  }

  /** Called by main after a preview pixel is picked. */
  onPickedColor(hex: string): void {
    this.picking = false;
    this.host.setPickMode(false);
    const found = this.host.getClip();
    if (!found) return;
    const grade = cloneGrade(found.clip.grade);
    grade.chroma.keyColor = hex;
    grade.chroma.enabled = true;
    this.host.applyGrade('لون مفتاح الكروما من المعاينة', grade);
    this.render(true);
  }

  private slider(
    label: string, value: number, min: number, max: number, step: number,
    format: (v: number) => string,
    onValue: (v: number) => void,
    opts: { hint?: string; defaultValue?: number } = {},
  ): HTMLElement {
    const row = el('div', 'slider-row ui55-slider-row');
    const input = el('input', 'ui55-slider');
    input.type = 'range';
    input.min = String(min); input.max = String(max); input.step = String(step);
    input.value = String(value);
    input.setAttribute('aria-label', label);
    const resetHint = opts.defaultValue !== undefined
      ? this.t('common.doubleClickReset') : '';
    input.title = [opts.hint, resetHint].filter(Boolean).join(' — ');
    const val = el('span', 'val ui55-val', format(value));
    val.dir = 'ltr';
    input.addEventListener('input', () => {
      const v = Number(input.value);
      val.textContent = format(v);
      onValue(v);
    });
    input.addEventListener('change', () => this.render(true));
    if (opts.defaultValue !== undefined) {
      const def = opts.defaultValue;
      const reset = () => {
        input.value = String(def);
        val.textContent = format(def);
        onValue(def);
        this.render(true);
      };
      input.addEventListener('dblclick', reset);
      val.title = resetHint;
      val.addEventListener('dblclick', reset);
    }
    const labelEl = el('span', 'ui55-slider-label', label);
    if (opts.hint) labelEl.title = opts.hint;
    row.append(labelEl, input, val);
    return row;
  }

  /** Section heading + short explanation (5.5). */
  private sectionHead(titleKey: string, hintKey?: string): HTMLElement {
    const head = el('div', 'ui55-section-head');
    head.append(el('h3', undefined, this.t(titleKey)));
    if (hintKey) head.append(el('p', 'hint ui55-section-hint', this.t(hintKey)));
    return head;
  }

  render(force = false): void {
    if (!force && this.root.contains(document.activeElement)) return;
    const found = this.host.getClip();
    const gradeable = found && (found.clip.kind === 'media' || found.clip.kind === 'adjustment');
    this.root.replaceChildren();
    this.root.classList.add('ui54-color', 'ui55-color');
    this.root.classList.toggle(REDUCED_MOTION_CLASS55, currentReducedMotion55());
    const grid = el('div', 'grade-grid ui54-color-grid');
    this.root.append(grid);

    // Scopes column (always available, from preview pixels).
    grid.append(this.scopesColumn());

    if (!gradeable) {
      const col = el('div', 'grade-col ui54-section ui55-section');
      const empty = el('div', 'ui55-empty');
      empty.append(el('h3', undefined, this.t('color.emptyTitle')),
        el('p', 'hint', this.t('color.emptyBody')));
      col.append(empty);
      grid.append(col);
      this.refreshScopes(true);
      return;
    }
    const clip = found.clip;
    const apply = (label: string, mutate: (g: ColorGrade) => void, coalesce?: string) => {
      const current = this.host.getClip();
      if (!current || current.clip.id !== clip.id) return;
      const grade = cloneGrade(current.clip.grade);
      mutate(grade);
      this.host.applyGrade(label, grade, coalesce);
    };
    const fmt2 = (v: number) => v.toFixed(2);

    // Basic column.
    const basic = el('div', 'grade-col ui54-section');
    basic.append(this.sectionHead('color.basics', 'color.basicsHint'));
    basic.append(el('p', 'hint ui55-clip-name', clip.name));
    const actions = el('div', 'panel-actions');
    const bypassBtn = el('button', this.bypass ? 'active' : undefined, this.t('color.bypass'));
    bypassBtn.type = 'button';
    bypassBtn.title = this.t('color.bypassHint');
    bypassBtn.setAttribute('aria-pressed', String(this.bypass));
    bypassBtn.addEventListener('click', () => {
      this.bypass = !this.bypass;
      this.host.setBypass(this.bypass);
      this.render(true);
    });
    const compareBtn = el('button', undefined, this.t('color.compare'));
    compareBtn.type = 'button';
    compareBtn.title = this.t('color.compareHint');
    compareBtn.addEventListener('pointerdown', () => this.host.setBypass(true));
    compareBtn.addEventListener('pointerup', () => this.host.setBypass(this.bypass));
    compareBtn.addEventListener('pointerleave', () => this.host.setBypass(this.bypass));
    const copyBtn = el('button', undefined, this.t('color.copyGrade'));
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', () => {
      this.copied = cloneGrade(clip.grade);
      this.host.status('نُسخت درجة اللون');
    });
    const pasteBtn = el('button', undefined, this.t('color.pasteGrade'));
    pasteBtn.type = 'button';
    pasteBtn.disabled = !this.copied;
    pasteBtn.addEventListener('click', () => {
      if (this.copied) this.host.applyGrade('لصق درجة اللون', cloneGrade(this.copied));
      this.render(true);
    });
    const resetBtn = el('button', undefined, this.t('color.resetGrade'));
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', () => {
      this.host.applyGrade('إعادة ضبط درجة اللون', defaultColorGrade());
      this.render(true);
    });
    const enabledLabel = el('label', 'check-label');
    const enabledCheck = el('input');
    enabledCheck.type = 'checkbox';
    enabledCheck.checked = clip.grade.enabled;
    enabledCheck.addEventListener('change', () => {
      apply('تفعيل/تعطيل الدرجة', (g) => { g.enabled = enabledCheck.checked; });
      this.render(true);
    });
    enabledLabel.append(enabledCheck, document.createTextNode(this.t('color.gradeEnabled')));
    actions.append(bypassBtn, compareBtn, copyBtn, pasteBtn, resetBtn, enabledLabel);
    basic.append(actions);
    const g = clip.grade;
    basic.append(
      this.slider(this.t('color.exposure'), g.exposure, -4, 4, 0.01, fmt2,
        (v) => apply('التعريض', (x) => { x.exposure = v; }, `grade:${clip.id}:exposure`), { defaultValue: 0 }),
      this.slider(this.t('color.brightness'), g.brightness, -1, 1, 0.01, fmt2,
        (v) => apply('السطوع', (x) => { x.brightness = v; }, `grade:${clip.id}:brightness`), { defaultValue: 0 }),
      this.slider(this.t('color.contrast'), g.contrast, 0, 2, 0.01, fmt2,
        (v) => apply('التباين', (x) => { x.contrast = v; }, `grade:${clip.id}:contrast`), { defaultValue: 1 }),
      this.slider(this.t('color.saturation'), g.saturation, 0, 3, 0.01, fmt2,
        (v) => apply('التشبع', (x) => { x.saturation = v; }, `grade:${clip.id}:saturation`), { defaultValue: 1 }),
      this.slider(this.t('color.vibrance'), g.vibrance, -1, 1, 0.01, fmt2,
        (v) => apply('الحيوية', (x) => { x.vibrance = v; }, `grade:${clip.id}:vibrance`), { defaultValue: 0 }),
      this.slider(this.t('color.temperature'), g.temperature, -1, 1, 0.01, fmt2,
        (v) => apply('الحرارة', (x) => { x.temperature = v; }, `grade:${clip.id}:temperature`), { defaultValue: 0, hint: this.t('color.temperatureHint') }),
      this.slider(this.t('color.tint'), g.tint, -1, 1, 0.01, fmt2,
        (v) => apply('الصبغة', (x) => { x.tint = v; }, `grade:${clip.id}:tint`), { defaultValue: 0, hint: this.t('color.tintHint') }),
      this.slider(this.t('color.hue'), g.hue, -180, 180, 1, (v) => `${Math.round(v)}°`,
        (v) => apply('تدوير درجة اللون', (x) => { x.hue = v; }, `grade:${clip.id}:hue`), { defaultValue: 0 }),
      this.slider(this.t('color.vignette'), g.vignette.amount, -1, 1, 0.01, fmt2,
        (v) => apply('Vignette', (x) => { x.vignette.amount = v; }, `grade:${clip.id}:vignette`), { defaultValue: 0 }),
      this.slider(this.t('color.vignetteMidpoint'), g.vignette.midpoint, 0, 1, 0.01, fmt2,
        (v) => apply('نقطة Vignette', (x) => { x.vignette.midpoint = v; }, `grade:${clip.id}:vigmid`)),
      this.slider(this.t('color.vignetteFeather'), g.vignette.feather, 0.01, 1, 0.01, fmt2,
        (v) => apply('نعومة Vignette', (x) => { x.vignette.feather = v; }, `grade:${clip.id}:vigfeather`)),
    );
    grid.append(basic);

    grid.append(this.wheelsColumn(clip, apply));
    grid.append(this.hslColumn(clip, apply));
    grid.append(this.curvesColumn(clip, apply));
    grid.append(this.lutChromaColumn(clip, apply));
    this.refreshScopes(true);
  }

  private wheel(spec: {
    label: string; triplet: RgbTriplet; base: number; scale: number;
    min: number; max: number;
    get: () => RgbTriplet | undefined;
    onChange: (t: RgbTriplet) => void;
  }): HTMLElement {
    const { label, triplet, base, scale, onChange } = spec;
    const wrap = el('div', 'wheel-wrap ui55-wheel-wrap');
    const wheel = el('div', 'wheel ui55-wheel');
    wheel.style.width = '112px';
    wheel.style.height = '112px';
    wheel.tabIndex = 0;
    wheel.setAttribute('role', 'slider');
    wheel.setAttribute('aria-label', `${label} — ${this.t('color.wheelsHint')}`);
    wheel.title = `${label}: ${this.t('color.wheelsHint')}`;
    const dot = el('div', 'dot ui55-wheel-dot');
    const { x, y, common } = wheelOffset55(triplet, base, scale);
    dot.style.left = `${50 + x * 46}%`;
    dot.style.top = `${50 - y * 46}%`;
    wheel.append(dot);
    const readout = el('div', 'ui55-wheel-readout',
      `R ${triplet.r.toFixed(2)} · G ${triplet.g.toFixed(2)} · B ${triplet.b.toFixed(2)}`);
    readout.dir = 'ltr';
    const setFromUnit = (nx: number, ny: number) => {
      const len = Math.hypot(nx, ny);
      const cx = len > 1 ? nx / len : nx;
      const cy = len > 1 ? ny / len : ny;
      dot.style.left = `${50 + cx * 46}%`;
      dot.style.top = `${50 - cy * 46}%`;
      const t = wheelTriplet55(cx, cy, base, common, scale);
      readout.textContent =
        `R ${t.r.toFixed(2)} · G ${t.g.toFixed(2)} · B ${t.b.toFixed(2)}`;
      wheel.setAttribute('aria-valuetext', readout.textContent);
      onChange(t);
    };
    const setFromEvent = (e: PointerEvent) => {
      const rect = wheel.getBoundingClientRect();
      setFromUnit(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((e.clientY - rect.top) / rect.height) * 2,
      );
    };
    wheel.addEventListener('pointerdown', (e) => {
      wheel.focus();
      wheel.setPointerCapture(e.pointerId);
      setFromEvent(e);
      const move = (ev: PointerEvent) => setFromEvent(ev);
      const up = () => {
        wheel.removeEventListener('pointermove', move);
        wheel.removeEventListener('pointerup', up);
        this.render(true);
      };
      wheel.addEventListener('pointermove', move);
      wheel.addEventListener('pointerup', up);
    });
    const resetWheel = () => {
      onChange({ r: base + common, g: base + common, b: base + common });
      this.render(true);
    };
    wheel.addEventListener('dblclick', resetWheel);
    wheel.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.1 : 0.02;
      const cur = wheelOffset55(spec.get() ?? triplet, base, scale);
      let { x: nx, y: ny } = cur;
      if (e.key === 'ArrowLeft') nx -= step;
      else if (e.key === 'ArrowRight') nx += step;
      else if (e.key === 'ArrowUp') ny += step;
      else if (e.key === 'ArrowDown') ny -= step;
      else if (e.key === 'Home' || e.key === '0') { resetWheel(); return; }
      else return;
      e.preventDefault();
      setFromUnit(nx, ny);
    });
    const resetBtn = el('button', 'ui55-wheel-reset', this.t('color.wheelReset'));
    resetBtn.type = 'button';
    resetBtn.setAttribute('aria-label', `${this.t('color.wheelReset')} ${label}`);
    resetBtn.addEventListener('click', resetWheel);
    // 6.1 numeric Hue/Saturation/Luminance fields (full validate range;
    // the drag puck is the fine-control subset, see wheelsColumn scales).
    const hsl = wheelHsl61(triplet, base, scale);
    const numRow = el('div', 'ui61-wheel-nums');
    numRow.dir = 'ltr';
    const numField = (
      short: string, ariaKey: string, value: number, step: string,
      applyNum: (v: number) => void,
    ): HTMLElement => {
      const cell = el('label', 'ui61-wheel-num');
      const input = el('input');
      input.type = 'number';
      input.step = step;
      input.value = value.toFixed(2);
      input.setAttribute('aria-label', `${label} ${this.t(ariaKey)}`);
      input.title = `${label} ${this.t(ariaKey)}`;
      input.addEventListener('change', () => {
        const v = Number(input.value);
        if (!Number.isFinite(v)) { this.render(true); return; }
        applyNum(v);
        this.render(true);
      });
      cell.append(el('span', undefined, short), input);
      return cell;
    };
    const fromHsl = (h: number, sat: number, lum: number) => onChange(
      tripletFromWheelHsl61(h, sat, lum, base, scale, spec.min, spec.max));
    numRow.append(
      numField('H', 'color.wheelHue', hsl.hue, '1',
        (v) => fromHsl(v, hsl.saturation, hsl.luminance)),
      numField('S', 'color.wheelSaturation', hsl.saturation, '0.01',
        (v) => fromHsl(hsl.hue, Math.max(0, v), hsl.luminance)),
      numField('L', 'color.wheelLuminance', hsl.luminance, '0.01',
        (v) => fromHsl(hsl.hue, hsl.saturation, v)),
    );
    wrap.append(wheel, el('div', 'ui55-wheel-label', label), readout, numRow, resetBtn);
    return wrap;
  }

  private wheelsColumn(
    clip: Clip, apply: (label: string, mutate: (g: ColorGrade) => void, coalesce?: string) => void,
  ): HTMLElement {
    const col = el('div', 'grade-col ui54-section');
    col.append(this.sectionHead('color.wheels', 'color.wheelsHint'));
    const wheels = el('div', 'wheels');
    const g = clip.grade;
    // 6.1 drag scales widened toward the validate ranges (lift/global
    // ±0.5 full; gamma/gain 1.2 of the 0.2..3 / 0..3 span — the puck is
    // chroma-only, common+chroma combine, and the numeric H/S/L fields
    // plus master sliders reach the full validate range exactly).
    wheels.append(
      this.wheel({
        label: 'Lift', triplet: g.lift, base: 0, scale: 0.5, min: -0.5, max: 0.5,
        get: () => this.host.getClip()?.clip.grade.lift,
        onChange: (t) => apply('عجلة Lift', (x) => { x.lift = t; }, `grade:${clip.id}:lift`),
      }),
      this.wheel({
        label: 'Gamma', triplet: g.gamma, base: 1, scale: 1.2, min: 0.2, max: 3,
        get: () => this.host.getClip()?.clip.grade.gamma,
        onChange: (t) => apply('عجلة Gamma', (x) => { x.gamma = t; }, `grade:${clip.id}:gamma`),
      }),
      this.wheel({
        label: 'Gain', triplet: g.gain, base: 1, scale: 1.2, min: 0, max: 3,
        get: () => this.host.getClip()?.clip.grade.gain,
        onChange: (t) => apply('عجلة Gain', (x) => { x.gain = t; }, `grade:${clip.id}:gain`),
      }),
      this.wheel({
        label: this.t('color.wheelGlobal'),
        triplet: g.globalWheel ?? { r: 0, g: 0, b: 0 },
        base: 0, scale: 0.5, min: -0.5, max: 0.5,
        get: () => this.host.getClip()?.clip.grade.globalWheel,
        onChange: (t) => apply('عجلة Global', (x) => { x.globalWheel = t; },
          `grade:${clip.id}:globalwheel`),
      }),
    );
    col.append(wheels);
    const master = (label: string, t: RgbTriplet, min: number, max: number,
      set: (x: ColorGrade, v: number) => void, key: string) => this.slider(
      label, (t.r + t.g + t.b) / 3, min, max, 0.01, (v) => v.toFixed(2),
      (v) => apply(label, (x) => set(x, v), `grade:${clip.id}:${key}`));
    col.append(
      master(`Lift ${this.t('color.master')}`, g.lift, -0.5, 0.5, (x, v) => {
        const d = v - (x.lift.r + x.lift.g + x.lift.b) / 3;
        x.lift = { r: x.lift.r + d, g: x.lift.g + d, b: x.lift.b + d };
      }, 'liftm'),
      master(`Gamma ${this.t('color.master')}`, g.gamma, 0.2, 3, (x, v) => {
        const d = v - (x.gamma.r + x.gamma.g + x.gamma.b) / 3;
        x.gamma = { r: x.gamma.r + d, g: x.gamma.g + d, b: x.gamma.b + d };
      }, 'gammam'),
      master(`Gain ${this.t('color.master')}`, g.gain, 0, 3, (x, v) => {
        const d = v - (x.gain.r + x.gain.g + x.gain.b) / 3;
        x.gain = { r: x.gain.r + d, g: x.gain.g + d, b: x.gain.b + d };
      }, 'gainm'),
      master(`Global ${this.t('color.master')}`,
        g.globalWheel ?? { r: 0, g: 0, b: 0 }, -0.5, 0.5, (x, v) => {
          const cur = x.globalWheel ?? { r: 0, g: 0, b: 0 };
          const d = v - (cur.r + cur.g + cur.b) / 3;
          x.globalWheel = { r: cur.r + d, g: cur.g + d, b: cur.b + d };
        }, 'globalm'),
    );
    return col;
  }

  /** 6.1 HSL secondary: 8 hue ranges, H/S/L + feather sliders, live
   *  black/white mask of the selected range from preview pixels. */
  private hslColumn(
    clip: Clip, apply: (label: string, mutate: (g: ColorGrade) => void, coalesce?: string) => void,
  ): HTMLElement {
    const col = el('div', 'grade-col ui54-section');
    col.append(this.sectionHead('color.hsl', 'color.hslHint'));
    const rangeColors: Record<HslRangeId, string> = {
      red: '#ff3b30', orange: '#ff9500', yellow: '#ffcc00', green: '#34c759',
      cyan: '#32ade6', blue: '#0a84ff', purple: '#bf5af2', magenta: '#ff375f',
    };
    const rangeKey: Record<HslRangeId, string> = {
      red: 'color.hslRangeRed', orange: 'color.hslRangeOrange',
      yellow: 'color.hslRangeYellow', green: 'color.hslRangeGreen',
      cyan: 'color.hslRangeCyan', blue: 'color.hslRangeBlue',
      purple: 'color.hslRangePurple', magenta: 'color.hslRangeMagenta',
    };
    const row = el('div', 'scope-row ui61-hsl-ranges');
    for (const { id } of HSL_RANGES) {
      const active = this.hslRange === id;
      const adjusted = clip.grade.hsl?.[id];
      const isAdjusted = !!adjusted && (adjusted.hue !== 0
        || adjusted.saturation !== 0 || adjusted.luminance !== 0);
      const b = el('button', active ? 'active' : undefined);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(active));
      b.setAttribute('aria-label', this.t(rangeKey[id]));
      b.title = this.t(rangeKey[id]);
      const dotEl = el('span', 'ui55-channel-dot');
      dotEl.style.display = 'inline-block';
      dotEl.style.width = '12px'; dotEl.style.height = '12px';
      dotEl.style.borderRadius = '50%';
      dotEl.style.background = rangeColors[id];
      if (isAdjusted) dotEl.style.boxShadow = '0 0 0 2px var(--accent, #00c2a8)';
      b.append(dotEl);
      b.addEventListener('click', () => { this.hslRange = id; this.render(true); });
      row.append(b);
    }
    col.append(row);
    col.append(el('p', 'hint', this.t(rangeKey[this.hslRange])));
    const range = this.hslRange;
    const cur = clip.grade.hsl?.[range]
      ?? { hue: 0, saturation: 0, luminance: 0, feather: 0.5 };
    const setRange = (
      label: string,
      patch: Partial<{ hue: number; saturation: number; luminance: number; feather: number }>,
      key: string,
    ) => apply(label, (x) => {
      const prev = x.hsl?.[range] ?? { hue: 0, saturation: 0, luminance: 0, feather: 0.5 };
      x.hsl = { ...x.hsl, [range]: { ...prev, ...patch } };
    }, `grade:${clip.id}:hsl:${range}:${key}`);
    const fmt2 = (v: number) => v.toFixed(2);
    col.append(
      this.slider(this.t('color.hslHue'), cur.hue, -180, 180, 1,
        (v) => `${Math.round(v)}°`,
        (v) => setRange('HSL صبغة', { hue: v }, 'hue'), { defaultValue: 0 }),
      this.slider(this.t('color.hslSaturation'), cur.saturation, -1, 1, 0.01, fmt2,
        (v) => setRange('HSL تشبع', { saturation: v }, 'sat'), { defaultValue: 0 }),
      this.slider(this.t('color.hslLuminance'), cur.luminance, -1, 1, 0.01, fmt2,
        (v) => setRange('HSL إضاءة', { luminance: v }, 'lum'), { defaultValue: 0 }),
      this.slider(this.t('color.hslFeather'), cur.feather ?? 0.5, 0, 1, 0.01, fmt2,
        (v) => setRange('HSL نعومة', { feather: v }, 'feather'), { defaultValue: 0.5 }),
    );
    const actions = el('div', 'panel-actions');
    const resetRange = el('button', undefined, this.t('color.hslResetRange'));
    resetRange.type = 'button';
    resetRange.addEventListener('click', () => {
      apply('HSL تصفير نطاق', (x) => {
        if (x.hsl) { delete x.hsl[range]; }
      });
      this.render(true);
    });
    const resetAll = el('button', undefined, this.t('color.hslResetAll'));
    resetAll.type = 'button';
    resetAll.addEventListener('click', () => {
      apply('HSL تصفير الكل', (x) => { delete x.hsl; });
      this.render(true);
    });
    actions.append(resetRange, resetAll);
    col.append(actions);
    col.append(el('h4', undefined, this.t('color.hslMask')));
    this.hslMaskCanvas = el('canvas', 'scope-canvas ui61-hsl-mask');
    this.hslMaskCanvas.width = 320;
    this.hslMaskCanvas.height = 180;
    this.hslMaskCanvas.setAttribute('role', 'img');
    this.hslMaskCanvas.setAttribute('aria-label', this.t('color.hslMask'));
    this.hslMaskCanvas.title = this.t('color.hslMaskHint');
    col.append(this.hslMaskCanvas);
    col.append(el('p', 'hint', this.t('color.hslMaskHint')));
    this.drawHslMask();
    return col;
  }

  /** Draw the selected range's weight mask from real preview pixels. */
  private drawHslMask(): void {
    const canvas = this.hslMaskCanvas;
    if (!canvas || !canvas.isConnected) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { width: w, height: h } = canvas;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    const frame = this.host.getPreviewPixels();
    if (!frame || frame.width < 1 || frame.height < 1) return;
    const found = this.host.getClip();
    const feather = found?.clip.grade.hsl?.[this.hslRange]?.feather ?? 0.5;
    const img = ctx.createImageData(w, h);
    for (let y = 0; y < h; y++) {
      const sy = Math.min(frame.height - 1, Math.floor((y / h) * frame.height));
      for (let x = 0; x < w; x++) {
        const sx = Math.min(frame.width - 1, Math.floor((x / w) * frame.width));
        const si = (sy * frame.width + sx) * 4;
        const weight = hslMaskWeight(
          frame.data[si]! / 255, frame.data[si + 1]! / 255,
          frame.data[si + 2]! / 255, this.hslRange, feather);
        const v = Math.round(weight * 255);
        const di = (y * w + x) * 4;
        img.data[di] = v; img.data[di + 1] = v; img.data[di + 2] = v;
        img.data[di + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  private curvesColumn(
    clip: Clip, apply: (label: string, mutate: (g: ColorGrade) => void, coalesce?: string) => void,
  ): HTMLElement {
    const col = el('div', 'grade-col ui54-section');
    col.append(this.sectionHead('color.curves', 'color.curvesHint'));
    const row = el('div', 'scope-row');
    const channels: [CurveChannel, string, string][] = [
      ['master', this.t('color.channelMaster'), '#e8eaf2'],
      ['red', this.t('color.channelRed'), '#ff5a5a'],
      ['green', this.t('color.channelGreen'), '#3ecf8e'],
      ['blue', this.t('color.channelBlue'), '#5a8cff'],
    ];
    for (const [channel, label, color] of channels) {
      const b = el('button',
        this.curveChannel === channel ? 'active ui55-curve-channel' : 'ui55-curve-channel');
      b.type = 'button';
      b.setAttribute('aria-pressed', String(this.curveChannel === channel));
      const dotEl = el('span', 'ui55-channel-dot');
      dotEl.style.display = 'inline-block';
      dotEl.style.width = '8px'; dotEl.style.height = '8px';
      dotEl.style.borderRadius = '50%';
      dotEl.style.background = color;
      dotEl.style.marginInlineEnd = '5px';
      b.append(dotEl, document.createTextNode(label));
      b.addEventListener('click', () => {
        this.curveChannel = channel;
        this.curveSelectedPoint = -1;
        this.render(true);
      });
      row.append(b);
    }
    const reset = el('button', undefined, this.t('color.curveReset'));
    reset.type = 'button';
    reset.addEventListener('click', () => {
      apply('تصفير منحنى', (x) => {
        x.curves[this.curveChannel] = [{ x: 0, y: 0 }, { x: 1, y: 1 }];
      });
      this.render(true);
    });
    row.append(reset);
    col.append(row);
    const canvas = el('canvas', 'curve-canvas ui55-curve-canvas');
    canvas.width = 320; canvas.height = 220;
    canvas.tabIndex = 0;
    canvas.title = `${this.t('color.curvesHint')} ${this.t('color.curveDeleteHint')}`;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', this.t('color.curves'));
    col.append(canvas);
    const draw = () => {
      const ctx = canvas.getContext('2d')!;
      const { width: w, height: h } = canvas;
      ctx.fillStyle = '#101218'; ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#2a2f42';
      for (let i = 1; i < 4; i++) {
        ctx.beginPath(); ctx.moveTo((w / 4) * i, 0); ctx.lineTo((w / 4) * i, h); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, (h / 4) * i); ctx.lineTo(w, (h / 4) * i); ctx.stroke();
      }
      ctx.strokeStyle = '#3a405a';
      ctx.beginPath(); ctx.moveTo(0, h); ctx.lineTo(w, 0); ctx.stroke();
      // 5.5 graticule labels (input % bottom, output % side).
      ctx.fillStyle = '#8a90a6';
      ctx.font = '10px Consolas, monospace';
      ctx.textAlign = 'center';
      for (let i = 0; i <= 4; i++) {
        ctx.fillText(String(i * 25), Math.min(w - 12, Math.max(12, (w / 4) * i)), h - 4);
        ctx.fillText(String(i * 25), 12, Math.min(h - 4, Math.max(10, h - (h / 4) * i)));
      }
      const allCurves = this.host.getClip()?.clip.grade.curves ?? clip.grade.curves;
      const points = allCurves[this.curveChannel];
      const channelColors = { master: '#e8eaf2', red: '#ff5a5a', green: '#3ecf8e', blue: '#5a8cff' };
      // 6.1: other channels faint behind the active one.
      ctx.lineWidth = 1;
      for (const other of ['master', 'red', 'green', 'blue'] as const) {
        if (other === this.curveChannel) continue;
        ctx.strokeStyle = channelColors[other];
        ctx.globalAlpha = 0.25;
        ctx.beginPath();
        for (let px = 0; px <= w; px += 4) {
          const y = evaluateCurve(allCurves[other], px / w);
          if (px === 0) ctx.moveTo(px, h - y * h);
          else ctx.lineTo(px, h - y * h);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.strokeStyle = channelColors[this.curveChannel];
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let px = 0; px <= w; px += 2) {
        const y = evaluateCurve(points, px / w);
        if (px === 0) ctx.moveTo(px, h - y * h);
        else ctx.lineTo(px, h - y * h);
      }
      ctx.stroke();
      ctx.lineWidth = 1;
      points.forEach((p, i) => {
        ctx.fillStyle = i === this.curveSelectedPoint ? '#00c2a8' : '#ffd34d';
        ctx.beginPath();
        ctx.arc(p.x * w, h - p.y * h, i === this.curveSelectedPoint ? 6 : 4.5,
          0, Math.PI * 2);
        ctx.fill();
      });
    };
    draw();
    const toCurve = (e: PointerEvent): CurvePoint => {
      const rect = canvas.getBoundingClientRect();
      return {
        x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
        y: Math.min(1, Math.max(0, 1 - (e.clientY - rect.top) / rect.height)),
      };
    };
    const deletePointAt = (pos: CurvePoint): void => {
      let removed = false;
      apply('حذف نقطة منحنى', (x) => {
        const pts = x.curves[this.curveChannel];
        let nearest = -1; let best = 0.08;
        pts.forEach((p, i) => {
          const d = Math.hypot(p.x - pos.x, p.y - pos.y);
          if (d < best && i > 0 && i < pts.length - 1) { best = d; nearest = i; }
        });
        if (nearest >= 0) { pts.splice(nearest, 1); removed = true; }
      });
      if (removed) this.curveSelectedPoint = -1;
      this.render(true);
    };
    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      deletePointAt(toCurve(e as unknown as PointerEvent));
    });
    // 6.1: double-click deletes the nearest interior point too.
    canvas.addEventListener('dblclick', (e) => {
      deletePointAt(toCurve(e as unknown as PointerEvent));
    });
    // 6.1: Delete/Backspace removes the selected interior point.
    canvas.addEventListener('keydown', (e) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      const pts = this.host.getClip()?.clip.grade.curves[this.curveChannel] ?? [];
      const idx = this.curveSelectedPoint;
      if (idx <= 0 || idx >= pts.length - 1) return;
      e.preventDefault();
      apply('حذف نقطة منحنى', (x) => {
        x.curves[this.curveChannel].splice(idx, 1);
      });
      this.curveSelectedPoint = -1;
      this.render(true);
    });
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      const pos = toCurve(e);
      let dragIndex = -1;
      apply('منحنى اللون', (x) => {
        const pts = x.curves[this.curveChannel];
        let best = 0.07;
        pts.forEach((p, i) => {
          const d = Math.hypot(p.x - pos.x, p.y - pos.y);
          if (d < best) { best = d; dragIndex = i; }
        });
        if (dragIndex < 0 && pts.length < 32) {
          pts.push(pos);
          pts.sort((a, b) => a.x - b.x);
          dragIndex = pts.indexOf(pos);
        }
      }, `grade:${clip.id}:curve`);
      this.curveSelectedPoint = dragIndex;
      draw();
      const move = (ev: PointerEvent) => {
        if (dragIndex < 0) return;
        const p = toCurve(ev);
        apply('منحنى اللون', (x) => {
          const pts = x.curves[this.curveChannel];
          const point = pts[dragIndex];
          if (!point) return;
          const lo = dragIndex > 0 ? pts[dragIndex - 1]!.x + 0.001 : 0;
          const hi = dragIndex < pts.length - 1 ? pts[dragIndex + 1]!.x - 0.001 : 1;
          point.x = dragIndex === 0 ? 0 : dragIndex === pts.length - 1 ? 1
            : Math.min(hi, Math.max(lo, p.x));
          point.y = p.y;
        }, `grade:${clip.id}:curve`);
        draw();
      };
      const up = () => {
        canvas.removeEventListener('pointermove', move);
        canvas.removeEventListener('pointerup', up);
        this.render(true);
      };
      canvas.addEventListener('pointermove', move);
      canvas.addEventListener('pointerup', up);
    });
    col.append(el('p', 'hint', this.t('color.curveDeleteHint')));
    // 6.1 saved curve presets (Preferences via host; absent host = no UI,
    // never a fake control). Recall writes through applyGrade (undoable).
    if (this.host.curvePresets) {
      const presets = this.host.curvePresets;
      const saveRow = el('div', 'panel-actions ui61-curve-preset-save');
      const nameInput = el('input');
      nameInput.type = 'text';
      nameInput.maxLength = 40;
      nameInput.placeholder = this.t('color.curvePresetName');
      nameInput.setAttribute('aria-label', this.t('color.curvePresetName'));
      const saveBtn = el('button', undefined, this.t('color.curvePresetSave'));
      saveBtn.type = 'button';
      saveBtn.addEventListener('click', () => {
        const name = nameInput.value.trim();
        if (!name) {
          this.host.status(this.t('color.curvePresetNeedName'), true);
          return;
        }
        const current = this.host.getClip();
        if (!current) return;
        try {
          presets.save(name, JSON.parse(
            JSON.stringify(current.clip.grade.curves)) as GradeCurves);
          this.host.status(`${this.t('color.curvePresetSaved')}: ${name}`);
          this.render(true);
        } catch (e) {
          this.host.status(e instanceof Error ? e.message : String(e), true);
        }
      });
      saveRow.append(nameInput, saveBtn);
      col.append(saveRow);
      const list = presets.list();
      if (list.length === 0) {
        col.append(el('p', 'hint', this.t('color.curvePresetNone')));
      } else {
        const recallRow = el('div', 'panel-actions ui61-curve-preset-recall');
        const select = el('select');
        select.setAttribute('aria-label', this.t('color.curvePresetApply'));
        for (const preset of list) {
          const opt = el('option', undefined, preset.name);
          opt.value = preset.name;
          select.append(opt);
        }
        const recallBtn = el('button', undefined, this.t('color.curvePresetApply'));
        recallBtn.type = 'button';
        recallBtn.addEventListener('click', () => {
          const preset = presets.list().find((p) => p.name === select.value);
          if (!preset) return;
          apply('استدعاء إعداد منحنيات', (x) => {
            x.curves = JSON.parse(JSON.stringify(preset.curves)) as GradeCurves;
          });
          this.curveSelectedPoint = -1;
          this.render(true);
        });
        const deleteBtn = el('button', undefined, this.t('color.curvePresetDelete'));
        deleteBtn.type = 'button';
        deleteBtn.addEventListener('click', () => {
          presets.remove(select.value);
          this.host.status(`${this.t('color.curvePresetDeleted')}: ${select.value}`);
          this.render(true);
        });
        recallRow.append(select, recallBtn, deleteBtn);
        col.append(recallRow);
      }
    }
    return col;
  }

  /** 5.4 LUT Browser: real .cube files from the host, generated presets
   *  above, imported LUT on the clip. Files are listed — never invented. */
  private lutBrowserBlock(
    clip: Clip, apply: (label: string, mutate: (g: ColorGrade) => void, coalesce?: string) => void,
  ): HTMLElement {
    const block = el('div', 'ui54-lut-browser ui55-lut-browser');
    block.append(el('h4', undefined, this.t('color.lutBrowser')));
    const search = el('input', 'ui55-lut-search');
    search.type = 'search';
    search.placeholder = this.t('color.lutSearch');
    search.setAttribute('aria-label', this.t('color.lutSearch'));
    const list = el('div', 'ui54-lut-list ui55-lut-list');
    block.append(search, list);
    // 5.5: live filter over the real listed files (buttons carry names).
    search.addEventListener('input', () => {
      const q = search.value.trim().toLowerCase();
      let visible = 0;
      list.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
        const show = !q || (b.dataset.lutName ?? '').toLowerCase().includes(q);
        b.hidden = !show;
        if (show) visible++;
      });
      let emptyNote = list.querySelector<HTMLElement>('.ui55-lut-empty');
      if (visible === 0 && q) {
        if (!emptyNote) {
          emptyNote = el('p', 'hint ui55-lut-empty', this.t('color.lutEmpty'));
          list.append(emptyNote);
        }
        emptyNote.hidden = false;
      } else if (emptyNote) emptyNote.hidden = true;
    });
    const host = this.host;
    if (!host.listLutFiles) {
      list.append(el('p', 'hint',
        'مكتبة LUT تحتاج تطبيق Electron — في نسخة المتصفح استخدم الإعدادات الجاهزة أدناه.'));
      return block;
    }
    list.append(el('p', 'hint', 'جارٍ سرد ملفات .cube الحقيقية…'));
    const token = ++this.lutListToken;
    void host.listLutFiles().then((files) => {
      if (token !== this.lutListToken || !list.isConnected) return;
      list.replaceChildren();
      if (files.length === 0) {
        list.append(el('p', 'hint',
          'مكتبة LUT فارغة — استورد ملف .cube أدناه وسيُحفظ فيها تلقائياً.'));
        return;
      }
      for (const file of files) {
        const isActive = clip.grade.lut?.name === file.name;
        const b = el('button', isActive ? 'active ui55-lut-item' : 'ui55-lut-item', file.name);
        b.type = 'button';
        b.dataset.lutName = file.name;
        b.setAttribute('aria-pressed', String(isActive));
        b.title = file.sizeBytes ? `${file.name}.cube · ${Math.max(1, Math.round(file.sizeBytes / 1024))}KB` : file.name;
        b.addEventListener('click', () => {
          if (!host.loadLutFile) {
            host.status('تحميل LUT من المكتبة يحتاج تطبيق Electron', true);
            return;
          }
          void host.loadLutFile(file.id).then((lut) => {
            if (!lut) return;
            apply('تطبيق LUT من المتصفح', (x) => { x.lut = lut; delete x.lutPreset; });
            host.status(`طُبّق LUT «${lut.name}» من المكتبة ويُحفظ داخل المشروع`);
            this.render(true);
          }).catch((e: unknown) => {
            host.status(e instanceof Error ? e.message : String(e), true);
          });
        });
        list.append(b);
      }
    }).catch((e: unknown) => {
      if (token !== this.lutListToken || !list.isConnected) return;
      list.replaceChildren(el('p', 'hint', `تعذّر سرد ملفات LUT: ${e instanceof Error ? e.message : String(e)}`));
    });
    return block;
  }

  private lutChromaColumn(
    clip: Clip, apply: (label: string, mutate: (g: ColorGrade) => void, coalesce?: string) => void,
  ): HTMLElement {
    const col = el('div', 'grade-col ui54-section');
    const g = clip.grade;
    col.append(this.sectionHead('color.lut'));
    col.append(this.lutBrowserBlock(clip, apply));
    // 6.1: unknown preset id is warned about, never silently ignored.
    const warning = lutPresetWarning(g);
    if (warning) {
      const warn = el('p', 'hint ui61-lut-warning', warning);
      warn.setAttribute('role', 'alert');
      col.append(warn);
    }
    // 6.1: independent LUT on/off (lut.enabled / lutEnabled, absent = on).
    const lutEnabled = g.lut ? g.lut.enabled !== false : g.lutEnabled !== false;
    const lutEnabledLabel = el('label', 'check-label');
    const lutEnabledCheck = el('input');
    lutEnabledCheck.type = 'checkbox';
    lutEnabledCheck.checked = lutEnabled;
    lutEnabledCheck.disabled = !g.lut && !g.lutPreset;
    lutEnabledCheck.addEventListener('change', () => {
      apply('تفعيل LUT', (x) => {
        if (x.lut) x.lut.enabled = lutEnabledCheck.checked;
        else x.lutEnabled = lutEnabledCheck.checked;
      });
      this.render(true);
    });
    lutEnabledLabel.append(lutEnabledCheck,
      document.createTextNode(this.t('color.lutEnabled')));
    col.append(lutEnabledLabel);
    // 6.1 preset buttons with hover preview on the real frame (host
    // previewGrade: no document change / no undo entry until click).
    col.append(el('p', 'hint', this.t('color.lutHoverHint')));
    const presetRow = el('div', 'panel-actions ui61-lut-presets');
    const noneBtn = el('button', !g.lut && !g.lutPreset ? 'active' : undefined,
      this.t('color.lutNone'));
    noneBtn.type = 'button';
    noneBtn.setAttribute('aria-pressed', String(!g.lut && !g.lutPreset));
    noneBtn.addEventListener('click', () => {
      this.host.previewGrade?.(null);
      apply('اختيار LUT', (x) => { delete x.lutPreset; delete x.lut; });
      this.render(true);
    });
    presetRow.append(noneBtn);
    for (const preset of generatedLutPresets()) {
      const isActive = !g.lut && g.lutPreset === preset.id;
      const b = el('button', isActive ? 'active' : undefined, preset.name);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(isActive));
      const preview = () => {
        const current = this.host.getClip();
        if (!current || !this.host.previewGrade) return;
        const grade = cloneGrade(current.clip.grade);
        grade.lutPreset = preset.id;
        delete grade.lut;
        grade.lutEnabled = true;
        this.host.previewGrade(grade);
      };
      const clearPreview = () => this.host.previewGrade?.(null);
      b.addEventListener('mouseenter', preview);
      b.addEventListener('focus', preview);
      b.addEventListener('mouseleave', clearPreview);
      b.addEventListener('blur', clearPreview);
      b.addEventListener('click', () => {
        clearPreview();
        apply('اختيار LUT', (x) => {
          x.lutPreset = preset.id;
          delete x.lut;
          x.lutEnabled = true;
        });
        this.render(true);
      });
      presetRow.append(b);
    }
    if (g.lut) {
      presetRow.append(el('span', 'hint',
        `${this.t('color.lut')}: ${g.lut.name} (${g.lut.dimension}D ${g.lut.size})`));
    }
    col.append(presetRow);
    const lutActions = el('div', 'panel-actions');
    const importBtn = el('button', undefined, this.t('color.lutImport'));
    importBtn.type = 'button';
    importBtn.title = 'يفتح حوار ملف في العملية الرئيسية ويتحقق من الملف بصرامة';
    importBtn.addEventListener('click', () => {
      void this.host.importLut().then((lut) => {
        if (!lut) return;
        apply('استيراد LUT', (x) => { x.lut = lut; delete x.lutPreset; });
        this.host.status(`استُورد LUT «${lut.name}» (${lut.dimension}D، حجم ${lut.size}) ويُحفظ داخل المشروع`
          + (lut.sourceSize && lut.sourceSize !== lut.size
            ? ` — ${this.t('color.lutDownsampled')}` : ''));
        this.render(true);
      }).catch((e: unknown) => {
        this.host.status(e instanceof Error ? e.message : String(e), true);
      });
    });
    const clearBtn = el('button', undefined, this.t('color.lutRemove'));
    clearBtn.type = 'button';
    clearBtn.disabled = !g.lut && !g.lutPreset;
    clearBtn.addEventListener('click', () => {
      apply('إزالة LUT', (x) => { delete x.lut; delete x.lutPreset; delete x.lutEnabled; });
      this.render(true);
    });
    lutActions.append(importBtn, clearBtn);
    col.append(lutActions);
    const intensity = g.lut ? g.lut.intensity : (g.lutIntensity ?? 1);
    col.append(this.slider(this.t('color.lutIntensity'), intensity, 0, 1, 0.01, (v) => v.toFixed(2),
      (v) => apply('شدة LUT', (x) => {
        if (x.lut) x.lut.intensity = v;
        else x.lutIntensity = v;
      }, `grade:${clip.id}:lutint`), { defaultValue: 1 }));

    col.append(this.sectionHead('color.chroma', 'color.chromaHint'));
    const chromaLabel = el('label', 'check-label');
    const chromaCheck = el('input');
    chromaCheck.type = 'checkbox';
    chromaCheck.checked = g.chroma.enabled;
    chromaCheck.addEventListener('change', () => {
      apply('تفعيل الكروما', (x) => { x.chroma.enabled = chromaCheck.checked; });
      this.render(true);
    });
    chromaLabel.append(chromaCheck, document.createTextNode(this.t('color.chromaEnable')));
    col.append(chromaLabel);
    const colorRow = el('div', 'slider-row');
    const colorInput = el('input');
    colorInput.type = 'color';
    colorInput.value = /^#[0-9a-f]{6}$/i.test(g.chroma.keyColor) ? g.chroma.keyColor : '#00ff00';
    colorInput.setAttribute('aria-label', this.t('color.keyColor'));
    colorInput.addEventListener('input', () => {
      apply('لون مفتاح الكروما', (x) => {
        x.chroma.keyColor = colorInput.value;
        x.chroma.enabled = true;
      }, `grade:${clip.id}:keycolor`);
    });
    colorInput.addEventListener('change', () => this.render(true));
    const pickBtn = el('button', this.picking ? 'active' : undefined,
      this.picking ? this.t('color.pickActive') : this.t('color.pickFromPreview'));
    pickBtn.setAttribute('aria-pressed', String(this.picking));
    pickBtn.type = 'button';
    pickBtn.addEventListener('click', () => {
      this.picking = !this.picking;
      this.host.setPickMode(this.picking);
      this.host.status(this.picking ? 'انقر بكسلاً في المعاينة لالتقاط لون المفتاح' : 'أُلغي الالتقاط');
      this.render(true);
    });
    colorRow.append(el('span', undefined, this.t('color.keyColor')), colorInput, pickBtn);
    col.append(colorRow);
    col.append(
      this.slider(this.t('color.similarity'), g.chroma.similarity, 0, 0.8, 0.01, (v) => v.toFixed(2),
        (v) => apply('تشابه الكروما', (x) => { x.chroma.similarity = v; }, `grade:${clip.id}:sim`)),
      this.slider(this.t('color.edgeSmoothness'), g.chroma.smoothness, 0, 0.5, 0.01, (v) => v.toFixed(2),
        (v) => apply('نعومة الكروما', (x) => { x.chroma.smoothness = v; }, `grade:${clip.id}:smooth`)),
      this.slider(this.t('color.spill'), g.chroma.spill, 0, 1, 0.01, (v) => v.toFixed(2),
        (v) => apply('كبح تسرب الكروما', (x) => { x.chroma.spill = v; }, `grade:${clip.id}:spill`)),
    );
    const alphaBtn = el('button', this.alphaPreview ? 'active' : undefined,
      this.t('color.alphaPreview'));
    alphaBtn.setAttribute('aria-pressed', String(this.alphaPreview));
    alphaBtn.type = 'button';
    alphaBtn.addEventListener('click', () => {
      this.alphaPreview = !this.alphaPreview;
      this.host.setAlphaPreview(this.alphaPreview);
      this.render(true);
    });
    const alphaRow = el('div', 'panel-actions');
    alphaRow.append(alphaBtn);
    col.append(alphaRow);
    return col;
  }

  private scopesColumn(): HTMLElement {
    const col = el('div', 'grade-col ui54-section ui55-section');
    col.append(this.sectionHead('color.scopes', 'color.scopesHint'));
    const row = el('div', 'scope-row');
    const kinds: [ScopeKind, string][] = [
      ['histogram', 'Histogram'], ['waveform', 'Waveform'],
      ['parade', 'Parade'], ['vectorscope', 'Vectorscope'],
    ];
    for (const [kind, label] of kinds) {
      const b = el('button', this.scopeKind === kind && this.scopesOn ? 'active' : undefined, label);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(this.scopeKind === kind && this.scopesOn));
      b.addEventListener('click', () => {
        this.scopeKind = kind;
        this.scopesOn = true;
        this.render(true);
      });
      row.append(b);
    }
    const toggle = el('button', this.scopesOn ? 'active' : undefined,
      this.scopesOn ? this.t('color.scopeHide') : this.t('color.scopeShow'));
    toggle.setAttribute('aria-pressed', String(this.scopesOn));
    toggle.type = 'button';
    toggle.addEventListener('click', () => {
      this.scopesOn = !this.scopesOn;
      this.render(true);
    });
    row.append(toggle);
    col.append(row);
    this.scopeCanvas = el('canvas', 'scope-canvas ui55-scope-canvas');
    this.scopeCanvas.width = 360;
    this.scopeCanvas.height = 210;
    this.scopeCanvas.setAttribute('role', 'img');
    this.scopeCanvas.setAttribute('aria-label', this.t('color.scopes'));
    this.scopeCanvas.hidden = !this.scopesOn;
    col.append(this.scopeCanvas);
    return col;
  }

  /** Redraw scopes from preview pixels (throttled; called on preview render). */
  refreshScopes(force = false): void {
    const now = performance.now();
    if (!force && now - this.lastScopeDraw < 120) return;
    this.lastScopeDraw = now;
    this.drawHslMask();
    if (!this.scopesOn || !this.scopeCanvas || !this.scopeCanvas.isConnected) return;
    const frame = this.host.getPreviewPixels();
    const canvas = this.scopeCanvas;
    const ctx = canvas.getContext('2d')!;
    const { width: w, height: h } = canvas;
    ctx.fillStyle = '#101218';
    ctx.fillRect(0, 0, w, h);
    if (!frame || frame.width < 1) return;
    // Downsample to at most 320x180 for scope computation.
    const stepX = Math.max(1, Math.floor(frame.width / 320));
    const stepY = Math.max(1, Math.floor(frame.height / 180));
    const sw = Math.floor(frame.width / stepX);
    const sh = Math.floor(frame.height / stepY);
    const small = new Uint8ClampedArray(sw * sh * 4);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const si = ((y * stepY) * frame.width + x * stepX) * 4;
        const di = (y * sw + x) * 4;
        small[di] = frame.data[si]!; small[di + 1] = frame.data[si + 1]!;
        small[di + 2] = frame.data[si + 2]!; small[di + 3] = 255;
      }
    }
    const scopes = computeScopes(small, sw, sh);
    ctx.strokeStyle = '#2a2f42';
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
    // 5.5 % graticule (0/25/50/75/100) behind every scope kind.
    ctx.strokeStyle = 'rgba(138,144,166,0.18)';
    ctx.fillStyle = '#8a90a6';
    ctx.font = '10px Consolas, monospace';
    ctx.textAlign = 'left';
    for (let i = 0; i <= 4; i++) {
      const y = h - (h / 4) * i;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
      if (i > 0 && i < 4) ctx.fillText(String(i * 25), 4, y - 3);
    }
    if (this.scopeKind === 'histogram') {
      const series: [number[], string][] = [
        [scopes.histogram.luma, 'rgba(232,234,242,0.85)'],
        [scopes.histogram.r, 'rgba(255,90,90,0.75)'],
        [scopes.histogram.g, 'rgba(62,207,142,0.75)'],
        [scopes.histogram.b, 'rgba(90,140,255,0.75)'],
      ];
      for (const [bins, color] of series) {
        ctx.strokeStyle = color;
        ctx.beginPath();
        bins.forEach((v, i) => {
          const x = (i / (bins.length - 1)) * w;
          const y = h - v * (h - 6) - 2;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.stroke();
      }
    } else if (this.scopeKind === 'waveform' || this.scopeKind === 'parade') {
      const grids: [number[][], string][] = this.scopeKind === 'waveform'
        ? [[scopes.waveform, '62,207,142']]
        : [[scopes.parade.r, '255,90,90'], [scopes.parade.g, '62,207,142'], [scopes.parade.b, '90,140,255']];
      grids.forEach(([grid, rgb], gi) => {
        const cols = grid.length;
        const rows = grid[0]?.length ?? 0;
        const xOff = this.scopeKind === 'parade' ? (gi * w) / 3 : 0;
        const gw = this.scopeKind === 'parade' ? w / 3 : w;
        for (let cx = 0; cx < cols; cx++) {
          for (let ry = 0; ry < rows; ry++) {
            const v = grid[cx]![ry]!;
            if (v <= 0.01) continue;
            ctx.fillStyle = `rgba(${rgb},${Math.min(1, 0.15 + v)})`;
            ctx.fillRect(xOff + (cx / cols) * gw, (ry / rows) * h,
              Math.max(1, gw / cols), Math.max(1, h / rows));
          }
        }
      });
    } else {
      const grid = scopes.vectorscope;
      const size = Math.min(w, h);
      const xOff = (w - size) / 2;
      ctx.strokeStyle = '#3a405a';
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, size / 2 - 2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(w / 2, 2); ctx.lineTo(w / 2, h - 2);
      ctx.moveTo(xOff + 2, h / 2); ctx.lineTo(xOff + size - 2, h / 2);
      ctx.stroke();
      const cols = grid.length;
      const rows = grid[0]?.length ?? 0;
      for (let cx = 0; cx < cols; cx++) {
        for (let ry = 0; ry < rows; ry++) {
          const v = grid[cx]![ry]!;
          if (v <= 0.01) continue;
          ctx.fillStyle = `rgba(255,211,77,${Math.min(1, 0.2 + v)})`;
          ctx.fillRect(xOff + (cx / cols) * size, (ry / rows) * size,
            Math.max(1.5, size / cols), Math.max(1.5, size / rows));
        }
      }
    }
  }
}
