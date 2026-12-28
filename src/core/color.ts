/**
 * Pure color-grading math for YOUS-PRO Studio 5.0 (phase 4).
 *
 * This module is the CPU reference implementation for the compositor
 * (WebGL2 shader + Canvas2D fallback must match these formulas exactly).
 * It performs no I/O and never mutates its inputs.
 *
 * Pipeline order in `applyGradePixel` (all math on normalized 0..1 RGB,
 * input/output are 0..255 unrounded; intermediate values are NOT clamped
 * between stages except where noted):
 *   1. exposure:    c *= 2^exposure                       (exposure in EV)
 *   2. brightness:  c += brightness                       (-1..1)
 *   3. contrast:    c = (c - 0.5) * contrast + 0.5        (1 = neutral)
 *   4. temperature: r *= 1 + 0.30*t, g *= 1 + 0.05*t, b *= 1 - 0.30*t
 *                   (t = temperature clamped to -1..1; positive = warmer)
 *      tint:        r *= 1 + 0.10*t, g *= 1 - 0.25*t, b *= 1 + 0.10*t
 *                   (t = tint clamped to -1..1; positive = magenta)
 *  4b. tonal ranges: highlights/shadows/whites/blacks (-1..1, absent=0)
 *      as luma-weighted additive offsets (see applyGradePixel).
 *   5. lift/gamma/gain per channel (ASC-CDL style):
 *                   c = pow(max(c * gain + lift, 0), 1 / gamma)
 *                   (lift 0, gamma 1, gain 1 = neutral; gamma > 1 brightens
 *                   midtones; gamma is clamped to >= 0.01)
 *  5b. global wheel (6.1, optional `globalWheel`, absent = {0,0,0}):
 *                   c += globalWheel per channel (additive colour offset,
 *                   each channel -0.5..0.5).
 *   6. hue rotation (degrees, SVG feColorMatrix hueRotate matrix with
 *      luminance weights 0.213/0.715/0.072), then saturation
 *      c = luma + (c - luma) * saturation (Rec.709 luma, 1 = neutral),
 *      then vibrance c = luma + (c - luma) * (1 + vibrance * (1 - s))
 *      where s = max(c) - min(c) clamped to 0..1 measured after saturation
 *      (vibrance -1..1; already-saturated colors are affected least).
 *  6b. HSL secondary (6.1, optional `hsl`, absent = neutral): per-hue-range
 *      hue/saturation/luminance shifts over 8 ranges (red 0°, orange 30°,
 *      yellow 60°, green 120°, cyan 180°, blue 240°, purple 270°,
 *      magenta 300°). Input clamps to 0..1 for the HSL conversion only when
 *      a range is non-neutral. A range's weight is a smoothstep falloff of
 *      hue distance: support radius = 22.5 + feather*45 degrees (feather
 *      0..1, absent = 0.5, so 45° by default), scaled by clamp01(s*2) so
 *      neutrals are untouched. Shifts accumulate weighted across ranges;
 *      saturation/luminance move proportionally toward the bound
 *      (s += d*(d>0 ? 1-s : s)), hue adds in degrees. See
 *      `applyHslSecondary` / `hslRangeWeight`.
 *   7. curves: per-channel curves first (red/green/blue), then the master
 *      curve on all three channels. Curve input/output clamp to 0..1.
 *   8. LUT: `lut` if present, else `lutPreset` resolved from
 *      `generatedLutPresets()` (unknown preset ids are ignored here and
 *      surfaced by `lutPresetWarning` for the UI), sampled and mixed by
 *      `lut.intensity` clamped to 0..1. `lut.enabled === false` (or
 *      `lutEnabled === false` for a preset) skips the stage; absent =
 *      enabled, so older projects are unchanged.
 *   9. vignette (only when `uv` is supplied): dist = length(uv - 0.5) /
 *      sqrt(0.5) (0 at center, 1 at corners);
 *      t = smoothstep(midpoint, midpoint + max(feather, 1e-4), dist);
 *      c *= 1 - clamp(amount, -1, 1) * t
 *      (positive amount darkens edges, negative brightens them).
 *  10. clamp to 0..1, scale to 0..255, mix with the original pixel by
 *      `opacity` clamped to 0..1.
 *
 * Chroma keying is NOT part of `applyGradePixel`; see `applyChromaPixel`.
 *
 * Recommended schema ranges (validation lives in the coordinator's schema;
 * this module only clamps defensively where noted above):
 * exposure -5..5, brightness -1..1, contrast 0..3, saturation 0..3,
 * vibrance -1..1, temperature/tint -1..1, hue -180..180,
 * lift -0.5..0.5, gamma 0.2..3, gain 0..3,
 * vignette amount -1..1 / midpoint 0..1 / feather 0..1,
 * chroma similarity/smoothness/spill 0..1, lut intensity 0..1.
 */

export interface RgbTriplet { r: number; g: number; b: number }
export interface CurvePoint { x: number; y: number }
export interface GradeCurves {
  master: CurvePoint[]; red: CurvePoint[]; green: CurvePoint[]; blue: CurvePoint[];
}
export interface LutData {
  name: string; dimension: 1 | 3; size: number; data: number[]; intensity: number;
  /** 6.1: independent on/off; absent = enabled (older projects). */
  enabled?: boolean;
  /** 6.1: original .cube size when import downsampled storage (65 -> 33),
   *  so the UI can announce it; absent = stored at source size. */
  sourceSize?: number;
}

/** 6.1 HSL secondary hue ranges (centres in degrees, see module header). */
export type HslRangeId =
  | 'red' | 'orange' | 'yellow' | 'green' | 'cyan' | 'blue' | 'purple' | 'magenta';
export interface HslRangeAdjust {
  /** Hue shift in degrees, -180..180. */
  hue: number;
  /** Saturation shift, -1..1 (proportional toward the bound). */
  saturation: number;
  /** Luminance shift, -1..1 (proportional toward the bound). */
  luminance: number;
  /** Falloff width 0..1 (support radius 22.5..67.5°); absent = 0.5. */
  feather?: number;
}
/** Per-range adjustments; absent range / absent field = neutral. */
export type HslSecondary = Partial<Record<HslRangeId, HslRangeAdjust>>;

export const HSL_RANGES: readonly { id: HslRangeId; centerDeg: number }[] = [
  { id: 'red', centerDeg: 0 },
  { id: 'orange', centerDeg: 30 },
  { id: 'yellow', centerDeg: 60 },
  { id: 'green', centerDeg: 120 },
  { id: 'cyan', centerDeg: 180 },
  { id: 'blue', centerDeg: 240 },
  { id: 'purple', centerDeg: 270 },
  { id: 'magenta', centerDeg: 300 },
];
export const HSL_RANGE_IDS: readonly HslRangeId[] = HSL_RANGES.map((r) => r.id);
export interface ChromaKey {
  enabled: boolean; keyColor: string; similarity: number; smoothness: number; spill: number;
}
export interface ColorGrade {
  enabled: boolean;
  exposure: number; brightness: number; contrast: number; saturation: number; vibrance: number;
  temperature: number; tint: number; hue: number;
  /** 6.0.1 inspector tonal ranges, each -1..1, absent/0 = neutral.
   *  Optional so projects saved before them load unchanged. */
  highlights?: number; shadows?: number; whites?: number; blacks?: number;
  lift: RgbTriplet; gamma: RgbTriplet; gain: RgbTriplet;
  /** 6.1 global wheel: additive per-channel offset -0.5..0.5;
   *  absent/{0,0,0} = neutral (older projects load unchanged). */
  globalWheel?: RgbTriplet;
  /** 6.1 HSL secondary per hue range; absent = neutral. */
  hsl?: HslSecondary;
  curves: GradeCurves;
  vignette: { amount: number; midpoint: number; feather: number };
  lut?: LutData;
  lutPreset?: string;
  /** Intensity override for lutPreset (explicit lut carries its own). */
  lutIntensity?: number;
  /** 6.1 on/off for a preset LUT (explicit lut uses lut.enabled);
   *  absent = enabled. */
  lutEnabled?: boolean;
  chroma: ChromaKey;
}

export interface ScopeData {
  histogram: { r: number[]; g: number[]; b: number[]; luma: number[] };
  waveform: number[][];
  parade: { r: number[][]; g: number[][]; b: number[][] };
  vectorscope: number[][];
  width: number; height: number; sampleCount: number;
}

/** .cube parser limits (also useful for schema validation). */
export const LUT_1D_MAX_SIZE = 256;
/** Largest 3D size stored in a project (validate.ts mirrors this). */
export const LUT_3D_MAX_SIZE = 64;
/**
 * 6.1 decision: import accepts up to 65³ (a common export size that the
 * old 64 cap rejected), but storage is downsampled to 33³ at import —
 * a stored 65³ would add ~274k triplets to the project file and to every
 * undo snapshot. Sizes <= 64 keep their previous stored size. The
 * downsample is recorded in `LutData.sourceSize` and announced in the UI.
 */
export const LUT_3D_IMPORT_MAX_SIZE = 65;
export const LUT_3D_DOWNSAMPLE_SIZE = 33;
const CUBE_MAX_LINES = 400_000;
const CUBE_MAX_CHARS = 64 * 1024 * 1024;
const CUBE_MAX_DATA = LUT_3D_IMPORT_MAX_SIZE ** 3 * 3;

