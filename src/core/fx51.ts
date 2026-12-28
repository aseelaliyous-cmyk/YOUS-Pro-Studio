/**
 * YOUS-PRO Studio 5.1 visual-effects core (pure, no I/O, no DOM).
 *
 * Everything here is a reference implementation the coordinator wires into
 * the model/scene/compositor/UI: clip pixel effects, skew/quad perspective,
 * layer parenting + camera parallax, text filters, motion/camera keyframe
 * presets, and template-rotation estimation for tracking. The free-path
 * mask lives in mask.ts next to the phase-6 rect/ellipse mask.
 *
 * Smoothness is an acceptance criterion, not an afterthought:
 * - Every pixel effect is O(width*height) with a small constant and, where a
 *   radius is involved (blur/glow), O(1) per pixel regardless of radius
 *   (separable sliding-window box blur), so dragging a slider never changes
 *   the frame cost class. No per-pixel allocations in hot loops; each effect
 *   allocates at most two frame buffers.
 * - Defaults are tuned to look good the moment an effect is enabled, and
 *   slider ranges stop before results turn ugly (see FX_LIMITS).
 * - FxFrameCache gives the compositor an LRU for static-layer results.
 * - tests/fx51.test.ts measures a 640x360 frame through several effects at
 *   once and prints the time; keep that number in the low tens of ms.
 *
 * Pixel conventions: RGBA, top-down rows, Uint8ClampedArray, straight
 * (non-premultiplied) alpha. Effects never mutate their input and return a
 * fresh buffer. Alpha is preserved by sharpen/glow/grain/chromatic (they
 * are color effects); blur and pixelate average alpha like any channel.
 */
import type { Keyframe, KeyframeTrack } from './keyframes.js';
import { validateGrayFrame, type GrayFrame } from './motion.js';

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;
const clamp01 = (v: number): number => clamp(v, 0, 1);
const finiteOr = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

// ---------------------------------------------------------------------------
// 1. Clip pixel effects: blur / sharpen / glow / grain / chromatic / pixelate
// ---------------------------------------------------------------------------

export interface BlurEffect { enabled: boolean; /** Box-blur radius, px. */ radiusPx: number; }
export interface SharpenEffect { enabled: boolean; /** 0 = none, ~0.6 tasteful, 2 = crunchy. */ amount: number; }
export interface GlowEffect {
  enabled: boolean;
  /** Blur radius of the glow layer, px. */
  radiusPx: number;
  /** Screen-blend strength of the glow layer. */
  intensity: number;
  /** Luma threshold 0..1; only brighter pixels bloom. */
  threshold: number;
}
export interface GrainEffect {
  enabled: boolean;
  /** 0..0.8; ~0.12 is subtle film grain. */
  amount: number;
  /** Grain cell size, px (1 = per-pixel). */
  sizePx: number;
  /** Deterministic seed; same seed+frame => same grain, always. */
  seed: number;
  /** True = luminance grain; false = per-channel color grain. */
  monochrome: boolean;
}
export interface ChromaticEffect {
  enabled: boolean;
  /** Red/blue separation, px. ~3 is a gentle fringe. */
  shiftPx: number;
  /** Direction of the red shift, degrees (0 = right, y-down clockwise). */
  angleDeg: number;
}
export interface PixelateEffect { enabled: boolean; /** Block size, px (1 = off). */ blockSizePx: number; }

/** 6.1 directional (motion) blur: box average along a straight line. */
export interface DirectionalBlurEffect {
  enabled: boolean;
  /** Direction of the smear, degrees (0 = right, y-down clockwise). */
  angleDeg: number;
  /** Half-length of the smear, px (0 = off). */
  distancePx: number;
}
/** 6.1 lens distortion: radial remap r' = r(1+strength*r^2)/zoom,
 *  r in units of half the smaller frame dimension. strength > 0 samples
 *  farther out (pincushion look), < 0 samples inward (barrel look). */
export interface LensEffect {
  enabled: boolean;
  strength: number; // -1..1
  zoom: number; // 0.5..2
}
/** 6.1 noise: mix toward deterministic random gray/color per cell.
 *  Distinct from grain (additive luminance swing): amount 1 replaces the
 *  picture with static. Same seed+frame determinism as grain. */
export interface NoiseEffect {
  enabled: boolean;
  amount: number; // 0..1 mix
  sizePx: number; // cell size 1..16
  seed: number; // uint32
  monochrome: boolean;
}
/** 6.1 distortion: 'wave' offsets perpendicular to angleDeg by
 *  amount*sin(2pi*along/wavelength); 'swirl' rotates around the centre
 *  by amount degrees with a smooth radial falloff. amount is px for
 *  wave, degrees for swirl. */
export interface DistortionEffect {
  enabled: boolean;
  mode: 'wave' | 'swirl';
  amount: number; // -180..180 (px | deg by mode)
  wavelengthPx: number; // wave only, 8..512
  angleDeg: number; // wave direction
}

export type EffectId61 =
  | 'pixelate' | 'blur' | 'directionalBlur' | 'lens' | 'distortion'
  | 'sharpen' | 'chromatic' | 'glow' | 'noise' | 'grain';

/** Default application order. The relative order of the six pre-6.1
 *  effects is unchanged (pixelate, blur, sharpen, chromatic, glow,
 *  grain); the 6.1 effects slot into the structure/detail/light flow. */
export const DEFAULT_EFFECT_ORDER61: readonly EffectId61[] = [
  'pixelate', 'blur', 'directionalBlur', 'lens', 'distortion',
  'sharpen', 'chromatic', 'glow', 'noise', 'grain',
];
export const EFFECT_IDS61: readonly EffectId61[] = DEFAULT_EFFECT_ORDER61;

export interface ClipEffects {
  blur: BlurEffect;
  sharpen: SharpenEffect;
  glow: GlowEffect;
  grain: GrainEffect;
  chromatic: ChromaticEffect;
  pixelate: PixelateEffect;
  /** 6.1 optional groups: absent = disabled with tuned defaults, so
   *  pre-6.1 projects load and render unchanged. */
  directionalBlur?: DirectionalBlurEffect;
  lens?: LensEffect;
  noise?: NoiseEffect;
  distortion?: DistortionEffect;
  /** 6.1 application order (subset allowed; missing ids keep their
   *  default relative position after the listed ones). Absent = default. */
  effectOrder?: EffectId61[];
}

/** Resolve a (possibly partial) effectOrder into a full permutation. */
export function resolveEffectOrder61(
  order?: readonly EffectId61[] | null,
): EffectId61[] {
  const out: EffectId61[] = [];
  if (Array.isArray(order)) {
    for (const id of order) {
      if ((EFFECT_IDS61 as readonly string[]).includes(id) && !out.includes(id)) {
        out.push(id);
      }
    }
  }
  for (const id of DEFAULT_EFFECT_ORDER61) if (!out.includes(id)) out.push(id);
  return out;
}

/** True when the stored order differs from the default permutation. */
export function hasCustomEffectOrder61(fx: ClipEffects): boolean {
  if (!fx.effectOrder) return false;
  const resolved = resolveEffectOrder61(fx.effectOrder);
  return resolved.some((id, i) => id !== DEFAULT_EFFECT_ORDER61[i]);
}

/** Ids of effects currently switched on (for summaries/UI). */
export function enabledEffectIds61(fx: ClipEffects): EffectId61[] {
  const e = normalizeClipEffects(fx);
  return resolveEffectOrder61(e.effectOrder).filter((id) => {
    switch (id) {
      case 'blur': return e.blur.enabled && e.blur.radiusPx > 0;
      case 'sharpen': return e.sharpen.enabled && e.sharpen.amount > 0;
      case 'glow': return e.glow.enabled && e.glow.intensity > 0;
      case 'grain': return e.grain.enabled && e.grain.amount > 0;
      case 'chromatic': return e.chromatic.enabled && e.chromatic.shiftPx > 0;
      case 'pixelate': return e.pixelate.enabled && e.pixelate.blockSizePx > 1;
      case 'directionalBlur':
        return Boolean(e.directionalBlur?.enabled && e.directionalBlur.distancePx > 0);
      case 'lens':
        return Boolean(e.lens?.enabled
          && (e.lens.strength !== 0 || e.lens.zoom !== 1));
      case 'noise': return Boolean(e.noise?.enabled && e.noise.amount > 0);
      case 'distortion':
        return Boolean(e.distortion?.enabled && e.distortion.amount !== 0);
    }
  });
}

/** Deep clone through normalize (drops unknown fields, keeps absence). */
export function cloneClipEffects61(fx: ClipEffects): ClipEffects {
  return JSON.parse(JSON.stringify(normalizeClipEffects(fx))) as ClipEffects;
}

/** Slider ranges. Maxima stop before results turn ugly or slow. */
export const FX_LIMITS = {
  blurRadiusPx: { min: 0, max: 48 },
  sharpenAmount: { min: 0, max: 2 },
  glowRadiusPx: { min: 1, max: 64 },
  glowIntensity: { min: 0, max: 1.5 },
  glowThreshold: { min: 0, max: 0.95 },
  grainAmount: { min: 0, max: 0.8 },
  grainSizePx: { min: 1, max: 8 },
  chromaticShiftPx: { min: 0, max: 24 },
  pixelateBlockPx: { min: 1, max: 96 },
  directionalDistancePx: { min: 0, max: 64 },
  lensStrength: { min: -1, max: 1 },
  lensZoom: { min: 0.5, max: 2 },
  noiseAmount: { min: 0, max: 1 },
  noiseSizePx: { min: 1, max: 16 },
  distortionAmount: { min: -180, max: 180 },
  distortionWavelengthPx: { min: 8, max: 512 },
} as const;

export function defaultDirectionalBlur61(): DirectionalBlurEffect {
  return { enabled: false, angleDeg: 0, distancePx: 12 };
}
export function defaultLens61(): LensEffect {
  return { enabled: false, strength: 0.35, zoom: 1 };
}
export function defaultNoise61(): NoiseEffect {
  return { enabled: false, amount: 0.25, sizePx: 1, seed: 987654321, monochrome: true };
}
export function defaultDistortion61(): DistortionEffect {
  return { enabled: false, mode: 'wave', amount: 8, wavelengthPx: 96, angleDeg: 0 };
}

/** All effects off, but each pre-tuned to look good when switched on. */
export function defaultClipEffects(): ClipEffects {
  return {
    blur: { enabled: false, radiusPx: 6 },
    sharpen: { enabled: false, amount: 0.6 },
    glow: { enabled: false, radiusPx: 14, intensity: 0.7, threshold: 0.6 },
    grain: { enabled: false, amount: 0.12, sizePx: 1, seed: 123456789, monochrome: true },
    chromatic: { enabled: false, shiftPx: 3, angleDeg: 0 },
    pixelate: { enabled: false, blockSizePx: 8 },
  };
}

type PartialEffects = {
  [K in Exclude<keyof ClipEffects, 'effectOrder'>]?: Partial<NonNullable<ClipEffects[K]>>;
} & { effectOrder?: EffectId61[] };

/**
 * Coerce untrusted/partial input into a complete, in-range ClipEffects.
 * Non-finite numbers fall back to the tuned defaults; out-of-range numbers
 * clamp to FX_LIMITS; unknown fields are dropped.
 */
export function normalizeClipEffects(input?: PartialEffects | null): ClipEffects {
  const d = defaultClipEffects();
  if (!input || typeof input !== 'object') return d;
  const b = input.blur ?? {};
  const s = input.sharpen ?? {};
  const g = input.glow ?? {};
  const gr = input.grain ?? {};
  const c = input.chromatic ?? {};
  const p = input.pixelate ?? {};
  return {
    blur: {
      enabled: b.enabled === true,
      radiusPx: clamp(finiteOr(b.radiusPx, d.blur.radiusPx),
        FX_LIMITS.blurRadiusPx.min, FX_LIMITS.blurRadiusPx.max),
    },
    sharpen: {
      enabled: s.enabled === true,
      amount: clamp(finiteOr(s.amount, d.sharpen.amount),
        FX_LIMITS.sharpenAmount.min, FX_LIMITS.sharpenAmount.max),
    },
    glow: {
      enabled: g.enabled === true,
      radiusPx: clamp(finiteOr(g.radiusPx, d.glow.radiusPx),
        FX_LIMITS.glowRadiusPx.min, FX_LIMITS.glowRadiusPx.max),
      intensity: clamp(finiteOr(g.intensity, d.glow.intensity),
        FX_LIMITS.glowIntensity.min, FX_LIMITS.glowIntensity.max),
      threshold: clamp(finiteOr(g.threshold, d.glow.threshold),
        FX_LIMITS.glowThreshold.min, FX_LIMITS.glowThreshold.max),
    },
    grain: {
      enabled: gr.enabled === true,
      amount: clamp(finiteOr(gr.amount, d.grain.amount),
        FX_LIMITS.grainAmount.min, FX_LIMITS.grainAmount.max),
      sizePx: Math.round(clamp(finiteOr(gr.sizePx, d.grain.sizePx),
        FX_LIMITS.grainSizePx.min, FX_LIMITS.grainSizePx.max)),
      seed: (finiteOr(gr.seed, d.grain.seed) >>> 0),
      monochrome: gr.monochrome !== false,
    },
    chromatic: {
      enabled: c.enabled === true,
      shiftPx: clamp(finiteOr(c.shiftPx, d.chromatic.shiftPx),
        FX_LIMITS.chromaticShiftPx.min, FX_LIMITS.chromaticShiftPx.max),
      angleDeg: ((finiteOr(c.angleDeg, d.chromatic.angleDeg) % 360) + 360) % 360,
    },
    pixelate: {
      enabled: p.enabled === true,
      blockSizePx: Math.round(clamp(finiteOr(p.blockSizePx, d.pixelate.blockSizePx),
        FX_LIMITS.pixelateBlockPx.min, FX_LIMITS.pixelateBlockPx.max)),
    },
    // 6.1 groups stay absent when absent (neutral), filled when present.
    ...(input.directionalBlur ? {
      directionalBlur: {
        enabled: input.directionalBlur.enabled === true,
        angleDeg: ((finiteOr(input.directionalBlur.angleDeg, 0) % 360) + 360) % 360,
        distancePx: clamp(finiteOr(input.directionalBlur.distancePx, 12),
          FX_LIMITS.directionalDistancePx.min, FX_LIMITS.directionalDistancePx.max),
      },
    } : {}),
    ...(input.lens ? {
      lens: {
        enabled: input.lens.enabled === true,
        strength: clamp(finiteOr(input.lens.strength, 0.35),
          FX_LIMITS.lensStrength.min, FX_LIMITS.lensStrength.max),
        zoom: clamp(finiteOr(input.lens.zoom, 1),
          FX_LIMITS.lensZoom.min, FX_LIMITS.lensZoom.max),
      },
    } : {}),
    ...(input.noise ? {
      noise: {
        enabled: input.noise.enabled === true,
        amount: clamp(finiteOr(input.noise.amount, 0.25),
          FX_LIMITS.noiseAmount.min, FX_LIMITS.noiseAmount.max),
        sizePx: Math.round(clamp(finiteOr(input.noise.sizePx, 1),
          FX_LIMITS.noiseSizePx.min, FX_LIMITS.noiseSizePx.max)),
        seed: (finiteOr(input.noise.seed, 987654321) >>> 0),
        monochrome: input.noise.monochrome !== false,
      },
    } : {}),
    ...(input.distortion ? {
      distortion: {
        enabled: input.distortion.enabled === true,
        mode: input.distortion.mode === 'swirl' ? 'swirl' as const : 'wave' as const,
        amount: clamp(finiteOr(input.distortion.amount, 8),
          FX_LIMITS.distortionAmount.min, FX_LIMITS.distortionAmount.max),
        wavelengthPx: clamp(finiteOr(input.distortion.wavelengthPx, 96),
          FX_LIMITS.distortionWavelengthPx.min, FX_LIMITS.distortionWavelengthPx.max),
        angleDeg: ((finiteOr(input.distortion.angleDeg, 0) % 360) + 360) % 360,
      },
    } : {}),
    ...(Array.isArray(input.effectOrder)
      ? { effectOrder: resolveEffectOrder61(input.effectOrder) } : {}),
  };
}

