/**
 * 6.1 phase C — Motion: temporal motion blur settings/sampling, named
 * ease presets, multi-keyframe selection operations, motion-path
 * geometry, custom motion presets, and the premultiplied accumulation
 * reference the compositor mirrors (Canvas2D 'lighter' / WebGL2
 * additive). Pure; no I/O; inputs are never mutated.
 *
 * Motion blur model (After Effects style): a clip may carry optional
 * `motionBlur` settings. When active, scene evaluation re-evaluates the
 * whole scene at sub-frame times spread symmetrically around the frame
 * (shutter angle 180° = half a frame of exposure) and attaches the
 * matching layer variants to the layer; the compositor averages those
 * variants premultiplied, in preview and export through the same code
 * path. Absent/disabled = exactly the pre-6.1 single evaluation, zero
 * extra cost. The source frame of media is held (the layer's motion —
 * transform/opacity/box/effects/animation/parent/camera — is what is
 * sampled), which is the standard transform motion-blur semantics.
 */
import {
  ANIMATABLE_PROPS, clone,
  type AnimatableProp, type AnimationPreset, type CameraSettings,
  type Clip, type ClipAnimation, type ClipKeyframes, type ClipKind,
} from './model.js';
import {
  cloneKeyframe, cloneTrack, evaluatePositionTrack, splitTrackAtFrame,
  validateTrack,
  type BezierHandles, type Keyframe, type KeyframeTrack,
} from './keyframes.js';
import {
  generateMotionPreset, type MotionPresetId,
} from './fx51.js';

const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));
const finiteOr = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

// ---------------------------------------------------------------------------
// Motion blur settings
// ---------------------------------------------------------------------------

export interface MotionBlurSettings61 {
  enabled: boolean;
  /** Shutter angle in degrees: 180 = exposure over half a frame,
   *  360 = a full frame, 0 = no blur. This is the strength control. */
  shutterAngleDeg: number;
  /** Sub-frame samples averaged per frame (2..32). */
  samples: number;
}

export const MOTION_BLUR_LIMITS61 = {
  shutterAngleDeg: { min: 0, max: 360 },
  samples: { min: 2, max: 32 },
  /** Preview draws at most this many samples (export uses the full
   *  count); the span is identical, only the sampling density differs. */
  previewSampleCap: 8,
  /** Hard cap on distinct sub-frame scene evaluations per frame when
   *  several layers carry different settings (groups are halved
   *  deterministically until the union fits). */
  maxUnionOffsets: 96,
} as const;

export function defaultMotionBlur61(): MotionBlurSettings61 {
  return { enabled: false, shutterAngleDeg: 180, samples: 8 };
}

/** Clamp/fill settings for UI patches; never throws. */
export function normalizeMotionBlur61(
  input: Partial<MotionBlurSettings61> | null | undefined,
): MotionBlurSettings61 {
  const base = defaultMotionBlur61();
  if (!input || typeof input !== 'object') return base;
  return {
    enabled: input.enabled === true,
    shutterAngleDeg: clamp(
      finiteOr(input.shutterAngleDeg, base.shutterAngleDeg),
      MOTION_BLUR_LIMITS61.shutterAngleDeg.min,
      MOTION_BLUR_LIMITS61.shutterAngleDeg.max),
    samples: Math.round(clamp(
      finiteOr(input.samples, base.samples),
      MOTION_BLUR_LIMITS61.samples.min,
      MOTION_BLUR_LIMITS61.samples.max)),
  };
}

/** Strict validation for project/preference files: unknown keys, wrong
 *  types and out-of-range values are errors, never silently repaired. */