const EPS = 1e-9;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
function clamp01(v: number): number {
  return clamp(v, 0, 1);
}
/** Non-finite grade values fall back to the neutral default for that field. */
function finite(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}
function luma709(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/* ------------------------------------------------------- HSL secondary */

/** True when no range shifts anything (feather alone is neutral). */
export function hslSecondaryIsNeutral(hsl: HslSecondary | undefined): boolean {
  if (!hsl) return true;
  for (const id of HSL_RANGE_IDS) {
    const a = hsl[id];
    if (!a) continue;
    if (Math.abs(finite(a.hue, 0)) > EPS
      || Math.abs(finite(a.saturation, 0)) > EPS
      || Math.abs(finite(a.luminance, 0)) > EPS) return false;
  }
  return true;
}

/** Standard HSL: hue degrees 0..360, saturation/lightness 0..1.
 *  Input channels clamp to 0..1. Gray returns hue 0, saturation 0. */
export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const cr = clamp01(finite(r, 0));
  const cg = clamp01(finite(g, 0));
  const cb = clamp01(finite(b, 0));
  const max = Math.max(cr, cg, cb);
  const min = Math.min(cr, cg, cb);
  const l = (max + min) / 2;
  const d = max - min;
  if (d <= EPS) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === cr) h = ((cg - cb) / d) % 6;
  else if (max === cg) h = (cb - cr) / d + 2;
  else h = (cr - cg) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return [h, clamp01(s), l];
}

/** Inverse of rgbToHsl; hue wraps, s/l clamp to 0..1. */
export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((finite(h, 0) % 360) + 360) % 360;
  const sat = clamp01(finite(s, 0));
  const lig = clamp01(finite(l, 0));
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let rgb: [number, number, number];
  if (hue < 60) rgb = [c, x, 0];
  else if (hue < 120) rgb = [x, c, 0];
  else if (hue < 180) rgb = [0, c, x];
  else if (hue < 240) rgb = [0, x, c];
  else if (hue < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return [rgb[0] + m, rgb[1] + m, rgb[2] + m];
}

/**
 * Weight (0..1) of one hue range for a pixel hue/saturation: smoothstep
 * falloff over the support radius 22.5 + feather*45 degrees (feather
 * absent = 0.5), scaled by clamp01(saturation*2) so neutrals and near-
 * neutrals are (almost) untouched. Mirrored in the WebGL2 shader.
 */
export function hslRangeWeight(
  rangeId: HslRangeId, hueDeg: number, saturation: number, feather?: number,
): number {
  const center = HSL_RANGES.find((r) => r.id === rangeId)?.centerDeg ?? 0;
  const rawDist = Math.abs((((finite(hueDeg, 0) - center) % 360) + 540) % 360 - 180);
  const radius = 22.5 + clamp01(finite(feather ?? 0.5, 0.5)) * 45;
  const t = clamp01(1 - rawDist / radius);
  const falloff = t * t * (3 - 2 * t);
  return falloff * clamp01(finite(saturation, 0) * 2);
}

/** Mask weight of a normalized RGB pixel for one range (UI mask preview). */
export function hslMaskWeight(
  r: number, g: number, b: number, rangeId: HslRangeId, feather?: number,
): number {
  const [h, s] = rgbToHsl(r, g, b);
  return hslRangeWeight(rangeId, h, s, feather);
}

/**
 * Apply HSL secondary shifts to normalized RGB. Neutral/absent input
 * returns the channels unchanged (no clamping); otherwise the pixel
 * clamps to 0..1 for the HSL round-trip. Weighted shifts accumulate
 * across overlapping ranges; saturation/luminance move proportionally
 * toward their bound so they never overshoot 0..1.
 */
export function applyHslSecondary(
  r: number, g: number, b: number, hsl: HslSecondary | undefined,
): [number, number, number] {
  if (hslSecondaryIsNeutral(hsl)) return [r, g, b];
  const [h, s, l] = rgbToHsl(r, g, b);
  let dHue = 0;
  let dSat = 0;
  let dLum = 0;
  for (const { id } of HSL_RANGES) {
    const a = hsl![id];
    if (!a) continue;
    const w = hslRangeWeight(id, h, s, a.feather);
    if (w <= 0) continue;
    dHue += w * clamp(finite(a.hue, 0), -180, 180);
    dSat += w * clamp(finite(a.saturation, 0), -1, 1);
    dLum += w * clamp(finite(a.luminance, 0), -1, 1);
  }
  if (dHue === 0 && dSat === 0 && dLum === 0) {
    return [clamp01(r), clamp01(g), clamp01(b)];
  }
  const nextS = clamp01(s + dSat * (dSat > 0 ? 1 - s : s));
  const nextL = clamp01(l + dLum * (dLum > 0 ? 1 - l : l));
  return hslToRgb(h + dHue, nextS, nextL);
}

function identityCurve(): CurvePoint[] {
  return [{ x: 0, y: 0 }, { x: 1, y: 1 }];
}

/** Neutral grade: applying it returns the original pixel unchanged. */
export function defaultColorGrade(): ColorGrade {
  return {
    enabled: true,
    exposure: 0, brightness: 0, contrast: 1, saturation: 1, vibrance: 0,
    temperature: 0, tint: 0, hue: 0,
    lift: { r: 0, g: 0, b: 0 },
    gamma: { r: 1, g: 1, b: 1 },
    gain: { r: 1, g: 1, b: 1 },
    curves: {
      master: identityCurve(), red: identityCurve(),
      green: identityCurve(), blue: identityCurve(),
    },
    vignette: { amount: 0, midpoint: 0.5, feather: 0.5 },
    chroma: {
      enabled: false, keyColor: '#00ff00', similarity: 0.25, smoothness: 0.1, spill: 0.5,
    },
  };
}

function curveIsIdentity(points: CurvePoint[]): boolean {
  if (!Array.isArray(points) || points.length < 2) return false;
  const sorted = [...points].sort((a, b) => a.x - b.x);
  if (Math.abs(sorted[0]!.x) > EPS || Math.abs(sorted[sorted.length - 1]!.x - 1) > EPS) {
    return false;
  }
  // Points on the diagonal interpolate to the identity under monotone cubic.
  return sorted.every((p) => Math.abs(p.x - p.y) <= EPS);
}

function tripletIs(t: RgbTriplet, v: number): boolean {
  return Math.abs(t.r - v) <= EPS && Math.abs(t.g - v) <= EPS && Math.abs(t.b - v) <= EPS;
}

/**
 * True when the grade is a no-op: either disabled, or every stage neutral
 * (including chroma keying disabled and no effective LUT). A LUT with
 * intensity 0 counts as neutral; a set `lutPreset` does not, even if the id
 * is unknown, so callers never skip a grade the user asked for.
 */
export function isIdentityGrade(g: ColorGrade): boolean {
  if (!g.enabled) return true;
  return isIdentityGradeCore(g) && !g.chroma.enabled;
}

/** Identity check for the pixel pipeline only (chroma is a separate pass). */
function isIdentityGradeCore(g: ColorGrade): boolean {
  if (Math.abs(g.exposure) > EPS || Math.abs(g.brightness) > EPS) return false;
  if (Math.abs(g.contrast - 1) > EPS || Math.abs(g.saturation - 1) > EPS) return false;
  if (Math.abs(g.vibrance) > EPS || Math.abs(g.temperature) > EPS) return false;
  if (Math.abs(g.tint) > EPS) return false;
  if (Math.abs(g.highlights ?? 0) > EPS || Math.abs(g.shadows ?? 0) > EPS) return false;
  if (Math.abs(g.whites ?? 0) > EPS || Math.abs(g.blacks ?? 0) > EPS) return false;
  const hue = ((g.hue % 360) + 360) % 360;
  if (hue > EPS && 360 - hue > EPS) return false;
  if (!tripletIs(g.lift, 0) || !tripletIs(g.gamma, 1) || !tripletIs(g.gain, 1)) return false;
  if (g.globalWheel && !tripletIs(g.globalWheel, 0)) return false;
  if (!hslSecondaryIsNeutral(g.hsl)) return false;
  const c = g.curves;
  if (!curveIsIdentity(c.master) || !curveIsIdentity(c.red)
    || !curveIsIdentity(c.green) || !curveIsIdentity(c.blue)) return false;
  if (Math.abs(g.vignette.amount) > EPS) return false;
  if (g.lut && g.lut.enabled !== false && g.lut.intensity > EPS) return false;
  if (g.lutPreset !== undefined && g.lutPreset !== '' && g.lutEnabled !== false
    && (g.lutIntensity ?? 1) > EPS) return false;
  return true;
}

/**
 * Evaluate a tone curve at `x` with monotone cubic (Fritsch–Carlson)
 * interpolation: smooth, and never overshoots between monotone points.
 * `x` clamps to the first/last point's x range; the result clamps to 0..1.
 * An empty point list is the identity; a single point is constant.
 * Non-finite points are ignored; input order does not matter.
 */
/**
 * 6.2: compile a tone curve once (sorted points + Fritsch-Carlson
 * tangents) and evaluate it many times. The math is byte-for-byte the
 * historical evaluateCurve formula; compiling only removes the
 * per-call sort/allocation that made CPU grading cost ~5s per 1080p
 * frame. Equivalence is locked by tests against evaluateCurve.
 */