/** Structural validation for the document validator; [] means valid. */
export function validateClipEffects(fx: unknown): string[] {
  if (fx === null || typeof fx !== 'object') return ['clip effects: expected an object'];
  const errors: string[] = [];
  const e = fx as Record<string, Record<string, unknown> | undefined>;
  const check = (
    group: string, field: string, min: number, max: number,
  ): void => {
    const g = e[group];
    if (g === null || typeof g !== 'object') {
      errors.push(`clip effects: ${group} must be an object`);
      return;
    }
    if (typeof g.enabled !== 'boolean') errors.push(`clip effects: ${group}.enabled must be a boolean`);
    const v = g[field];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
      errors.push(`clip effects: ${group}.${field} must be within ${min}..${max}`);
    }
  };
  check('blur', 'radiusPx', FX_LIMITS.blurRadiusPx.min, FX_LIMITS.blurRadiusPx.max);
  check('sharpen', 'amount', FX_LIMITS.sharpenAmount.min, FX_LIMITS.sharpenAmount.max);
  check('glow', 'radiusPx', FX_LIMITS.glowRadiusPx.min, FX_LIMITS.glowRadiusPx.max);
  check('glow', 'intensity', FX_LIMITS.glowIntensity.min, FX_LIMITS.glowIntensity.max);
  check('glow', 'threshold', FX_LIMITS.glowThreshold.min, FX_LIMITS.glowThreshold.max);
  check('grain', 'amount', FX_LIMITS.grainAmount.min, FX_LIMITS.grainAmount.max);
  check('grain', 'sizePx', FX_LIMITS.grainSizePx.min, FX_LIMITS.grainSizePx.max);
  check('chromatic', 'shiftPx', FX_LIMITS.chromaticShiftPx.min, FX_LIMITS.chromaticShiftPx.max);
  check('pixelate', 'blockSizePx', FX_LIMITS.pixelateBlockPx.min, FX_LIMITS.pixelateBlockPx.max);
  const grain = e.grain;
  if (grain && typeof grain === 'object') {
    if (!Number.isInteger(grain.seed) || (grain.seed as number) < 0
      || (grain.seed as number) > 0xffffffff) {
      errors.push('clip effects: grain.seed must be a uint32');
    }
    if (typeof grain.monochrome !== 'boolean') {
      errors.push('clip effects: grain.monochrome must be a boolean');
    }
  }
  const chromatic = e.chromatic;
  if (chromatic && typeof chromatic === 'object'
    && (typeof chromatic.angleDeg !== 'number' || !Number.isFinite(chromatic.angleDeg))) {
    errors.push('clip effects: chromatic.angleDeg must be finite');
  }
  // 6.1 optional groups: absent is valid; present must be complete/bounded.
  const opt = (
    group: string, nums: [string, number, number][],
  ): Record<string, unknown> | null => {
    const g = (e as Record<string, unknown>)[group];
    if (g === undefined) return null;
    if (g === null || typeof g !== 'object' || Array.isArray(g)) {
      errors.push(`clip effects: ${group} must be an object`);
      return null;
    }
    const rec = g as Record<string, unknown>;
    if (typeof rec.enabled !== 'boolean') {
      errors.push(`clip effects: ${group}.enabled must be a boolean`);
    }
    for (const [field, lo, hi] of nums) {
      const v = rec[field];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) {
        errors.push(`clip effects: ${group}.${field} must be within ${lo}..${hi}`);
      }
    }
    return rec;
  };
  opt('directionalBlur', [
    ['angleDeg', -3600, 3600],
    ['distancePx', FX_LIMITS.directionalDistancePx.min, FX_LIMITS.directionalDistancePx.max],
  ]);
  opt('lens', [
    ['strength', FX_LIMITS.lensStrength.min, FX_LIMITS.lensStrength.max],
    ['zoom', FX_LIMITS.lensZoom.min, FX_LIMITS.lensZoom.max],
  ]);
  const noise = opt('noise', [
    ['amount', FX_LIMITS.noiseAmount.min, FX_LIMITS.noiseAmount.max],
    ['sizePx', FX_LIMITS.noiseSizePx.min, FX_LIMITS.noiseSizePx.max],
  ]);
  if (noise) {
    if (!Number.isInteger(noise.seed) || (noise.seed as number) < 0
      || (noise.seed as number) > 0xffffffff) {
      errors.push('clip effects: noise.seed must be a uint32');
    }
    if (typeof noise.monochrome !== 'boolean') {
      errors.push('clip effects: noise.monochrome must be a boolean');
    }
  }
  const distortion = opt('distortion', [
    ['amount', FX_LIMITS.distortionAmount.min, FX_LIMITS.distortionAmount.max],
    ['wavelengthPx', FX_LIMITS.distortionWavelengthPx.min,
      FX_LIMITS.distortionWavelengthPx.max],
    ['angleDeg', -3600, 3600],
  ]);
  if (distortion && distortion.mode !== 'wave' && distortion.mode !== 'swirl') {
    errors.push("clip effects: distortion.mode must be 'wave' or 'swirl'");
  }
  const order = (e as Record<string, unknown>).effectOrder;
  if (order !== undefined) {
    if (!Array.isArray(order) || order.length > EFFECT_IDS61.length
      || order.some((id) => !(EFFECT_IDS61 as readonly unknown[]).includes(id))
      || new Set(order).size !== order.length) {
      errors.push('clip effects: effectOrder must be unique known effect ids');
    }
  }
  return errors;
}

/** True when applying these effects would return the frame unchanged. */
export function isIdentityClipEffects(fx: ClipEffects): boolean {
  return enabledEffectIds61(fx).length === 0;
}

/** Hard frame-size cap for CPU pixel work (4096x4096). */
export const MAX_FX_PIXELS = 4096 * 4096;

function checkFrame(data: Uint8ClampedArray, width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`fx: width/height must be positive integers, got ${width}x${height}`);
  }
  if (width * height > MAX_FX_PIXELS) {
    throw new RangeError(`fx: frame ${width}x${height} exceeds ${MAX_FX_PIXELS} pixels`);
  }
  if (data.length !== width * height * 4) {
    throw new RangeError(
      `fx: RGBA data length ${data.length} does not match ${width}x${height}`,
    );
  }
}

/**
 * Separable sliding-window box blur: O(w*h) for any radius, edge-clamped.
 * Two passes (horizontal, vertical) approximate a Gaussian well enough for
 * preview/glow; run twice for a softer falloff if a caller wants it.
 */
export function boxBlurRgba(
  data: Uint8ClampedArray, width: number, height: number, radiusPx: number,
): Uint8ClampedArray {
  checkFrame(data, width, height);
  const radius = Math.round(clamp(finiteOr(radiusPx, 0), 0, 256));
  if (radius === 0) return new Uint8ClampedArray(data);
  const tmp = new Float32Array(data.length);
  const out = new Uint8ClampedArray(data.length);
  const invWindow = 1 / (radius * 2 + 1);
  const lastX = width - 1;
  const lastY = height - 1;
  // Horizontal pass into tmp, all four channels in one sliding window.
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    let sr = 0, sg = 0, sb = 0, sa = 0;
    for (let i = -radius; i <= radius; i++) {
      const idx = row + (i < 0 ? 0 : i > lastX ? lastX : i) * 4;
      sr += data[idx]!; sg += data[idx + 1]!; sb += data[idx + 2]!; sa += data[idx + 3]!;
    }
    for (let x = 0; x < width; x++) {
      const idx = row + x * 4;
      tmp[idx] = sr * invWindow;
      tmp[idx + 1] = sg * invWindow;
      tmp[idx + 2] = sb * invWindow;
      tmp[idx + 3] = sa * invWindow;
      const leaveX = x - radius;
      const enterX = x + radius + 1;
      const leave = row + (leaveX < 0 ? 0 : leaveX) * 4;
      const enter = row + (enterX > lastX ? lastX : enterX) * 4;
      sr += data[enter]! - data[leave]!;
      sg += data[enter + 1]! - data[leave + 1]!;
      sb += data[enter + 2]! - data[leave + 2]!;
      sa += data[enter + 3]! - data[leave + 3]!;
    }
  }
  // Vertical pass into out.
  const stride = width * 4;
  for (let x = 0; x < width; x++) {
    const col = x * 4;
    let sr = 0, sg = 0, sb = 0, sa = 0;
    for (let i = -radius; i <= radius; i++) {
      const idx = (i < 0 ? 0 : i > lastY ? lastY : i) * stride + col;
      sr += tmp[idx]!; sg += tmp[idx + 1]!; sb += tmp[idx + 2]!; sa += tmp[idx + 3]!;
    }
    for (let y = 0; y < height; y++) {
      const idx = y * stride + col;
      out[idx] = sr * invWindow;
      out[idx + 1] = sg * invWindow;
      out[idx + 2] = sb * invWindow;
      out[idx + 3] = sa * invWindow;
      const leaveY = y - radius;
      const enterY = y + radius + 1;
      const leave = (leaveY < 0 ? 0 : leaveY) * stride + col;
      const enter = (enterY > lastY ? lastY : enterY) * stride + col;
      sr += tmp[enter]! - tmp[leave]!;
      sg += tmp[enter + 1]! - tmp[leave + 1]!;
      sb += tmp[enter + 2]! - tmp[leave + 2]!;
      sa += tmp[enter + 3]! - tmp[leave + 3]!;
    }
  }
  return out;
}

/**
 * 6.1 Gaussian approximation: three box passes whose radii sum (in
 * squares) to radius^2, so total variance matches the old single box of
 * the same radius while the kernel shape is far closer to a Gaussian
 * (no hard square edge on impulses). Still O(w*h) via sliding windows.
 */
export function gaussianBlurRgba(
  data: Uint8ClampedArray, width: number, height: number, radiusPx: number,
): Uint8ClampedArray {
  checkFrame(data, width, height);
  const radius = clamp(finiteOr(radiusPx, 0), 0, 256);
  if (radius < 0.5) return boxBlurRgba(data, width, height, radius);
  const base = Math.max(1, Math.round(radius / Math.sqrt(3)));
  const rest = Math.max(0, radius * radius - 2 * base * base);
  const third = Math.max(1, Math.round(Math.sqrt(rest)));
  let cur = boxBlurRgba(data, width, height, base);
  cur = boxBlurRgba(cur, width, height, base);
  cur = boxBlurRgba(cur, width, height, third);
  return cur;
}

/** Cross-kernel sharpen: center 1+4a, orthogonal neighbors -a. Alpha kept. */
export function sharpenRgba(
  data: Uint8ClampedArray, width: number, height: number, amount: number,
): Uint8ClampedArray {
  checkFrame(data, width, height);
  const a = clamp(finiteOr(amount, 0), 0, 4);
  const out = new Uint8ClampedArray(data);
  if (a === 0) return out;
  const stride = width * 4;
  for (let y = 0; y < height; y++) {
    const yUp = Math.max(0, y - 1) * stride;
    const yDown = Math.min(height - 1, y + 1) * stride;
    const yRow = y * stride;
    for (let x = 0; x < width; x++) {
      const i = yRow + x * 4;
      const left = yRow + Math.max(0, x - 1) * 4;
      const right = yRow + Math.min(width - 1, x + 1) * 4;
      for (let ch = 0; ch < 3; ch++) {
        out[i + ch] = data[i + ch]! * (1 + 4 * a)
          - a * (data[left + ch]! + data[right + ch]!
            + data[yUp + x * 4 + ch]! + data[yDown + x * 4 + ch]!);
      }
    }
  }
  return out;
}

/**
 * Bloom: bright-pass (soft threshold on luma) -> box blur -> screen blend.
 * Screen blending can only brighten, so glow never muddies dark areas.
 */
export function glowRgba(
  data: Uint8ClampedArray, width: number, height: number,
  opts: { radiusPx: number; intensity: number; threshold: number },
): Uint8ClampedArray {
  checkFrame(data, width, height);
  const intensity = clamp(finiteOr(opts.intensity, 0), 0, 4);
  if (intensity === 0) return new Uint8ClampedArray(data);
  const threshold = clamp(finiteOr(opts.threshold, 0.6), 0, 0.99);
  const bright = new Uint8ClampedArray(data.length);
  const span = 1 - threshold;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!;
    const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) * (1 / 255);
    const k = clamp01((luma - threshold) / span);
    bright[i] = r * k;
    bright[i + 1] = g * k;
    bright[i + 2] = b * k;
    bright[i + 3] = 255;
  }
  // Two box passes = smoother, more Gaussian-like falloff, still O(n).
  const blurred = boxBlurRgba(
    boxBlurRgba(bright, width, height, opts.radiusPx),
    width, height, Math.max(1, Math.round(opts.radiusPx / 2)),
  );
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    for (let ch = 0; ch < 3; ch++) {
      const base = data[i + ch]!;
      const glow = Math.min(255, blurred[i + ch]! * intensity);
      out[i + ch] = 255 - (255 - base) * (255 - glow) * (1 / 255);
    }
    out[i + 3] = data[i + 3]!;
  }
  return out;
}