export function validateMotionBlur61(input: unknown): string[] {
  const errors: string[] = [];
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return ['motionBlur must be an object'];
  }
  const rec = input as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (!['enabled', 'shutterAngleDeg', 'samples'].includes(key)) {
      errors.push(`motionBlur.${key} is unknown`);
    }
  }
  if (typeof rec.enabled !== 'boolean') {
    errors.push('motionBlur.enabled must be boolean');
  }
  const shutter = rec.shutterAngleDeg;
  if (typeof shutter !== 'number' || !Number.isFinite(shutter)
    || shutter < MOTION_BLUR_LIMITS61.shutterAngleDeg.min
    || shutter > MOTION_BLUR_LIMITS61.shutterAngleDeg.max) {
    errors.push('motionBlur.shutterAngleDeg must be within 0..360');
  }
  const samples = rec.samples;
  if (typeof samples !== 'number' || !Number.isInteger(samples)
    || samples < MOTION_BLUR_LIMITS61.samples.min
    || samples > MOTION_BLUR_LIMITS61.samples.max) {
    errors.push('motionBlur.samples must be an integer within 2..32');
  }
  return errors;
}

export function isMotionBlurActive61(
  settings: MotionBlurSettings61 | null | undefined,
): settings is MotionBlurSettings61 {
  return Boolean(settings?.enabled
    && settings.shutterAngleDeg > 0
    && settings.samples >= MOTION_BLUR_LIMITS61.samples.min);
}

/**
 * Sub-frame sample offsets (in frames) for one exposure, centred on the
 * frame: shutter 180° spans [-0.25, +0.25]. Midpoint sampling, so the
 * offsets are symmetric and never sit exactly on the frame edges.
 * `cap` limits the count (preview); the span is unchanged.
 */
export function motionBlurOffsets61(
  settings: MotionBlurSettings61, cap?: number,
): number[] {
  if (!isMotionBlurActive61(settings)) return [];
  const count = Math.max(
    MOTION_BLUR_LIMITS61.samples.min,
    Math.min(settings.samples, cap ?? settings.samples));
  const span = settings.shutterAngleDeg / 360;
  const offsets: number[] = [];
  for (let i = 0; i < count; i++) {
    offsets.push(-span / 2 + (span * (i + 0.5)) / count);
  }
  return offsets;
}

/** Symmetric subset of `items` with at most `cap` entries (preview cap
 *  applied to already-evaluated variants). */