export function compileCurve62(points: CurvePoint[]): (x: number) => number {
  const pts = (Array.isArray(points) ? points : [])
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
    .sort((a, b) => a.x - b.x)
    .filter((p, i, arr) => i === 0 || p.x - arr[i - 1]!.x > EPS);
  if (pts.length === 0) return (x) => clamp01(finite(x, 0));
  if (pts.length === 1) {
    const v = clamp01(pts[0]!.y);
    return () => v;
  }
  const n = pts.length;
  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1]!.x - pts[i]!.x);
    slope.push((pts[i + 1]!.y - pts[i]!.y) / dx[i]!);
  }
  const m: number[] = new Array<number>(n);
  m[0] = slope[0]!;
  m[n - 1] = slope[n - 2]!;
  for (let i = 1; i < n - 1; i++) m[i] = (slope[i - 1]! + slope[i]!) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(slope[i]!) <= EPS) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const alpha = m[i]! / slope[i]!;
      const beta = m[i + 1]! / slope[i]!;
      const ss = alpha * alpha + beta * beta;
      if (ss > 9) {
        const tau = 3 / Math.sqrt(ss);
        m[i] = tau * alpha * slope[i]!;
        m[i + 1] = tau * beta * slope[i]!;
      }
    }
  }
  const first = pts[0]!;
  const last = pts[n - 1]!;
  return (x: number): number => {
    const cx = clamp01(finite(x, 0));
    if (cx <= first.x) return clamp01(first.y);
    if (cx >= last.x) return clamp01(last.y);
    let seg = 0;
    while (seg < n - 2 && cx > pts[seg + 1]!.x) seg++;
    const h = dx[seg]!;
    const t = (cx - pts[seg]!.x) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    const y = (2 * t3 - 3 * t2 + 1) * pts[seg]!.y
      + (t3 - 2 * t2 + t) * h * m[seg]!
      + (-2 * t3 + 3 * t2) * pts[seg + 1]!.y
      + (t3 - t2) * h * m[seg + 1]!;
    return clamp01(y);
  };
}

export function evaluateCurve(points: CurvePoint[], x: number): number {
  return compileCurve62(points)(x);
}

/* ------------------------------------------------------------------ LUTs */

const NUMBER_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

function parseCubeNumber(token: string, lineNo: number): number {
  if (!NUMBER_RE.test(token)) {
    throw new Error(`ملف LUT غير صالح: قيمة غير رقمية "${token}" في السطر ${lineNo} (invalid number)`);
  }
  const v = Number(token);
  if (!Number.isFinite(v)) {
    throw new Error(`ملف LUT غير صالح: قيمة غير منتهية في السطر ${lineNo} (non-finite value)`);
  }
  return v;
}

/**
 * Strictly parse an Adobe .cube LUT (1D or 3D).
 *
 * Supported keywords: TITLE, DOMAIN_MIN, DOMAIN_MAX, LUT_1D_SIZE,
 * LUT_3D_SIZE, and `#` comment lines. Anything else — unknown keywords,
 * keywords after data, data before the size declaration, a missing or
 * duplicated size, combined 1D+3D sizes, a wrong number of data rows,
 * non-finite tokens, or values outside [-1, 2] — throws an Error.
 * Size limits: 1D 2..256, 3D 2..64, plus line/character caps so a hostile
 * or corrupt file cannot exhaust memory.
 *
 * A non-default DOMAIN_MIN/MAX is baked into the data by resampling the
 * grid (same size), because `LutData` always covers the 0..1 domain; this
 * is exact at grid nodes only in the default-domain case.
 *
 * 6.1: a 65³ file is accepted and downsampled to 33³ for storage
 * (`sourceSize` records 65; see LUT_3D_IMPORT_MAX_SIZE). Sizes up to 64
 * are stored as-is, exactly as before.
 *
 * The returned name is `name` when non-empty, else the TITLE, else 'LUT'.
 * Intensity defaults to 1.
 */
export function parseCube(text: string, name: string): LutData {
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('ملف LUT فارغ (empty .cube file)');
  }
  if (text.length > CUBE_MAX_CHARS) {
    throw new Error('ملف LUT كبير جداً (file too large)');
  }
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length > CUBE_MAX_LINES) {
    throw new Error(`ملف LUT كبير جداً: أكثر من ${CUBE_MAX_LINES} سطر (too many lines)`);
  }

  let title = '';
  let dimension: 1 | 3 | 0 = 0;
  let size = 0;
  let domainMin: [number, number, number] | undefined;
  let domainMax: [number, number, number] | undefined;
  const data: number[] = [];
  let dataStarted = false;

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = lines[i]!.trim();
    if (line === '' || line.startsWith('#')) continue;

    const keyword = /^[A-Za-z_][A-Za-z0-9_]*/.exec(line)?.[0];
    if (keyword !== undefined && !NUMBER_RE.test(line.split(/\s+/)[0]!)) {
      if (dataStarted) {
        throw new Error(`ملف LUT غير صالح: كلمة مفتاحية ${keyword} بعد بدء البيانات في السطر ${lineNo} (keyword after data)`);
      }
      const rest = line.slice(keyword.length).trim();
      switch (keyword) {
        case 'TITLE': {
          const quoted = /^"([^"]*)"$/.exec(rest);
          title = (quoted ? quoted[1]! : rest).trim();
          break;
        }
        case 'LUT_1D_SIZE':
        case 'LUT_3D_SIZE': {
          if (dimension !== 0) {
            throw new Error(`ملف LUT غير صالح: حجم مكرر أو 1D+3D معاً في السطر ${lineNo} (duplicate/combined size)`);
          }
          if (!/^\d+$/.test(rest)) {
            throw new Error(`ملف LUT غير صالح: حجم غير صحيح "${rest}" في السطر ${lineNo} (invalid size)`);
          }
          dimension = keyword === 'LUT_1D_SIZE' ? 1 : 3;
          size = Number(rest);
          const max = dimension === 1 ? LUT_1D_MAX_SIZE : LUT_3D_IMPORT_MAX_SIZE;
          if (size < 2 || size > max) {
            throw new Error(`ملف LUT غير صالح: الحجم ${size} خارج النطاق 2..${max} (size out of range)`);
          }
          break;
        }
        case 'DOMAIN_MIN':
        case 'DOMAIN_MAX': {
          const parts = rest.split(/\s+/).filter(Boolean);
          if (parts.length !== 3) {
            throw new Error(`ملف LUT غير صالح: ${keyword} يحتاج 3 قيم في السطر ${lineNo} (domain needs 3 values)`);
          }
          const triple = parts.map((p) => parseCubeNumber(p, lineNo)) as [number, number, number];
          if (keyword === 'DOMAIN_MIN') {
            if (domainMin) throw new Error(`ملف LUT غير صالح: DOMAIN_MIN مكرر في السطر ${lineNo} (duplicate domain)`);
            domainMin = triple;
          } else {
            if (domainMax) throw new Error(`ملف LUT غير صالح: DOMAIN_MAX مكرر في السطر ${lineNo} (duplicate domain)`);
            domainMax = triple;
          }
          break;
        }
        default:
          throw new Error(`ملف LUT غير صالح: كلمة مفتاحية غير معروفة ${keyword} في السطر ${lineNo} (unknown keyword)`);
      }
      continue;
    }

    // Data row.
    if (dimension === 0) {
      throw new Error(`ملف LUT غير صالح: بيانات قبل إعلان الحجم في السطر ${lineNo} (data before size)`);
    }
    dataStarted = true;
    const parts = line.split(/\s+/).filter(Boolean);
    if (parts.length !== 3) {
      throw new Error(`ملف LUT غير صالح: كل سطر بيانات يحتاج 3 قيم في السطر ${lineNo} (data row needs 3 values)`);
    }
    for (const part of parts) {
      const v = parseCubeNumber(part, lineNo);
      if (v < -1 || v > 2) {
        throw new Error(`ملف LUT غير صالح: قيمة ${v} خارج النطاق [-1, 2] في السطر ${lineNo} (value out of range)`);
      }
      data.push(v);
    }
    if (data.length > CUBE_MAX_DATA) {
      throw new Error('ملف LUT كبير جداً: بيانات أكثر من الحد الأقصى (too much data)');
    }
  }

  if (dimension === 0) {
    throw new Error('ملف LUT غير صالح: لا يوجد LUT_1D_SIZE أو LUT_3D_SIZE (missing size)');
  }
  const expected = (dimension === 1 ? size : size ** 3) * 3;
  if (data.length !== expected) {
    throw new Error(
      `ملف LUT غير صالح: عدد القيم ${data.length} لا يطابق المتوقع ${expected} لحجم ${size} `
      + `(wrong data count: got ${data.length / 3} rows, expected ${expected / 3})`,
    );
  }

  const min: [number, number, number] = domainMin ?? [0, 0, 0];
  const max: [number, number, number] = domainMax ?? [1, 1, 1];
  for (let c = 0; c < 3; c++) {
    if (!(max[c]! > min[c]!)) {
      throw new Error('ملف LUT غير صالح: DOMAIN_MAX يجب أن يكون أكبر من DOMAIN_MIN (invalid domain)');
    }
  }

  const lut: LutData = {
    name: name.trim() !== '' ? name : (title !== '' ? title : 'LUT'),
    dimension,
    size,
    data,
    intensity: 1,
  };

  const isDefaultDomain = min.every((v) => Math.abs(v) <= EPS)
    && max.every((v) => Math.abs(v - 1) <= EPS);
  if (!isDefaultDomain) {
    lut.data = bakeDomain(lut, min, max);
  }
  if (dimension === 3 && size > LUT_3D_MAX_SIZE) {
    // 6.1: 65³ accepted, stored as 33³ (documented decision above).
    const small = downsampleLut3d(lut, LUT_3D_DOWNSAMPLE_SIZE);
    small.sourceSize = size;
    return small;
  }
  return lut;
}

/** Resample a 3D LUT onto a smaller grid (tetrahedral, same sampler). */
export function downsampleLut3d(lut: LutData, targetSize: number): LutData {
  if (lut.dimension !== 3) throw new Error('downsampleLut3d: LUT ثلاثي الأبعاد فقط (3D only)');
  const size = Math.max(2, Math.round(targetSize));
  const data: number[] = new Array<number>(size ** 3 * 3);
  let o = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const sampled = sampleLutRaw(lut, [r / (size - 1), g / (size - 1), b / (size - 1)]);
        data[o++] = sampled[0];
        data[o++] = sampled[1];
        data[o++] = sampled[2];
      }
    }
  }
  return { name: lut.name, dimension: 3, size, data, intensity: lut.intensity };
}