/** Integer hash -> [-1, 1). Deterministic across runs/platforms. */
function hashNoise(seed: number, frame: number, x: number, y: number, ch: number): number {
  let h = (seed >>> 0)
    ^ Math.imul(frame | 0, 0x9e3779b1)
    ^ Math.imul(x | 0, 0x85ebca6b)
    ^ Math.imul(y | 0, 0xc2b2ae35)
    ^ Math.imul(ch | 0, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  h ^= h >>> 15;
  return ((h >>> 0) / 0x80000000) - 1;
}

/**
 * Deterministic film grain. Same (seed, frame) always yields the same
 * pattern, so preview, export and re-renders agree; advancing `frame`
 * animates it. Amount 1 would swing +/-128 levels; the slider caps at 0.8.
 */
export function grainRgba(
  data: Uint8ClampedArray, width: number, height: number,
  opts: { amount: number; sizePx?: number; seed?: number; frame?: number; monochrome?: boolean },
): Uint8ClampedArray {
  checkFrame(data, width, height);
  const amount = clamp(finiteOr(opts.amount, 0), 0, 1);
  const out = new Uint8ClampedArray(data);
  if (amount === 0) return out;
  const size = Math.max(1, Math.round(finiteOr(opts.sizePx ?? 1, 1)));
  const seed = (opts.seed ?? 1) >>> 0;
  const frame = Math.trunc(finiteOr(opts.frame ?? 0, 0));
  const mono = opts.monochrome !== false;
  const swing = amount * 128;
  // One xorshift32 stream per (cell row, channel), seeded by a strong hash
  // of seed+frame+row: a few ops per pixel instead of a full hash, still
  // fully deterministic and decorrelated between rows/frames.
  const cellsX = Math.ceil(width / size);
  const rowNoise = new Float32Array(cellsX * 3);
  for (let cy = 0; cy * size < height; cy++) {
    const channels = mono ? 1 : 3;
    for (let ch = 0; ch < channels; ch++) {
      let state = (Math.imul(seed ^ Math.imul(frame, 0x9e3779b1), 0x85ebca6b)
        ^ Math.imul(cy + 1, 0xc2b2ae35) ^ Math.imul(ch + 1, 0x27d4eb2f)) >>> 0;
      if (state === 0) state = 0x2545f491;
      for (let cx = 0; cx < cellsX; cx++) {
        state ^= state << 13; state >>>= 0;
        state ^= state >>> 17;
        state ^= state << 5; state >>>= 0;
        rowNoise[cx * 3 + ch] = ((state / 0x80000000) - 1) * swing;
      }
    }
    const yEnd = Math.min(height, (cy + 1) * size);
    for (let y = cy * size; y < yEnd; y++) {
      let i = y * width * 4;
      for (let x = 0; x < width; x++, i += 4) {
        const cell = Math.floor(x / size) * 3;
        if (mono) {
          const n = rowNoise[cell]!;
          out[i] = data[i]! + n;
          out[i + 1] = data[i + 1]! + n;
          out[i + 2] = data[i + 2]! + n;
        } else {
          out[i] = data[i]! + rowNoise[cell]!;
          out[i + 1] = data[i + 1]! + rowNoise[cell + 1]!;
          out[i + 2] = data[i + 2]! + rowNoise[cell + 2]!;
        }
      }
    }
  }
  return out;
}

/**
 * Chromatic aberration: red sampled at +shift along the angle, blue at
 * -shift, green/alpha untouched. Bilinear sampling keeps sub-pixel shifts
 * smooth while a slider drags (no stair-stepping).
 */
export function chromaticRgba(
  data: Uint8ClampedArray, width: number, height: number,
  opts: { shiftPx: number; angleDeg?: number },
): Uint8ClampedArray {
  checkFrame(data, width, height);
  const shift = clamp(finiteOr(opts.shiftPx, 0), -64, 64);
  const out = new Uint8ClampedArray(data);
  if (shift === 0) return out;
  const rad = (finiteOr(opts.angleDeg ?? 0, 0) * Math.PI) / 180;
  const dx = Math.cos(rad) * shift;
  const dy = Math.sin(rad) * shift;
  const lastX = width - 1;
  const lastY = height - 1;
  // Inlined bilinear for the two shifted channels (hot loop, no calls).
  const sample = (sx: number, sy: number, ch: number): number => {
    const cx = sx < 0 ? 0 : sx > lastX ? lastX : sx;
    const cy = sy < 0 ? 0 : sy > lastY ? lastY : sy;
    const x0 = Math.floor(cx), y0 = Math.floor(cy);
    const x1 = x0 < lastX ? x0 + 1 : lastX;
    const y1 = y0 < lastY ? y0 + 1 : lastY;
    const fx = cx - x0, fy = cy - y0;
    const i00 = (y0 * width + x0) * 4 + ch;
    const i10 = (y0 * width + x1) * 4 + ch;
    const i01 = (y1 * width + x0) * 4 + ch;
    const i11 = (y1 * width + x1) * 4 + ch;
    return (data[i00]! * (1 - fx) + data[i10]! * fx) * (1 - fy)
      + (data[i01]! * (1 - fx) + data[i11]! * fx) * fy;
  };
  // The shift is constant, so bilinear weights and integer offsets are too:
  // the interior is a fixed 4-tap filter per channel, borders use sample().
  const taps = (ox: number, oy: number): {
    ix: number; iy: number; w00: number; w10: number; w01: number; w11: number;
  } => {
    const ix = Math.floor(ox), iy = Math.floor(oy);
    const fx = ox - ix, fy = oy - iy;
    return {
      ix, iy,
      w00: (1 - fx) * (1 - fy), w10: fx * (1 - fy),
      w01: (1 - fx) * fy, w11: fx * fy,
    };
  };
  const red = taps(dx, dy);
  const blue = taps(-dx, -dy);
  const marginX = Math.ceil(Math.abs(dx)) + 1;
  const marginY = Math.ceil(Math.abs(dy)) + 1;
  const stride = width * 4;
  for (let y = 0; y < height; y++) {
    let i = y * stride;
    const interiorY = y >= marginY && y < height - marginY;
    for (let x = 0; x < width; x++, i += 4) {
      if (interiorY && x >= marginX && x < width - marginX) {
        const rBase = i + red.iy * stride + red.ix * 4;
        out[i] = data[rBase]! * red.w00 + data[rBase + 4]! * red.w10
          + data[rBase + stride]! * red.w01 + data[rBase + stride + 4]! * red.w11;
        const bBase = i + blue.iy * stride + blue.ix * 4 + 2;
        out[i + 2] = data[bBase]! * blue.w00 + data[bBase + 4]! * blue.w10
          + data[bBase + stride]! * blue.w01 + data[bBase + stride + 4]! * blue.w11;
      } else {
        out[i] = sample(x + dx, y + dy, 0);
        out[i + 2] = sample(x - dx, y - dy, 2);
      }
    }
  }
  return out;
}

/** Block-average pixelate (alpha averaged too, so edges stay honest). */
export function pixelateRgba(
  data: Uint8ClampedArray, width: number, height: number, blockSizePx: number,
): Uint8ClampedArray {
  checkFrame(data, width, height);
  const block = Math.max(1, Math.round(finiteOr(blockSizePx, 1)));
  const out = new Uint8ClampedArray(data.length);
  if (block === 1) { out.set(data); return out; }
  for (let by = 0; by < height; by += block) {
    const yEnd = Math.min(height, by + block);
    for (let bx = 0; bx < width; bx += block) {
      const xEnd = Math.min(width, bx + block);
      let r = 0, g = 0, b = 0, a = 0;
      for (let y = by; y < yEnd; y++) {
        let i = (y * width + bx) * 4;
        for (let x = bx; x < xEnd; x++, i += 4) {
          r += data[i]!; g += data[i + 1]!; b += data[i + 2]!; a += data[i + 3]!;
        }
      }
      const n = (xEnd - bx) * (yEnd - by);
      r /= n; g /= n; b /= n; a /= n;
      for (let y = by; y < yEnd; y++) {
        let i = (y * width + bx) * 4;
        for (let x = bx; x < xEnd; x++, i += 4) {
          out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = a;
        }
      }
    }
  }
  return out;
}

/** Bilinear sample of all 4 channels, edge-clamped. */
function sampleBilinear61(
  data: Uint8ClampedArray, width: number, height: number,
  sx: number, sy: number, out: Float32Array,
): void {
  const cx = clamp(sx, 0, width - 1);
  const cy = clamp(sy, 0, height - 1);
  const x0 = Math.floor(cx), y0 = Math.floor(cy);
  const x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1);
  const fx = cx - x0, fy = cy - y0;
  for (let ch = 0; ch < 4; ch++) {
    const i00 = (y0 * width + x0) * 4 + ch;
    const i10 = (y0 * width + x1) * 4 + ch;
    const i01 = (y1 * width + x0) * 4 + ch;
    const i11 = (y1 * width + x1) * 4 + ch;
    out[ch] = (data[i00]! * (1 - fx) + data[i10]! * fx) * (1 - fy)
      + (data[i01]! * (1 - fx) + data[i11]! * fx) * fy;
  }
}

/** 6.1 directional blur: average of bilinear taps along the angle line,
 *  tap spacing <= 1px so the smear has no banding. Alpha averaged too. */
export function directionalBlurRgba(
  data: Uint8ClampedArray, width: number, height: number,
  opts: { angleDeg?: number; distancePx: number },
): Uint8ClampedArray {
  checkFrame(data, width, height);
  const dist = clamp(finiteOr(opts.distancePx, 0), 0, 256);
  const out = new Uint8ClampedArray(data.length);
  if (dist < 0.5) { out.set(data); return out; }
  const rad = (finiteOr(opts.angleDeg ?? 0, 0) * Math.PI) / 180;
  const dx = Math.cos(rad), dy = Math.sin(rad);
  const taps = Math.min(129, Math.max(3, Math.round(dist * 2) + 1));
  const px = new Float32Array(4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let t = 0; t < taps; t++) {
        const k = (t / (taps - 1) - 0.5) * 2 * dist;
        sampleBilinear61(data, width, height, x + dx * k, y + dy * k, px);
        r += px[0]!; g += px[1]!; b += px[2]!; a += px[3]!;
      }
      const i = (y * width + x) * 4;
      out[i] = r / taps; out[i + 1] = g / taps;
      out[i + 2] = b / taps; out[i + 3] = a / taps;
    }
  }
  return out;
}

/** 6.1 lens distortion: radial remap around the frame centre. */
export function lensDistortionRgba(
  data: Uint8ClampedArray, width: number, height: number,
  opts: { strength: number; zoom?: number },
): Uint8ClampedArray {
  checkFrame(data, width, height);
  const strength = clamp(finiteOr(opts.strength, 0), -2, 2);
  const zoom = clamp(finiteOr(opts.zoom ?? 1, 1), 0.1, 4);
  const out = new Uint8ClampedArray(data.length);
  if (strength === 0 && zoom === 1) { out.set(data); return out; }
  const cx = (width - 1) / 2, cy = (height - 1) / 2;
  const half = Math.max(1, Math.min(width, height) / 2);
  const px = new Float32Array(4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const nx = (x - cx) / half, ny = (y - cy) / half;
      const r2 = nx * nx + ny * ny;
      const k = (1 + strength * r2) / zoom;
      sampleBilinear61(data, width, height, cx + nx * half * k, cy + ny * half * k, px);
      const i = (y * width + x) * 4;
      out[i] = px[0]!; out[i + 1] = px[1]!; out[i + 2] = px[2]!; out[i + 3] = px[3]!;
    }
  }
  return out;
}

/** 6.1 noise: mix toward deterministic random static (seed+frame). */
export function noiseRgba(
  data: Uint8ClampedArray, width: number, height: number,
  opts: { amount: number; sizePx?: number; seed?: number; frame?: number; monochrome?: boolean },
): Uint8ClampedArray {
  checkFrame(data, width, height);
  const amount = clamp(finiteOr(opts.amount, 0), 0, 1);
  const out = new Uint8ClampedArray(data);
  if (amount === 0) return out;
  const size = Math.max(1, Math.round(finiteOr(opts.sizePx ?? 1, 1)));
  const seed = (opts.seed ?? 1) >>> 0;
  const frame = Math.trunc(finiteOr(opts.frame ?? 0, 0));
  const mono = opts.monochrome !== false;
  for (let y = 0; y < height; y++) {
    const cy = Math.floor(y / size);
    for (let x = 0; x < width; x++) {
      const cx = Math.floor(x / size);
      const i = (y * width + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const n = (hashNoise(seed, frame, cx, cy, mono ? 0 : ch) + 1) * 127.5;
        out[i + ch] = data[i + ch]! * (1 - amount) + n * amount;
      }
    }
  }
  return out;
}

/** 6.1 distortion: wave (sinusoidal offset) or swirl (radial rotation). */
export function distortionRgba(
  data: Uint8ClampedArray, width: number, height: number,
  opts: { mode?: 'wave' | 'swirl'; amount: number; wavelengthPx?: number; angleDeg?: number },
): Uint8ClampedArray {
  checkFrame(data, width, height);
  const amount = clamp(finiteOr(opts.amount, 0), -360, 360);
  const out = new Uint8ClampedArray(data.length);
  if (amount === 0) { out.set(data); return out; }
  const px = new Float32Array(4);
  if (opts.mode === 'swirl') {
    const cx = (width - 1) / 2, cy = (height - 1) / 2;
    const half = Math.max(1, Math.min(width, height) / 2);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const nx = (x - cx) / half, ny = (y - cy) / half;
        const r = Math.sqrt(nx * nx + ny * ny);
        const fall = Math.max(0, 1 - r);
        const ang = (amount * fall * fall * Math.PI) / 180;
        const cos = Math.cos(ang), sin = Math.sin(ang);
        sampleBilinear61(data, width, height,
          cx + (nx * cos - ny * sin) * half, cy + (nx * sin + ny * cos) * half, px);
        const i = (y * width + x) * 4;
        out[i] = px[0]!; out[i + 1] = px[1]!; out[i + 2] = px[2]!; out[i + 3] = px[3]!;
      }
    }
    return out;
  }
  const wavelength = clamp(finiteOr(opts.wavelengthPx ?? 96, 96), 4, 4096);
  const rad = (finiteOr(opts.angleDeg ?? 0, 0) * Math.PI) / 180;
  const dx = Math.cos(rad), dy = Math.sin(rad);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const along = x * dx + y * dy;
      const off = amount * Math.sin((2 * Math.PI * along) / wavelength);
      sampleBilinear61(data, width, height, x - dy * off, y + dx * off, px);
      const i = (y * width + x) * 4;
      out[i] = px[0]!; out[i + 1] = px[1]!; out[i + 2] = px[2]!; out[i + 3] = px[3]!;
    }
  }
  return out;
}

/**
 * Apply the enabled effects in the clip's effectOrder (6.1; absent =
 * DEFAULT_EFFECT_ORDER61, whose relative order for the six pre-6.1
 * effects matches the historical fixed pipeline). `frame` feeds grain
 * and noise animation. Identity effects return a copy.
 */
export function applyClipEffects(
  data: Uint8ClampedArray, width: number, height: number,
  fx: ClipEffects, frame = 0,
): Uint8ClampedArray {
  checkFrame(data, width, height);
  const e = normalizeClipEffects(fx);
  let current: Uint8ClampedArray = data;
  let copied = false;
  const step = (next: Uint8ClampedArray): void => { current = next; copied = true; };
  for (const id of resolveEffectOrder61(e.effectOrder)) {
    switch (id) {
      case 'pixelate':
        if (e.pixelate.enabled && e.pixelate.blockSizePx > 1) {
          step(pixelateRgba(current, width, height, e.pixelate.blockSizePx));
        }
        break;
      case 'blur':
        if (e.blur.enabled && e.blur.radiusPx > 0) {
          step(gaussianBlurRgba(current, width, height, e.blur.radiusPx));
        }
        break;
      case 'directionalBlur':
        if (e.directionalBlur?.enabled && e.directionalBlur.distancePx > 0) {
          step(directionalBlurRgba(current, width, height, e.directionalBlur));
        }
        break;
      case 'lens':
        if (e.lens?.enabled && (e.lens.strength !== 0 || e.lens.zoom !== 1)) {
          step(lensDistortionRgba(current, width, height, e.lens));
        }
        break;
      case 'distortion':
        if (e.distortion?.enabled && e.distortion.amount !== 0) {
          step(distortionRgba(current, width, height, e.distortion));
        }
        break;
      case 'sharpen':
        if (e.sharpen.enabled && e.sharpen.amount > 0) {
          step(sharpenRgba(current, width, height, e.sharpen.amount));
        }
        break;
      case 'chromatic':
        if (e.chromatic.enabled && e.chromatic.shiftPx > 0) {
          step(chromaticRgba(current, width, height, e.chromatic));
        }
        break;
      case 'glow':
        if (e.glow.enabled && e.glow.intensity > 0) {
          step(glowRgba(current, width, height, e.glow));
        }
        break;
      case 'noise':
        if (e.noise?.enabled && e.noise.amount > 0) {
          step(noiseRgba(current, width, height, { ...e.noise, frame }));
        }
        break;
      case 'grain':
        if (e.grain.enabled && e.grain.amount > 0) {
          step(grainRgba(current, width, height, { ...e.grain, frame }));
        }
        break;
    }
  }
  return copied ? current : new Uint8ClampedArray(data);
}