export function pickMotionBlurVariants61<T>(
  items: readonly T[], cap: number,
): T[] {
  if (items.length <= cap) return [...items];
  const out: T[] = [];
  for (let i = 0; i < cap; i++) {
    out.push(items[Math.floor(((i + 0.5) * items.length) / cap)]!);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Premultiplied accumulation reference (compositor mirror)
// ---------------------------------------------------------------------------

/**
 * Average RGBA samples premultiplied: out.rgb = Σ(src.rgb·src.a·opacity)/N,
 * out.a = Σ(src.a·opacity)/N, on the 0..255 scale (Float32, unrounded).
 * This is exactly what the compositor computes: Canvas2D draws each
 * variant into an accumulation canvas with 'lighter' at alpha opacity/N,
 * WebGL2 adds the same premultiplied sample into an accumulation target.
 * A sample may be null (element absent at that sub-time); it still
 * counts toward N, so edges of a clip dim during the exposure — the
 * same behaviour as a real shutter opening before the element exists.
 */
export function accumulatePremultiplied61(
  samples: readonly ({ data: Uint8ClampedArray; opacity: number } | null)[],
  width: number, height: number,
): Float32Array {
  const out = new Float32Array(width * height * 4);
  const n = Math.max(1, samples.length);
  for (const sample of samples) {
    if (!sample) continue;
    const scale = clamp(sample.opacity, 0, 1) / n / 255;
    const d = sample.data;
    for (let i = 0; i < out.length; i += 4) {
      const a = d[i + 3]! * scale;
      out[i] = out[i]! + d[i]! * a;
      out[i + 1] = out[i + 1]! + d[i + 1]! * a;
      out[i + 2] = out[i + 2]! + d[i + 2]! * a;
      out[i + 3] = out[i + 3]! + d[i + 3]! * scale;
    }
  }
  return out;
}

/** Composite a premultiplied accumulation over an opaque destination. */
export function compositePremultiplied61(
  dst: Uint8ClampedArray, acc: Float32Array,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(dst.length);
  for (let i = 0; i < dst.length; i += 4) {
    const a = clamp(acc[i + 3]! / 255, 0, 1);
    out[i] = Math.round(acc[i]! + dst[i]! * (1 - a));
    out[i + 1] = Math.round(acc[i + 1]! + dst[i + 1]! * (1 - a));
    out[i + 2] = Math.round(acc[i + 2]! + dst[i + 2]! * (1 - a));
    out[i + 3] = 255;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Named ease presets
// ---------------------------------------------------------------------------

export type EasePreset61Id =
  | 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'hold';

export interface EasePreset61Info {
  id: EasePreset61Id;
  labelAr: string;
  labelEn: string;
  /** Cubic-bezier handles; absent for linear/hold. */
  bezier?: BezierHandles;
}

export const EASE_PRESETS61: readonly EasePreset61Info[] = [
  { id: 'linear', labelAr: 'خطي', labelEn: 'Linear' },
  { id: 'ease-in', labelAr: 'دخول متسارع', labelEn: 'Ease In', bezier: [0.42, 0, 1, 1] },
  { id: 'ease-out', labelAr: 'خروج متباطئ', labelEn: 'Ease Out', bezier: [0, 0, 0.58, 1] },
  { id: 'ease-in-out', labelAr: 'دخول وخروج ناعم', labelEn: 'Ease In Out', bezier: [0.42, 0, 0.58, 1] },
  { id: 'hold', labelAr: 'ثبات', labelEn: 'Hold' },
];

/** Apply a named ease to one keyframe (the segment starting there).
 *  Spatial handles and value are preserved; linear/hold drop the
 *  bezier handles, bezier presets write theirs (still editable after). */
export function applyEasePreset61(
  keyframe: Keyframe, preset: EasePreset61Id,
): Keyframe {
  const info = EASE_PRESETS61.find((p) => p.id === preset);
  if (!info) throw new RangeError(`unknown ease preset: ${preset}`);
  const next = cloneKeyframe(keyframe);
  if (preset === 'linear' || preset === 'hold') {
    next.easing = preset;
    delete next.bezier;
  } else {
    next.easing = 'bezier';
    next.bezier = [...info.bezier!] as BezierHandles;
  }
  return next;
}

/** Which named ease a keyframe currently carries, or 'custom' when its
 *  bezier handles were edited away from every preset. A bezier keyframe
 *  without stored handles uses the engine default (ease-in-out). */
export function detectEasePreset61(
  keyframe: Keyframe,
): EasePreset61Id | 'custom' {
  if (keyframe.easing === 'linear') return 'linear';
  if (keyframe.easing === 'hold') return 'hold';
  const handles = keyframe.bezier ?? [0.42, 0, 0.58, 1];
  for (const info of EASE_PRESETS61) {
    if (!info.bezier) continue;
    if (info.bezier.every((v, i) => Math.abs(v - handles[i]!) < 1e-9)) {
      return info.id;
    }
  }
  return 'custom';
}

/** Apply a named ease to the keyframes at `frames` (all when omitted). */
export function applyEasePresetToTrack61(
  track: readonly Keyframe[],
  preset: EasePreset61Id,
  frames?: ReadonlySet<number> | readonly number[],
): KeyframeTrack {
  const wanted = frames === undefined ? null : new Set(frames);
  return cloneTrack(track).map((kf) =>
    !wanted || wanted.has(kf.frame) ? applyEasePreset61(kf, preset) : kf);
}

// ---------------------------------------------------------------------------
// Multi-keyframe selection operations (pure)
// ---------------------------------------------------------------------------

/** Frames of keyframes inside the inclusive time range (marquee). */
export function selectKeyframesInRange61(
  track: readonly Keyframe[], fromFrame: number, toFrame: number,
): number[] {
  const lo = Math.min(fromFrame, toFrame);
  const hi = Math.max(fromFrame, toFrame);
  return track
    .filter((kf) => kf.frame >= lo && kf.frame <= hi)
    .map((kf) => kf.frame)
    .sort((a, b) => a - b);
}

/** Deep-cloned subset of a track (group copy). */
export function copySelectedKeyframes61(
  track: readonly Keyframe[], frames: ReadonlySet<number> | readonly number[],
): KeyframeTrack {
  const wanted = new Set(frames);
  return cloneTrack(track.filter((kf) => wanted.has(kf.frame)));
}

/** Remove every keyframe at `frames` (group delete). */
export function deleteKeyframes61(
  track: readonly Keyframe[], frames: ReadonlySet<number> | readonly number[],
): KeyframeTrack {
  const wanted = new Set(frames);
  return cloneTrack(track.filter((kf) => !wanted.has(kf.frame)));
}

export interface MoveKeyframesResult61 {
  track: KeyframeTrack;
  /** The delta actually applied after clamping (0 = no move). */
  deltaApplied: number;
}

/**
 * Shift a group of keyframes in time by `delta` frames. The delta is
 * clamped so the group stays within [0, maxFrame] and never lands on
 * an unselected keyframe (it stops at the last free position instead
 * of overwriting/deleting a neighbour). Relative spacing is preserved.
 */
export function moveKeyframes61(
  track: readonly Keyframe[],
  frames: ReadonlySet<number> | readonly number[],
  delta: number,
  maxFrame?: number,
): MoveKeyframesResult61 {
  const wanted = new Set(frames);
  const selected = track.filter((kf) => wanted.has(kf.frame));
  if (selected.length === 0 || !Number.isFinite(delta)) {
    return { track: cloneTrack(track), deltaApplied: 0 };
  }
  let applied = Math.round(delta);
  const minSel = Math.min(...selected.map((kf) => kf.frame));
  const maxSel = Math.max(...selected.map((kf) => kf.frame));
  applied = Math.max(applied, -minSel);
  if (maxFrame !== undefined && Number.isFinite(maxFrame)) {
    applied = Math.min(applied, Math.max(0, Math.floor(maxFrame)) - maxSel);
  }
  if (delta > 0) applied = Math.max(0, applied);
  if (delta < 0) applied = Math.min(0, applied);
  // Selected keyframes keep their order relative to unselected ones:
  // the group stops one frame before the nearest unselected neighbour
  // in the drag direction instead of landing on or leapfrogging it
  // (leapfrogging would silently rewrite the segments between them).
  const unselected = track
    .filter((kf) => !wanted.has(kf.frame)).map((kf) => kf.frame);
  if (applied > 0) {
    for (const kf of selected) {
      const next = unselected.filter((f) => f > kf.frame);
      if (next.length) {
        applied = Math.min(applied, Math.min(...next) - kf.frame - 1);
      }
    }
    applied = Math.max(0, applied);
  } else if (applied < 0) {
    for (const kf of selected) {
      const prev = unselected.filter((f) => f < kf.frame);
      if (prev.length) {
        applied = Math.max(applied, Math.max(...prev) - kf.frame + 1);
      }
    }
    applied = Math.min(0, applied);
  }
  if (applied === 0) return { track: cloneTrack(track), deltaApplied: 0 };
  const moved = cloneTrack(track).map((kf) =>
    wanted.has(kf.frame) ? { ...kf, frame: kf.frame + applied } : kf);
  moved.sort((a, b) => a.frame - b.frame);
  return { track: moved, deltaApplied: applied };
}

// ---------------------------------------------------------------------------
// Motion path geometry (position track in the preview)
// ---------------------------------------------------------------------------

export interface MotionPathPoint61 {
  frame: number;
  x: number;
  y: number;
  /** Spatial handle offsets when stored on the keyframe. */
  spatial?: { in: [number, number]; out: [number, number] };
}

export function motionPathPoints61(
  track: readonly Keyframe[],
): MotionPathPoint61[] {
  return [...track]
    .sort((a, b) => a.frame - b.frame)
    .filter((kf) => Array.isArray(kf.value) && kf.value.length === 2)
    .map((kf) => ({
      frame: kf.frame,
      x: (kf.value as number[])[0]!,
      y: (kf.value as number[])[1]!,
      ...(kf.spatial
        ? {
          spatial: {
            in: [...kf.spatial.in] as [number, number],
            out: [...kf.spatial.out] as [number, number],
          },
        }
        : {}),
    }));
}

export interface MotionPathSample61 { frame: number; x: number; y: number; }

/**
 * Polyline samples of the evaluated path (spatial bezier + easing
 * honoured), each tagged with its fractional frame so a click on the
 * line can be mapped back to time. Timing between points is exactly
 * the keyframe timing: samples bunch where the element moves slowly.
 */
export function sampleMotionPath61(
  track: readonly Keyframe[], fallback: [number, number] = [0, 0],
): MotionPathSample61[] {
  const points = motionPathPoints61(track);
  if (points.length === 0) return [];
  if (points.length === 1) {
    return [{ frame: points[0]!.frame, x: points[0]!.x, y: points[0]!.y }];
  }
  const samples: MotionPathSample61[] = [];
  const maxTotal = 1200;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const steps = Math.max(4, Math.min(120, Math.round(b.frame - a.frame)));
    for (let s = 0; s < steps && samples.length < maxTotal; s++) {
      const frame = a.frame + ((b.frame - a.frame) * s) / steps;
      const [x, y] = evaluatePositionTrack(track, frame, fallback);
      samples.push({ frame, x, y });
    }
  }
  const last = points[points.length - 1]!;
  samples.push({ frame: last.frame, x: last.x, y: last.y });
  return samples;
}

/** Nearest point on the evaluated path to `point` (path coordinates),
 *  with the fractional frame there — double-click insertion target. */
export function nearestMotionPathFrame61(
  track: readonly Keyframe[],
  point: { x: number; y: number },
  fallback: [number, number] = [0, 0],
): (MotionPathSample61 & { distance: number }) | null {
  const samples = sampleMotionPath61(track, fallback);
  let best: (MotionPathSample61 & { distance: number }) | null = null;
  for (const sample of samples) {
    const distance = Math.hypot(sample.x - point.x, sample.y - point.y);
    if (!best || distance < best.distance) best = { ...sample, distance };
  }
  return best;
}

/**
 * Insert a keyframe at `frame` on a position track without changing
 * the motion: the segment is subdivided analytically (splitTrackAtFrame)
 * and the halves rejoined, so the new point sits exactly on the path
 * with correct spatial handles. Existing keyframe at the frame is kept.
 */
export function insertMotionPathKeyframe61(
  track: readonly Keyframe[], frame: number,
): KeyframeTrack {
  const at = Math.max(0, Math.round(frame));
  if (track.some((kf) => kf.frame === at)) return cloneTrack(track);
  if (track.length === 0) return [];
  const [left, right] = splitTrackAtFrame(track, at);
  const merged = [...left, ...right.slice(1)];
  merged.sort((a, b) => a.frame - b.frame);
  return merged.filter((kf, i, arr) => i === 0 || kf.frame !== arr[i - 1]!.frame);
}

// ---------------------------------------------------------------------------
// Built-in motion presets: application helpers shared by both UIs
// ---------------------------------------------------------------------------

/**
 * Keyframes for a clip-target preset, position offset by the clip's
 * current static position so the preset plays around where the element
 * already is. Opacity is included only for presets that animate it;
 * other existing tracks are the caller's to preserve.
 */
export function applyMotionPresetToClip61(
  clip: Pick<Clip, 'transform'>,
  presetId: MotionPresetId,
  durationFrames: number,
  width: number, height: number,
): ClipKeyframes {
  const tracks = generateMotionPreset(presetId, {
    durationFrames, width, height,
  });
  const baseX = clip.transform.x;
  const baseY = clip.transform.y;
  const position = tracks.position.map((kf) => ({
    ...kf,
    value: Array.isArray(kf.value)
      ? [baseX + (kf.value[0] ?? 0), baseY + (kf.value[1] ?? 0)]
      : kf.value,
  }));
  return {
    position,
    scale: tracks.scale,
    rotation: tracks.rotation,
    ...(tracks.opacity ? { opacity: tracks.opacity } : {}),
  };
}

/**
 * Camera settings for a camera-target preset: tracks land on sequence
 * frames starting at the clip's start, around the camera's current
 * static values. Fully editable afterwards in the motion workspace.
 */
export function applyMotionPresetToCamera61(
  camera: CameraSettings,
  presetId: MotionPresetId,
  startFrame: number,
  durationFrames: number,
  width: number, height: number,
): CameraSettings {
  const tracks = generateMotionPreset(presetId, {
    durationFrames, width, height,
  });
  const shift = (track: KeyframeTrack): KeyframeTrack =>
    track.map((kf) => ({ ...cloneKeyframe(kf), frame: kf.frame + startFrame }));
  return {
    ...clone(camera),
    keyframes: {
      ...clone(camera.keyframes),
      position: shift(tracks.position).map((kf) => ({
        ...kf,
        value: Array.isArray(kf.value)
          ? [camera.x + (kf.value[0] ?? 0), camera.y + (kf.value[1] ?? 0)]
          : kf.value,
      })),
      scale: shift(tracks.scale).map((kf) => ({
        ...kf,
        value: typeof kf.value === 'number' ? camera.scale * kf.value : kf.value,
      })),
      rotation: shift(tracks.rotation).map((kf) => ({
        ...kf,
        value: typeof kf.value === 'number' ? camera.rotation + kf.value : kf.value,
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// Custom motion presets (saved in Preferences)
// ---------------------------------------------------------------------------

export interface MotionPreset61 {
  name: string;
  keyframes: ClipKeyframes;
  animation?: ClipAnimation;
  motionBlur?: MotionBlurSettings61;
}

export const MOTION_PRESET_LIMITS61 = {
  maxPresets: 24,
  maxNameLength: 40,
  maxKeyframesPerPreset: 384,
  /** Serialized cap so the whole preferences file stays well inside
   *  its own 256KB guard. */
  maxSerializedBytes: 128 * 1024,
} as const;

/** Keyframe props that mean something on a clip kind (paste/preset
 *  filter): a text font-size track on media would be dead data. */
export function applicableMotionProps61(kind: ClipKind): AnimatableProp[] {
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
    'fxDirectionalBlur', 'fxDirectionalAngle', 'fxLens', 'fxNoise',
    'fxDistortion', 'fxGlowRadius',
  ];
  if (kind === 'text') visual.push('fontSize', 'fillColor');
  if (kind === 'shape') visual.push('shapeWidth', 'shapeHeight');
  if (kind === 'background') visual.push('fillColor');
  return visual;
}

/** Snapshot a clip's motion for saving as a custom preset. */
export function captureMotionPreset61(
  name: string, clip: Clip,
): MotionPreset61 {
  return {
    name: name.trim(),
    keyframes: clone(clip.keyframes ?? {}),
    ...(clip.animation ? { animation: clone(clip.animation) } : {}),
    ...(clip.motionBlur ? { motionBlur: clone(clip.motionBlur) } : {}),
  };
}

export interface AppliedMotionPreset61 {
  keyframes: ClipKeyframes;
  animation?: ClipAnimation;
  motionBlur?: MotionBlurSettings61;
}

/**
 * Motion to write onto a target clip: keyframes filtered to props that
 * apply to its kind and clamped inside its duration, so the result is
 * ordinary editable keyframes (never a locked preset reference).
 */
export function applyCustomMotionPreset61(
  kind: ClipKind, preset: MotionPreset61, durationFrames: number,
): AppliedMotionPreset61 {
  const allowed = new Set(applicableMotionProps61(kind));
  const keyframes: ClipKeyframes = {};
  for (const [prop, track] of Object.entries(preset.keyframes)) {
    if (!allowed.has(prop as AnimatableProp) || !track?.length) continue;
    const clamped = track
      .map((kf) => ({
        ...cloneKeyframe(kf),
        frame: Math.max(0, Math.min(Math.max(0, durationFrames - 1),
          Math.round(kf.frame))),
      }))
      .sort((a, b) => a.frame - b.frame)
      .filter((kf, i, arr) => i === 0 || kf.frame !== arr[i - 1]!.frame);
    if (clamped.length) keyframes[prop as AnimatableProp] = clamped;
  }
  return {
    keyframes,
    ...(preset.animation && kind !== 'caption' && kind !== 'adjustment'
      ? { animation: clone(preset.animation) } : {}),
    ...(preset.motionBlur && kind !== 'caption' && kind !== 'adjustment'
      ? { motionBlur: clone(preset.motionBlur) } : {}),
  };
}

const ANIMATION_PRESET_IDS61: readonly AnimationPreset[] = [
  'none', 'fade', 'slide', 'rise', 'scale', 'words', 'lines',
  'drop', 'bounce', 'pop', 'spin', 'blur-in', 'typewriter',
  'wave', 'swing', 'zoom-out', 'slide-left', 'slide-right',
  'flip', 'elastic', 'shake', 'glow', 'tracking',
];
const EASING_IDS61 = ['linear', 'ease-in', 'ease-out', 'ease-in-out'] as const;

function validateAnimation61(input: unknown, where: string): string[] {
  const errors: string[] = [];
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return [`${where} must be an object`];
  }
  const rec = input as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (!['in', 'out'].includes(key)) errors.push(`${where}.${key} is unknown`);
  }
  for (const side of ['in', 'out'] as const) {
    const value = rec[side];
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      errors.push(`${where}.${side} must be an object`);
      continue;
    }
    const sideRec = value as Record<string, unknown>;
    for (const key of Object.keys(sideRec)) {
      if (!['preset', 'durationFrames', 'easing'].includes(key)) {
        errors.push(`${where}.${side}.${key} is unknown`);
      }
    }
    if (!ANIMATION_PRESET_IDS61.includes(sideRec.preset as AnimationPreset)) {
      errors.push(`${where}.${side}.preset is unknown`);
    }
    if (typeof sideRec.durationFrames !== 'number'
      || !Number.isInteger(sideRec.durationFrames)
      || sideRec.durationFrames < 0 || sideRec.durationFrames > 100000) {
      errors.push(`${where}.${side}.durationFrames out of range`);
    }
    if (!EASING_IDS61.includes(sideRec.easing as typeof EASING_IDS61[number])) {
      errors.push(`${where}.${side}.easing is unknown`);
    }
  }
  return errors;
}

/** Strict validation of one custom motion preset (preferences file). */
export function validateMotionPreset61(
  input: unknown, where = 'motionPreset',
): string[] {
  const errors: string[] = [];
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return [`${where} must be an object`];
  }
  const rec = input as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (!['name', 'keyframes', 'animation', 'motionBlur'].includes(key)) {
      errors.push(`${where}.${key} is unknown`);
    }
  }
  if (typeof rec.name !== 'string'
    || rec.name.trim().length === 0
    || rec.name.trim().length > MOTION_PRESET_LIMITS61.maxNameLength) {
    errors.push(`${where}.name is invalid`);
  }
  if (typeof rec.keyframes !== 'object' || rec.keyframes === null
    || Array.isArray(rec.keyframes)) {
    errors.push(`${where}.keyframes must be an object`);
  } else {
    let total = 0;
    for (const [prop, track] of Object.entries(
      rec.keyframes as Record<string, unknown>)) {
      if (!ANIMATABLE_PROPS.includes(prop as AnimatableProp)) {
        errors.push(`${where}.keyframes.${prop} is unknown`);
        continue;
      }
      const result = validateTrack(track, {
        maxKeyframes: MOTION_PRESET_LIMITS61.maxKeyframesPerPreset,
      });
      if (!result.valid) {
        errors.push(`${where}.keyframes.${prop}: ${result.errors[0]}`);
      }
      if (Array.isArray(track)) total += track.length;
    }
    if (total > MOTION_PRESET_LIMITS61.maxKeyframesPerPreset) {
      errors.push(
        `${where} has ${total} keyframes, maximum `
        + `${MOTION_PRESET_LIMITS61.maxKeyframesPerPreset}`);
    }
    if (total === 0 && rec.animation === undefined
      && rec.motionBlur === undefined) {
      errors.push(`${where} carries no motion`);
    }
  }
  if (rec.animation !== undefined) {
    errors.push(...validateAnimation61(rec.animation, `${where}.animation`));
  }
  if (rec.motionBlur !== undefined) {
    errors.push(...validateMotionBlur61(rec.motionBlur)
      .map((e) => `${where}.${e}`));
  }
  return errors;
}