/** Resample a LUT whose grid covers [min, max] onto the 0..1 domain. */
function bakeDomain(
  lut: LutData,
  min: [number, number, number],
  max: [number, number, number],
): number[] {
  const { size, dimension } = lut;
  const out: number[] = new Array<number>(lut.data.length);
  const pos = (t: number, c: number): number => clamp01((t - min[c]!) / (max[c]! - min[c]!));
  if (dimension === 1) {
    for (let i = 0; i < size; i++) {
      const t = i / (size - 1);
      const sampled = sampleLutRaw(lut, [pos(t, 0), pos(t, 1), pos(t, 2)]);
      out[i * 3] = sampled[0];
      out[i * 3 + 1] = sampled[1];
      out[i * 3 + 2] = sampled[2];
    }
  } else {
    let o = 0;
    for (let b = 0; b < size; b++) {
      for (let g = 0; g < size; g++) {
        for (let r = 0; r < size; r++) {
          const sampled = sampleLutRaw(lut, [
            pos(r / (size - 1), 0), pos(g / (size - 1), 1), pos(b / (size - 1), 2),
          ]);
          out[o++] = sampled[0];
          out[o++] = sampled[1];
          out[o++] = sampled[2];
        }
      }
    }
  }
  return out;
}

function assertValidLut(lut: LutData): void {
  const expected = (lut.dimension === 1 ? lut.size : lut.size ** 3) * 3;
  if ((lut.dimension !== 1 && lut.dimension !== 3) || !Number.isInteger(lut.size)
    || lut.size < 2 || !Array.isArray(lut.data) || lut.data.length < expected) {
    throw new Error(`LUT غير صالح: بنية بيانات غير مكتملة (invalid LUT structure, size=${lut.size})`);
  }
}

/** Sampling without output clamping (used for domain baking). */
function sampleLutRaw(
  lut: LutData, rgb: [number, number, number],
): [number, number, number] {
  const { size, data } = lut;
  const c: [number, number, number] = [
    clamp01(finite(rgb[0], 0)), clamp01(finite(rgb[1], 0)), clamp01(finite(rgb[2], 0)),
  ];
  if (lut.dimension === 1) {
    const out: [number, number, number] = [0, 0, 0];
    for (let ch = 0; ch < 3; ch++) {
      const p = c[ch]! * (size - 1);
      const i0 = Math.min(Math.floor(p), size - 2);
      const f = p - i0;
      out[ch] = data[i0 * 3 + ch]! * (1 - f) + data[(i0 + 1) * 3 + ch]! * f;
    }
    return out;
  }

  // 3D tetrahedral interpolation; data order is red-fastest (.cube standard):
  // index(r, g, b) = ((b * size) + g) * size + r, each entry an RGB triplet.
  const scaled = c.map((v) => v * (size - 1));
  const base = scaled.map((v) => Math.min(Math.floor(v), size - 2));
  const frac = scaled.map((v, i) => v - base[i]!);
  const [r0, g0, b0] = base as [number, number, number];
  const [fr, fg, fb] = frac as [number, number, number];
  const vertex = (dr: number, dg: number, db: number): [number, number, number] => {
    const idx = (((b0 + db) * size + (g0 + dg)) * size + (r0 + dr)) * 3;
    return [data[idx]!, data[idx + 1]!, data[idx + 2]!];
  };
  const v000 = vertex(0, 0, 0);
  const v111 = vertex(1, 1, 1);
  let w0: number; let w1: number; let w2: number; let w3: number;
  let v1: [number, number, number];
  let v2: [number, number, number];
  if (fr >= fg && fg >= fb) {
    v1 = vertex(1, 0, 0); v2 = vertex(1, 1, 0);
    w0 = 1 - fr; w1 = fr - fg; w2 = fg - fb; w3 = fb;
  } else if (fr >= fb && fb >= fg) {
    v1 = vertex(1, 0, 0); v2 = vertex(1, 0, 1);
    w0 = 1 - fr; w1 = fr - fb; w2 = fb - fg; w3 = fg;
  } else if (fg >= fr && fr >= fb) {
    v1 = vertex(0, 1, 0); v2 = vertex(1, 1, 0);
    w0 = 1 - fg; w1 = fg - fr; w2 = fr - fb; w3 = fb;
  } else if (fg >= fb && fb >= fr) {
    v1 = vertex(0, 1, 0); v2 = vertex(0, 1, 1);
    w0 = 1 - fg; w1 = fg - fb; w2 = fb - fr; w3 = fr;
  } else if (fb >= fr && fr >= fg) {
    v1 = vertex(0, 0, 1); v2 = vertex(1, 0, 1);
    w0 = 1 - fb; w1 = fb - fr; w2 = fr - fg; w3 = fg;
  } else {
    v1 = vertex(0, 0, 1); v2 = vertex(0, 1, 1);
    w0 = 1 - fb; w1 = fb - fg; w2 = fg - fr; w3 = fr;
  }
  return [0, 1, 2].map((ch) => (
    w0 * v000[ch]! + w1 * v1[ch]! + w2 * v2[ch]! + w3 * v111[ch]!
  )) as [number, number, number];
}

/**
 * Sample a LUT at a normalized RGB color. Input and output clamp to 0..1.
 * 1D LUTs interpolate linearly per channel; 3D LUTs use tetrahedral
 * interpolation. Throws if the LUT structure is invalid (LUTs from
 * `parseCube`/`generatedLutPresets` are always valid).
 */
export function sampleLut(
  lut: LutData, rgb: [number, number, number],
): [number, number, number] {
  assertValidLut(lut);
  const [r, g, b] = sampleLutRaw(lut, rgb);
  return [clamp01(r), clamp01(g), clamp01(b)];
}

type RgbTransform = (r: number, g: number, b: number) => [number, number, number];

function saturate(r: number, g: number, b: number, amount: number): [number, number, number] {
  const l = luma709(r, g, b);
  return [l + (r - l) * amount, l + (g - l) * amount, l + (b - l) * amount];
}

const PRESET_DEFS: { id: string; name: string; fn: RgbTransform }[] = [
  {
    id: 'warm', name: 'دافئ',
    fn: (r, g, b) => [r * 1.08 + 0.02, g * 1.02, b * 0.88 - 0.01],
  },
  {
    id: 'cool', name: 'بارد',
    fn: (r, g, b) => [r * 0.9 - 0.01, g * 1.0, b * 1.1 + 0.02],
  },
  {
    id: 'teal-orange', name: 'فيروزي وبرتقالي',
    fn: (r, g, b) => {
      const l = luma709(r, g, b);
      const split = (l - 0.5) * 0.22; // shadows -> teal, highlights -> orange
      return saturate(r + split, g + (0.5 - Math.abs(l - 0.5)) * 0.05, b - split, 1.15);
    },
  },
  {
    id: 'mono', name: 'أحادي اللون',
    fn: (r, g, b) => {
      const y = luma709(r, g, b) * 1.1 - 0.05;
      return [y, y, y];
    },
  },
  {
    id: 'vivid', name: 'حيوي',
    fn: (r, g, b) => {
      const [sr, sg, sb] = saturate(r, g, b, 1.35);
      const contrast = (v: number): number => (v - 0.5) * 1.08 + 0.5;
      return [contrast(sr), contrast(sg), contrast(sb)];
    },
  },
  {
    id: 'fade', name: 'فيلم باهت',
    fn: (r, g, b) => {
      const [sr, sg, sb] = saturate(r, g, b, 0.8);
      const lift = (v: number): number => v * 0.85 + 0.08;
      return [lift(sr), lift(sg), lift(sb)];
    },
  },
];

const PRESET_SIZE = 17;
let presetCache: { id: string; name: string; lut: LutData }[] | undefined;

function buildPresets(): { id: string; name: string; lut: LutData }[] {
  if (presetCache) return presetCache;
  presetCache = PRESET_DEFS.map(({ id, name, fn }) => {
    const data: number[] = new Array<number>(PRESET_SIZE ** 3 * 3);
    let o = 0;
    for (let bi = 0; bi < PRESET_SIZE; bi++) {
      for (let gi = 0; gi < PRESET_SIZE; gi++) {
        for (let ri = 0; ri < PRESET_SIZE; ri++) {
          const [r, g, b] = fn(
            ri / (PRESET_SIZE - 1), gi / (PRESET_SIZE - 1), bi / (PRESET_SIZE - 1),
          );
          data[o++] = clamp01(r);
          data[o++] = clamp01(g);
          data[o++] = clamp01(b);
        }
      }
    }
    return { id, name, lut: { name, dimension: 3 as const, size: PRESET_SIZE, data, intensity: 1 } };
  });
  return presetCache;
}

/**
 * Built-in look presets as generated 17³ 3D LUTs (warm, cool, teal-orange,
 * mono, vivid, fade) with Arabic display names. Each call returns fresh
 * copies, safe for the caller to store or mutate.
 */
export function generatedLutPresets(): { id: string; name: string; lut: LutData }[] {
  return buildPresets().map(({ id, name, lut }) => ({
    id, name, lut: { ...lut, data: [...lut.data] },
  }));
}

/** Look up one preset LUT by id (fresh copy), or undefined if unknown. */
export function findLutPreset(id: string): LutData | undefined {
  const found = buildPresets().find((p) => p.id === id);
  return found ? { ...found.lut, data: [...found.lut.data] } : undefined;
}

/**
 * 6.1: explicit warning for an unknown lutPreset id (previously ignored
 * silently in the pixel pipeline). Returns null when there is nothing to
 * warn about: no preset, an explicit lut wins, the preset is disabled,
 * or the id is known. The UI shows this instead of pretending it applied.
 */
export function lutPresetWarning(grade: ColorGrade): string | null {
  if (grade.lut || !grade.lutPreset || grade.lutEnabled === false) return null;
  if (buildPresets().some((p) => p.id === grade.lutPreset)) return null;
  return `LUT جاهز غير معروف «${grade.lutPreset}» — لن يُطبَّق (unknown LUT preset)`;
}