/** Stable cache key for an effects state at a size/frame. */
export function clipEffectsCacheKey(
  fx: ClipEffects, width: number, height: number, frame = 0,
): string {
  const e = normalizeClipEffects(fx);
  const grainFrame = (e.grain.enabled && e.grain.amount > 0)
    || (e.noise?.enabled && e.noise.amount > 0) ? Math.trunc(frame) : 0;
  return `${width}x${height}@${grainFrame}:${JSON.stringify(e)}`;
}

/**
 * Tiny LRU for rendered effect frames (static layers, paused preview,
 * slider drags revisiting values). Bounded by entries and total bytes so it
 * can never grow into a memory problem; buffers are stored by reference —
 * callers must not mutate a cached buffer.
 */
export class FxFrameCache {
  private entries = new Map<string, Uint8ClampedArray>();
  private bytes = 0;

  constructor(
    private maxEntries = 8,
    private maxBytes = 64 * 1024 * 1024,
  ) {}

  get(key: string): Uint8ClampedArray | undefined {
    const hit = this.entries.get(key);
    if (hit) {
      this.entries.delete(key);
      this.entries.set(key, hit);
    }
    return hit;
  }

  set(key: string, frame: Uint8ClampedArray): void {
    const old = this.entries.get(key);
    if (old) { this.bytes -= old.byteLength; this.entries.delete(key); }
    if (frame.byteLength > this.maxBytes) return;
    this.entries.set(key, frame);
    this.bytes += frame.byteLength;
    while (this.entries.size > this.maxEntries || this.bytes > this.maxBytes) {
      const oldest = this.entries.keys().next().value as string;
      this.bytes -= this.entries.get(oldest)!.byteLength;
      this.entries.delete(oldest);
    }
  }

  clear(): void { this.entries.clear(); this.bytes = 0; }
  get size(): number { return this.entries.size; }
  get byteSize(): number { return this.bytes; }
}

// ---------------------------------------------------------------------------
// 2. Skew / perspective quad + 3x3 matrices (affine & projective)
// ---------------------------------------------------------------------------

export interface FxPoint { x: number; y: number; }

/** Row-major 3x3 matrix: [a b c; d e f; g h i], applied to column [x y 1]. */
export type Matrix3 = [
  number, number, number,
  number, number, number,
  number, number, number,
];

export const IDENTITY_MATRIX3: Matrix3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function multiplyMatrix3(m: Matrix3, n: Matrix3): Matrix3 {
  const out = new Array<number>(9).fill(0) as Matrix3;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = m[r * 3]! * n[c]!
        + m[r * 3 + 1]! * n[3 + c]!
        + m[r * 3 + 2]! * n[6 + c]!;
    }
  }
  return out;
}

/** Apply a matrix to a point; null when the point lands on the horizon (w~0). */
export function applyMatrix3(m: Matrix3, p: FxPoint): FxPoint | null {
  const w = m[6]! * p.x + m[7]! * p.y + m[8]!;
  if (!Number.isFinite(w) || Math.abs(w) < 1e-12) return null;
  return {
    x: (m[0]! * p.x + m[1]! * p.y + m[2]!) / w,
    y: (m[3]! * p.x + m[4]! * p.y + m[5]!) / w,
  };
}

export interface AffineParams {
  x?: number; y?: number;
  scaleX?: number; scaleY?: number;
  rotationDeg?: number;
  skewXDeg?: number; skewYDeg?: number;
  anchorX?: number; anchorY?: number;
}

/**
 * Affine matrix T(x,y) * R * Skew * S about an anchor:
 * p' = anchor + T*R*Skew*S*(p - anchor) + (x, y) ... with anchor defaulting
 * to the origin, so p' = M*p + (x,y). Skew is tan(angle) shear; angles are
 * clamped to +/-80deg so a slider can never fold the layer inside-out.
 */
export function affineMatrix(params: AffineParams): Matrix3 {
  const rad = (finiteOr(params.rotationDeg ?? 0, 0) * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const skewX = Math.tan((clamp(finiteOr(params.skewXDeg ?? 0, 0), -80, 80) * Math.PI) / 180);
  const skewY = Math.tan((clamp(finiteOr(params.skewYDeg ?? 0, 0), -80, 80) * Math.PI) / 180);
  const sx = finiteOr(params.scaleX ?? 1, 1);
  const sy = finiteOr(params.scaleY ?? 1, 1);
  // R * Skew * S
  const a = cos * sx + -sin * skewY * sx;
  const b = cos * skewX * sy + -sin * sy;
  const d = sin * sx + cos * skewY * sx;
  const e = sin * skewX * sy + cos * sy;
  const ax = finiteOr(params.anchorX ?? 0, 0);
  const ay = finiteOr(params.anchorY ?? 0, 0);
  const tx = finiteOr(params.x ?? 0, 0) + ax - (a * ax + b * ay);
  const ty = finiteOr(params.y ?? 0, 0) + ay - (d * ax + e * ay);
  return [a, b, tx, d, e, ty, 0, 0, 1];
}

/** Corner offsets are fractions of the layer size, added to each corner. */
export interface SkewQuad {
  skewXDeg: number;
  skewYDeg: number;
  /** Offsets for [top-left, top-right, bottom-right, bottom-left]. */
  corners: [FxPoint, FxPoint, FxPoint, FxPoint];
}

export const SKEW_LIMIT_DEG = 60;
export const QUAD_OFFSET_LIMIT = 1;

export function defaultSkewQuad(): SkewQuad {
  return {
    skewXDeg: 0, skewYDeg: 0,
    corners: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }],
  };
}

export function normalizeSkewQuad(input?: Partial<SkewQuad> | null): SkewQuad {
  const d = defaultSkewQuad();
  if (!input || typeof input !== 'object') return d;
  const corners = d.corners.map((fallback, i) => {
    const c = Array.isArray(input.corners) ? input.corners[i] : undefined;
    return {
      x: clamp(finiteOr(c?.x, fallback.x), -QUAD_OFFSET_LIMIT, QUAD_OFFSET_LIMIT),
      y: clamp(finiteOr(c?.y, fallback.y), -QUAD_OFFSET_LIMIT, QUAD_OFFSET_LIMIT),
    };
  }) as SkewQuad['corners'];
  return {
    skewXDeg: clamp(finiteOr(input.skewXDeg, 0), -SKEW_LIMIT_DEG, SKEW_LIMIT_DEG),
    skewYDeg: clamp(finiteOr(input.skewYDeg, 0), -SKEW_LIMIT_DEG, SKEW_LIMIT_DEG),
    corners,
  };
}

export function validateSkewQuad(quad: unknown): string[] {
  if (quad === null || typeof quad !== 'object') return ['skew quad: expected an object'];
  const q = quad as Partial<SkewQuad>;
  const errors: string[] = [];
  for (const field of ['skewXDeg', 'skewYDeg'] as const) {
    const v = q[field];
    if (typeof v !== 'number' || !Number.isFinite(v)
      || v < -SKEW_LIMIT_DEG || v > SKEW_LIMIT_DEG) {
      errors.push(`skew quad: ${field} must be within +/-${SKEW_LIMIT_DEG}`);
    }
  }
  if (!Array.isArray(q.corners) || q.corners.length !== 4) {
    errors.push('skew quad: corners must be 4 points [tl, tr, br, bl]');
  } else {
    q.corners.forEach((c, i) => {
      if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y)
        || Math.abs(c.x) > QUAD_OFFSET_LIMIT || Math.abs(c.y) > QUAD_OFFSET_LIMIT) {
        errors.push(`skew quad: corner ${i} must be finite within +/-${QUAD_OFFSET_LIMIT}`);
      }
    });
    if (errors.length === 0 && !isConvexQuad(quadCorners(q as SkewQuad))) {
      errors.push('skew quad: corners form a non-convex (folded) quad');
    }
  }
  return errors;
}

export function isIdentitySkewQuad(quad: SkewQuad): boolean {
  const q = normalizeSkewQuad(quad);
  return q.skewXDeg === 0 && q.skewYDeg === 0
    && q.corners.every((c) => c.x === 0 && c.y === 0);
}

/** Unit-square corners with offsets applied: [tl, tr, br, bl] in fractions. */
export function quadCorners(quad: SkewQuad): [FxPoint, FxPoint, FxPoint, FxPoint] {
  const q = normalizeSkewQuad(quad);
  const base: FxPoint[] = [
    { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 },
  ];
  return base.map((p, i) => ({
    x: p.x + q.corners[i]!.x,
    y: p.y + q.corners[i]!.y,
  })) as [FxPoint, FxPoint, FxPoint, FxPoint];
}

/** True when the 4 points (in order) form a strictly convex quad. */
export function isConvexQuad(points: readonly FxPoint[]): boolean {
  if (points.length !== 4) return false;
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % 4]!;
    const c = points[(i + 2) % 4]!;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-12) return false;
    const s = Math.sign(cross);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

function triangleArea2(a: FxPoint, b: FxPoint, c: FxPoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/**
 * Homography mapping src[4] -> dst[4] (same order), solved as an 8x8 linear
 * system with partial pivoting, normalized so h[8] = 1. Returns null for
 * degenerate input: duplicate points, any three collinear (either side), a
 * singular system, or non-finite coordinates. Never throws on bad geometry,
 * so UI drags can simply keep the last good matrix.
 */
export function homographyFromPoints(
  src: readonly FxPoint[], dst: readonly FxPoint[],
): Matrix3 | null {
  if (src.length !== 4 || dst.length !== 4) return null;
  for (const p of [...src, ...dst]) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
  }
  for (const pts of [src, dst]) {
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        if (Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y) < 1e-9) return null;
      }
      const others = [0, 1, 2, 3].filter((k) => k !== i);
      if (Math.abs(triangleArea2(pts[others[0]!]!, pts[others[1]!]!, pts[others[2]!]!)) < 1e-12) {
        return null;
      }
    }
  }
  // For each correspondence (x,y)->(u,v):
  //  a x + b y + c - u g x - u h y = u
  //  d x + e y + f - v g x - v h y = v      (i = 1)
  const rows: number[][] = [];
  for (let k = 0; k < 4; k++) {
    const { x, y } = src[k]!;
    const { x: u, y: v } = dst[k]!;
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    rows.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  const n = 8;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(rows[r]![col]!) > Math.abs(rows[pivot]![col]!)) pivot = r;
    }
    if (Math.abs(rows[pivot]![col]!) < 1e-12) return null;
    if (pivot !== col) { const t = rows[col]!; rows[col] = rows[pivot]!; rows[pivot] = t; }
    const div = rows[col]![col]!;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = rows[r]![col]! / div;
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) rows[r]![c]! -= factor * rows[col]![c]!;
    }
  }
  const h = rows.map((row, i) => row[n]! / row[i]!);
  if (h.some((v) => !Number.isFinite(v))) return null;
  return [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!, 1];
}

/**
 * Full layer-space warp for a SkewQuad: unit square -> skewed square ->
 * offset corners, as one projective matrix in layer-fraction space.
 * Skew is applied about the layer center. Null when corners fold the quad.
 * The compositor can invert this for per-pixel source lookup, or the UI can
 * use it to place corner handles; either way it is one matrix, no iteration.
 */
export function quadHomography(quad: SkewQuad): Matrix3 | null {
  const q = normalizeSkewQuad(quad);
  const unit: FxPoint[] = [
    { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 },
  ];
  const skew = affineMatrix({
    skewXDeg: q.skewXDeg, skewYDeg: q.skewYDeg, anchorX: 0.5, anchorY: 0.5,
  });
  const skewed = unit.map((p) => applyMatrix3(skew, p)!);
  const target = skewed.map((p, i) => ({
    x: p.x + q.corners[i]!.x,
    y: p.y + q.corners[i]!.y,
  }));
  if (!isConvexQuad(target)) return null;
  return homographyFromPoints(unit, target);
}

// ---------------------------------------------------------------------------
// 3. Layer parenting (parent/child transform chains) + camera parallax
// ---------------------------------------------------------------------------

export interface LayerTransform2D {
  x: number; y: number;
  /** Uniform scale (matches the model's Transform.scale). */
  scale: number;
  rotationDeg: number;
  opacity?: number;
  anchorX?: number; anchorY?: number;
}

export interface LayerNode {
  id: string;
  parentId?: string | null;
  transform: LayerTransform2D;
  /** Parallax depth 0 (far, locked to background) .. 1 (near, full move). */
  depth?: number;
}

export const MAX_PARENT_DEPTH = 32;

export type ParentResolution =
  | {
    ok: true;
    /** Node ids from root ancestor down to the requested node. */
    chain: string[];
    /** World matrix: root * ... * node (apply to node-local points). */
    matrix: Matrix3;
    /** World transform decomposed from the matrix (uniform-scale approx). */
    transform: Required<Omit<LayerTransform2D, 'anchorX' | 'anchorY'>>;
    depth: number;
  }
  | {
    ok: false;
    error: 'not-found' | 'missing-parent' | 'cycle' | 'too-deep';
    /** Ids visited before the failure, for UI diagnostics. */
    chain: string[];
  };

function localMatrix(t: LayerTransform2D): Matrix3 {
  return affineMatrix({
    x: finiteOr(t.x, 0), y: finiteOr(t.y, 0),
    scaleX: finiteOr(t.scale, 1), scaleY: finiteOr(t.scale, 1),
    rotationDeg: finiteOr(t.rotationDeg, 0),
    anchorX: finiteOr(t.anchorX ?? 0, 0), anchorY: finiteOr(t.anchorY ?? 0, 0),
  });
}

/** Compose transforms root-first: result = t0 * t1 * ... (parent applied last to points). */
export function composeTransforms(
  transforms: readonly LayerTransform2D[],
): { matrix: Matrix3; opacity: number } {
  let matrix: Matrix3 = [...IDENTITY_MATRIX3] as Matrix3;
  let opacity = 1;
  for (const t of transforms) {
    matrix = multiplyMatrix3(matrix, localMatrix(t));
    opacity *= clamp01(finiteOr(t.opacity ?? 1, 1));
  }
  return { matrix, opacity };
}

/** Decompose an affine matrix back to translation/rotation/uniform scale. */
export function decomposeAffine(m: Matrix3): {
  x: number; y: number; scale: number; rotationDeg: number;
} {
  const scale = Math.hypot(m[0]!, m[3]!);
  return {
    x: m[2]!, y: m[5]!, scale,
    rotationDeg: (Math.atan2(m[3]!, m[0]!) * 180) / Math.PI,
  };
}

/**
 * Resolve a node's world transform through its parent chain.
 * Cycles, missing parents and chains deeper than maxDepth are reported as
 * data (never thrown, never looped on), so a corrupt document degrades to
 * "unparented" in the UI instead of hanging the render.
 */