/* ------------------------------------------------------------ grade pixel */

/**
 * Apply a color grade to one pixel. Input/output are 0..255 RGB, unrounded
 * and clamped. See the module header for the exact stage order and formulas.
 * A disabled or identity grade (chroma excluded — it is a separate pass)
 * returns the original pixel exactly. `opacity` mixes the graded result
 * with the original; `uv` (0..1 frame coordinates) enables the vignette.
 */
export function applyGradePixel(
  pixel: [number, number, number],
  grade: ColorGrade,
  opacity = 1,
  uv?: { x: number; y: number },
): [number, number, number] {
  const original: [number, number, number] = [
    clamp(finite(pixel[0], 0), 0, 255),
    clamp(finite(pixel[1], 0), 0, 255),
    clamp(finite(pixel[2], 0), 0, 255),
  ];
  const mix = clamp01(finite(opacity, 1));
  if (!grade.enabled || mix <= 0 || isIdentityGradeCore(grade)) return original;

  let r = original[0] / 255;
  let g = original[1] / 255;
  let b = original[2] / 255;

  // 1-3. Exposure, brightness, contrast.
  const exposureGain = 2 ** clamp(finite(grade.exposure, 0), -16, 16);
  const brightness = finite(grade.brightness, 0);
  const contrast = finite(grade.contrast, 1);
  const basic = (c: number): number => ((c * exposureGain + brightness) - 0.5) * contrast + 0.5;
  r = basic(r); g = basic(g); b = basic(b);

  // 4. Temperature / tint white-balance gains.
  const temp = clamp(finite(grade.temperature, 0), -1, 1);
  const tint = clamp(finite(grade.tint, 0), -1, 1);
  r *= (1 + 0.3 * temp) * (1 + 0.1 * tint);
  g *= (1 + 0.05 * temp) * (1 - 0.25 * tint);
  b *= (1 - 0.3 * temp) * (1 + 0.1 * tint);

  // 4b. Tonal ranges (6.0.1): luma-weighted additive offsets. Shadows /
  // highlights use squared luma falloff; blacks / whites only touch the
  // darkest / brightest quarter. Mirrored exactly in the WebGL2 shader.
  const tonal = (v: number | undefined): number => clamp(finite(v ?? 0, 0), -1, 1);
  const hi = tonal(grade.highlights); const sh = tonal(grade.shadows);
  const wh = tonal(grade.whites); const bl = tonal(grade.blacks);
  if (hi !== 0 || sh !== 0 || wh !== 0 || bl !== 0) {
    const luma = clamp01(luma709(r, g, b));
    const wShadows = (1 - luma) * (1 - luma);
    const wHighlights = luma * luma;
    const wBlacks = Math.max(0, (0.25 - luma) / 0.25) ** 2;
    const wWhites = Math.max(0, (luma - 0.75) / 0.25) ** 2;
    const delta = 0.35 * (sh * wShadows + hi * wHighlights)
      + 0.25 * (bl * wBlacks + wh * wWhites);
    r += delta; g += delta; b += delta;
  }

  // 5. Lift / gamma / gain per channel.
  const lift = grade.lift;
  const gamma = grade.gamma;
  const gain = grade.gain;
  const wheel = (c: number, l: number, gm: number, gn: number): number => (
    Math.max(c * finite(gn, 1) + finite(l, 0), 0) ** (1 / Math.max(finite(gm, 1), 0.01))
  );
  r = wheel(r, lift.r, gamma.r, gain.r);
  g = wheel(g, lift.g, gamma.g, gain.g);
  b = wheel(b, lift.b, gamma.b, gain.b);

  // 5b. Global wheel (6.1): additive colour offset, absent = neutral.
  if (grade.globalWheel) {
    r += clamp(finite(grade.globalWheel.r, 0), -0.5, 0.5);
    g += clamp(finite(grade.globalWheel.g, 0), -0.5, 0.5);
    b += clamp(finite(grade.globalWheel.b, 0), -0.5, 0.5);
  }

  // 6. Hue rotation, saturation, vibrance.
  const hueDeg = finite(grade.hue, 0);
  if (Math.abs(hueDeg % 360) > EPS) {
    const rad = (hueDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const hr = (0.213 + cos * 0.787 - sin * 0.213) * r
      + (0.715 - cos * 0.715 - sin * 0.715) * g
      + (0.072 - cos * 0.072 + sin * 0.928) * b;
    const hg = (0.213 - cos * 0.213 + sin * 0.143) * r
      + (0.715 + cos * 0.285 + sin * 0.14) * g
      + (0.072 - cos * 0.072 - sin * 0.283) * b;
    const hb = (0.213 - cos * 0.213 - sin * 0.787) * r
      + (0.715 - cos * 0.715 + sin * 0.715) * g
      + (0.072 + cos * 0.928 + sin * 0.072) * b;
    r = hr; g = hg; b = hb;
  }
  const saturation = finite(grade.saturation, 1);
  if (Math.abs(saturation - 1) > EPS) {
    [r, g, b] = saturate(r, g, b, saturation);
  }
  const vibrance = clamp(finite(grade.vibrance, 0), -1, 1);
  if (Math.abs(vibrance) > EPS) {
    const current = clamp01(Math.max(r, g, b) - Math.min(r, g, b));
    [r, g, b] = saturate(r, g, b, 1 + vibrance * (1 - current));
  }

  // 6b. HSL secondary (6.1), absent/neutral = untouched.
  [r, g, b] = applyHslSecondary(r, g, b, grade.hsl);

  // 7. Curves: per-channel first, then master.
  r = evaluateCurve(grade.curves.red, r);
  g = evaluateCurve(grade.curves.green, g);
  b = evaluateCurve(grade.curves.blue, b);
  r = evaluateCurve(grade.curves.master, r);
  g = evaluateCurve(grade.curves.master, g);
  b = evaluateCurve(grade.curves.master, b);

  // 8. LUT (explicit lut wins over preset; unknown preset ids are ignored
  // here and warned about via lutPresetWarning; disabled LUT is skipped).
  const lut = (grade.lut && grade.lut.enabled !== false ? grade.lut : undefined)
    ?? (!grade.lut && grade.lutEnabled !== false && grade.lutPreset
      ? buildPresets().find((p) => p.id === grade.lutPreset)?.lut
      : undefined);
  if (lut) {
    const intensity = clamp01(finite(grade.lut ? lut.intensity : (grade.lutIntensity ?? lut.intensity), 1));
    if (intensity > 0) {
      const [lr, lg, lb] = sampleLut(lut, [r, g, b]);
      r += (lr - r) * intensity;
      g += (lg - g) * intensity;
      b += (lb - b) * intensity;
    }
  }

  // 9. Vignette.
  const amount = clamp(finite(grade.vignette.amount, 0), -1, 1);
  if (uv && Math.abs(amount) > EPS) {
    const dx = finite(uv.x, 0.5) - 0.5;
    const dy = finite(uv.y, 0.5) - 0.5;
    const dist = Math.sqrt(dx * dx + dy * dy) / Math.SQRT1_2;
    const midpoint = clamp01(finite(grade.vignette.midpoint, 0.5));
    const feather = Math.max(finite(grade.vignette.feather, 0.5), 1e-4);
    const t = smoothstep(midpoint, midpoint + feather, dist);
    const factor = 1 - amount * t;
    r *= factor; g *= factor; b *= factor;
  }

  // 10. Clamp, scale, mix with original by opacity.
  const out: [number, number, number] = [clamp01(r) * 255, clamp01(g) * 255, clamp01(b) * 255];
  return [
    original[0] + (out[0] - original[0]) * mix,
    original[1] + (out[1] - original[1]) * mix,
    original[2] + (out[2] - original[2]) * mix,
  ];
}

/* ----------------------------------------------------------------- chroma */

/** Parse `#rgb` / `#rrggbb` (the `#` is optional) into 0..255 RGB. */
export function parseHexColor(hex: string): [number, number, number] | undefined {
  const match = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!match) return undefined;
  const digits = match[1]!;
  if (digits.length === 3) {
    return [0, 1, 2].map((i) => parseInt(digits[i]! + digits[i]!, 16)) as [number, number, number];
  }
  return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16)) as [number, number, number];
}

/** BT.601 YCbCr chroma (Cb, Cr each nominally 0..1) from normalized RGB. */
function chromaCbCr(r: number, g: number, b: number): [number, number] {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  return [(b - y) * 0.564 + 0.5, (r - y) * 0.713 + 0.5];
}

/**
 * Chroma-key one pixel. Returns RGB (0..255, unrounded, despilled) plus
 * alpha 0..1 (0 = fully keyed out, 1 = fully opaque).
 *
 * Distance is measured in BT.601 CbCr chroma space (luma ignored), so dark
 * and bright variants of the key color key out too. Alpha is
 * smoothstep(similarity, similarity + smoothness, distance): the exact key
 * color gives alpha 0 (for similarity > 0) and distant colors alpha 1.
 *
 * Spill suppression reduces the key color's dominant channel excess over
 * the other two channels by `spill * (1 - alpha)`, so fringe pixels lose
 * their green/blue cast while fully opaque pixels are untouched. A gray
 * key color has no dominant channel and skips despill.
 *
 * Disabled keying or an unparsable keyColor returns the pixel opaque and
 * unchanged (schema validation should reject bad colors before this point).
 */