export function resolveParentChain(
  nodes: readonly LayerNode[], id: string, maxDepth = MAX_PARENT_DEPTH,
): ParentResolution {
  const byId = new Map<string, LayerNode>();
  for (const node of nodes) if (!byId.has(node.id)) byId.set(node.id, node);
  if (!byId.has(id)) return { ok: false, error: 'not-found', chain: [] };
  const limit = Math.max(1, Math.trunc(finiteOr(maxDepth, MAX_PARENT_DEPTH)));
  const upChain: LayerNode[] = [];
  const seen = new Set<string>();
  let current: LayerNode | undefined = byId.get(id);
  while (current) {
    if (seen.has(current.id)) {
      return { ok: false, error: 'cycle', chain: upChain.map((n) => n.id).reverse() };
    }
    if (upChain.length >= limit) {
      return { ok: false, error: 'too-deep', chain: upChain.map((n) => n.id).reverse() };
    }
    seen.add(current.id);
    upChain.push(current);
    const parentId = current.parentId ?? null;
    if (parentId === null) break;
    const parent = byId.get(parentId);
    if (!parent) {
      return { ok: false, error: 'missing-parent', chain: upChain.map((n) => n.id).reverse() };
    }
    current = parent;
  }
  const rootFirst = [...upChain].reverse();
  const { matrix, opacity } = composeTransforms(rootFirst.map((n) => n.transform));
  const decomposed = decomposeAffine(matrix);
  return {
    ok: true,
    chain: rootFirst.map((n) => n.id),
    matrix,
    transform: { ...decomposed, opacity },
    depth: clamp01(finiteOr(byId.get(id)!.depth ?? 0, 0)),
  };
}

/** Document-level parenting validation: duplicates, self-parent, cycles... */
export function validateParenting(nodes: readonly LayerNode[]): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const node of nodes) {
    if (!node.id) errors.push('parenting: node with empty id');
    else if (ids.has(node.id)) errors.push(`parenting: duplicate id "${node.id}"`);
    ids.add(node.id);
    if (node.parentId === node.id) errors.push(`parenting: "${node.id}" is its own parent`);
    else if (node.parentId != null && !nodes.some((n) => n.id === node.parentId)) {
      errors.push(`parenting: "${node.id}" parent "${node.parentId}" not found`);
    }
    if (node.depth !== undefined
      && (!Number.isFinite(node.depth) || node.depth < 0 || node.depth > 1)) {
      errors.push(`parenting: "${node.id}" depth must be within 0..1`);
    }
  }
  if (errors.length === 0) {
    for (const node of nodes) {
      const resolved = resolveParentChain(nodes, node.id);
      if (!resolved.ok && resolved.error === 'cycle') {
        errors.push(`parenting: cycle through "${node.id}"`);
        break;
      }
      if (!resolved.ok && resolved.error === 'too-deep') {
        errors.push(`parenting: chain at "${node.id}" deeper than ${MAX_PARENT_DEPTH}`);
        break;
      }
    }
  }
  return errors;
}

/**
 * Parallax: how far a layer shifts against a camera move, by depth.
 * depth 0 = infinitely far (no shift, glued to background), depth 1 = at
 * the camera plane (full counter-shift). The curve is depth^1.5 so mid
 * layers move gently and near layers pop — the pleasing default.
 */
export function parallaxFactor(depth: number): number {
  return Math.pow(clamp01(finiteOr(depth, 0)), 1.5);
}

export function parallaxOffset(
  cameraOffset: FxPoint, depth: number, strength = 1,
): FxPoint {
  const k = parallaxFactor(depth) * clamp(finiteOr(strength, 1), 0, 4);
  return {
    x: -finiteOr(cameraOffset.x, 0) * k,
    y: -finiteOr(cameraOffset.y, 0) * k,
  };
}

/** Apply camera parallax to a resolved world transform. */
export function applyParallax<T extends { x: number; y: number }>(
  transform: T, cameraOffset: FxPoint, depth: number, strength = 1,
): T {
  const offset = parallaxOffset(cameraOffset, depth, strength);
  return { ...transform, x: transform.x + offset.x, y: transform.y + offset.y };
}

// ---------------------------------------------------------------------------
// 4. Text filters: shadow / glow / outline / gradient fill
// ---------------------------------------------------------------------------

export interface TextShadowFilter {
  enabled: boolean; color: string; opacity: number;
  blurPx: number; offsetX: number; offsetY: number;
}
export interface TextGlowFilter {
  enabled: boolean; color: string; opacity: number;
  blurPx: number;
  /** Stacked glow passes 1..4; more = denser neon, still cheap (text raster is cached). */
  strength: number;
}
export interface TextOutlineFilter {
  enabled: boolean; color: string; opacity: number; widthPx: number;
}
export interface TextGradientFilter {
  enabled: boolean; color1: string; color2: string;
  /** Degrees, same convention as BackgroundStyle.angle. */
  angleDeg: number;
}
export interface TextFilterSettings {
  shadow: TextShadowFilter;
  glow: TextGlowFilter;
  outline: TextOutlineFilter;
  gradient: TextGradientFilter;
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const normalizeColor = (v: unknown, fallback: string): string =>
  typeof v === 'string' && HEX_COLOR.test(v) ? v.toLowerCase() : fallback;

export function defaultTextFilters(): TextFilterSettings {
  return {
    shadow: {
      enabled: false, color: '#000000', opacity: 0.55,
      blurPx: 10, offsetX: 0, offsetY: 4,
    },
    glow: { enabled: false, color: '#ffd166', opacity: 0.85, blurPx: 18, strength: 2 },
    outline: { enabled: false, color: '#000000', opacity: 1, widthPx: 3 },
    gradient: { enabled: false, color1: '#ffffff', color2: '#ffd166', angleDeg: 90 },
  };
}

type PartialTextFilters = { [K in keyof TextFilterSettings]?: Partial<TextFilterSettings[K]> };

export function normalizeTextFilters(
  input?: PartialTextFilters | null,
): TextFilterSettings {
  const d = defaultTextFilters();
  if (!input || typeof input !== 'object') return d;
  const s = input.shadow ?? {};
  const g = input.glow ?? {};
  const o = input.outline ?? {};
  const gr = input.gradient ?? {};
  return {
    shadow: {
      enabled: s.enabled === true,
      color: normalizeColor(s.color, d.shadow.color),
      opacity: clamp01(finiteOr(s.opacity, d.shadow.opacity)),
      blurPx: clamp(finiteOr(s.blurPx, d.shadow.blurPx), 0, 64),
      offsetX: clamp(finiteOr(s.offsetX, d.shadow.offsetX), -64, 64),
      offsetY: clamp(finiteOr(s.offsetY, d.shadow.offsetY), -64, 64),
    },
    glow: {
      enabled: g.enabled === true,
      color: normalizeColor(g.color, d.glow.color),
      opacity: clamp01(finiteOr(g.opacity, d.glow.opacity)),
      blurPx: clamp(finiteOr(g.blurPx, d.glow.blurPx), 0, 96),
      strength: Math.round(clamp(finiteOr(g.strength, d.glow.strength), 1, 4)),
    },
    outline: {
      enabled: o.enabled === true,
      color: normalizeColor(o.color, d.outline.color),
      opacity: clamp01(finiteOr(o.opacity, d.outline.opacity)),
      widthPx: clamp(finiteOr(o.widthPx, d.outline.widthPx), 0, 24),
    },
    gradient: {
      enabled: gr.enabled === true,
      color1: normalizeColor(gr.color1, d.gradient.color1),
      color2: normalizeColor(gr.color2, d.gradient.color2),
      angleDeg: ((finiteOr(gr.angleDeg, d.gradient.angleDeg) % 360) + 360) % 360,
    },
  };
}

export function validateTextFilters(filters: unknown): string[] {
  if (filters === null || typeof filters !== 'object') {
    return ['text filters: expected an object'];
  }
  const errors: string[] = [];
  const f = filters as Record<string, Record<string, unknown> | undefined>;
  const group = (name: string): Record<string, unknown> | null => {
    const g = f[name];
    if (g === null || typeof g !== 'object') {
      errors.push(`text filters: ${name} must be an object`);
      return null;
    }
    if (typeof g.enabled !== 'boolean') errors.push(`text filters: ${name}.enabled must be a boolean`);
    return g;
  };
  const num = (g: Record<string, unknown> | null, name: string, field: string,
    min: number, max: number): void => {
    if (!g) return;
    const v = g[field];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
      errors.push(`text filters: ${name}.${field} must be within ${min}..${max}`);
    }
  };
  const color = (g: Record<string, unknown> | null, name: string, field: string): void => {
    if (!g) return;
    if (typeof g[field] !== 'string' || !HEX_COLOR.test(g[field] as string)) {
      errors.push(`text filters: ${name}.${field} must be a #rrggbb color`);
    }
  };
  const shadow = group('shadow');
  color(shadow, 'shadow', 'color');
  num(shadow, 'shadow', 'opacity', 0, 1);
  num(shadow, 'shadow', 'blurPx', 0, 64);
  num(shadow, 'shadow', 'offsetX', -64, 64);
  num(shadow, 'shadow', 'offsetY', -64, 64);
  const glow = group('glow');
  color(glow, 'glow', 'color');
  num(glow, 'glow', 'opacity', 0, 1);
  num(glow, 'glow', 'blurPx', 0, 96);
  num(glow, 'glow', 'strength', 1, 4);
  const outline = group('outline');
  color(outline, 'outline', 'color');
  num(outline, 'outline', 'opacity', 0, 1);
  num(outline, 'outline', 'widthPx', 0, 24);
  const gradient = group('gradient');
  color(gradient, 'gradient', 'color1');
  color(gradient, 'gradient', 'color2');
  if (gradient && (typeof gradient.angleDeg !== 'number'
    || !Number.isFinite(gradient.angleDeg))) {
    errors.push('text filters: gradient.angleDeg must be finite');
  }
  return errors;
}

/** One drawable pass of a text filter stack, back-to-front. */
export type TextDrawOp =
  | { op: 'shadow'; color: string; opacity: number; blurPx: number; offsetX: number; offsetY: number }
  | { op: 'glow'; color: string; opacity: number; blurPx: number; passes: number }
  | { op: 'outline'; color: string; opacity: number; widthPx: number }
  | { op: 'fill'; gradient: { color1: string; color2: string; angleDeg: number } | null };

/**
 * Ordered draw plan for the text rasterizer (generated.ts): shadow first,
 * then glow passes, outline, and finally the fill (gradient or solid, where
 * solid means "use TextStyle.color"). All sizes pre-multiplied by `scale`
 * (canvas px per sequence px) so the rasterizer just applies them. Disabled
 * or invisible filters produce no ops; the fill op is always present.
 */
export function textFilterDrawPlan(
  filters: TextFilterSettings, scale = 1,
): TextDrawOp[] {
  const f = normalizeTextFilters(filters);
  const s = Math.max(0, finiteOr(scale, 1));
  const ops: TextDrawOp[] = [];
  if (f.shadow.enabled && f.shadow.opacity > 0) {
    ops.push({
      op: 'shadow', color: f.shadow.color, opacity: f.shadow.opacity,
      blurPx: f.shadow.blurPx * s,
      offsetX: f.shadow.offsetX * s, offsetY: f.shadow.offsetY * s,
    });
  }
  if (f.glow.enabled && f.glow.opacity > 0 && f.glow.blurPx > 0) {
    ops.push({
      op: 'glow', color: f.glow.color, opacity: f.glow.opacity,
      blurPx: f.glow.blurPx * s, passes: f.glow.strength,
    });
  }
  if (f.outline.enabled && f.outline.opacity > 0 && f.outline.widthPx > 0) {
    ops.push({
      op: 'outline', color: f.outline.color, opacity: f.outline.opacity,
      widthPx: f.outline.widthPx * s,
    });
  }
  ops.push({
    op: 'fill',
    gradient: f.gradient.enabled
      ? { color1: f.gradient.color1, color2: f.gradient.color2, angleDeg: f.gradient.angleDeg }
      : null,
  });
  return ops;
}

/**
 * Linear-gradient endpoints for a w x h box, same convention as
 * backgroundRaster: angle 0 = left-to-right, 90 = top-to-bottom.
 */
export function gradientEndpoints(
  angleDeg: number, width: number, height: number,
): { x0: number; y0: number; x1: number; y1: number } {
  const rad = (finiteOr(angleDeg, 0) * Math.PI) / 180;
  const dx = (Math.cos(rad) * width) / 2;
  const dy = (Math.sin(rad) * height) / 2;
  return {
    x0: width / 2 - dx, y0: height / 2 - dy,
    x1: width / 2 + dx, y1: height / 2 + dy,
  };
}

/** Ready-made looks; applying one replaces the whole filter stack. */
export const TEXT_FILTER_PRESETS: Record<string, TextFilterSettings> = {
  'soft-shadow': normalizeTextFilters({
    shadow: { enabled: true, color: '#000000', opacity: 0.55, blurPx: 12, offsetX: 0, offsetY: 5 },
  }),
  neon: normalizeTextFilters({
    glow: { enabled: true, color: '#22d3ee', opacity: 0.9, blurPx: 20, strength: 3 },
    outline: { enabled: true, color: '#0e7490', opacity: 0.9, widthPx: 1.5 },
  }),
  'bold-outline': normalizeTextFilters({
    outline: { enabled: true, color: '#111111', opacity: 1, widthPx: 5 },
    shadow: { enabled: true, color: '#000000', opacity: 0.35, blurPx: 6, offsetX: 0, offsetY: 3 },
  }),
  'gold-gradient': normalizeTextFilters({
    gradient: { enabled: true, color1: '#fff3c4', color2: '#d4a017', angleDeg: 90 },
    shadow: { enabled: true, color: '#3a2a00', opacity: 0.5, blurPx: 8, offsetX: 0, offsetY: 3 },
  }),
  'sunset-gradient': normalizeTextFilters({
    gradient: { enabled: true, color1: '#ffd166', color2: '#ef476f', angleDeg: 45 },
    glow: { enabled: true, color: '#ef476f', opacity: 0.45, blurPx: 16, strength: 2 },
  }),
};

// ---------------------------------------------------------------------------
// 5. Motion / camera keyframe presets
// ---------------------------------------------------------------------------

export type MotionPresetId =
  | 'slow-zoom-in' | 'slow-zoom-out' | 'push-in' | 'gentle-shake'
  | 'rotate-slow' | 'pan-left' | 'pan-right' | 'camera-pan-zoom'
  // 6.1 phase C additions: fade/bounce/smooth in-out/floating/camera shake.
  | 'fade' | 'bounce' | 'smooth-entrance' | 'smooth-exit'
  | 'floating' | 'camera-shake';

export interface MotionPresetInfo {
  id: MotionPresetId;
  labelAr: string;
  labelEn: string;
  /** 'clip' presets write clip keyframes; 'camera' write CameraSettings tracks. */
  target: 'clip' | 'camera';
  descriptionAr: string;
}

export const MOTION_PRESETS: readonly MotionPresetInfo[] = [
  { id: 'slow-zoom-in', labelAr: 'زوم بطيء للداخل', labelEn: 'Slow zoom in', target: 'clip', descriptionAr: 'اقتراب هادئ يضيف إحساساً سينمائياً' },
  { id: 'slow-zoom-out', labelAr: 'زوم بطيء للخارج', labelEn: 'Slow zoom out', target: 'clip', descriptionAr: 'ابتعاد هادئ يكشف المشهد تدريجياً' },
  { id: 'push-in', labelAr: 'دفع سريع', labelEn: 'Push in', target: 'clip', descriptionAr: 'دفعة اقتراب حاسمة نحو الهدف' },
  { id: 'gentle-shake', labelAr: 'اهتزاز خفيف', labelEn: 'Gentle shake', target: 'clip', descriptionAr: 'اهتزاز يدوي خفيف وحتمي قابل للتكرار' },
  { id: 'rotate-slow', labelAr: 'دوران بطيء', labelEn: 'Slow rotate', target: 'clip', descriptionAr: 'دوران ناعم بزاوية صغيرة' },
  { id: 'pan-left', labelAr: 'انزلاق لليسار', labelEn: 'Pan left', target: 'clip', descriptionAr: 'حركة أفقية ناعمة نحو اليسار' },
  { id: 'pan-right', labelAr: 'انزلاق لليمين', labelEn: 'Pan right', target: 'clip', descriptionAr: 'حركة أفقية ناعمة نحو اليمين' },
  { id: 'camera-pan-zoom', labelAr: 'كاميرا: بان وزوم', labelEn: 'Camera pan + zoom', target: 'camera', descriptionAr: 'حركة كاميرا مركبة: انزلاق مع اقتراب' },
  { id: 'fade', labelAr: 'تلاشي دخول', labelEn: 'Fade', target: 'clip', descriptionAr: 'ظهور تدريجي بالشفافية فقط في أول المقطع' },
  { id: 'bounce', labelAr: 'ارتداد دخول', labelEn: 'Bounce', target: 'clip', descriptionAr: 'سقوط مع ارتدادات متناقصة حتى الاستقرار' },
  { id: 'smooth-entrance', labelAr: 'دخول ناعم', labelEn: 'Smooth Entrance', target: 'clip', descriptionAr: 'صعود خفيف مع تلاشٍ وتكبير بسيط عند الدخول' },
  { id: 'smooth-exit', labelAr: 'خروج ناعم', labelEn: 'Smooth Exit', target: 'clip', descriptionAr: 'نزول خفيف مع تلاشٍ وتصغير بسيط عند الخروج' },
  { id: 'floating', labelAr: 'طفو', labelEn: 'Floating', target: 'clip', descriptionAr: 'تمايل عمودي هادئ متكرر كأنه يطفو، يبدأ وينتهي في مكانه' },
  { id: 'camera-shake', labelAr: 'كاميرا: اهتزاز', labelEn: 'Camera Shake', target: 'camera', descriptionAr: 'اهتزاز كاميرا يدوي على التسلسل كله، حتمي قابل للتكرار' },
];

export interface MotionPresetOptions {
  /** Clip-local duration the preset spans, frames (>= 2). */
  durationFrames: number;
  /** Sequence size, for pan distances in px. Default 1920x1080. */
  width?: number;
  height?: number;
  /** 0..2 strength multiplier; 1 = the tuned default look. */
  intensity?: number;
  /** Seed for shake (deterministic). */
  seed?: number;
}

export interface MotionPresetTracks {
  position: KeyframeTrack;
  scale: KeyframeTrack;
  rotation: KeyframeTrack;
  /** 6.1: only presets that animate opacity carry this track; applying
   *  a preset without it leaves the clip's opacity track untouched. */
  opacity?: KeyframeTrack;
}

const EASE_IN_OUT: Keyframe['bezier'] = [0.42, 0, 0.58, 1];
const kf = (
  frame: number, value: number | number[], easing: Keyframe['easing'] = 'bezier',
): Keyframe => (easing === 'bezier'
  ? { frame, value, easing, bezier: [...EASE_IN_OUT] as Keyframe['bezier'] }
  : { frame, value, easing });

/**
 * Generate ready-to-apply keyframe tracks for a motion/camera preset.
 * Frames are clip-local (0..durationFrames-1), position values are [x, y]
 * sequence px offsets, scale is a multiplier, rotation is degrees — exactly
 * the shapes the phase-5 keyframe engine and ClipKeyframes already use, so
 * the coordinator only assigns the tracks. Every preset starts/ends at a
 * clean state (shake returns to origin) and eases smoothly; nothing jumps.
 */
export function generateMotionPreset(
  id: MotionPresetId, options: MotionPresetOptions,
): MotionPresetTracks {
  const duration = Math.round(clamp(finiteOr(options.durationFrames, 60), 2, 100000));
  const end = duration - 1;
  const width = clamp(finiteOr(options.width ?? 1920, 1920), 16, 16384);
  const height = clamp(finiteOr(options.height ?? 1080, 1080), 16, 16384);
  const intensity = clamp(finiteOr(options.intensity ?? 1, 1), 0, 2);
  const still: MotionPresetTracks = {
    position: [kf(0, [0, 0]), kf(end, [0, 0])],
    scale: [kf(0, 1), kf(end, 1)],
    rotation: [kf(0, 0), kf(end, 0)],
  };
  switch (id) {
    case 'slow-zoom-in': {
      const zoom = 1 + 0.12 * intensity;
      return { ...still, scale: [kf(0, 1), kf(end, zoom)] };
    }
    case 'slow-zoom-out': {
      const zoom = 1 + 0.12 * intensity;
      return { ...still, scale: [kf(0, zoom), kf(end, 1)] };
    }
    case 'push-in': {
      // Fast decisive approach: most of the zoom lands in the first 40%.
      const zoom = 1 + 0.35 * intensity;
      const mid = Math.max(1, Math.round(end * 0.4));
      return {
        ...still,
        scale: [
          { frame: 0, value: 1, easing: 'bezier', bezier: [0.16, 1, 0.3, 1] },
          kf(mid, 1 + (zoom - 1) * 0.85),
          kf(end, zoom),
        ],
      };
    }
    case 'gentle-shake': {
      const seed = (options.seed ?? 7) >>> 0;
      const amp = width * 0.004 * intensity;
      const step = Math.max(2, Math.round(duration / 24));
      const position: Keyframe[] = [kf(0, [0, 0], 'linear')];
      for (let frame = step; frame < end; frame += step) {
        // Envelope fades in/out so the shake never starts or ends abruptly.
        const envelope = Math.sin((Math.PI * frame) / end);
        position.push(kf(frame, [
          hashNoise(seed, frame, 1, 0, 0) * amp * envelope,
          hashNoise(seed, frame, 2, 0, 0) * amp * 0.7 * envelope,
        ], 'linear'));
      }
      position.push(kf(end, [0, 0], 'linear'));
      const rotation: Keyframe[] = position.map((k) => kf(
        k.frame, hashNoise(seed, k.frame, 3, 0, 0) * 0.35 * intensity
          * Math.sin((Math.PI * k.frame) / Math.max(1, end)),
        'linear',
      ));
      rotation[0] = kf(0, 0, 'linear');
      rotation[rotation.length - 1] = kf(end, 0, 'linear');
      return { ...still, position, rotation };
    }
    case 'rotate-slow': {
      const angle = 4 * intensity;
      return { ...still, rotation: [kf(0, -angle / 2), kf(end, angle / 2)] };
    }
    case 'pan-left':
    case 'pan-right': {
      const dir = id === 'pan-left' ? -1 : 1;
      const travel = width * 0.06 * intensity;
      return {
        ...still,
        position: [kf(0, [-dir * travel / 2, 0]), kf(end, [dir * travel / 2, 0])],
        // Slight zoom hides the frame edges while panning.
        scale: [kf(0, 1.05), kf(end, 1.05)],
      };
    }
    case 'camera-pan-zoom': {
      const travel = width * 0.05 * intensity;
      return {
        position: [kf(0, [-travel / 2, 0]), kf(end, [travel / 2, 0])],
        scale: [kf(0, 1), kf(end, 1 + 0.15 * intensity)],
        rotation: [kf(0, 0), kf(end, 0)],
      };
    }
    // --- 6.1 phase C presets. Entrance/exit windows are the first/last
    // ~25% of the clip (clamped), then the element holds; every track
    // is ordinary editable keyframes after applying.
    case 'fade': {
      const win = Math.max(1, Math.min(end, Math.round(duration * 0.25), 45));
      return {
        ...still,
        opacity: [
          { frame: 0, value: 0, easing: 'bezier', bezier: [0.42, 0, 0.58, 1] },
          kf(win, 1),
          ...(win < end ? [kf(end, 1)] : []),
        ],
      };
    }
    case 'smooth-entrance':
    case 'smooth-exit': {
      const entrance = id === 'smooth-entrance';
      const win = Math.max(1, Math.min(end, Math.round(duration * 0.25), 45));
      const rise = height * 0.06 * intensity;
      const easeOut: Keyframe['bezier'] = [0.16, 1, 0.3, 1];
      const easeIn: Keyframe['bezier'] = [0.7, 0, 0.84, 0];
      const at = (frame: number, value: number | number[]): Keyframe => ({
        frame, value, easing: 'bezier',
        bezier: [...(entrance ? easeOut : easeIn)] as Keyframe['bezier'],
      });
      if (entrance) {
        return {
          position: [at(0, [0, rise]), kf(win, [0, 0]),
            ...(win < end ? [kf(end, [0, 0])] : [])],
          scale: [at(0, 0.96), kf(win, 1), ...(win < end ? [kf(end, 1)] : [])],
          rotation: still.rotation,
          opacity: [at(0, 0), kf(win, 1), ...(win < end ? [kf(end, 1)] : [])],
        };
      }
      const start = end - win;
      return {
        position: [...(start > 0 ? [kf(0, [0, 0])] : []),
          at(start, [0, 0]), kf(end, [0, rise])],
        scale: [...(start > 0 ? [kf(0, 1)] : []), at(start, 1), kf(end, 0.96)],
        rotation: still.rotation,
        opacity: [...(start > 0 ? [kf(0, 1)] : []), at(start, 1), kf(end, 0)],
      };
    }
    case 'bounce': {
      // Drop from above with decaying rebounds; ease-in on the falls,
      // ease-out on the rises, opacity in quickly.
      const win = Math.max(2, Math.min(end, Math.round(duration * 0.45), 75));
      const drop = height * 0.28 * intensity;
      const stops: [number, number][] = [
        [0, -drop], [0.42, 0], [0.58, -drop * 0.32], [0.72, 0],
        [0.84, -drop * 0.12], [0.93, 0], [1, 0],
      ];
      const position: Keyframe[] = [];
      let lastFrame = -1;
      stops.forEach(([frac, y], i) => {
        const frame = Math.min(end, Math.max(lastFrame + 1,
          Math.round(frac * win)));
        lastFrame = frame;
        const falling = i % 2 === 0;
        position.push({
          frame, value: [0, y], easing: 'bezier',
          bezier: falling ? [0.55, 0, 0.85, 0.4] : [0.15, 0.6, 0.45, 1],
        });
      });
      if (position[position.length - 1]!.frame < end) {
        position.push(kf(end, [0, 0]));
      }
      const fadeWin = Math.max(1, Math.round(win * 0.3));
      return {
        ...still,
        position,
        opacity: [kf(0, 0), kf(fadeWin, 1),
          ...(fadeWin < end ? [kf(end, 1)] : [])],
      };
    }
    case 'floating': {
      // Gentle vertical bob: quarter-period keyframes with ease-in-out
      // segments approximate a sine; starts/ends exactly at rest so it
      // loops cleanly. Slight horizontal drift + rotation for life.
      const period = Math.max(24, Math.round(duration / Math.max(1,
        Math.round(duration / 72))));
      const ampY = height * 0.018 * intensity;
      const ampX = width * 0.004 * intensity;
      const position: Keyframe[] = [];
      const rotation: Keyframe[] = [];
      const quarter = Math.max(2, Math.round(period / 4));
      for (let frame = 0; frame < end; frame += quarter) {
        const phase = (2 * Math.PI * frame) / period;
        position.push(kf(frame, [
          Math.sin(phase * 0.5) * ampX || 0, -Math.sin(phase) * ampY || 0,
        ]));
        rotation.push(kf(frame, Math.sin(phase) * 1.2 * intensity));
      }
      position.push(kf(end, [0, 0]));
      rotation.push(kf(end, 0));
      return { position, scale: still.scale, rotation };
    }
    case 'camera-shake': {
      // Stronger sibling of gentle-shake, written to camera tracks.
      const seed = (options.seed ?? 11) >>> 0;
      const amp = width * 0.009 * intensity;
      const step = Math.max(2, Math.round(duration / 30));
      const position: Keyframe[] = [kf(0, [0, 0], 'linear')];
      for (let frame = step; frame < end; frame += step) {
        const envelope = Math.sin((Math.PI * frame) / end);
        position.push(kf(frame, [
          hashNoise(seed, frame, 5, 0, 0) * amp * envelope,
          hashNoise(seed, frame, 6, 0, 0) * amp * 0.75 * envelope,
        ], 'linear'));
      }
      position.push(kf(end, [0, 0], 'linear'));
      const rotation: Keyframe[] = position.map((k) => kf(
        k.frame, hashNoise(seed, k.frame, 7, 0, 0) * 0.9 * intensity
          * Math.sin((Math.PI * k.frame) / Math.max(1, end)),
        'linear',
      ));
      rotation[0] = kf(0, 0, 'linear');
      rotation[rotation.length - 1] = kf(end, 0, 'linear');
      return { ...still, position, rotation };
    }
    default:
      return still;
  }
}

// ---------------------------------------------------------------------------
// 6. Template rotation estimation (tracking: measure rotation, not just xy)
// ---------------------------------------------------------------------------

export interface RotationEstimate {
  /** Degrees, positive = content rotated clockwise on screen (y-down). */
  angleDeg: number;
  /** 0..1, clamped ZNCC peak at the winning angle. */
  confidence: number;
  /** Raw ZNCC at the winning angle (-1..1). */
  zncc: number;
  /** True when the template has no texture to measure. */
  flat: boolean;
}

export interface RotationOptions {
  /** Search range +/- degrees. Default 45, max 180. */
  maxAngleDeg?: number;
  /** Coarse search step, degrees. Default 3 (refined afterwards). */
  coarseStepDeg?: number;
}

/** Bilinear grayscale sample, edge-clamped. */
export function sampleGrayBilinear(frame: GrayFrame, x: number, y: number): number {
  const cx = clamp(x, 0, frame.width - 1);
  const cy = clamp(y, 0, frame.height - 1);
  const x0 = Math.floor(cx), y0 = Math.floor(cy);
  const x1 = Math.min(frame.width - 1, x0 + 1);
  const y1 = Math.min(frame.height - 1, y0 + 1);
  const fx = cx - x0, fy = cy - y0;
  const d = frame.data;
  const w = frame.width;
  return (d[y0 * w + x0]! * (1 - fx) + d[y0 * w + x1]! * fx) * (1 - fy)
    + (d[y1 * w + x0]! * (1 - fx) + d[y1 * w + x1]! * fx) * fy;
}

/**
 * Estimate how far the content of `template` has rotated inside `frame`,
 * around `center` (frame px; the template is assumed centered there).
 * Coarse angle search + successive halving refinement, scoring each angle
 * by ZNCC between template samples and frame samples rotated by that angle.
 * Samples live in a disc of radius min(template)/2 - 1 on a capped grid
 * (<= ~1600 points), so one estimate costs a few tens of thousands of
 * operations — cheap enough per tracked frame.
 *
 * Sign convention: if the frame content is the template rotated clockwise
 * on screen by theta, the result is +theta. A flat template returns
 * { angleDeg: 0, confidence: 0, flat: true } instead of a fake angle.
 */