export function applyChromaPixel(
  pixel: [number, number, number], chroma: ChromaKey,
): [number, number, number, number] {
  const rgb: [number, number, number] = [
    clamp(finite(pixel[0], 0), 0, 255),
    clamp(finite(pixel[1], 0), 0, 255),
    clamp(finite(pixel[2], 0), 0, 255),
  ];
  if (!chroma.enabled) return [rgb[0], rgb[1], rgb[2], 1];
  const key = parseHexColor(chroma.keyColor);
  if (!key) return [rgb[0], rgb[1], rgb[2], 1];

  const [cb, cr] = chromaCbCr(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255);
  const [kcb, kcr] = chromaCbCr(key[0] / 255, key[1] / 255, key[2] / 255);
  const distance = Math.hypot(cb - kcb, cr - kcr);
  const similarity = clamp01(finite(chroma.similarity, 0.25));
  const smoothness = Math.max(finite(chroma.smoothness, 0.1), 0);
  const alpha = smoothness <= EPS
    ? (distance <= similarity ? 0 : 1)
    : smoothstep(similarity, similarity + smoothness, distance);

  // Spill suppression on the key's dominant channel.
  const spill = clamp01(finite(chroma.spill, 0.5));
  const keyMax = Math.max(key[0], key[1], key[2]);
  const keyMin = Math.min(key[0], key[1], key[2]);
  if (spill > 0 && alpha < 1 && keyMax - keyMin >= 32) {
    const dom = key.indexOf(keyMax);
    const others = [0, 1, 2].filter((i) => i !== dom);
    const excess = Math.max(0, rgb[dom]! - Math.max(rgb[others[0]!]!, rgb[others[1]!]!));
    rgb[dom] = clamp(rgb[dom]! - excess * spill * (1 - alpha), 0, 255);
  }

  return [rgb[0], rgb[1], rgb[2], alpha];
}

/* ----------------------------------------------------------------- scopes */

const SCOPE_ROWS = 64;
const SCOPE_MAX_COLS = 128;

/**
 * Compute color scopes from an RGBA frame buffer.
 *
 * - histogram: `bins` buckets (default 256) per channel plus Rec.709 luma,
 *   each array normalized by its own maximum (peak = 1).
 * - waveform: `min(width, 128)` columns × 64 rows of luma density,
 *   normalized by the maximum cell. Indexed `[column][row]`, row 0 is the
 *   top (value 255), row 63 the bottom (value 0).
 * - parade: same grid per RGB channel, all three normalized by their
 *   shared maximum so channel balance stays comparable.
 * - vectorscope: 64×64 BT.601 CbCr density, normalized by the maximum
 *   cell. Indexed `[x][y]`, x = Cb left→right, y = Cr with row 0 at the
 *   top (maximum Cr); neutral gray lands at the center.
 *
 * Pixels with alpha < 128 are ignored entirely; `sampleCount` is the number
 * of pixels counted. Throws on invalid dimensions or a short buffer.
 */
export function computeScopes(
  rgba: Uint8ClampedArray | Uint8Array, width: number, height: number, bins = 256,
): ScopeData {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error(`أبعاد إطار غير صالحة للمقاييس: ${width}x${height} (invalid frame size)`);
  }
  if (rgba.length < width * height * 4) {
    throw new Error('مخزن RGBA أقصر من أبعاد الإطار (buffer smaller than width*height*4)');
  }
  const binCount = clamp(Math.round(finite(bins, 256)), 2, 1024);
  const cols = Math.min(width, SCOPE_MAX_COLS);

  const histR = new Array<number>(binCount).fill(0);
  const histG = new Array<number>(binCount).fill(0);
  const histB = new Array<number>(binCount).fill(0);
  const histL = new Array<number>(binCount).fill(0);
  const grid = (c: number): number[][] => (
    Array.from({ length: c }, () => new Array<number>(SCOPE_ROWS).fill(0))
  );
  const waveform = grid(cols);
  const paradeR = grid(cols);
  const paradeG = grid(cols);
  const paradeB = grid(cols);
  const vectorscope = grid(SCOPE_ROWS);

  const binOf = (v: number): number => Math.min(binCount - 1, Math.floor((v / 256) * binCount));
  const rowOf = (v: number): number => SCOPE_ROWS - 1 - Math.min(
    SCOPE_ROWS - 1, Math.floor((v / 256) * SCOPE_ROWS),
  );

  let sampleCount = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (rgba[i + 3]! < 128) continue;
      sampleCount++;
      const r = rgba[i]!;
      const g = rgba[i + 1]!;
      const b = rgba[i + 2]!;
      const luma = luma709(r, g, b);
      histR[binOf(r)]!++;
      histG[binOf(g)]!++;
      histB[binOf(b)]!++;
      histL[binOf(luma)]!++;
      const col = Math.min(cols - 1, Math.floor((x / width) * cols));
      waveform[col]![rowOf(luma)]!++;
      paradeR[col]![rowOf(r)]!++;
      paradeG[col]![rowOf(g)]!++;
      paradeB[col]![rowOf(b)]!++;
      const [cb, cr] = chromaCbCr(r / 255, g / 255, b / 255);
      const vx = clamp(Math.floor(cb * SCOPE_ROWS), 0, SCOPE_ROWS - 1);
      const vy = SCOPE_ROWS - 1 - clamp(Math.floor(cr * SCOPE_ROWS), 0, SCOPE_ROWS - 1);
      vectorscope[vx]![vy]!++;
    }
  }

  const normalize = (values: number[]): number[] => {
    const max = Math.max(0, ...values);
    return max > 0 ? values.map((v) => v / max) : values;
  };
  const normalizeGrids = (grids: number[][][]): void => {
    let max = 0;
    for (const g of grids) for (const col of g) for (const v of col) if (v > max) max = v;
    if (max <= 0) return;
    for (const g of grids) {
      for (let x = 0; x < g.length; x++) {
        for (let y = 0; y < g[x]!.length; y++) g[x]![y] = g[x]![y]! / max;
      }
    }
  };
  normalizeGrids([waveform]);
  normalizeGrids([paradeR, paradeG, paradeB]);
  normalizeGrids([vectorscope]);

  return {
    histogram: {
      r: normalize(histR), g: normalize(histG), b: normalize(histB), luma: normalize(histL),
    },
    waveform,
    parade: { r: paradeR, g: paradeG, b: paradeB },
    vectorscope,
    width,
    height,
    sampleCount,
  };
}

/* ------------------------------------------------- 6.2 colour spaces */
/**
 * 6.2 real colour-space conversion (replaces 6.1 declaration-only tags).
 *
 * The pipeline's working space is BT.709 primaries with the BT.709 OETF
 * transfer — the historical behaviour, so existing projects (absent or
 * 'rec709') render byte-identically. Declaring 'srgb' or 'gamma22' now
 * converts the finished frame: decode BT.709 transfer to linear light,
 * re-encode with the target transfer (primaries are identical between
 * BT.709 and sRGB, so no gamut matrix is needed), and the export tags
 * then describe the actual pixel values. Preview, snapshot and export
 * all run this same final stage in the compositor, so what is previewed
 * is what is exported (measured in the golden tests).
 *
 * Gamma 2.4 is implemented mathematically ('gamma24') but is NOT offered
 * as a project/export space: H.264 VUI has no gamma-2.4 transfer value
 * (verified: ffmpeg/libx264 rejects color_trc=gamma24), so tagging it
 * would be a lie. Project spaces are rec709 | srgb | gamma22.
 */
export type ColorSpace62 = 'rec709' | 'srgb' | 'gamma22' | 'gamma24';
export const PROJECT_COLOR_SPACES62: readonly ColorSpace62[] = ['rec709', 'srgb', 'gamma22'];