export function estimateTemplateRotation(
  template: GrayFrame, frame: GrayFrame,
  center: FxPoint, options: RotationOptions = {},
): RotationEstimate {
  validateGrayFrame(template, 'template');
  validateGrayFrame(frame, 'frame');
  if (template.width > 512 || template.height > 512) {
    throw new RangeError('estimateTemplateRotation: template must be <= 512x512');
  }
  if (!Number.isFinite(center.x) || !Number.isFinite(center.y)) {
    throw new RangeError('estimateTemplateRotation: center must be finite');
  }
  const maxAngle = clamp(finiteOr(options.maxAngleDeg ?? 45, 45), 1, 180);
  const coarseStep = clamp(finiteOr(options.coarseStepDeg ?? 3, 3), 0.5, 15);
  const radius = Math.min(template.width, template.height) / 2 - 1;
  if (radius < 3) return { angleDeg: 0, confidence: 0, zncc: 0, flat: true };
  const tcx = (template.width - 1) / 2;
  const tcy = (template.height - 1) / 2;
  const stride = Math.max(1, Math.floor((radius * 2) / 40));
  const offsets: { dx: number; dy: number; value: number }[] = [];
  for (let dy = -radius; dy <= radius; dy += stride) {
    for (let dx = -radius; dx <= radius; dx += stride) {
      if (dx * dx + dy * dy > radius * radius) continue;
      offsets.push({
        dx, dy,
        value: sampleGrayBilinear(template, tcx + dx, tcy + dy),
      });
    }
  }
  const n = offsets.length;
  let mean = 0;
  for (const o of offsets) mean += o.value;
  mean /= n;
  let varSum = 0;
  for (const o of offsets) varSum += (o.value - mean) ** 2;
  if (varSum < 1e-6) return { angleDeg: 0, confidence: 0, zncc: 0, flat: true };
  const templateNorm = Math.sqrt(varSum);

  const score = (angleDeg: number): number => {
    const rad = (angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    let sum = 0;
    const sampled = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const o = offsets[i]!;
      const v = sampleGrayBilinear(
        frame,
        center.x + cos * o.dx - sin * o.dy,
        center.y + sin * o.dx + cos * o.dy,
      );
      sampled[i] = v;
      sum += v;
    }
    const patchMean = sum / n;
    let cov = 0, patchVar = 0;
    for (let i = 0; i < n; i++) {
      const dc = sampled[i]! - patchMean;
      cov += (offsets[i]!.value - mean) * dc;
      patchVar += dc * dc;
    }
    if (patchVar < 1e-6) return -1;
    return cov / (templateNorm * Math.sqrt(patchVar));
  };

  let bestAngle = 0;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (let a = -maxAngle; a <= maxAngle + 1e-9; a += coarseStep) {
    const s = score(a);
    if (s > bestScore) { bestScore = s; bestAngle = a; }
  }
  // Refine by halving the step around the winner (locally unimodal peak).
  let step = coarseStep / 2;
  while (step > 0.05) {
    for (const candidate of [bestAngle - step, bestAngle + step]) {
      if (candidate < -maxAngle - coarseStep || candidate > maxAngle + coarseStep) continue;
      const s = score(candidate);
      if (s > bestScore) { bestScore = s; bestAngle = candidate; }
    }
    step /= 2;
  }
  const normalized = ((bestAngle % 360) + 360) % 360;
  const angleDeg = normalized > 180 ? normalized - 360 : normalized;
  return {
    angleDeg,
    confidence: clamp01(bestScore),
    zncc: clamp(bestScore, -1, 1),
    flat: false,
  };
}

// ---------------------------------------------------------------------------
// 5.9 Blending Options («خيارات الدمج» as in 4.4.5 phase62): layer styles
// beyond the 12 blend modes — outer Stroke, Color Overlay, Gradient
// Overlay and Outer Glow. One pure raster implementation feeds both
// compositor paths (Canvas2D drawImage and WebGL2 texture upload), so
// preview and export share identical semantics. Styles derive from the
// layer alpha: stroke/glow expand outside the silhouette, overlays tint
// inside it. Sizes are sequence px at the layer's displayed size; the
// caller passes pxScale = source px per displayed px.
// ---------------------------------------------------------------------------

export interface LayerStroke59 {
  enabled: boolean; color: string; sizePx: number; opacity: number;
}
export interface LayerColorOverlay59 {
  enabled: boolean; color: string; opacity: number;
}
export interface LayerGradientOverlay59 {
  enabled: boolean; color1: string; color2: string;
  angleDeg: number; opacity: number;
}
export interface LayerOuterGlow59 {
  enabled: boolean; color: string; sizePx: number;
  /** 0..1: how solid the glow core is before it falls off. */
  spread: number; opacity: number;
}
export interface LayerStyle59 {
  stroke: LayerStroke59;
  colorOverlay: LayerColorOverlay59;
  gradientOverlay: LayerGradientOverlay59;
  outerGlow: LayerOuterGlow59;
  /** 6.1 optional parts: absent = off, pre-6.1 projects unchanged.
   *  Gradient *fill* is the gradientOverlay above (tint inside the
   *  silhouette; shape stickers are PNGs so overlay is the honest fill),
   *  and text keeps its own gradient filter. */
  dropShadow?: LayerDropShadow61;
  innerShadow?: LayerInnerShadow61;
  /** Additional drop shadows painted under dropShadow (max 4). */
  shadows?: LayerDropShadow61[];
  gradientStroke?: LayerGradientStroke61;
}

/** 6.1 drop shadow. offsetX/offsetY (sequence px) are canonical;
 *  angle/distance are derived views of the same vector. */
export interface LayerDropShadow61 {
  enabled: boolean; color: string;
  offsetX: number; offsetY: number;
  blurPx: number; spreadPx: number; opacity: number;
}
export interface LayerInnerShadow61 {
  enabled: boolean; color: string;
  offsetX: number; offsetY: number;
  blurPx: number; opacity: number;
}
export interface LayerGradientStroke61 {
  enabled: boolean; color1: string; color2: string;
  angleDeg: number; sizePx: number; opacity: number;
}
export const MAX_LAYER_SHADOWS61 = 4;
export const LAYER_SHADOW_LIMITS61 = {
  offsetPx: { min: -256, max: 256 },
  blurPx: { min: 0, max: 128 },
  spreadPx: { min: 0, max: 64 },
} as const;
export function defaultDropShadow61(): LayerDropShadow61 {
  return {
    enabled: false, color: '#000000', offsetX: 8, offsetY: 10,
    blurPx: 12, spreadPx: 0, opacity: 0.55,
  };
}
export function defaultInnerShadow61(): LayerInnerShadow61 {
  return {
    enabled: false, color: '#000000', offsetX: 4, offsetY: 6,
    blurPx: 10, opacity: 0.5,
  };
}
export function defaultGradientStroke61(): LayerGradientStroke61 {
  return {
    enabled: false, color1: '#2563eb', color2: '#f59e0b',
    angleDeg: 90, sizePx: 6, opacity: 1,
  };
}
/** Angle (deg, 0=right, y-down) + distance view of a shadow offset. */
export function shadowAngleDistance61(
  sh: Pick<LayerDropShadow61, 'offsetX' | 'offsetY'>,
): { angleDeg: number; distancePx: number } {
  const distancePx = Math.hypot(sh.offsetX, sh.offsetY);
  const angleDeg = distancePx === 0 ? 0
    : ((Math.atan2(sh.offsetY, sh.offsetX) * 180) / Math.PI + 360) % 360;
  return { angleDeg, distancePx };
}
export function shadowOffsetFromAngle61(
  angleDeg: number, distancePx: number,
): { offsetX: number; offsetY: number } {
  const rad = (angleDeg * Math.PI) / 180;
  const d = clamp(finiteOr(distancePx, 0), 0, 362);
  return {
    offsetX: clamp(Math.cos(rad) * d, -256, 256),
    offsetY: clamp(Math.sin(rad) * d, -256, 256),
  };
}

export const LAYER_STYLE_LIMITS59 = {
  strokeSizePx: { min: 0, max: 64 },
  glowSizePx: { min: 0, max: 128 },
} as const;

export function defaultLayerStyle59(): LayerStyle59 {
  return {
    stroke: { enabled: false, color: '#000000', sizePx: 6, opacity: 1 },
    colorOverlay: { enabled: false, color: '#ef4444', opacity: 0.5 },
    gradientOverlay: {
      enabled: false, color1: '#2563eb', color2: '#f59e0b',
      angleDeg: 90, opacity: 0.6,
    },
    outerGlow: {
      enabled: false, color: '#facc15', sizePx: 24, spread: 0.25, opacity: 0.8,
    },
  };
}

const HEX59 = /^#[0-9a-fA-F]{6}$/;
const hexOr = (v: unknown, fallback: string): string =>
  typeof v === 'string' && HEX59.test(v) ? v.toLowerCase() : fallback;

function normalizeDropShadow61(
  input: Partial<LayerDropShadow61>,
): LayerDropShadow61 {
  const d = defaultDropShadow61();
  return {
    enabled: input.enabled === true,
    color: hexOr(input.color, d.color),
    offsetX: clamp(finiteOr(input.offsetX, d.offsetX),
      LAYER_SHADOW_LIMITS61.offsetPx.min, LAYER_SHADOW_LIMITS61.offsetPx.max),
    offsetY: clamp(finiteOr(input.offsetY, d.offsetY),
      LAYER_SHADOW_LIMITS61.offsetPx.min, LAYER_SHADOW_LIMITS61.offsetPx.max),
    blurPx: clamp(finiteOr(input.blurPx, d.blurPx),
      LAYER_SHADOW_LIMITS61.blurPx.min, LAYER_SHADOW_LIMITS61.blurPx.max),
    spreadPx: clamp(finiteOr(input.spreadPx, d.spreadPx),
      LAYER_SHADOW_LIMITS61.spreadPx.min, LAYER_SHADOW_LIMITS61.spreadPx.max),
    opacity: clamp01(finiteOr(input.opacity, d.opacity)),
  };
}

export function normalizeLayerStyle59(
  input?: {
    stroke?: Partial<LayerStroke59>;
    colorOverlay?: Partial<LayerColorOverlay59>;
    gradientOverlay?: Partial<LayerGradientOverlay59>;
    outerGlow?: Partial<LayerOuterGlow59>;
    dropShadow?: Partial<LayerDropShadow61>;
    innerShadow?: Partial<LayerInnerShadow61>;
    shadows?: Partial<LayerDropShadow61>[];
    gradientStroke?: Partial<LayerGradientStroke61>;
  } | null,
): LayerStyle59 {
  const d = defaultLayerStyle59();
  if (!input || typeof input !== 'object') return d;
  const s = input.stroke ?? {};
  const c = input.colorOverlay ?? {};
  const g = input.gradientOverlay ?? {};
  const o = input.outerGlow ?? {};
  return {
    stroke: {
      enabled: s.enabled === true,
      color: hexOr(s.color, d.stroke.color),
      sizePx: clamp(finiteOr(s.sizePx, d.stroke.sizePx),
        LAYER_STYLE_LIMITS59.strokeSizePx.min,
        LAYER_STYLE_LIMITS59.strokeSizePx.max),
      opacity: clamp01(finiteOr(s.opacity, d.stroke.opacity)),
    },
    colorOverlay: {
      enabled: c.enabled === true,
      color: hexOr(c.color, d.colorOverlay.color),
      opacity: clamp01(finiteOr(c.opacity, d.colorOverlay.opacity)),
    },
    gradientOverlay: {
      enabled: g.enabled === true,
      color1: hexOr(g.color1, d.gradientOverlay.color1),
      color2: hexOr(g.color2, d.gradientOverlay.color2),
      angleDeg: clamp(finiteOr(g.angleDeg, d.gradientOverlay.angleDeg), -360, 360),
      opacity: clamp01(finiteOr(g.opacity, d.gradientOverlay.opacity)),
    },
    outerGlow: {
      enabled: o.enabled === true,
      color: hexOr(o.color, d.outerGlow.color),
      sizePx: clamp(finiteOr(o.sizePx, d.outerGlow.sizePx),
        LAYER_STYLE_LIMITS59.glowSizePx.min,
        LAYER_STYLE_LIMITS59.glowSizePx.max),
      spread: clamp01(finiteOr(o.spread, d.outerGlow.spread)),
      opacity: clamp01(finiteOr(o.opacity, d.outerGlow.opacity)),
    },
    // 6.1 parts stay absent when absent (neutral).
    ...(input.dropShadow
      ? { dropShadow: normalizeDropShadow61(input.dropShadow) } : {}),
    ...(input.innerShadow ? {
      innerShadow: {
        enabled: input.innerShadow.enabled === true,
        color: hexOr(input.innerShadow.color, '#000000'),
        offsetX: clamp(finiteOr(input.innerShadow.offsetX, 4),
          LAYER_SHADOW_LIMITS61.offsetPx.min, LAYER_SHADOW_LIMITS61.offsetPx.max),
        offsetY: clamp(finiteOr(input.innerShadow.offsetY, 6),
          LAYER_SHADOW_LIMITS61.offsetPx.min, LAYER_SHADOW_LIMITS61.offsetPx.max),
        blurPx: clamp(finiteOr(input.innerShadow.blurPx, 10),
          LAYER_SHADOW_LIMITS61.blurPx.min, LAYER_SHADOW_LIMITS61.blurPx.max),
        opacity: clamp01(finiteOr(input.innerShadow.opacity, 0.5)),
      },
    } : {}),
    ...(Array.isArray(input.shadows) ? {
      shadows: input.shadows.slice(0, MAX_LAYER_SHADOWS61)
        .map((sh) => normalizeDropShadow61(sh ?? {})),
    } : {}),
    ...(input.gradientStroke ? {
      gradientStroke: {
        enabled: input.gradientStroke.enabled === true,
        color1: hexOr(input.gradientStroke.color1, '#2563eb'),
        color2: hexOr(input.gradientStroke.color2, '#f59e0b'),
        angleDeg: clamp(finiteOr(input.gradientStroke.angleDeg, 90), -360, 360),
        sizePx: clamp(finiteOr(input.gradientStroke.sizePx, 6),
          LAYER_STYLE_LIMITS59.strokeSizePx.min,
          LAYER_STYLE_LIMITS59.strokeSizePx.max),
        opacity: clamp01(finiteOr(input.gradientStroke.opacity, 1)),
      },
    } : {}),
  };
}