/** BT.709 OETF inverse: encoded 0..1 -> linear light. */
export function bt709Decode62(v: number): number {
  const c = clamp01(finite(v, 0));
  return c < 0.081 ? c / 4.5 : ((c + 0.099) / 1.099) ** (1 / 0.45);
}
/** BT.709 OETF: linear light -> encoded 0..1. */
export function bt709Encode62(l: number): number {
  const c = clamp01(finite(l, 0));
  return c < 0.018 ? 4.5 * c : 1.099 * c ** 0.45 - 0.099;
}
/** sRGB EOTF inverse: encoded 0..1 -> linear light. */
export function srgbDecode62(v: number): number {
  const c = clamp01(finite(v, 0));
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
/** sRGB OETF: linear light -> encoded 0..1. */
export function srgbEncode62(l: number): number {
  const c = clamp01(finite(l, 0));
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

function transferDecode62(space: ColorSpace62, v: number): number {
  switch (space) {
    case 'rec709': return bt709Decode62(v);
    case 'srgb': return srgbDecode62(v);
    case 'gamma22': return clamp01(finite(v, 0)) ** 2.2;
    case 'gamma24': return clamp01(finite(v, 0)) ** 2.4;
  }
}
function transferEncode62(space: ColorSpace62, l: number): number {
  switch (space) {
    case 'rec709': return bt709Encode62(l);
    case 'srgb': return srgbEncode62(l);
    case 'gamma22': return clamp01(finite(l, 0)) ** (1 / 2.2);
    case 'gamma24': return clamp01(finite(l, 0)) ** (1 / 2.4);
  }
}

/** Convert one encoded channel value (0..1) between colour spaces. */
export function convertColorValue62(v: number, from: ColorSpace62, to: ColorSpace62): number {
  if (from === to) return clamp01(finite(v, 0));
  return transferEncode62(to, transferDecode62(from, v));
}

/** 256-entry byte table for a conversion (exact per-byte results). */
export function colorSpaceTable62(from: ColorSpace62, to: ColorSpace62): Uint8ClampedArray {
  const table = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) {
    table[i] = Math.round(convertColorValue62(i / 255, from, to) * 255);
  }
  return table;
}

const tableCache62 = new Map<string, Uint8ClampedArray>();
/**
 * Convert an RGBA buffer in place between colour spaces (alpha untouched).
 * Identity conversions are a no-op. Returns true when pixels changed.
 */
export function convertColorSpaceRgba62(
  data: Uint8ClampedArray, from: ColorSpace62, to: ColorSpace62,
): boolean {
  if (from === to) return false;
  const key = `${from}>${to}`;
  let table = tableCache62.get(key);
  if (!table) {
    table = colorSpaceTable62(from, to);
    tableCache62.set(key, table);
  }
  for (let i = 0; i + 3 < data.length; i += 4) {
    data[i] = table[data[i]!]!;
    data[i + 1] = table[data[i + 1]!]!;
    data[i + 2] = table[data[i + 2]!]!;
  }
  return true;
}

/** Shader uniform code for the compositor final pass (0 = identity). */
export function colorSpaceShaderCode62(to: ColorSpace62): number {
  return to === 'srgb' ? 1 : to === 'gamma22' ? 2 : to === 'gamma24' ? 3 : 0;
}

/* ------------------------------------------- 6.2 compiled grade (fast) */
/**
 * A grade compiled once per frame/layer: curve tangents, resolved LUT,
 * white-balance gains and identity checks are precomputed instead of
 * being redone per pixel (the historical applyGradePixel path sorted
 * curve points six times per pixel). Stage math is identical to
 * applyGradePixel; tests lock the two together over random grades and
 * pixels, including vignette, opacity mixing and LUT/HSL stages.
 */
export interface CompiledGrade62 {
  readonly identity: boolean;
  apply(
    r255: number, g255: number, b255: number,
    opacity: number, uvx: number, uvy: number, hasUv: boolean,
    out: [number, number, number],
  ): void;
}

export function compileGrade62(grade: ColorGrade): CompiledGrade62 {
  const identity = !grade.enabled || isIdentityGradeCore(grade);
  const exposureGain = 2 ** clamp(finite(grade.exposure, 0), -16, 16);
  const brightness = finite(grade.brightness, 0);
  const contrast = finite(grade.contrast, 1);
  const temp = clamp(finite(grade.temperature, 0), -1, 1);
  const tint = clamp(finite(grade.tint, 0), -1, 1);
  const gainR = (1 + 0.3 * temp) * (1 + 0.1 * tint);
  const gainG = (1 + 0.05 * temp) * (1 - 0.25 * tint);
  const gainB = (1 - 0.3 * temp) * (1 + 0.1 * tint);
  const tonal = (v: number | undefined): number => clamp(finite(v ?? 0, 0), -1, 1);
  const hi = tonal(grade.highlights); const sh = tonal(grade.shadows);
  const wh = tonal(grade.whites); const bl = tonal(grade.blacks);
  const hasTonal = hi !== 0 || sh !== 0 || wh !== 0 || bl !== 0;
  const liftR = finite(grade.lift.r, 0); const liftG = finite(grade.lift.g, 0);
  const liftB = finite(grade.lift.b, 0);
  const invGammaR = 1 / Math.max(finite(grade.gamma.r, 1), 0.01);
  const invGammaG = 1 / Math.max(finite(grade.gamma.g, 1), 0.01);
  const invGammaB = 1 / Math.max(finite(grade.gamma.b, 1), 0.01);
  const wheelGainR = finite(grade.gain.r, 1);
  const wheelGainG = finite(grade.gain.g, 1);
  const wheelGainB = finite(grade.gain.b, 1);
  const gwR = grade.globalWheel ? clamp(finite(grade.globalWheel.r, 0), -0.5, 0.5) : 0;
  const gwG = grade.globalWheel ? clamp(finite(grade.globalWheel.g, 0), -0.5, 0.5) : 0;
  const gwB = grade.globalWheel ? clamp(finite(grade.globalWheel.b, 0), -0.5, 0.5) : 0;
  const hueDeg = finite(grade.hue, 0);
  const hasHue = Math.abs(hueDeg % 360) > EPS;
  const hueRad = (hueDeg * Math.PI) / 180;
  const hueCos = Math.cos(hueRad); const hueSin = Math.sin(hueRad);
  const saturation = finite(grade.saturation, 1);
  const vibrance = clamp(finite(grade.vibrance, 0), -1, 1);
  const hsl = hslSecondaryIsNeutral(grade.hsl) ? undefined : grade.hsl;
  // Composed per-channel+master curves as 8192-entry tables with linear
  // interpolation: max deviation from the exact monotone cubic is far
  // below 1/255 for any curve the editor can produce (locked by tests),
  // and it removes six closure evaluations per pixel.
  const curveTable = (channel: CurvePoint[]): Float64Array => {
    const ch = compileCurve62(channel);
    const master = compileCurve62(grade.curves.master);
    const table = new Float64Array(8193);
    for (let i = 0; i <= 8192; i++) table[i] = master(ch(i / 8192));
    return table;
  };
  const tableR = curveTable(grade.curves.red);
  const tableG = curveTable(grade.curves.green);
  const tableB = curveTable(grade.curves.blue);
  const sampleTable = (table: Float64Array, v: number): number => {
    const c = clamp01(v) * 8192;
    const i = Math.min(8191, Math.floor(c));
    const f = c - i;
    return table[i]! * (1 - f) + table[i + 1]! * f;
  };
  const hslRanges = hsl
    ? HSL_RANGES.filter(({ id }) => hsl[id]).map(({ id, centerDeg }) => ({
      centerDeg,
      hue: clamp(finite(hsl[id]!.hue, 0), -180, 180),
      saturation: clamp(finite(hsl[id]!.saturation, 0), -1, 1),
      luminance: clamp(finite(hsl[id]!.luminance, 0), -1, 1),
      radius: 22.5 + clamp(finite(hsl[id]!.feather ?? 0.5, 0.5), 0, 1) * 45,
    }))
    : [];
  const lut = (grade.lut && grade.lut.enabled !== false ? grade.lut : undefined)
    ?? (!grade.lut && grade.lutEnabled !== false && grade.lutPreset
      ? buildPresets().find((p) => p.id === grade.lutPreset)?.lut
      : undefined);
  if (lut) assertValidLut(lut);
  const lutIntensity = lut
    ? clamp01(finite(grade.lut ? lut.intensity : (grade.lutIntensity ?? lut.intensity), 1))
    : 0;
  const vigAmount = clamp(finite(grade.vignette.amount, 0), -1, 1);
  const vigMid = clamp01(finite(grade.vignette.midpoint, 0.5));
  const vigFeather = Math.max(finite(grade.vignette.feather, 0.5), 1e-4);

  return {
    identity,
    apply(r255, g255, b255, opacity, uvx, uvy, hasUv, out) {
      const oR = clamp(finite(r255, 0), 0, 255);
      const oG = clamp(finite(g255, 0), 0, 255);
      const oB = clamp(finite(b255, 0), 0, 255);
      const mix = clamp01(finite(opacity, 1));
      if (identity || mix <= 0) { out[0] = oR; out[1] = oG; out[2] = oB; return; }
      let r = ((oR / 255 * exposureGain + brightness) - 0.5) * contrast + 0.5;
      let g = ((oG / 255 * exposureGain + brightness) - 0.5) * contrast + 0.5;
      let b = ((oB / 255 * exposureGain + brightness) - 0.5) * contrast + 0.5;
      r *= gainR; g *= gainG; b *= gainB;
      if (hasTonal) {
        const luma = clamp01(luma709(r, g, b));
        const wShadows = (1 - luma) * (1 - luma);
        const wHighlights = luma * luma;
        const wBlacks = Math.max(0, (0.25 - luma) / 0.25) ** 2;
        const wWhites = Math.max(0, (luma - 0.75) / 0.25) ** 2;
        const delta = 0.35 * (sh * wShadows + hi * wHighlights)
          + 0.25 * (bl * wBlacks + wh * wWhites);
        r += delta; g += delta; b += delta;
      }
      const wr = Math.max(r * wheelGainR + liftR, 0);
      const wg = Math.max(g * wheelGainG + liftG, 0);
      const wb = Math.max(b * wheelGainB + liftB, 0);
      r = invGammaR === 1 ? wr : wr ** invGammaR;
      g = invGammaG === 1 ? wg : wg ** invGammaG;
      b = invGammaB === 1 ? wb : wb ** invGammaB;
      r += gwR; g += gwG; b += gwB;
      if (hasHue) {
        const cs = hueCos; const sn = hueSin;
        const hr = (0.213 + cs * 0.787 - sn * 0.213) * r
          + (0.715 - cs * 0.715 - sn * 0.715) * g
          + (0.072 - cs * 0.072 + sn * 0.928) * b;
        const hg = (0.213 - cs * 0.213 + sn * 0.143) * r
          + (0.715 + cs * 0.285 + sn * 0.14) * g
          + (0.072 - cs * 0.072 - sn * 0.283) * b;
        const hb = (0.213 - cs * 0.213 - sn * 0.787) * r
          + (0.715 - cs * 0.715 + sn * 0.715) * g
          + (0.072 + cs * 0.928 + sn * 0.072) * b;
        r = hr; g = hg; b = hb;
      }
      if (Math.abs(saturation - 1) > EPS) {
        const l = luma709(r, g, b);
        r = l + (r - l) * saturation;
        g = l + (g - l) * saturation;
        b = l + (b - l) * saturation;
      }
      if (Math.abs(vibrance) > EPS) {
        const current = clamp01(Math.max(r, g, b) - Math.min(r, g, b));
        const amount = 1 + vibrance * (1 - current);
        const l = luma709(r, g, b);
        r = l + (r - l) * amount;
        g = l + (g - l) * amount;
        b = l + (b - l) * amount;
      }
      if (hslRanges.length > 0) {
        // Inline applyHslSecondary (same math, no per-pixel arrays).
        const cr = clamp01(r); const cg = clamp01(g); const cb = clamp01(b);
        const mx = Math.max(cr, cg, cb); const mn = Math.min(cr, cg, cb);
        const lig = (mx + mn) / 2; const d = mx - mn;
        let hue = 0; let sat = 0;
        if (d > EPS) {
          sat = clamp01(lig > 0.5 ? d / (2 - mx - mn) : d / (mx + mn));
          if (mx === cr) hue = ((cg - cb) / d) % 6;
          else if (mx === cg) hue = (cb - cr) / d + 2;
          else hue = (cr - cg) / d + 4;
          hue *= 60;
          if (hue < 0) hue += 360;
        }
        let dHue = 0; let dSat = 0; let dLum = 0;
        const satWeight = clamp01(sat * 2);
        for (const range of hslRanges) {
          const dist = Math.abs(((hue - range.centerDeg + 540) % 360) - 180);
          const t = clamp01(1 - dist / range.radius);
          const w = t * t * (3 - 2 * t) * satWeight;
          if (w <= 0) continue;
          dHue += w * range.hue;
          dSat += w * range.saturation;
          dLum += w * range.luminance;
        }
        if (dHue === 0 && dSat === 0 && dLum === 0) {
          r = cr; g = cg; b = cb;
        } else {
          const nextS = clamp01(sat + dSat * (dSat > 0 ? 1 - sat : sat));
          const nextL = clamp01(lig + dLum * (dLum > 0 ? 1 - lig : lig));
          const hue2 = ((hue + dHue) % 360 + 360) % 360;
          const c2 = (1 - Math.abs(2 * nextL - 1)) * nextS;
          const x2 = c2 * (1 - Math.abs(((hue2 / 60) % 2) - 1));
          const m2 = nextL - c2 / 2;
          if (hue2 < 60) { r = c2 + m2; g = x2 + m2; b = m2; }
          else if (hue2 < 120) { r = x2 + m2; g = c2 + m2; b = m2; }
          else if (hue2 < 180) { r = m2; g = c2 + m2; b = x2 + m2; }
          else if (hue2 < 240) { r = m2; g = x2 + m2; b = c2 + m2; }
          else if (hue2 < 300) { r = x2 + m2; g = m2; b = c2 + m2; }
          else { r = c2 + m2; g = m2; b = x2 + m2; }
        }
      }
      r = sampleTable(tableR, r);
      g = sampleTable(tableG, g);
      b = sampleTable(tableB, b);
      if (lut && lutIntensity > 0) {
        // Inline sampleLutRaw (same tetrahedral decomposition, no arrays).
        const size = lut.size; const data = lut.data;
        let lr = 0; let lg = 0; let lb = 0;
        if (lut.dimension === 1) {
          const pr = clamp01(r) * (size - 1);
          const pg = clamp01(g) * (size - 1);
          const pb = clamp01(b) * (size - 1);
          const ir = Math.min(Math.floor(pr), size - 2);
          const ig = Math.min(Math.floor(pg), size - 2);
          const ib = Math.min(Math.floor(pb), size - 2);
          lr = data[ir * 3]! * (1 - (pr - ir)) + data[(ir + 1) * 3]! * (pr - ir);
          lg = data[ig * 3 + 1]! * (1 - (pg - ig)) + data[(ig + 1) * 3 + 1]! * (pg - ig);
          lb = data[ib * 3 + 2]! * (1 - (pb - ib)) + data[(ib + 1) * 3 + 2]! * (pb - ib);
        } else {
          const sr = clamp01(r) * (size - 1);
          const sg = clamp01(g) * (size - 1);
          const sb = clamp01(b) * (size - 1);
          const r0 = Math.min(Math.floor(sr), size - 2);
          const g0 = Math.min(Math.floor(sg), size - 2);
          const b0 = Math.min(Math.floor(sb), size - 2);
          const fr = sr - r0; const fg = sg - g0; const fb = sb - b0;
          const idx = (dr: number, dg: number, db: number): number =>
            (((b0 + db) * size + (g0 + dg)) * size + (r0 + dr)) * 3;
          let i1 = 0; let i2 = 0;
          let w0 = 0; let w1 = 0; let w2 = 0; let w3 = 0;
          if (fr >= fg && fg >= fb) {
            i1 = idx(1, 0, 0); i2 = idx(1, 1, 0);
            w0 = 1 - fr; w1 = fr - fg; w2 = fg - fb; w3 = fb;
          } else if (fr >= fb && fb >= fg) {
            i1 = idx(1, 0, 0); i2 = idx(1, 0, 1);
            w0 = 1 - fr; w1 = fr - fb; w2 = fb - fg; w3 = fg;
          } else if (fg >= fr && fr >= fb) {
            i1 = idx(0, 1, 0); i2 = idx(1, 1, 0);
            w0 = 1 - fg; w1 = fg - fr; w2 = fr - fb; w3 = fb;
          } else if (fg >= fb && fb >= fr) {
            i1 = idx(0, 1, 0); i2 = idx(0, 1, 1);
            w0 = 1 - fg; w1 = fg - fb; w2 = fb - fr; w3 = fr;
          } else if (fb >= fr && fr >= fg) {
            i1 = idx(0, 0, 1); i2 = idx(1, 0, 1);
            w0 = 1 - fb; w1 = fb - fr; w2 = fr - fg; w3 = fg;
          } else {
            i1 = idx(0, 0, 1); i2 = idx(0, 1, 1);
            w0 = 1 - fb; w1 = fb - fg; w2 = fg - fr; w3 = fr;
          }
          const i0 = idx(0, 0, 0); const i3 = idx(1, 1, 1);
          lr = w0 * data[i0]! + w1 * data[i1]! + w2 * data[i2]! + w3 * data[i3]!;
          lg = w0 * data[i0 + 1]! + w1 * data[i1 + 1]! + w2 * data[i2 + 1]! + w3 * data[i3 + 1]!;
          lb = w0 * data[i0 + 2]! + w1 * data[i1 + 2]! + w2 * data[i2 + 2]! + w3 * data[i3 + 2]!;
        }
        r += (clamp01(lr) - r) * lutIntensity;
        g += (clamp01(lg) - g) * lutIntensity;
        b += (clamp01(lb) - b) * lutIntensity;
      }
      if (hasUv && Math.abs(vigAmount) > EPS) {
        const dx = finite(uvx, 0.5) - 0.5;
        const dy = finite(uvy, 0.5) - 0.5;
        const dist = Math.sqrt(dx * dx + dy * dy) / Math.SQRT1_2;
        const t = smoothstep(vigMid, vigMid + vigFeather, dist);
        const factor = 1 - vigAmount * t;
        r *= factor; g *= factor; b *= factor;
      }
      out[0] = oR + (clamp01(r) * 255 - oR) * mix;
      out[1] = oG + (clamp01(g) * 255 - oG) * mix;
      out[2] = oB + (clamp01(b) * 255 - oB) * mix;
    },
  };
}

export interface GradeRgbaOptions62 {
  /** Run chroma keying first (alpha multiplied / checker preview). */
  chroma?: boolean;
  alphaPreview?: boolean;
  /** Per-pixel opacity (adjustment-layer mask); default constant opacity. */
  opacityAt?: (x: number, y: number) => number;
}

/**
 * Grade an RGBA buffer in place with the compiled pipeline. Pixel
 * results match the historical per-pixel loop (applyChromaPixel +
 * applyGradePixel with uv) after rounding; tests prove it.
 */
export function applyGradeRgba62(
  data: Uint8ClampedArray, width: number, height: number,
  grade: ColorGrade, opacity = 1, options: GradeRgbaOptions62 = {},
): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
    || data.length < width * height * 4) {
    throw new Error('applyGradeRgba62: أبعاد أو مخزن غير صالح (invalid frame)');
  }
  const compiled = compileGrade62(grade);
  const out: [number, number, number] = [0, 0, 0];
  const useChroma = options.chroma === true;
  for (let y = 0; y < height; y++) {
    const uvy = (y + 0.5) / height;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      let r = data[i]!; let g = data[i + 1]!; let b = data[i + 2]!;
      let keyAlpha = 1;
      if (useChroma) {
        const keyed = applyChromaPixel([r, g, b], grade.chroma);
        r = keyed[0]; g = keyed[1]; b = keyed[2]; keyAlpha = keyed[3];
      }
      const mix = options.opacityAt ? options.opacityAt(x, y) : opacity;
      compiled.apply(r, g, b, mix, (x + 0.5) / width, uvy, true, out);
      if (options.alphaPreview) {
        const checker = ((x >> 3) + (y >> 3)) % 2 === 0 ? 217 : 115;
        const a = keyAlpha * (data[i + 3]! / 255);
        data[i] = Math.round(checker + (out[0] - checker) * a);
        data[i + 1] = Math.round(checker + (out[1] - checker) * a);
        data[i + 2] = Math.round(checker + (out[2] - checker) * a);
        data[i + 3] = 255;
      } else {
        data[i] = Math.round(out[0]);
        data[i + 1] = Math.round(out[1]);
        data[i + 2] = Math.round(out[2]);
        if (useChroma) data[i + 3] = Math.round(data[i + 3]! * keyAlpha);
      }
    }
  }
}

/** 6.2 golden pixel-diff statistics (RGB channels, alpha ignored). */
export interface PixelDiffStats62 {
  mean: number; max: number; over8: number; pctOver8: number; samples: number;
}
export function pixelDiffStats62(
  a: Uint8ClampedArray, b: Uint8ClampedArray,
): PixelDiffStats62 {
  if (a.length !== b.length || a.length % 4 !== 0) {
    throw new Error('pixelDiffStats62: مخزنان غير متطابقين (buffer mismatch)');
  }
  let sum = 0; let max = 0; let over8 = 0; let samples = 0;
  for (let i = 0; i < a.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(a[i + c]! - b[i + c]!);
      sum += d; if (d > max) max = d; if (d > 8) over8++; samples++;
    }
  }
  return {
    mean: samples ? sum / samples : 0, max, over8,
    pctOver8: samples ? (over8 / samples) * 100 : 0, samples,
  };
}