export function validateLayerStyle59(style: unknown): string[] {
  if (style === null || typeof style !== 'object') {
    return ['layer style: expected an object'];
  }
  const errors: string[] = [];
  const root = style as Record<string, unknown>;
  const check = (
    name: string, colors: string[],
    nums: [string, number, number][],
  ): void => {
    const part = root[name];
    if (part === null || typeof part !== 'object') {
      errors.push(`layer style: ${name} must be an object`);
      return;
    }
    const p = part as Record<string, unknown>;
    if (typeof p.enabled !== 'boolean') {
      errors.push(`layer style: ${name}.enabled must be boolean`);
    }
    for (const color of colors) {
      if (typeof p[color] !== 'string' || !HEX59.test(p[color] as string)) {
        errors.push(`layer style: ${name}.${color} must be #rrggbb`);
      }
    }
    for (const [field, lo, hi] of nums) {
      const v = p[field];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) {
        errors.push(`layer style: ${name}.${field} must be within ${lo}..${hi}`);
      }
    }
  };
  check('stroke', ['color'], [
    ['sizePx', 0, LAYER_STYLE_LIMITS59.strokeSizePx.max], ['opacity', 0, 1],
  ]);
  check('colorOverlay', ['color'], [['opacity', 0, 1]]);
  check('gradientOverlay', ['color1', 'color2'], [
    ['angleDeg', -360, 360], ['opacity', 0, 1],
  ]);
  check('outerGlow', ['color'], [
    ['sizePx', 0, LAYER_STYLE_LIMITS59.glowSizePx.max],
    ['spread', 0, 1], ['opacity', 0, 1],
  ]);
  // 6.1 optional parts: absent is valid; present must be complete.
  const shadowNums: [string, number, number][] = [
    ['offsetX', LAYER_SHADOW_LIMITS61.offsetPx.min, LAYER_SHADOW_LIMITS61.offsetPx.max],
    ['offsetY', LAYER_SHADOW_LIMITS61.offsetPx.min, LAYER_SHADOW_LIMITS61.offsetPx.max],
    ['blurPx', LAYER_SHADOW_LIMITS61.blurPx.min, LAYER_SHADOW_LIMITS61.blurPx.max],
    ['spreadPx', LAYER_SHADOW_LIMITS61.spreadPx.min, LAYER_SHADOW_LIMITS61.spreadPx.max],
    ['opacity', 0, 1],
  ];
  if (root.dropShadow !== undefined) check('dropShadow', ['color'], shadowNums);
  if (root.innerShadow !== undefined) {
    check('innerShadow', ['color'], shadowNums.filter(([f]) => f !== 'spreadPx'));
  }
  if (root.gradientStroke !== undefined) {
    check('gradientStroke', ['color1', 'color2'], [
      ['angleDeg', -360, 360],
      ['sizePx', 0, LAYER_STYLE_LIMITS59.strokeSizePx.max], ['opacity', 0, 1],
    ]);
  }
  if (root.shadows !== undefined) {
    if (!Array.isArray(root.shadows) || root.shadows.length > MAX_LAYER_SHADOWS61) {
      errors.push(`layer style: shadows must be an array of at most ${MAX_LAYER_SHADOWS61}`);
    } else {
      root.shadows.forEach((entry, i) => {
        const holder: Record<string, unknown> = { [`shadows[${i}]`]: entry };
        const part = holder[`shadows[${i}]`];
        if (part === null || typeof part !== 'object') {
          errors.push(`layer style: shadows[${i}] must be an object`);
          return;
        }
        const rec = part as Record<string, unknown>;
        if (typeof rec.enabled !== 'boolean') {
          errors.push(`layer style: shadows[${i}].enabled must be boolean`);
        }
        if (typeof rec.color !== 'string' || !HEX59.test(rec.color)) {
          errors.push(`layer style: shadows[${i}].color must be #rrggbb`);
        }
        for (const [field, lo, hi] of shadowNums) {
          const v = rec[field];
          if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) {
            errors.push(`layer style: shadows[${i}].${field} must be within ${lo}..${hi}`);
          }
        }
      });
    }
  }
  return errors;
}

export function isActiveLayerStyle59(
  style: LayerStyle59 | undefined | null,
): boolean {
  if (!style) return false;
  const s = normalizeLayerStyle59(style);
  const shadowOn = (sh?: LayerDropShadow61): boolean =>
    Boolean(sh?.enabled && sh.opacity > 0);
  return (s.stroke.enabled && s.stroke.sizePx > 0 && s.stroke.opacity > 0)
    || (s.colorOverlay.enabled && s.colorOverlay.opacity > 0)
    || (s.gradientOverlay.enabled && s.gradientOverlay.opacity > 0)
    || (s.outerGlow.enabled && s.outerGlow.sizePx > 0 && s.outerGlow.opacity > 0)
    || shadowOn(s.dropShadow)
    || (s.shadows ?? []).some(shadowOn)
    || Boolean(s.innerShadow?.enabled && s.innerShadow.opacity > 0)
    || Boolean(s.gradientStroke?.enabled && s.gradientStroke.sizePx > 0
      && s.gradientStroke.opacity > 0);
}

function rgb59(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

/** Chamfer distance (px) from every pixel to the nearest alpha>0.5 px. */
function alphaDistance59(alpha: Float32Array, w: number, h: number): Float32Array {
  const dist = new Float32Array(w * h);
  const INF = 1e9;
  for (let i = 0; i < w * h; i++) dist[i] = alpha[i]! > 0.5 ? 0 : INF;
  const D1 = 1;
  const D2 = Math.SQRT2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let d = dist[i]!;
      if (x > 0) d = Math.min(d, dist[i - 1]! + D1);
      if (y > 0) d = Math.min(d, dist[i - w]! + D1);
      if (x > 0 && y > 0) d = Math.min(d, dist[i - w - 1]! + D2);
      if (x < w - 1 && y > 0) d = Math.min(d, dist[i - w + 1]! + D2);
      dist[i] = d;
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      let d = dist[i]!;
      if (x < w - 1) d = Math.min(d, dist[i + 1]! + D1);
      if (y < h - 1) d = Math.min(d, dist[i + w]! + D1);
      if (x < w - 1 && y < h - 1) d = Math.min(d, dist[i + w + 1]! + D2);
      if (x > 0 && y < h - 1) d = Math.min(d, dist[i + w - 1]! + D2);
      dist[i] = d;
    }
  }
  return dist;
}

/** Separable box blur of a single channel, radius in px. */
function blurChannel59(
  src: Float32Array, w: number, h: number, radius: number,
): Float32Array {
  if (radius < 0.5) return src.slice();
  const r = Math.max(1, Math.round(radius));
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let x = -r; x <= r; x++) {
      sum += src[y * w + Math.min(w - 1, Math.max(0, x))]!;
    }
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = sum / (2 * r + 1);
      const leave = src[y * w + Math.max(0, x - r)]!;
      const enter = src[y * w + Math.min(w - 1, x + r + 1)]!;
      sum += enter - leave;
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) {
      sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x]!;
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / (2 * r + 1);
      const leave = tmp[Math.max(0, y - r) * w + x]!;
      const enter = tmp[Math.min(h - 1, y + r + 1) * w + x]!;
      sum += enter - leave;
    }
  }
  return out;
}

export interface LayerStyleRaster59 {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  /** Transparent padding added on every side (source px). */
  pad: number;
}

/**
 * Apply the layer styles to an RGBA raster. Returns a possibly padded
 * raster (stroke/glow expand outside the silhouette); the caller
 * expands the layer rect by pad/width and pad/height on each side so
 * the content keeps its size and position. Input is never mutated.
 */
export function applyLayerStyleRaster59(
  input: Uint8ClampedArray, w: number, h: number,
  styleInput: LayerStyle59, pxScale = 1,
): LayerStyleRaster59 {
  const style = normalizeLayerStyle59(styleInput);
  const scale = Math.max(0.01, finiteOr(pxScale, 1));
  const strokePx = style.stroke.enabled ? style.stroke.sizePx * scale : 0;
  const glowPx = style.outerGlow.enabled ? style.outerGlow.sizePx * scale : 0;
  const gradStrokePx = style.gradientStroke?.enabled
    ? style.gradientStroke.sizePx * scale : 0;
  const dropShadows = [
    ...(style.shadows ?? []),
    ...(style.dropShadow ? [style.dropShadow] : []),
  ].filter((sh) => sh.enabled && sh.opacity > 0);
  const shadowReach = dropShadows.reduce((m, sh) => Math.max(m,
    (Math.max(Math.abs(sh.offsetX), Math.abs(sh.offsetY))
      + sh.blurPx * 1.6 + sh.spreadPx) * scale), 0);
  const pad = Math.min(768, Math.ceil(Math.max(
    strokePx, gradStrokePx, glowPx * 1.6, shadowReach)));
  const W = w + pad * 2;
  const H = h + pad * 2;
  const alpha = new Float32Array(W * H);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      alpha[(y + pad) * W + (x + pad)] = input[(y * w + x) * 4 + 3]! / 255;
    }
  }
  // Output starts transparent; glow, then stroke, then content.
  const out = new Float32Array(W * H * 4);
  const composite = (
    i: number, rgb: [number, number, number], a: number,
  ): void => {
    if (a <= 0) return;
    const dstA = out[i * 4 + 3]!;
    const outA = a + dstA * (1 - a);
    if (outA <= 0) return;
    for (let ch = 0; ch < 3; ch++) {
      out[i * 4 + ch] = (rgb[ch]! * a + out[i * 4 + ch]! * dstA * (1 - a)) / outA;
    }
    out[i * 4 + 3] = outA;
  };
  if (glowPx > 0 && style.outerGlow.opacity > 0) {
    const blurred = blurChannel59(alpha, W, H, glowPx * 0.75);
    const rgb = rgb59(style.outerGlow.color);
    const spread = style.outerGlow.spread;
    for (let i = 0; i < W * H; i++) {
      // Spread solidifies the core: remap blurred alpha upward.
      const a = clamp01((Math.sqrt(blurred[i]!) - spread * 0.3) / Math.max(0.05, 1 - spread * 0.3));
      composite(i, rgb, a * style.outerGlow.opacity * (1 - alpha[i]! * 0.85));
    }
  }
  // 6.1 drop shadows: shifted alpha, spread dilates via distance field,
  // blur softens; painted under stroke/content, list order back-to-front
  // (shadows[] first, then the main dropShadow on top of them).
  const shiftedAlpha = (ox: number, oy: number, invert = false): Float32Array => {
    const outA = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const sx = Math.round(x - ox), sy = Math.round(y - oy);
        const v = sx < 0 || sx >= W || sy < 0 || sy >= H
          ? 0 : alpha[sy * W + sx]!;
        outA[y * W + x] = invert ? 1 - v : v;
      }
    }
    return outA;
  };
  for (const sh of dropShadows) {
    const shifted = shiftedAlpha(sh.offsetX * scale, sh.offsetY * scale);
    let field = sh.blurPx * scale > 0.5
      ? blurChannel59(shifted, W, H, sh.blurPx * scale * 0.75) : shifted;
    if (sh.spreadPx * scale > 0.5) {
      const dist = alphaDistance59(shifted, W, H);
      const spread = sh.spreadPx * scale;
      const dilated = new Float32Array(W * H);
      for (let i = 0; i < W * H; i++) {
        dilated[i] = Math.max(field[i]!, clamp01(spread + 0.5 - dist[i]!));
      }
      field = dilated;
    }
    const rgb = rgb59(sh.color);
    for (let i = 0; i < W * H; i++) {
      if (field[i]! > 0) composite(i, rgb, clamp01(field[i]!) * sh.opacity);
    }
  }
  if (strokePx > 0 && style.stroke.opacity > 0) {
    const dist = alphaDistance59(alpha, W, H);
    const rgb = rgb59(style.stroke.color);
    for (let i = 0; i < W * H; i++) {
      if (alpha[i]! >= 0.999) continue;
      const cover = clamp01(strokePx + 0.5 - dist[i]!);
      composite(i, rgb, cover * style.stroke.opacity * (1 - alpha[i]!));
    }
  }
  if (gradStrokePx > 0 && style.gradientStroke!.opacity > 0) {
    const gs = style.gradientStroke!;
    const dist = alphaDistance59(alpha, W, H);
    const rgb1 = rgb59(gs.color1);
    const rgb2 = rgb59(gs.color2);
    const rad = (gs.angleDeg * Math.PI) / 180;
    const gdx = Math.cos(rad), gdy = Math.sin(rad);
    const span = Math.max(1, Math.abs(gdx) * w + Math.abs(gdy) * h);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (alpha[i]! >= 0.999) continue;
        const cover = clamp01(gradStrokePx + 0.5 - dist[i]!);
        if (cover <= 0) continue;
        const tPos = clamp01(
          (((x - pad) - w / 2) * gdx + ((y - pad) - h / 2) * gdy) / span + 0.5);
        composite(i, [
          rgb1[0] + (rgb2[0] - rgb1[0]) * tPos,
          rgb1[1] + (rgb2[1] - rgb1[1]) * tPos,
          rgb1[2] + (rgb2[2] - rgb1[2]) * tPos,
        ], cover * gs.opacity * (1 - alpha[i]!));
      }
    }
  }
  const overlayRgb = style.colorOverlay.enabled
    ? rgb59(style.colorOverlay.color) : null;
  const grad1 = style.gradientOverlay.enabled
    ? rgb59(style.gradientOverlay.color1) : null;
  const grad2 = style.gradientOverlay.enabled
    ? rgb59(style.gradientOverlay.color2) : null;
  const gradRad = (style.gradientOverlay.angleDeg * Math.PI) / 180;
  const gradDx = Math.cos(gradRad);
  const gradDy = Math.sin(gradRad);
  const gradSpan = Math.max(1, Math.abs(gradDx) * w + Math.abs(gradDy) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const srcI = (y * w + x) * 4;
      const a = input[srcI + 3]! / 255;
      if (a <= 0) continue;
      let r = input[srcI]!;
      let g = input[srcI + 1]!;
      let b = input[srcI + 2]!;
      if (overlayRgb && style.colorOverlay.opacity > 0) {
        const t = style.colorOverlay.opacity;
        r += (overlayRgb[0] - r) * t;
        g += (overlayRgb[1] - g) * t;
        b += (overlayRgb[2] - b) * t;
      }
      if (grad1 && grad2 && style.gradientOverlay.opacity > 0) {
        const tPos = clamp01(
          ((x - w / 2) * gradDx + (y - h / 2) * gradDy) / gradSpan + 0.5);
        const t = style.gradientOverlay.opacity;
        r += ((grad1[0] + (grad2[0] - grad1[0]) * tPos) - r) * t;
        g += ((grad1[1] + (grad2[1] - grad1[1]) * tPos) - g) * t;
        b += ((grad1[2] + (grad2[2] - grad1[2]) * tPos) - b) * t;
      }
      composite((y + pad) * W + (x + pad), [r, g, b], a);
    }
  }
  // 6.1 inner shadow: blurred inverted alpha, clipped to the silhouette,
  // composited over the content so edges shade inward.
  const inner = style.innerShadow;
  if (inner?.enabled && inner.opacity > 0) {
    const inv = shiftedAlpha(inner.offsetX * scale, inner.offsetY * scale, true);
    const field = inner.blurPx * scale > 0.5
      ? blurChannel59(inv, W, H, inner.blurPx * scale * 0.75) : inv;
    const rgb = rgb59(inner.color);
    for (let i = 0; i < W * H; i++) {
      const a = alpha[i]! * clamp01(field[i]!) * inner.opacity;
      if (a > 0) composite(i, rgb, a);
    }
  }
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    data[i * 4] = out[i * 4]!;
    data[i * 4 + 1] = out[i * 4 + 1]!;
    data[i * 4 + 2] = out[i * 4 + 2]!;
    data[i * 4 + 3] = out[i * 4 + 3]! * 255;
  }
  return { data, width: W, height: H, pad };
}
