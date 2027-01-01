/**
 * Pure scene evaluation for YOUS-PRO Studio 5.0 (phase 2).
 *
 * This module is the single source of truth shared by preview compositing
 * and export: given a project, a sequence and a frame it flattens the
 * (possibly nested) timeline into an ordered list of visual layers plus
 * audio layers, and it can collect the audio segments / asset warnings for
 * a frame range. It performs no I/O and never mutates the project.
 *
 * Conventions
 * - Sequence tracks are stored top-to-bottom. `layers` are returned
 *   bottom-to-top (reverse track order), i.e. in paint order.
 * - A clip is active on frames `startFrame <= frame < endFrame`
 *   (start inclusive, end exclusive).
 * - `sourceFrame = sourceIn + (frame - startFrame) * speed` and
 *   `sourceTimeSec = sourceFrame / fpsValue(sequence.fps)` of the sequence
 *   that directly contains the clip.
 * - Nested sequences are flattened recursively: the inner frame is
 *   converted by the fps ratio, transforms compose (inner offset rotated
 *   and scaled by the outer transform, scale/rotation accumulate),
 *   opacity multiplies, an inner `normal` blend inherits the outer blend,
 *   audio gain adds in dB and pan adds clamped to -1..1, and the effective
 *   `speed` is the product of outer and inner speeds.
 * - Layer `startFrame`/`endFrame` are expressed in the evaluated (top)
 *   sequence's frame coordinates; for nested clips they are mapped through
 *   the nesting (and may therefore be fractional).
 * - Hidden tracks are skipped visually only; muted tracks/clips are
 *   skipped for audio only.
 * - Offline/unsupported assets stay in the result as layers/segments and
 *   produce Arabic warnings so callers can surface them instead of
 *   silently dropping content.
 */
import {
  clipDurationFrames, clipEndFrame, fpsValue,
  type AssetKind, type AssetState, type BackgroundStyle, type BlendMode, type Clip,
  type ClipMask,
  type ColorAdjust, type ColorGrade, type DuckingSettings, type MasterAudio,
  type MediaAsset, type MotionBlurSettings61, type Project, type Rational, type Sequence,
  type ShapeStyle, type TextStyle, type Track, type TrackAudio, type Transform,
  defaultTextStyle,
} from './model.js';
import { evaluateAnimation, evaluateTransition } from './effects.js';
import {
  cameraAt, evaluateClipAnimated, fadeFactorAt, fadeGainDb,
  stabilizationAt, trackingPointAt,
} from './animated.js';
import { cueAtTime, framesToMs } from './captions.js';
import { blendPixel51 } from './content51.js';
import {
  applyParallax, type ClipEffects, type LayerStyle59, type SkewQuad,
} from './fx51.js';
import type { FreeMask } from './mask.js';
import { effectiveSpeedAt, sourceFrameAt, type AudioFxSettings } from './timeAudio51.js';
import type { MotionStyle, VfxStyle } from './content51.js';
import {
  evaluateTransition52, letterboxGeometry52,
  type CinematicPreset52, type ParticleStyle52,
} from './content52.js';
import type { BlurBrushMask52, VectorShape52 } from './gaps52.js';
import {
  MOTION_BLUR_LIMITS61, isMotionBlurActive61, motionBlurOffsets61,
} from './motion61.js';
import {
  evaluateTextAnim63, photoShowLayout63, sfxById63,
  type Restore63Clip, type TextAnim63State,
} from './restore63.js';
import {
  evaluateGallery, evaluateStudioPromo, normalizeStudioPromo,
  studioPlaneQuad,
  type StudioLayerPayload,
} from './studioPromo.js';
import {
  evaluateTile, tileMotionProgress, tileSourceFrame, tileStyleOf,
  type TileLayerGeometry,
} from './tiles.js';

/** 6.1 temporal motion blur attached to a layer: the same layer
 *  re-evaluated at sub-frame offsets around the frame (null where the
 *  element does not exist at that sub-time). The compositor averages
 *  the variants premultiplied; preview and export share this data. */
export interface SceneMotionBlur61 {
  settings: MotionBlurSettings61;
  offsets: number[];
  variants: (SceneLayer | null)[];
}

/** Maximum nested-sequence depth below the evaluated sequence. */
export const MAX_NEST_DEPTH = 8;

interface SceneLayerBase {
  clipId: string;
  trackId: string;
  name: string;
  /** In top-sequence frame coordinates (fractional for nested clips). */
  startFrame: number;
  endFrame: number;
  /** Source frame inside the containing sequence's frame units. */
  sourceFrame: number;
  sourceTimeSec: number;
  transform: Transform;
  opacity: number;
  blendMode: BlendMode;
  /** Effective speed: product of outer (nesting) and inner clip speeds. */
  speed: number;
  /** Reveal rect fractions of the frame (wipe transitions), if any. */
  clipRect?: { x0: number; y0: number; x1: number; y1: number };
  /** Word/line reveal for text animation presets. */
  reveal?: { mode: 'words' | 'lines'; progress: number };
  /** Element box in sequence pixels (text/shape/background layers). */
  box?: { width: number; height: number };
  /** Phase-4 color grade for this layer (media/adjustment). */
  grade?: ColorGrade;
  /** Phase-6 evaluated mask (fractions of this layer's rect), if any.
   *  For clips inside a nested sequence whose container clip carries a
   *  mask, the container mask is inherited by leaves without their own
   *  mask (fractions of each leaf rect — exact when the leaf fills the
   *  nested frame, an approximation otherwise). */
  mask?: ClipMask;
  freeMask?: FreeMask;
  effects?: ClipEffects;
  skewQuad?: SkewQuad;
  /** 5.9 blending options (stroke/overlays/outer glow). */
  layerStyle?: LayerStyle59;
  depth?: number;
  /** 5.1 animation/transition extras. */
  scaleXMul?: number;
  rotationExtraDeg?: number;
  blurPx?: number;
  skewXDeg?: number;
  letterSpacingEm?: number;
  glowStrength?: number;
  charReveal?: number | null;
  clipCircle?: { cx: number; cy: number; r: number };
  clipPolygon?: { x: number; y: number }[];
  clipRects?: { x0: number; y0: number; x1: number; y1: number }[];
  /** 5.2 painted blur brush + transition RGB shift (px at layer size). */
  blurBrush?: BlurBrushMask52;
  rgbShiftPx?: number;
  /** Clip-local progress 0..1 for motion/vfx/background animation. */
  progress?: number;
  /** 6.1 temporal motion blur variants (visual layers only). */
  motionBlur?: SceneMotionBlur61;
  /** Advanced Tile Composer geometry when this layer is one tile of a
   *  'tiles' clip. The compositor paints content clipped to the rounded
   *  tile rect with border/shadow/background from this geometry. */
  tile?: TileLayerGeometry;
  /** Restore-63 payload + evaluated text-animation state. */
  restore63?: Restore63Clip;
  /** Studio Promo template part (blueprint/grid/placeholder/outro). */
  studio?: StudioLayerPayload;
  textAnim63State?: TextAnim63State;
}

export interface MediaSceneLayer extends SceneLayerBase {
  kind: 'media';
  assetId: string;
  assetKind: AssetKind;
  assetState: AssetState;
  hasAudio: boolean;
}

export interface AdjustmentSceneLayer extends SceneLayerBase {
  kind: 'adjustment';
  adjustment: ColorAdjust;
  grade: ColorGrade;
  cinematic52?: CinematicPreset52;
}

export interface CaptionSceneLayer extends SceneLayerBase {
  kind: 'caption';
  text: string;
  /** Phase-5 cue style (absent for legacy caption clips). */
  captionStyle?: import('./model.js').CaptionStyle;
}

export interface TextSceneLayer extends SceneLayerBase {
  kind: 'text';
  text: string;
  textStyle: TextStyle;
}
export interface ShapeSceneLayer extends SceneLayerBase {
  kind: 'shape';
  shape: ShapeStyle;
}
export interface BackgroundSceneLayer extends SceneLayerBase {
  kind: 'background';
  background: BackgroundStyle;
}
export interface SolidSceneLayer extends SceneLayerBase {
  kind: 'solid';
  color: string;
}

export interface MotionSceneLayer extends SceneLayerBase { kind: 'motion'; motion: MotionStyle; }
export interface VfxSceneLayer extends SceneLayerBase { kind: 'vfx'; vfx: VfxStyle; }
export interface VectorSceneLayer extends SceneLayerBase { kind: 'vector'; vectorShape: VectorShape52; }
export interface ParticlesSceneLayer extends SceneLayerBase { kind: 'particles'; particles52: ParticleStyle52; }
export type SceneLayer = MediaSceneLayer | AdjustmentSceneLayer | CaptionSceneLayer
  | TextSceneLayer | ShapeSceneLayer | BackgroundSceneLayer | SolidSceneLayer
  | MotionSceneLayer | VfxSceneLayer | VectorSceneLayer | ParticlesSceneLayer;

export interface AudioSceneLayer {
  clipId: string;
  trackId: string;
  assetId: string;
  assetState: AssetState;
  /** In top-sequence frame coordinates (fractional for nested clips). */
  startFrame: number;
  endFrame: number;
  /** Full source range of the leaf clip, in media seconds. */
  sourceInSec: number;
  sourceOutSec: number;
  /** Effective speed: product of outer (nesting) and inner clip speeds. */
  speed: number;
  gainDb: number;
  pan: number;
  /** Phase-4 mixer channel of the containing track. */
  trackAudio: TrackAudio;
  audioFx?: AudioFxSettings;
  reverse?: boolean;
  /** Source time at the evaluated frame (speed-curve aware), media seconds. */
  sourceTimeSec?: number;
  /** Instantaneous effective speed at the evaluated frame. */
  effectiveSpeed?: number;
  /** Restore-63 synthesized SFX id (no asset file). */
  sfxId?: string;
}

export interface SceneEvaluation {
  sequenceId: string;
  frame: number;
  width: number;
  height: number;
  fps: Rational;
  /** 5.9: sequence background colour painted behind all layers
   *  (preview + export share this evaluation). Absent = black. */
  backgroundColor?: string;
  /** 6.2: declared output colour space of the evaluated sequence. The
   *  compositor converts the finished frame from the BT.709 working
   *  space to this space (preview + snapshot + export share it).
   *  Absent = 'rec709' (identity, historical output). */
  colorSpace?: 'rec709' | 'srgb' | 'gamma22';
  /** Visual layers in paint order: bottom first, top last. */
  layers: SceneLayer[];
  audioLayers: AudioSceneLayer[];
  warnings: string[];
  /** Phase-4 master bus + ducking of the evaluated sequence. */
  masterAudio: MasterAudio;
  ducking: DuckingSettings;
}

/** One audio contribution clipped to a requested frame range. */
export interface AudioSegment {
  clipId: string;
  assetId: string;
  /** Seconds relative to the range start (top-sequence fps). */
  startSec: number;
  durationSec: number;
  /** Media source position at the (possibly clipped) segment start. */
  sourceInSec: number;
  /** Effective speed: product of outer (nesting) and inner clip speeds. */
  speed: number;
  gainDb: number;
  pan: number;
  /** Phase-4: containing track + its mixer channel (for export buses). */
  trackId: string;
  trackAudio: TrackAudio;
  audioFx?: AudioFxSettings;
  reverse?: boolean;
  sfxId?: string;
}

// ------------------------------------------------------------------ helpers

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Affine map from a (possibly nested) sequence's frames to top frames. */
interface FrameMap { origin: number; scale: number; }
const mapFrame = (m: FrameMap, frame: number): number => m.origin + m.scale * frame;

/**
 * Whether an asset carries audio. Audio assets always do; video assets do
 * when the probe saw an audio codec or audio channels.
 */
export function assetHasAudio(asset: MediaAsset): boolean {
  if (asset.kind === 'audio') return true;
  if (asset.kind === 'image') return false;
  return Boolean(asset.probe.audioCodec) || (asset.probe.channels ?? 0) > 0;
}

function assetWarning(asset: MediaAsset): string | null {
  if (asset.state === 'offline') return `الأصل «${asset.name}» غير متصل (offline) — أعد ربطه قبل التصدير`;
  if (asset.state === 'unsupported') return `الأصل «${asset.name}» بصيغة غير مدعومة (unsupported)`;
  return null;
}

/** Compose `inner` transform inside `outer` (rotation in degrees). */
export function composeTransform(outer: Transform, inner: Transform): Transform {
  const rad = (outer.rotation * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  return {
    x: outer.x + outer.scale * (cos * inner.x - sin * inner.y),
    y: outer.y + outer.scale * (sin * inner.x + cos * inner.y),
    scale: outer.scale * inner.scale,
    rotation: outer.rotation + inner.rotation,
    anchorX: (inner.anchorX ?? 0) * outer.scale,
    anchorY: (inner.anchorY ?? 0) * outer.scale,
    // Non-uniform stretch composes component-wise (exact when the
    // outer rotation is 0; documented approximation otherwise).
    ...((outer.scaleX !== undefined || inner.scaleX !== undefined)
      ? { scaleX: (outer.scaleX ?? 1) * (inner.scaleX ?? 1) } : {}),
    ...((outer.scaleY !== undefined || inner.scaleY !== undefined)
      ? { scaleY: (outer.scaleY ?? 1) * (inner.scaleY ?? 1) } : {}),
  };
}

interface NestContext {
  transform: Transform;
  opacity: number;
  blendMode: BlendMode;
  speed: number;
  gainDb: number;
  pan: number;
  depth: number;
  /** Sequence ids on the current nesting path (cycle protection). */
  stack: readonly string[];
  map: FrameMap;
  visualEnabled: boolean;
  audioEnabled: boolean;
  /** Mask inherited from a containing sequence clip (phase 6). */
  mask?: ClipMask;
  /** 6.1 motion blur inherited from a containing sequence clip. */
  motionBlur?: MotionBlurSettings61;
}

function rootContext(sequenceId: string): NestContext {
  return {
    transform: { x: 0, y: 0, scale: 1, rotation: 0 },
    opacity: 1, blendMode: 'normal', speed: 1, gainDb: 0, pan: 0,
    depth: 0, stack: [sequenceId], map: { origin: 0, scale: 1 },
    visualEnabled: true, audioEnabled: true,
  };
}

/**
 * Context for entering `inner` through sequence clip `clip` on `track` of
 * sequence `seq`, or null (with a warning pushed) on cycle/depth overflow.
 */
function enterNested(
  clip: Clip, track: Track, seq: Sequence, inner: Sequence,
  ctx: NestContext, warnings: string[] | null,
  animated?: ReturnType<typeof evaluateClipAnimated>,
): NestContext | null {
  if (ctx.stack.includes(inner.id)) {
    warnings?.push(`دورة تسلسلات متداخلة عند «${inner.name}» — تم تخطي هذا الفرع`);
    return null;
  }
  if (ctx.depth + 1 > MAX_NEST_DEPTH) {
    warnings?.push(`تجاوز عمق التداخل الأقصى (${MAX_NEST_DEPTH}) عند «${inner.name}» — تم تخطي هذا الفرع`);
    return null;
  }
  const fpsRatio = fpsValue(seq.fps) / fpsValue(inner.fps); // inner frame -> seq frame factor
  return {
    transform: composeTransform(ctx.transform, animated?.transform ?? clip.transform),
    opacity: ctx.opacity * (animated?.opacity ?? clip.opacity),
    blendMode: clip.blendMode !== 'normal' ? clip.blendMode : ctx.blendMode,
    speed: ctx.speed * clip.speed,
    gainDb: ctx.gainDb + (animated?.audio.gainDb ?? clip.audio.gainDb)
      + fadeGainDb(animated?.fadeFactor ?? 1),
    pan: clamp(ctx.pan + (animated?.audio.pan ?? clip.audio.pan), -1, 1),
    depth: ctx.depth + 1,
    stack: [...ctx.stack, inner.id],
    // inner frame x -> seq frame: start + (x*fpsRatio - sourceIn)/speed
    map: {
      origin: ctx.map.origin + ctx.map.scale * (clip.startFrame - clip.sourceIn / clip.speed),
      scale: (ctx.map.scale * fpsRatio) / clip.speed,
    },
    visualEnabled: ctx.visualEnabled && track.kind === 'video' && !track.hidden,
    audioEnabled: ctx.audioEnabled && (track.kind === 'video' || track.kind === 'audio')
      && !track.muted && !clip.muted && !clip.frozen,
    mask: animated?.mask ?? clip.mask ?? ctx.mask,
    motionBlur: isMotionBlurActive61(clip.motionBlur)
      ? clip.motionBlur : ctx.motionBlur,
  };
}

/** Inner-sequence frame corresponding to `frame` in the outer sequence. */
function innerFrameAt(clip: Clip, seq: Sequence, inner: Sequence, frame: number): number {
  const sourceFrame = clip.frozen
    ? clip.sourceIn
    : clip.speedCurve
      ? sourceFrameAt(clip.speedCurve, frame - clip.startFrame,
          clipDurationFrames(clip), clip.sourceIn, clip.sourceOut)
      : clip.sourceIn + (frame - clip.startFrame) * clip.speed;
  return (sourceFrame * fpsValue(inner.fps)) / fpsValue(seq.fps);
}

function requireSequence(project: Project, sequenceId: string): Sequence {
  const seq = project.sequences.find((s) => s.id === sequenceId);
  if (!seq) throw new Error(`التسلسل غير موجود: ${sequenceId}`);
  return seq;
}

// ------------------------------------------------------------ evaluateScene

function findClipIn(seq: Sequence, clipId: string): { track: Track; clip: Clip } | undefined {
  for (const track of seq.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  return undefined;
}

export interface EvaluateSceneOptions61 {
  /** Cap motion-blur samples per layer (preview smoothness); export
   *  omits it and uses the full sample count. Same shutter span. */
  motionBlurSampleCap?: number;
}

export function evaluateScene(
  project: Project, sequenceId: string, frame: number,
  options: EvaluateSceneOptions61 = {},
): SceneEvaluation {
  const scene = evaluateSceneInternal(project, sequenceId, Math.floor(frame));
  attachMotionBlurVariants61(
    project, sequenceId, scene, options.motionBlurSampleCap);
  return scene;
}

/**
 * 6.1: for every layer carrying active motion-blur settings, evaluate
 * the scene at the layer's sub-frame offsets and attach the matching
 * layer variants. Layers sharing settings share evaluations; the union
 * of distinct offsets is capped (groups halve deterministically, then
 * later groups are dropped to sharp) so a pathological project cannot
 * make one frame cost unbounded evaluations. No motion blur anywhere
 * = zero extra evaluations.
 */
function attachMotionBlurVariants61(
  project: Project, sequenceId: string, scene: SceneEvaluation,
  sampleCap: number | undefined,
): void {
  const targets = scene.layers.filter((l) => l.motionBlur);
  if (targets.length === 0) return;
  interface Group61 {
    settings: MotionBlurSettings61;
    count: number;
    layers: SceneLayer[];
  }
  const groups = new Map<string, Group61>();
  for (const layer of targets) {
    const settings = layer.motionBlur!.settings;
    const count = Math.min(settings.samples, sampleCap ?? settings.samples);
    const key = `${settings.shutterAngleDeg}|${count}`;
    const group = groups.get(key) ?? { settings, count, layers: [] };
    group.layers.push(layer);
    groups.set(key, group);
  }
  const offsetsOf = (g: Group61): number[] =>
    motionBlurOffsets61(g.settings, g.count);
  const unionSize = (): number => {
    const union = new Set<string>();
    for (const g of groups.values()) {
      for (const o of offsetsOf(g)) union.add(o.toFixed(6));
    }
    return union.size;
  };
  while (unionSize() > MOTION_BLUR_LIMITS61.maxUnionOffsets) {
    const largest = [...groups.values()]
      .filter((g) => g.count > 2)
      .sort((a, b) => b.count - a.count)[0];
    if (!largest) break;
    largest.count = Math.max(2, Math.floor(largest.count / 2));
  }
  // Still over the cap (many distinct settings): keep groups in layer
  // order while they fit; the rest render sharp rather than unbounded.
  const accepted = new Set<Group61>();
  const acceptedOffsets = new Set<string>();
  for (const group of groups.values()) {
    const next = new Set(acceptedOffsets);
    for (const o of offsetsOf(group)) next.add(o.toFixed(6));
    if (next.size <= MOTION_BLUR_LIMITS61.maxUnionOffsets) {
      accepted.add(group);
      for (const key of next) acceptedOffsets.add(key);
    }
  }
  for (const group of groups.values()) {
    if (!accepted.has(group)) {
      for (const layer of group.layers) delete layer.motionBlur;
    }
  }
  const live = targets.filter((l) => l.motionBlur);
  if (live.length === 0) return;
  // Occurrence index per clipId, so nested duplicates match in order.
  const occurrence = new Map<SceneLayer, number>();
  const seen = new Map<string, number>();
  for (const layer of scene.layers) {
    const index = seen.get(layer.clipId) ?? 0;
    occurrence.set(layer, index);
    seen.set(layer.clipId, index + 1);
  }
  const subScenes = new Map<string, SceneEvaluation>();
  const subSceneAt = (offset: number): SceneEvaluation => {
    const key = offset.toFixed(6);
    let sub = subScenes.get(key);
    if (!sub) {
      sub = evaluateSceneInternal(project, sequenceId, scene.frame + offset);
      subScenes.set(key, sub);
    }
    return sub;
  };
  for (const group of accepted) {
    const offsets = offsetsOf(group);
    for (const layer of group.layers) {
      const variants = offsets.map((offset) => {
        const sub = subSceneAt(offset);
        const matches = sub.layers.filter((l) => l.clipId === layer.clipId);
        const variant = matches[occurrence.get(layer) ?? 0];
        if (!variant) return null;
        const clean = { ...variant };
        delete clean.motionBlur;
        return clean;
      });
      layer.motionBlur = { settings: group.settings, offsets, variants };
    }
  }
}

function evaluateSceneInternal(
  project: Project, sequenceId: string, frame: number,
): SceneEvaluation {
  const seq = requireSequence(project, sequenceId);
  // Fractional frames are the motion-blur sub-times: clip activity,
  // keyframes, animation and camera all evaluate continuously.
  const at = frame;
  const layers: SceneLayer[] = [];
  const audioLayers: AudioSceneLayer[] = [];
  const warnings: string[] = [];
  const warned = new Set<string>();
  const warn = (msg: string): void => {
    if (!warned.has(msg)) { warned.add(msg); warnings.push(msg); }
  };
  const assets = new Map(project.mediaPool.map((a) => [a.id, a]));
  const sequences = new Map(project.sequences.map((s) => [s.id, s]));

  interface Mods {
    opacityMul: number;
    offsetXFrac: number;
    offsetYFrac: number;
    scaleMul: number;
    clipRect?: { x0: number; y0: number; x1: number; y1: number };
    allowTransition: boolean;
    scaleXMul?: number; rotationDeg?: number; blurPx?: number; skewXDeg?: number;
    clipCircle?: { cx: number; cy: number; r: number };
    clipPolygon?: { x: number; y: number }[];
    clipRects?: { x0: number; y0: number; x1: number; y1: number }[];
    rgbShiftPx?: number;
  }
  const NO_MODS: Mods = { opacityMul: 1, offsetXFrac: 0, offsetYFrac: 0, scaleMul: 1, allowTransition: true };

  const visit = (current: Sequence, frameInSeq: number, ctx: NestContext): void => {
    const anySolo = current.tracks.some((t) => t.audioMix.solo);
    const processClip = (track: Track, clip: Clip, atFrame: number, mods: Mods): void => {
      if (clip.enabled === false) return; // phase 6: no picture, no sound
      const end = clipEndFrame(clip);
      const localFrame = atFrame - clip.startFrame;
      // Transition at the head of this clip: paint the outgoing previous
      // clip (held on its last frame) under the incoming one.
      let effective = mods;
      const trans52 = clip.transition52;
      if (mods.allowTransition && trans52
        && localFrame >= 0 && localFrame < trans52.durationFrames) {
        const st = evaluateTransition52(
          trans52.id, (localFrame + 0.5) / trans52.durationFrames, trans52.params,
        );
        const prev = track.clips.find(
          (c) => c.id !== clip.id && clipEndFrame(c) === clip.startFrame,
        );
        if (prev && st.outOpacity > 0) {
          processClip(track, prev, clipEndFrame(prev) - 1, {
            opacityMul: mods.opacityMul * st.outOpacity,
            offsetXFrac: mods.offsetXFrac + st.outOffsetX,
            offsetYFrac: mods.offsetYFrac + st.outOffsetY,
            scaleMul: mods.scaleMul * st.outScale,
            rotationDeg: (mods.rotationDeg ?? 0) + st.outRotationDeg,
            blurPx: (mods.blurPx ?? 0) + st.outBlurPx + st.distortion * 4,
            rgbShiftPx: (mods.rgbShiftPx ?? 0) + st.rgbShiftPx,
            allowTransition: false,
          });
        }
        if (st.underlayColor && st.underlayOpacity > 0) {
          layers.push({
            clipId: `${clip.id}:underlay52`, trackId: track.id, name: 'انتقال 5.2',
            startFrame: mapFrame(ctx.map, clip.startFrame), endFrame: mapFrame(ctx.map, end),
            sourceFrame: clip.sourceIn, sourceTimeSec: clip.sourceIn / fpsValue(current.fps),
            transform: composeTransform(ctx.transform, { x: 0, y: 0, scale: 1, rotation: 0 }),
            opacity: st.underlayOpacity, blendMode: 'normal', speed: ctx.speed,
            box: { width: current.width, height: current.height },
            kind: 'solid', color: st.underlayColor,
          });
        }
        // Mask geometry -> compositor clips. Feather is approximated by the
        // hard clip edge in both renderers (declared in docs); coverage,
        // offsets, blur, RGB shift and distortion-as-blur are exact inputs.
        let clipRects52: { x0: number; y0: number; x1: number; y1: number }[] | undefined;
        if (st.mask.kind === 'rects' && st.mask.rects.length) clipRects52 = st.mask.rects;
        if (st.mask.kind === 'cells' && st.mask.cols > 0 && st.mask.rows > 0) {
          clipRects52 = st.mask.cells.map((cell) => {
            const cx = cell % st.mask.cols; const cy = Math.floor(cell / st.mask.cols);
            return {
              x0: cx / st.mask.cols, y0: cy / st.mask.rows,
              x1: (cx + 1) / st.mask.cols, y1: (cy + 1) / st.mask.rows,
            };
          });
        }
        effective = {
          opacityMul: mods.opacityMul * st.inOpacity,
          offsetXFrac: mods.offsetXFrac + st.inOffsetX,
          offsetYFrac: mods.offsetYFrac + st.inOffsetY,
          scaleMul: mods.scaleMul * st.inScale,
          rotationDeg: (mods.rotationDeg ?? 0) + st.inRotationDeg,
          blurPx: (mods.blurPx ?? 0) + st.inBlurPx + st.distortion * 6,
          rgbShiftPx: (mods.rgbShiftPx ?? 0) + st.rgbShiftPx,
          clipCircle: st.mask.kind === 'circle' && st.mask.circle
            ? st.mask.circle : undefined,
          clipPolygon: st.mask.kind === 'polygon' && st.mask.polygon.length > 2
            ? st.mask.polygon : undefined,
          clipRects: clipRects52,
          allowTransition: false,
        };
      } else if (mods.allowTransition && clip.transitionIn
        && localFrame >= 0 && localFrame < clip.transitionIn.durationFrames) {
        const ts = evaluateTransition(
          clip.transitionIn, (localFrame + 0.5) / clip.transitionIn.durationFrames,
        );
        const prev = track.clips.find(
          (c) => c.id !== clip.id && clipEndFrame(c) === clip.startFrame,
        );
        if (prev && ts.outOpacity > 0) {
          processClip(track, prev, clipEndFrame(prev) - 1, {
            opacityMul: mods.opacityMul * ts.outOpacity,
            offsetXFrac: mods.offsetXFrac + ts.outOffsetX,
            offsetYFrac: mods.offsetYFrac + ts.outOffsetY,
            scaleMul: mods.scaleMul * ts.outScaleMul,
            scaleXMul: (mods.scaleXMul ?? 1) * ts.outScaleXMul,
            rotationDeg: (mods.rotationDeg ?? 0) + ts.outRotationDeg,
            blurPx: (mods.blurPx ?? 0) + ts.outBlurPx,
            skewXDeg: (mods.skewXDeg ?? 0) + ts.outSkewXDeg,
            allowTransition: false,
          });
        }
        if (ts.underlayColor) {
          layers.push({
            clipId: `${clip.id}:underlay`, trackId: track.id, name: 'انتقال',
            startFrame: mapFrame(ctx.map, clip.startFrame), endFrame: mapFrame(ctx.map, end),
            sourceFrame: clip.sourceIn, sourceTimeSec: clip.sourceIn / fpsValue(current.fps),
            transform: composeTransform(ctx.transform, { x: 0, y: 0, scale: 1, rotation: 0 }),
            opacity: ts.underlayOpacity, blendMode: 'normal', speed: ctx.speed,
            box: { width: current.width, height: current.height },
            kind: 'solid', color: ts.underlayColor,
          });
        }
        effective = {
          opacityMul: mods.opacityMul * ts.inOpacity,
          offsetXFrac: mods.offsetXFrac + ts.inOffsetX,
          offsetYFrac: mods.offsetYFrac + ts.inOffsetY,
          scaleMul: mods.scaleMul * ts.inScaleMul,
          scaleXMul: (mods.scaleXMul ?? 1) * ts.inScaleXMul,
          rotationDeg: (mods.rotationDeg ?? 0) + ts.inRotationDeg,
          blurPx: (mods.blurPx ?? 0) + ts.inBlurPx,
          skewXDeg: (mods.skewXDeg ?? 0) + ts.inSkewXDeg,
          clipRect: ts.inClipRect ?? undefined,
          clipCircle: ts.inClipCircle ?? undefined,
          clipPolygon: ts.inClipPolygon ?? undefined,
          clipRects: ts.inClipRects ?? undefined,
          allowTransition: false,
        };
      }
      // Restore-63 independent exit transition (last durationFrames).
      const transOut = clip.restore63?.transitionOut;
      if (mods.allowTransition && transOut) {
        const dur = clipDurationFrames(clip);
        if (localFrame >= dur - transOut.durationFrames && localFrame < dur) {
          const p = (localFrame - (dur - transOut.durationFrames) + 0.5)
            / transOut.durationFrames;
          const ts = evaluateTransition(
            { type: transOut.type as never, durationFrames: transOut.durationFrames,
              direction: transOut.direction as never }, 1 - p);
          const next = track.clips.find(
            (c) => c.id !== clip.id && c.startFrame === end);
          if (next && ts.outOpacity > 0) {
            processClip(track, next, next.startFrame, {
              opacityMul: mods.opacityMul * ts.outOpacity,
              offsetXFrac: mods.offsetXFrac + ts.outOffsetX,
              offsetYFrac: mods.offsetYFrac + ts.outOffsetY,
              scaleMul: mods.scaleMul * ts.outScaleMul,
              allowTransition: false,
            });
          }
          if (ts.underlayColor && ts.underlayOpacity > 0) {
            layers.push({
              clipId: `${clip.id}:underlay-out63`, trackId: track.id, name: 'انتقال خروج',
              startFrame: mapFrame(ctx.map, clip.startFrame), endFrame: mapFrame(ctx.map, end),
              sourceFrame: clip.sourceIn, sourceTimeSec: clip.sourceIn / fpsValue(current.fps),
              transform: composeTransform(ctx.transform, { x: 0, y: 0, scale: 1, rotation: 0 }),
              opacity: ts.underlayOpacity, blendMode: 'normal', speed: ctx.speed,
              box: { width: current.width, height: current.height },
              kind: 'solid', color: ts.underlayColor,
            });
          }
          effective = {
            ...effective,
            opacityMul: effective.opacityMul * ts.inOpacity,
            offsetXFrac: effective.offsetXFrac + ts.inOffsetX,
            offsetYFrac: effective.offsetYFrac + ts.inOffsetY,
            scaleMul: effective.scaleMul * ts.inScaleMul,
            rotationDeg: (effective.rotationDeg ?? 0) + ts.inRotationDeg,
            blurPx: (effective.blurPx ?? 0) + ts.inBlurPx,
            clipRect: ts.inClipRect ?? effective.clipRect,
            clipCircle: ts.inClipCircle ?? effective.clipCircle,
            clipPolygon: ts.inClipPolygon ?? effective.clipPolygon,
            clipRects: ts.inClipRects ?? effective.clipRects,
          };
        }
      }
      const anim = evaluateAnimation(clip.animation, localFrame, clipDurationFrames(clip));
      const textAnim63State = clip.restore63?.textAnim63
        ? evaluateTextAnim63(clip.restore63.textAnim63,
          clamp(localFrame / Math.max(1, Math.min(clipDurationFrames(clip),
            Math.round(fpsValue(current.fps) * 1.2))), 0, 1),
          localFrame / fpsValue(current.fps))
        : undefined;
      const animated = evaluateClipAnimated(clip, localFrame);
      // Phase 5: tracking link overrides position (and optionally
      // scale/rotation) from the stored analysis, in sequence px.
      if (clip.trackingLink) {
        const analysis = current.trackingAnalyses.find(
          (a) => a.id === clip.trackingLink!.trackId);
        const point = analysis ? trackingPointAt(analysis, atFrame) : null;
        if (point) {
          animated.transform.x = point.x - current.width / 2 + clip.trackingLink.offsetX;
          animated.transform.y = point.y - current.height / 2 + clip.trackingLink.offsetY;
          if (clip.trackingLink.useScale) {
            animated.transform.scale = clip.trackingLink.baseScale * point.scale;
          }
          if (clip.trackingLink.useRotation) {
            animated.transform.rotation = clip.trackingLink.baseRotation + point.rotation;
          }
        }
      }
      // Phase 5: stabilization correction + compensating crop zoom.
      if (clip.stabilization?.enabled) {
        const analysis = current.stabilizationAnalyses.find(
          (a) => a.id === clip.stabilization!.analysisId);
        const correction = analysis ? stabilizationAt(analysis, atFrame) : null;
        if (correction) {
          animated.transform.x += correction.dx * clip.stabilization.strength;
          animated.transform.y += correction.dy * clip.stabilization.strength;
          animated.transform.scale *= clip.stabilization.cropZoom;
          if (clip.stabilization.correctRotation) {
            animated.transform.rotation += correction.rotationDeg
              * clip.stabilization.strength;
          }
        }
      }
      // 5.1 parent link: compose ancestor transforms (cycle-safe).
      if (clip.parentClipId) {
        const seen = new Set<string>([clip.id]);
        let parentId: string | undefined = clip.parentClipId;
        let acc = { x: 0, y: 0, scale: 1, rotation: 0 };
        let guard = 0;
        while (parentId && !seen.has(parentId) && guard++ < 32) {
          seen.add(parentId);
          const found = findClipIn(current, parentId);
          if (!found) break;
          const pa = evaluateClipAnimated(found.clip, atFrame - found.clip.startFrame);
          acc = composeTransform(pa.transform, acc);
          animated.opacity *= pa.opacity;
          parentId = found.clip.parentClipId;
        }
        const composed = composeTransform(acc, animated.transform);
        animated.transform.x = composed.x; animated.transform.y = composed.y;
        animated.transform.scale = composed.scale; animated.transform.rotation = composed.rotation;
      }
      // 5.1 camera parallax by depth (root sequence only approximation).
      if (animated.depth > 0) {
        const cam = cameraAt(current, atFrame);
        const shifted = applyParallax(animated.transform, cam, animated.depth);
        animated.transform.x = shifted.x; animated.transform.y = shifted.y;
      }
      const sourceFrame = clip.frozen ? clip.sourceIn
        : clip.speedCurve
          ? sourceFrameAt(clip.speedCurve, localFrame, clipDurationFrames(clip), clip.sourceIn, clip.sourceOut)
          : clip.sourceIn + localFrame * clip.speed;
      const transform = composeTransform(ctx.transform, {
        x: animated.transform.x + (effective.offsetXFrac + anim.offsetX + (textAnim63State?.dxFrac ?? 0)) * current.width,
        y: animated.transform.y + (effective.offsetYFrac + anim.offsetY + (textAnim63State?.dyFrac ?? 0)) * current.height,
        scale: animated.transform.scale * effective.scaleMul * anim.scaleMul * (textAnim63State?.scale ?? 1),
        rotation: animated.transform.rotation + (effective.rotationDeg ?? 0) + anim.rotationDeg + (textAnim63State?.rotationDeg ?? 0),
        anchorX: animated.transform.anchorX ?? 0,
        anchorY: animated.transform.anchorY ?? 0,
        ...((animated.transform.scaleX ?? 1) !== 1
          ? { scaleX: animated.transform.scaleX } : {}),
        ...((animated.transform.scaleY ?? 1) !== 1
          ? { scaleY: animated.transform.scaleY } : {}),
      });
      const base: SceneLayerBase = {
        clipId: clip.id, trackId: track.id, name: clip.name,
        startFrame: mapFrame(ctx.map, clip.startFrame),
        endFrame: mapFrame(ctx.map, end),
        sourceFrame,
        sourceTimeSec: sourceFrame / fpsValue(current.fps),
        transform,
        opacity: ctx.opacity * animated.opacity * effective.opacityMul * anim.opacityMul
          * animated.fadeFactor * (textAnim63State?.opacity ?? 1),
        blendMode: clip.blendMode !== 'normal' ? clip.blendMode : ctx.blendMode,
        speed: ctx.speed * clip.speed,
        ...(effective.clipRect ? { clipRect: effective.clipRect } : {}),
        ...(anim.reveal ? { reveal: anim.reveal } : {}),
        grade: animated.grade,
        ...((animated.mask ?? ctx.mask) ? { mask: animated.mask ?? ctx.mask } : {}),
        ...(clip.freeMask ? { freeMask: clip.freeMask } : {}),
        ...(animated.effects ? { effects: animated.effects } : {}),
        ...(clip.skewQuad ? { skewQuad: clip.skewQuad } : {}),
        ...(clip.layerStyle ? { layerStyle: clip.layerStyle } : {}),
        depth: animated.depth,
        scaleXMul: (effective.scaleXMul ?? 1) * anim.scaleXMul * (textAnim63State?.scaleX ?? 1),
        blurPx: (effective.blurPx ?? 0) + anim.blurPx + (textAnim63State?.blurPx ?? 0),
        skewXDeg: (effective.skewXDeg ?? 0) + anim.skewXDeg,
        letterSpacingEm: anim.letterSpacingEm,
        glowStrength: anim.glowStrength + (textAnim63State?.glow ?? 0),
        charReveal: textAnim63State?.charReveal ?? anim.charReveal,
        ...(effective.clipCircle ? { clipCircle: effective.clipCircle } : {}),
        ...(effective.clipPolygon ? { clipPolygon: effective.clipPolygon } : {}),
        ...(effective.clipRects ? { clipRects: effective.clipRects } : {}),
        progress: clipDurationFrames(clip) > 1
          ? clamp(localFrame / (clipDurationFrames(clip) - 1), 0, 1) : 1,
        ...(clip.blurBrush && clip.blurBrush.strokes.length ? { blurBrush: clip.blurBrush } : {}),
        ...(effective.rgbShiftPx ? { rgbShiftPx: effective.rgbShiftPx } : {}),
        ...(clip.restore63 ? { restore63: clip.restore63 } : {}),
        ...(textAnim63State ? { textAnim63State } : {}),
        // 6.1 motion blur: the clip's own settings win, else inherit a
        // containing sequence clip's. Adjustment/caption/sequence clips
        // never carry it themselves (sequence leaves inherit above).
        ...((() => {
          if (clip.kind === 'adjustment' || clip.kind === 'caption'
            || clip.kind === 'sequence') return {};
          const settings = isMotionBlurActive61(clip.motionBlur)
            ? clip.motionBlur : ctx.motionBlur;
          return settings
            ? { motionBlur: { settings, offsets: [], variants: [] } }
            : {};
        })()),
      };
      const visual = ctx.visualEnabled && !track.hidden;
      if (clip.kind === 'adjustment') {
        if (visual) {
          layers.push({
            ...base, kind: 'adjustment', adjustment: { ...clip.adjustment },
            grade: animated.grade,
            ...(clip.cinematic52 ? { cinematic52: clip.cinematic52 } : {}),
          });
          const cine = clip.cinematic52;
          if (cine) {
            const solid = (suffix: string, color: string, opacity: number,
              box: { width: number; height: number }, ty: number): void => {
              if (opacity <= 0) return;
              layers.push({
                ...base, clipId: `${clip.id}:${suffix}`, name: cine.nameAr,
                transform: { x: 0, y: ty, scale: 1, rotation: 0, anchorX: 0, anchorY: 0 },
                opacity: clamp(opacity, 0, 1) * ctx.opacity, blendMode: 'normal',
                box, kind: 'solid', color,
                blurBrush: undefined, rgbShiftPx: undefined,
                mask: undefined, freeMask: undefined, effects: undefined,
                clipRect: undefined, clipCircle: undefined,
                clipPolygon: undefined, clipRects: undefined,
                motionBlur: undefined,
              });
            };
            const geo = letterboxGeometry52(cine.letterbox, current.width, current.height);
            if (geo.barHeight > 0.5) {
              const barBox = { width: current.width, height: geo.barHeight };
              solid('letterbox-top', cine.letterbox.color, cine.letterbox.opacity,
                barBox, -current.height / 2 + geo.barHeight / 2);
              solid('letterbox-bottom', cine.letterbox.color, cine.letterbox.opacity,
                barBox, current.height / 2 - geo.barHeight / 2);
            }
            const dur = clipDurationFrames(clip);
            let fade = 0;
            if (cine.fadeInFrames > 0 && localFrame < cine.fadeInFrames) {
              fade = Math.max(fade, 1 - (localFrame + 0.5) / cine.fadeInFrames);
            }
            if (cine.fadeOutFrames > 0 && localFrame >= dur - cine.fadeOutFrames) {
              fade = Math.max(fade, (localFrame - (dur - cine.fadeOutFrames) + 0.5) / cine.fadeOutFrames);
            }
            solid('cine-fade', cine.fadeColor, fade,
              { width: current.width, height: current.height }, 0);
          }
        }
        return;
      }
      if (clip.kind === 'caption') {
        if (visual) layers.push({ ...base, kind: 'caption', text: clip.text ?? '' });
        return;
      }
      if (clip.kind === 'text' && clip.textStyle) {
        if (visual) {
          const style = animated.textStyle ?? clip.textStyle;
          layers.push({
            ...base, kind: 'text', text: clip.text ?? '',
            textStyle: { ...style },
            box: { width: style.boxWidth, height: style.boxHeight },
          });
        }
        return;
      }
      if (clip.kind === 'shape' && clip.shape) {
        if (visual) {
          const shape = animated.shape ?? clip.shape;
          layers.push({
            ...base, kind: 'shape', shape: { ...shape },
            box: { width: shape.width, height: shape.height },
          });
        }
        return;
      }
      if (clip.kind === 'background' && clip.background) {
        if (visual) {
          layers.push({
            ...base, kind: 'background', background: { ...(animated.background ?? clip.background) },
            box: { width: current.width, height: current.height },
          });
        }
        return;
      }
      if (clip.studioPromo) {
        // Studio Promo template: expand into blueprint + tilted media
        // plane(s) + grid + titles (+ outro), one shared preview/export
        // path. Transition overlaps the tail of each slide.
        const promo = normalizeStudioPromo(clip.studioPromo);
        const st = evaluateStudioPromo(promo, localFrame);
        const W = current.width; const H = current.height;
        const fps = fpsValue(current.fps);
        const clean: Partial<SceneLayerBase> = {
          mask: undefined, freeMask: undefined, effects: undefined,
          layerStyle: undefined, blurBrush: undefined, motionBlur: undefined,
          clipRect: undefined, clipCircle: undefined, clipPolygon: undefined,
          clipRects: undefined, restore63: undefined,
          textAnim63State: undefined, tile: undefined,
        };
        const payload = (part: StudioLayerPayload['part'], index: number,
          slideProgress: number): StudioLayerPayload => ({
          part, promo, index, slideProgress,
          blueprintProgress: st.blueprintProgress,
          outroProgress: st.outroProgress,
        });
        if (promo.mode === 'gallery') {
          // Gallery template: many 3D planes laid out in open space,
          // free camera gliding between them presenting each in turn.
          const gal = evaluateGallery(promo, localFrame, W / H);
          const gPayload = (part: StudioLayerPayload['part'],
            index: number): StudioLayerPayload => ({
            part, promo, index, slideProgress: 0,
            blueprintProgress: gal.blueprintProgress,
            outroProgress: gal.outroProgress,
          });
          if (visual && track.kind === 'video') {
            layers.push({
              ...base, ...clean, clipId: `${clip.id}:studio-bg`,
              name: `${clip.name} · مخطط`,
              box: { width: W, height: H }, kind: 'background',
              background: {
                type: 'gradient', color1: promo.bgColor,
                color2: promo.bgColor2, angle: 135,
              },
              studio: gPayload('blueprint', gal.focusIndex),
              progress: gal.blueprintProgress,
            });
            for (const plane of gal.planes) {
              if (plane.alpha <= 0.003) continue;
              const slide = promo.slides[plane.index]!;
              // Each plane gets its own bounding box + centre transform
              // (like the promo plane) so the warp maps the source
              // onto the projected quad exactly.
              const px = plane.corners.map((c) => ({
                x: c.x * W, y: c.y * H,
              }));
              // Nominal 16:9 plane box (media cover-fit stays exact);
              // quad offsets carry the perspective from the centroid.
              const edge = (a: { x: number; y: number },
                b: { x: number; y: number }): number =>
                Math.hypot(b.x - a.x, b.y - a.y);
              const boxW = Math.max(8,
                (edge(px[0]!, px[1]!) + edge(px[3]!, px[2]!)) / 2);
              const boxH = boxW * 9 / 16;
              const fullBox = { width: boxW, height: boxH };
              const centre = {
                x: px.reduce((acc, c) => acc + c.x, 0) / 4,
                y: px.reduce((acc, c) => acc + c.y, 0) / 4,
              };
              const planeTransform = composeTransform(base.transform, {
                x: centre.x - W / 2, y: centre.y - H / 2,
                scale: 1, rotation: 0, anchorX: 0, anchorY: 0,
              });
              const baseCorners = [
                { x: 0, y: 0 }, { x: 1, y: 0 },
                { x: 1, y: 1 }, { x: 0, y: 1 },
              ];
              const quadFor = (dx: number, dy: number) => ({
                skewXDeg: 0, skewYDeg: 0,
                corners: px.map((c, i) => ({
                  x: clamp((c.x + dx * W - centre.x) / boxW + 0.5
                    - baseCorners[i]!.x, -1, 1),
                  y: clamp((c.y + dy * H - centre.y) / boxH + 0.5
                    - baseCorners[i]!.y, -1, 1),
                })) as [
                  { x: number; y: number }, { x: number; y: number },
                  { x: number; y: number }, { x: number; y: number },
                ],
              });
              layers.push({
                ...base, ...clean,
                clipId: `${clip.id}:studio-shadow-${plane.index}`,
                name: `${clip.name} · ظل الشريحة`,
                transform: planeTransform,
                opacity: base.opacity * plane.alpha * 0.22,
                box: fullBox, kind: 'solid', color: '#2c3e46',
                skewQuad: quadFor(0.010, 0.028),
                blurPx: Math.max(4, H * 0.018),
              });
              const asset = slide.mediaId
                ? assets.get(slide.mediaId) : undefined;
              if (slide.mediaId && !asset) {
                warn(`شريحة الاستديو «${slide.title}» تشير إلى وسيط مفقود — تظهر بديلة`);
              }
              const within = clamp(
                localFrame - plane.index * promo.slideDurationFrames,
                0, promo.slideDurationFrames * 1.5);
              const srcFrame = slide.sourceInFrames + within * slide.speed;
              if (asset && asset.kind !== 'audio') {
                layers.push({
                  ...base, ...clean,
                  clipId: `${clip.id}:studio-media-${plane.index}`,
                  name: `${clip.name} · ${slide.title}`,
                  transform: planeTransform,
                  opacity: base.opacity * plane.alpha,
                  box: fullBox, kind: 'media', assetId: asset.id,
                  assetKind: asset.kind, assetState: asset.state,
                  hasAudio: assetHasAudio(asset),
                  sourceFrame: srcFrame, sourceTimeSec: srcFrame / fps,
                  speed: ctx.speed * slide.speed,
                  skewQuad: quadFor(0, 0),
                });
                const w = assetWarning(asset);
                if (w) warn(w);
              } else {
                layers.push({
                  ...base, ...clean,
                  clipId: `${clip.id}:studio-media-${plane.index}`,
                  name: `${clip.name} · ${slide.title}`,
                  transform: planeTransform,
                  opacity: base.opacity * plane.alpha,
                  box: fullBox, kind: 'background',
                  background: {
                    type: 'gradient', color1: promo.accentColor,
                    color2: promo.inkColor, angle: 135,
                  },
                  skewQuad: quadFor(0, 0),
                  studio: gPayload('placeholder', plane.index),
                  progress: within
                    / Math.max(1, promo.slideDurationFrames),
                });
              }
              layers.push({
                ...base, ...clean,
                clipId: `${clip.id}:studio-grid-${plane.index}`,
                name: `${clip.name} · شبكة البلاطات`,
                transform: planeTransform,
                opacity: base.opacity * plane.alpha,
                box: fullBox, kind: 'background',
                background: {
                  type: 'gradient', color1: '#ffffff',
                  color2: '#ffffff', angle: 0,
                },
                skewQuad: quadFor(0, 0),
                studio: gPayload('grid', plane.index),
              });
            }
            // Focused slide title, bottom-left on the blueprint.
            const focusPlane = gal.planes.find(
              (pl) => pl.index === gal.focusIndex);
            const focusSlide = promo.slides[gal.focusIndex]!;
            const titleAlpha = gal.phase === 'slide' && focusPlane
              ? focusPlane.focus * focusPlane.alpha : 0;
            if (titleAlpha > 0.003 && focusSlide.title.trim()) {
              const arabic = /[\u0600-\u06FF]/.test(focusSlide.title);
              const titleW = W * 0.46;
              const tx = arabic ? W * 0.42 : W * 0.37;
              const ty = H * 0.82;
              layers.push({
                ...base, ...clean,
                clipId: `${clip.id}:studio-bar-${gal.focusIndex}`,
                name: `${clip.name} · شريط العنوان`,
                transform: composeTransform(base.transform, {
                  x: tx - titleW / 2 - W * 0.016 - W / 2,
                  y: ty - H / 2, scale: 1, rotation: 0,
                  anchorX: 0, anchorY: 0,
                }),
                opacity: base.opacity * titleAlpha,
                box: { width: Math.max(4, W * 0.006), height: H * 0.075 },
                kind: 'solid', color: promo.inkColor,
              });
              layers.push({
                ...base, ...clean,
                clipId: `${clip.id}:studio-title-${gal.focusIndex}`,
                name: `${clip.name} · عنوان`,
                transform: composeTransform(base.transform, {
                  x: tx - W / 2, y: ty - H / 2, scale: 1, rotation: 0,
                  anchorX: 0, anchorY: 0,
                }),
                opacity: base.opacity * titleAlpha,
                box: { width: titleW, height: H * 0.09 },
                kind: 'text', text: focusSlide.title,
                textStyle: {
                  ...defaultTextStyle(),
                  fontFamily: arabic ? 'Cairo' : 'Tajawal',
                  fontSize: Math.round(H * 0.052), fontWeight: 800,
                  color: promo.inkColor,
                  direction: arabic ? 'rtl' : 'ltr',
                  align: 'start',
                  boxWidth: titleW, boxHeight: H * 0.09,
                  shadowBlur: 0, backgroundOpacity: 0, padding: 0,
                  letterSpacingEm: arabic ? 0 : 0.04,
                },
              });
              if (focusSlide.subtitle.trim()) {
                layers.push({
                  ...base, ...clean,
                  clipId: `${clip.id}:studio-sub-${gal.focusIndex}`,
                  name: `${clip.name} · عنوان فرعي`,
                  transform: composeTransform(base.transform, {
                    x: tx - W / 2, y: ty + H * 0.055 - H / 2, scale: 1,
                    rotation: 0, anchorX: 0, anchorY: 0,
                  }),
                  opacity: base.opacity * titleAlpha * 0.85,
                  box: { width: titleW, height: H * 0.045 },
                  kind: 'text', text: focusSlide.subtitle,
                  textStyle: {
                    ...defaultTextStyle(),
                    fontFamily: arabic ? 'Cairo' : 'Tajawal',
                    fontSize: Math.round(H * 0.024), fontWeight: 700,
                    color: promo.accentColor,
                    direction: arabic ? 'rtl' : 'ltr',
                    align: 'start',
                    boxWidth: titleW, boxHeight: H * 0.045,
                    shadowBlur: 0, backgroundOpacity: 0, padding: 0,
                    letterSpacingEm: arabic ? 0 : 0.22,
                  },
                });
              }
            }
            if (gal.phase === 'outro') {
              layers.push({
                ...base, ...clean, clipId: `${clip.id}:studio-outro`,
                name: `${clip.name} · خاتمة`,
                box: { width: W, height: H }, kind: 'background',
                background: {
                  type: 'gradient', color1: promo.bgColor,
                  color2: promo.bgColor2, angle: 135,
                },
                opacity: base.opacity
                  * clamp(gal.outroProgress * 2.2, 0, 1),
                studio: gPayload('outro', gal.focusIndex),
                progress: gal.outroProgress,
              });
            }
          }
          // Focused slide audio (muted by default per slide).
          const gSlide = promo.slides[gal.focusIndex]!;
          const gAsset = gSlide.mediaId
            ? assets.get(gSlide.mediaId) : undefined;
          if (gAsset && gal.phase === 'slide' && !gSlide.muted
            && !clip.muted && mods.allowTransition && ctx.audioEnabled
            && (track.kind === 'video' || track.kind === 'audio')
            && !track.muted && assetHasAudio(gAsset)
            && (!anySolo || track.audioMix.solo)) {
            const within = clamp(
              localFrame - gal.focusIndex * promo.slideDurationFrames,
              0, promo.slideDurationFrames);
            const srcFrame = gSlide.sourceInFrames + within * gSlide.speed;
            audioLayers.push({
              clipId: `${clip.id}:studio-audio-${gal.focusIndex}`,
              trackId: track.id, assetId: gAsset.id,
              assetState: gAsset.state,
              startFrame: base.startFrame, endFrame: base.endFrame,
              sourceInSec: gSlide.sourceInFrames / fps,
              sourceOutSec: (gSlide.sourceInFrames
                + promo.slideDurationFrames * gSlide.speed) / fps,
              speed: ctx.speed * gSlide.speed,
              sourceTimeSec: srcFrame / fps,
              effectiveSpeed: ctx.speed * gSlide.speed,
              gainDb: Math.max(-96, ctx.gainDb + animated.audio.gainDb
                + fadeGainDb(animated.fadeFactor)),
              pan: clamp(ctx.pan + animated.audio.pan, -1, 1),
              trackAudio: track.audioMix, reverse: false,
            });
          }
          return;
        }
        if (visual && track.kind === 'video') {
          layers.push({
            ...base, ...clean, clipId: `${clip.id}:studio-bg`,
            name: `${clip.name} · مخطط`,
            box: { width: W, height: H }, kind: 'background',
            background: {
              type: 'gradient', color1: promo.bgColor,
              color2: promo.bgColor2, angle: 135,
            },
            studio: payload('blueprint', st.index, st.slideProgress),
            progress: st.blueprintProgress,
          });
          const outroFade = st.phase === 'outro'
            ? clamp(1 - st.outroProgress * 1.6, 0, 1) : 1;
          const visibleSlides: {
            index: number; alpha: number; camera: typeof st.camera;
            within: number; wipe: number;
          }[] = [{
            index: st.index,
            alpha: (1 - st.transition) * outroFade,
            camera: st.camera,
            within: st.phase === 'outro' ? promo.slideDurationFrames - 1
              : st.slideProgress * promo.slideDurationFrames,
            wipe: 1,
          }];
          if (st.nextIndex !== null && st.nextCamera) {
            visibleSlides.push({
              index: st.nextIndex, alpha: st.transition,
              camera: st.nextCamera,
              within: st.transition * promo.transitionFrames,
              wipe: st.transition,
            });
          }
          for (const vs of visibleSlides) {
            if (vs.alpha <= 0.003) continue;
            const slide = promo.slides[vs.index]!;
            const planeW = Math.min(W * 0.56, H * 0.95) * vs.camera.zoom;
            const planeH = planeW * 9 / 16;
            const cx = (0.5 + vs.camera.panX) * W;
            const cy = (0.40 + vs.camera.panY) * H;
            const quad = studioPlaneQuad(vs.camera, planeW / planeH);
            const planeTransform = composeTransform(base.transform, {
              x: cx - W / 2, y: cy - H / 2, scale: 1,
              rotation: vs.camera.rollDeg, anchorX: 0, anchorY: 0,
            });
            const planeBox = { width: planeW, height: planeH };
            const wipeClip = vs.wipe < 1
              ? { x0: 0, y0: 0, x1: vs.wipe, y1: 1 } : undefined;
            // Soft drop shadow under the floating plane.
            layers.push({
              ...base, ...clean, clipId: `${clip.id}:studio-shadow-${vs.index}`,
              name: `${clip.name} · ظل الشريحة`,
              transform: composeTransform(base.transform, {
                x: cx - W / 2 + W * 0.012, y: cy - H / 2 + H * 0.04,
                scale: 1, rotation: vs.camera.rollDeg,
                anchorX: 0, anchorY: 0,
              }),
              opacity: base.opacity * vs.alpha * 0.3,
              box: planeBox, kind: 'solid', color: '#2c3e46',
              skewQuad: quad, blurPx: Math.max(4, H * 0.02),
              ...(wipeClip ? { clipRect: wipeClip } : {}),
            });
            const asset = slide.mediaId ? assets.get(slide.mediaId) : undefined;
            if (slide.mediaId && !asset) {
              warn(`شريحة الاستديو «${slide.title}» تشير إلى وسيط مفقود — تظهر بديلة`);
            }
            const srcFrame = slide.sourceInFrames + vs.within * slide.speed;
            if (asset && asset.kind !== 'audio') {
              layers.push({
                ...base, ...clean, clipId: `${clip.id}:studio-media-${vs.index}`,
                name: `${clip.name} · ${slide.title}`,
                transform: planeTransform,
                opacity: base.opacity * vs.alpha,
                box: planeBox, kind: 'media', assetId: asset.id,
                assetKind: asset.kind, assetState: asset.state,
                hasAudio: assetHasAudio(asset),
                sourceFrame: srcFrame, sourceTimeSec: srcFrame / fps,
                speed: ctx.speed * slide.speed, skewQuad: quad,
                ...(wipeClip ? { clipRect: wipeClip } : {}),
              });
              const w = assetWarning(asset);
              if (w) warn(w);
            } else {
              layers.push({
                ...base, ...clean, clipId: `${clip.id}:studio-media-${vs.index}`,
                name: `${clip.name} · ${slide.title}`,
                transform: planeTransform,
                opacity: base.opacity * vs.alpha,
                box: planeBox, kind: 'background',
                background: {
                  type: 'gradient', color1: promo.accentColor,
                  color2: promo.inkColor, angle: 135,
                },
                skewQuad: quad,
                studio: payload('placeholder', vs.index,
                  vs.within / Math.max(1, promo.slideDurationFrames)),
                progress: vs.within / Math.max(1, promo.slideDurationFrames),
                ...(wipeClip ? { clipRect: wipeClip } : {}),
              });
            }
            // White tile grid over the plane (same warp).
            layers.push({
              ...base, ...clean, clipId: `${clip.id}:studio-grid-${vs.index}`,
              name: `${clip.name} · شبكة البلاطات`,
              transform: planeTransform,
              opacity: base.opacity * vs.alpha,
              box: planeBox, kind: 'background',
              background: {
                type: 'gradient', color1: '#ffffff',
                color2: '#ffffff', angle: 0,
              },
              skewQuad: quad,
              studio: payload('grid', vs.index,
                vs.within / Math.max(1, promo.slideDurationFrames)),
              ...(wipeClip ? { clipRect: wipeClip } : {}),
            });
            // Title block below-left of the plane, lying on the
            // blueprint with the camera roll, revealing with a bar.
            const reveal = vs.index === st.index && st.phase === 'slide'
              ? st.titleReveal : 1;
            const titleAlpha = vs.alpha * reveal;
            if (titleAlpha > 0.003 && slide.title.trim()) {
              const arabic = /[\u0600-\u06FF]/.test(slide.title);
              const titleW = W * 0.46;
              const tx = (arabic ? W * 0.42 : W * 0.37)
                + (1 - reveal) * -W * 0.03;
              const ty = Math.min(H * 0.79, cy + planeH * 0.70);
              const titleTransform = composeTransform(base.transform, {
                x: tx - W / 2, y: ty - H / 2, scale: 1,
                rotation: vs.camera.rollDeg * 0.7,
                anchorX: 0, anchorY: 0,
              });
              layers.push({
                ...base, ...clean, clipId: `${clip.id}:studio-bar-${vs.index}`,
                name: `${clip.name} · شريط العنوان`,
                transform: composeTransform(base.transform, {
                  x: tx - titleW / 2 - W * 0.016 - W / 2,
                  y: ty - H / 2, scale: 1,
                  rotation: vs.camera.rollDeg * 0.7,
                  anchorX: 0, anchorY: 0,
                }),
                opacity: base.opacity * titleAlpha,
                box: { width: Math.max(4, W * 0.006), height: H * 0.075 },
                kind: 'solid', color: promo.inkColor,
              });
              layers.push({
                ...base, ...clean, clipId: `${clip.id}:studio-title-${vs.index}`,
                name: `${clip.name} · عنوان`,
                transform: titleTransform,
                opacity: base.opacity * titleAlpha,
                box: { width: titleW, height: H * 0.09 },
                kind: 'text', text: slide.title,
                textStyle: {
                  ...defaultTextStyle(),
                  fontFamily: arabic ? 'Cairo' : 'Tajawal',
                  fontSize: Math.round(H * 0.052), fontWeight: 800,
                  color: promo.inkColor,
                  direction: arabic ? 'rtl' : 'ltr',
                  align: 'start',
                  boxWidth: titleW, boxHeight: H * 0.09,
                  shadowBlur: 0, backgroundOpacity: 0, padding: 0,
                  letterSpacingEm: arabic ? 0 : 0.04,
                },
              });
              if (slide.subtitle.trim()) {
                layers.push({
                  ...base, ...clean,
                  clipId: `${clip.id}:studio-sub-${vs.index}`,
                  name: `${clip.name} · عنوان فرعي`,
                  transform: composeTransform(base.transform, {
                    x: tx - W / 2, y: ty + H * 0.055 - H / 2, scale: 1,
                    rotation: vs.camera.rollDeg * 0.7,
                    anchorX: 0, anchorY: 0,
                  }),
                  opacity: base.opacity * titleAlpha * 0.85,
                  box: { width: titleW, height: H * 0.045 },
                  kind: 'text', text: slide.subtitle,
                  textStyle: {
                    ...defaultTextStyle(),
                    fontFamily: arabic ? 'Cairo' : 'Tajawal',
                    fontSize: Math.round(H * 0.024), fontWeight: 700,
                    color: promo.accentColor,
                    direction: arabic ? 'rtl' : 'ltr',
                    align: 'start',
                    boxWidth: titleW, boxHeight: H * 0.045,
                    shadowBlur: 0, backgroundOpacity: 0, padding: 0,
                    letterSpacingEm: arabic ? 0 : 0.22,
                  },
                });
              }
            }
          }
          if (st.phase === 'outro') {
            layers.push({
              ...base, ...clean, clipId: `${clip.id}:studio-outro`,
              name: `${clip.name} · خاتمة`,
              box: { width: W, height: H }, kind: 'background',
              background: {
                type: 'gradient', color1: promo.bgColor,
                color2: promo.bgColor2, angle: 135,
              },
              opacity: base.opacity
                * clamp(st.outroProgress * 2.2, 0, 1),
              studio: payload('outro', st.index, 1),
              progress: st.outroProgress,
            });
          }
        }
        // Slide audio (current slide only; muted by default per slide).
        const slide = promo.slides[st.index]!;
        const asset = slide.mediaId ? assets.get(slide.mediaId) : undefined;
        if (asset && st.phase === 'slide' && !slide.muted && !clip.muted
          && mods.allowTransition && ctx.audioEnabled
          && (track.kind === 'video' || track.kind === 'audio')
          && !track.muted && assetHasAudio(asset)
          && (!anySolo || track.audioMix.solo)) {
          const within = st.slideProgress * promo.slideDurationFrames;
          const srcFrame = slide.sourceInFrames + within * slide.speed;
          audioLayers.push({
            clipId: `${clip.id}:studio-audio-${st.index}`,
            trackId: track.id, assetId: asset.id, assetState: asset.state,
            startFrame: base.startFrame, endFrame: base.endFrame,
            sourceInSec: slide.sourceInFrames / fps,
            sourceOutSec: (slide.sourceInFrames
              + promo.slideDurationFrames * slide.speed) / fps,
            speed: ctx.speed * slide.speed,
            sourceTimeSec: srcFrame / fps,
            effectiveSpeed: ctx.speed * slide.speed,
            gainDb: Math.max(-96, ctx.gainDb + animated.audio.gainDb
              + fadeGainDb(animated.fadeFactor)),
            pan: clamp(ctx.pan + animated.audio.pan, -1, 1),
            trackAudio: track.audioMix, reverse: false,
          });
        }
        return;
      }
      if (clip.kind === 'motion' && clip.motion) {
        const m63 = clip.restore63?.motion63;
        if (visual) layers.push({ ...base, kind: 'motion', motion: { ...clip.motion },
          box: m63 ? { width: m63.width, height: m63.height }
            : { width: clip.motion.width, height: clip.motion.height } });
        return;
      }
      if (clip.kind === 'sfx' && clip.restore63?.sfxId) {
        const entry = sfxById63(clip.restore63.sfxId);
        const contributesAudio = mods.allowTransition && ctx.audioEnabled
          && track.kind === 'audio' && !track.muted && !clip.muted
          && (!anySolo || track.audioMix.solo);
        if (contributesAudio && entry) {
          audioLayers.push({
            clipId: clip.id, trackId: track.id, assetId: `sfx63:${entry.id}`,
            assetState: 'online', sfxId: entry.id,
            startFrame: base.startFrame, endFrame: base.endFrame,
            sourceInSec: 0, sourceOutSec: entry.durationSec,
            speed: base.speed, sourceTimeSec: localFrame / fpsValue(current.fps),
            effectiveSpeed: base.speed,
            gainDb: Math.max(-96, ctx.gainDb + animated.audio.gainDb
              + fadeGainDb(animated.fadeFactor)),
            pan: clamp(ctx.pan + animated.audio.pan, -1, 1),
            trackAudio: track.audioMix, reverse: false,
          });
        }
        return;
      }
      if (clip.kind === 'vfx' && clip.vfx) {
        if (visual) layers.push({ ...base, kind: 'vfx', vfx: { ...clip.vfx },
          box: { width: current.width, height: current.height } });
        return;
      }
      if (clip.kind === 'vector' && clip.vectorShape) {
        if (visual) layers.push({ ...base, kind: 'vector', vectorShape: clip.vectorShape,
          box: { width: 640, height: 640 } });
        return;
      }
      if (clip.kind === 'particles' && clip.particles52) {
        if (visual) layers.push({ ...base, kind: 'particles', particles52: clip.particles52,
          box: { width: current.width, height: current.height } });
        return;
      }
      if (clip.kind === 'sequence') {
        const inner = clip.sequenceId ? sequences.get(clip.sequenceId) : undefined;
        if (!inner) { warn(`المقطع «${clip.name}» يشير إلى تسلسل مفقود — تم تخطيه`); return; }
        const childWarnings: string[] = [];
        const child = enterNested(clip, track, current, inner, ctx, childWarnings, animated);
        childWarnings.forEach(warn);
        if (!child || (!child.visualEnabled && !child.audioEnabled)) return;
        // Nested content inherits this clip's animation/transition mods via
        // the context opacity/transform composition below.
        const childCtx: NestContext = {
          ...child,
          opacity: child.opacity * effective.opacityMul * anim.opacityMul * animated.fadeFactor,
          transform: composeTransform(
            {
              x: (effective.offsetXFrac + anim.offsetX) * current.width,
              y: (effective.offsetYFrac + anim.offsetY) * current.height,
              scale: effective.scaleMul * anim.scaleMul, rotation: 0,
            },
            child.transform,
          ),
        };
        visit(inner, innerFrameAt(clip, current, inner, atFrame), childCtx);
        return;
      }
      if (clip.kind === 'tiles' && clip.tileComposer) {
        const composer = clip.tileComposer;
        const clipDuration = clipDurationFrames(clip);
        if (visual && track.kind === 'video'
          && composer.backgroundOpacity > 0) {
          layers.push({
            ...base, clipId: `${clip.id}:tilebg`, name: `${clip.name} · خلفية البلاطات`,
            opacity: base.opacity * composer.backgroundOpacity,
            box: { width: current.width, height: current.height },
            kind: 'solid', color: composer.backgroundColor,
            mask: undefined, freeMask: undefined, effects: undefined,
            layerStyle: undefined, blurBrush: undefined,
          });
        }
        const sortedTiles = [...composer.tiles].sort((a, b) => a.z - b.z);
        for (const tile of sortedTiles) {
          const evaluated = evaluateTile(composer, tile, localFrame);
          if (!evaluated.visible) continue;
          const tileLocal = localFrame - tile.startOffsetFrames;
          const style = tileStyleOf(composer, tile);
          const geoScale = base.transform.scale * evaluated.scale;
          const geometry: TileLayerGeometry = {
            composerClipId: clip.id, tileId: tile.id,
            contentType: tile.content.type,
            border: { ...style.border, widthPx: style.border.widthPx * geoScale },
            radiusPx: style.radiusPx * geoScale,
            shadow: {
              ...style.shadow,
              blurPx: style.shadow.blurPx * geoScale,
              offsetXPx: style.shadow.offsetXPx * geoScale,
              offsetYPx: style.shadow.offsetYPx * geoScale,
            },
            backgroundColor: style.backgroundColor,
            backgroundOpacity: style.backgroundOpacity,
            transform: evaluated.contentTransform ?? {
              fit: 'cover', scale: 1, offsetX: 0, offsetY: 0,
              rotationDeg: 0, crop: { x: 0, y: 0, w: 1, h: 1 },
            },
          };
          const box = {
            width: Math.max(1, evaluated.rect.w * current.width),
            height: Math.max(1, evaluated.rect.h * current.height),
          };
          const tileBase: SceneLayerBase = {
            ...base,
            clipId: `${clip.id}:${tile.id}`,
            name: `${clip.name} · ${tile.name}`,
            transform: composeTransform(base.transform, {
              x: (evaluated.rect.x + evaluated.rect.w / 2 - 0.5) * current.width,
              y: (evaluated.rect.y + evaluated.rect.h / 2 - 0.5) * current.height,
              scale: evaluated.scale, rotation: evaluated.rotationDeg,
              anchorX: 0, anchorY: 0,
            }),
            opacity: base.opacity * evaluated.opacity,
            box, tile: geometry,
            progress: clamp(tileLocal / Math.max(1,
              (tile.durationFrames ?? clipDuration) - 1), 0, 1),
          };
          const contributesVisual = visual && track.kind === 'video'
            && evaluated.opacity > 0;
          const content = tile.content;
          if (content.type === 'media') {
            const asset = assets.get(content.mediaId);
            if (!asset) {
              warn(`البلاطة «${tile.name}» تشير إلى أصل مفقود — تظهر فارغة`);
              if (contributesVisual) {
                layers.push({
                  ...tileBase, kind: 'solid', color: style.backgroundColor,
                });
              }
              continue;
            }
            const hasAudio = assetHasAudio(asset);
            const assetDurationFrames = asset.probe.durationSec
              ? asset.probe.durationSec * fpsValue(current.fps) : null;
            const srcFrame = tileSourceFrame(content, tileLocal, assetDurationFrames);
            if (contributesVisual) {
              if (asset.kind === 'audio') {
                layers.push({
                  ...tileBase, kind: 'solid', color: style.backgroundColor,
                  sourceFrame: srcFrame,
                  sourceTimeSec: srcFrame / fpsValue(current.fps),
                  speed: ctx.speed * content.speed,
                });
              } else {
                layers.push({
                  ...tileBase, kind: 'media', assetId: asset.id,
                  assetKind: asset.kind, assetState: asset.state, hasAudio,
                  sourceFrame: srcFrame,
                  sourceTimeSec: srcFrame / fpsValue(current.fps),
                  speed: ctx.speed * content.speed,
                });
              }
            }
            const contributesAudio = mods.allowTransition && ctx.audioEnabled
              && (track.kind === 'video' || track.kind === 'audio')
              && !track.muted && !clip.muted && !clip.frozen && !content.muted
              && hasAudio && (!anySolo || track.audioMix.solo);
            if (contributesAudio) {
              const tileRemaining = Math.min(
                clipDuration - localFrame,
                (tile.durationFrames ?? clipDuration) - tileLocal);
              let sourceSpan = Math.max(0, tileRemaining) * content.speed;
              if (!content.loop && assetDurationFrames) {
                sourceSpan = Math.min(sourceSpan,
                  Math.max(0, assetDurationFrames - content.sourceInFrames));
              }
              audioLayers.push({
                clipId: tileBase.clipId, trackId: track.id,
                assetId: asset.id, assetState: asset.state,
                startFrame: base.startFrame, endFrame: base.endFrame,
                sourceInSec: content.sourceInFrames / fpsValue(current.fps),
                sourceOutSec: (content.sourceInFrames + sourceSpan)
                  / fpsValue(current.fps),
                speed: ctx.speed * content.speed,
                sourceTimeSec: srcFrame / fpsValue(current.fps),
                effectiveSpeed: ctx.speed * content.speed,
                gainDb: Math.max(-96, ctx.gainDb + animated.audio.gainDb
                  + content.gainDb + fadeGainDb(animated.fadeFactor)),
                pan: clamp(ctx.pan + animated.audio.pan + content.pan, -1, 1),
                trackAudio: track.audioMix,
                reverse: false,
              });
            }
            if (contributesVisual || contributesAudio) {
              const w = assetWarning(asset);
              if (w) warn(w);
            }
            continue;
          }
          if (!contributesVisual) continue;
          if (content.type === 'text') {
            layers.push({
              ...tileBase, kind: 'text', text: content.text,
              textStyle: {
                ...content.textStyle,
                boxWidth: box.width, boxHeight: box.height,
              },
            });
          } else if (content.type === 'color') {
            if (content.color2) {
              layers.push({
                ...tileBase, kind: 'background',
                background: {
                  type: 'gradient', color1: content.color,
                  color2: content.color2, angle: content.angleDeg ?? 0,
                },
              });
            } else {
              layers.push({ ...tileBase, kind: 'solid', color: content.color });
            }
          } else if (content.type === 'motion') {
            layers.push({
              ...tileBase, kind: 'motion',
              opacity: tileBase.opacity * (content.opacity ?? 1),
              progress: tileMotionProgress(tileBase.progress ?? 0, content),
              motion: { ...content.motion, width: box.width, height: box.height },
            });
          } else if (content.type === 'background') {
            layers.push({
              ...tileBase, kind: 'background',
              background: { ...content.background },
            });
          } else {
            layers.push({
              ...tileBase, kind: 'solid', color: style.backgroundColor,
            });
          }
        }
        return;
      }
      // Restore-63 photo show: expand to one media layer per photo.
      if (clip.restore63?.photoShow && visual && track.kind === 'video') {
        const show = clip.restore63.photoShow;
        const ids = show.assetIds.length ? show.assetIds
          : (clip.mediaId ? [clip.mediaId] : []);
        const layout = photoShowLayout63(show.style, ids.length,
          base.progress ?? 0, show.speed);
        const ordered = ids.map((id, i) => ({ id, i, l: layout[i]! }))
          .sort((a, b) => a.l.z - b.l.z);
        layers.push({
          ...base, clipId: `${clip.id}:photobg63`, name: clip.name,
          box: { width: current.width, height: current.height },
          kind: 'solid', color: show.backgroundColor,
          restore63: undefined, textAnim63State: undefined,
        });
        for (const { id, i, l } of ordered) {
          const asset = assets.get(id);
          if (!asset || l.opacity <= 0.01) continue;
          layers.push({
            ...base, clipId: `${clip.id}:photo63:${i}`, name: asset.name,
            transform: composeTransform(base.transform, {
              x: l.x * current.width, y: l.y * current.height,
              scale: l.scale, rotation: l.rotationDeg, anchorX: 0, anchorY: 0,
            }),
            opacity: base.opacity * l.opacity,
            box: { width: current.width * 0.52, height: current.height * 0.62 },
            kind: 'media', assetId: asset.id, assetKind: asset.kind,
            assetState: asset.state, hasAudio: false,
            restore63: undefined, textAnim63State: undefined,
          });
        }
        return;
      }
      // media clip
      const asset = clip.mediaId ? assets.get(clip.mediaId) : undefined;
      if (!asset) { warn(`المقطع «${clip.name}» يشير إلى أصل مفقود — تم تخطيه`); return; }
      const hasAudio = assetHasAudio(asset);
      const contributesVisual = visual && track.kind === 'video';
      const contributesAudio = mods.allowTransition && ctx.audioEnabled
        && (track.kind === 'video' || track.kind === 'audio')
        && !track.muted && !clip.muted && !clip.frozen && hasAudio
        && (!anySolo || track.audioMix.solo);
      if (contributesVisual) {
        if (clip.restore63?.blurFill || clip.restore63?.filter63 === 'blur-fill') {
          layers.push({
            ...base, clipId: `${clip.id}:blurfill63`, name: `${clip.name} · خلفية مموّهة`,
            transform: { ...base.transform, x: 0, y: 0,
              scale: base.transform.scale * 2.6, rotation: 0 },
            opacity: base.opacity * 0.92, blurPx: 42,
            kind: 'media', assetId: asset.id, assetKind: asset.kind,
            assetState: asset.state, hasAudio: false,
            restore63: undefined, textAnim63State: undefined,
          });
        }
        layers.push({
          ...base, kind: 'media', assetId: asset.id, assetKind: asset.kind,
          assetState: asset.state, hasAudio,
        });
      }
      if (contributesAudio) {
        audioLayers.push({
          clipId: clip.id, trackId: track.id, assetId: asset.id, assetState: asset.state,
          startFrame: base.startFrame, endFrame: base.endFrame,
          sourceInSec: clip.sourceIn / fpsValue(current.fps),
          sourceOutSec: clip.sourceOut / fpsValue(current.fps),
          speed: base.speed,
          sourceTimeSec: sourceFrame / fpsValue(current.fps),
          effectiveSpeed: clip.speedCurve
            ? Math.abs(ctx.speed * effectiveSpeedAt(clip.speedCurve,
                clamp(localFrame / Math.max(1, clipDurationFrames(clip)), 0, 1),
                clip.speed, 'fixed'))
            : base.speed,
          gainDb: Math.max(-96,
            ctx.gainDb + animated.audio.gainDb + fadeGainDb(animated.fadeFactor)),
          pan: clamp(ctx.pan + animated.audio.pan, -1, 1),
          trackAudio: track.audioMix,
          ...(clip.audioFx ? { audioFx: clip.audioFx } : {}),
          reverse: Boolean(clip.speedCurve?.reverse || clip.audioFx?.reverse),
        });
      }
      if (contributesVisual || contributesAudio) {
        const w = assetWarning(asset);
        if (w) warn(w);
      }
    };

    // Tracks are top-to-bottom; paint order is the reverse.
    for (let ti = current.tracks.length - 1; ti >= 0; ti--) {
      const track = current.tracks[ti]!;
      for (const clip of track.clips) {
        const end = clipEndFrame(clip);
        if (!(clip.startFrame <= frameInSeq && frameInSeq < end)) continue;
        processClip(track, clip, frameInSeq, NO_MODS);
      }
    }
  };

  const root = rootContext(seq.id);
  root.transform = cameraAt(seq, at);
  visit(seq, at, root);
  // Phase-5 caption cues burn in above everything, unaffected by camera.
  if (seq.captions.style.burnIn && seq.captions.cues.length > 0) {
    const cue = cueAtTime(
      seq.captions.cues, framesToMs(Math.max(0, Math.floor(at)), seq.fps));
    if (cue) {
      const cueMs = framesToMs(Math.max(0, Math.floor(at)), seq.fps);
      const cueDur = Math.max(1, cue.endMs - cue.startMs);
      const cueProgress = Math.min(1, Math.max(0, (cueMs - cue.startMs) / cueDur));
      const anim63 = cue.style63?.anim && cue.style63.anim !== 'none'
        && cue.style63.anim !== 'fade' && cue.style63.anim !== 'rise'
        && cue.style63.anim !== 'pop'
        ? evaluateTextAnim63(cue.style63.anim as never, cueProgress,
          (cueMs - cue.startMs) / 1000)
        : undefined;
      layers.push({
        clipId: `caption-cue:${cue.id}`, trackId: 'captions', name: 'كابشن',
        startFrame: at, endFrame: at + 1, sourceFrame: at,
        sourceTimeSec: at / fpsValue(seq.fps),
        transform: {
          x: (anim63?.dxFrac ?? 0) * seq.width,
          y: (anim63?.dyFrac ?? 0) * seq.height,
          scale: anim63?.scale ?? 1,
          rotation: anim63?.rotationDeg ?? 0, anchorX: 0, anchorY: 0,
        },
        opacity: anim63?.opacity ?? 1, blendMode: 'normal', speed: 1,
        kind: 'caption', text: cue.text,
        ...(anim63 ? { textAnim63State: anim63 } : {}),
        captionStyle: {
          ...seq.captions.style,
          ...(cue.style63?.color ? { color: cue.style63.color } : {}),
          ...(cue.style63?.backgroundColor
            ? { backgroundColor: cue.style63.backgroundColor } : {}),
          ...(cue.style63?.fontFamily ? { fontFamily: cue.style63.fontFamily } : {}),
          ...(cue.style63?.fontSizeScale
            ? { fontSize: seq.captions.style.fontSize * cue.style63.fontSizeScale } : {}),
        },
        ...(cue.style63?.anim && cue.style63.anim !== 'none'
          && cue.style63.anim !== 'fade' && cue.style63.anim !== 'rise'
          && cue.style63.anim !== 'pop'
          ? { restore63: { textAnim63: cue.style63.anim as never } } : {}),
      });
    }
  }
  return {
    sequenceId: seq.id, frame: at, width: seq.width, height: seq.height,
    fps: { ...seq.fps }, backgroundColor: seq.backgroundColor ?? '#000000',
    ...(seq.colorSpace ? { colorSpace: seq.colorSpace } : {}),
    layers, audioLayers, warnings,
    masterAudio: seq.masterAudio, ducking: seq.ducking,
  };
}

// ------------------------------------------------------- range collection

interface RangeHit {
  clip: Clip;
  track: Track;
  seq: Sequence;
  asset?: MediaAsset;
  sfxId?: string;
  /** Overlap with the requested range, in `seq` frame coordinates. */
  overlapStart: number;
  overlapEnd: number;
  map: FrameMap;
  /** Effective speed including the leaf clip. */
  speed: number;
  gainDb: number;
  pan: number;
  visual: boolean;
  audio: boolean;
}

/**
 * Split [from, to) at fade-step boundaries of `clip` (at most ~16 steps per
 * fade) so per-segment gain can follow the fade curve. Ranges outside the
 * fade regions stay whole.
 */
function fadeSubranges(
  clip: Clip, from: number, to: number,
): [number, number][] {
  const points = new Set<number>([from, to]);
  const duration = clipDurationFrames(clip);
  const addRegion = (regionStart: number, regionEnd: number): void => {
    const lo = Math.max(from, regionStart);
    const hi = Math.min(to, regionEnd);
    if (!(hi > lo)) return;
    const steps = Math.max(1, Math.min(16, Math.ceil(hi - lo)));
    for (let i = 0; i <= steps; i++) points.add(lo + ((hi - lo) * i) / steps);
  };
  if ((clip.fadeInFrames ?? 0) > 0) {
    addRegion(clip.startFrame, clip.startFrame + clip.fadeInFrames!);
  }
  if ((clip.fadeOutFrames ?? 0) > 0) {
    addRegion(clip.startFrame + duration - clip.fadeOutFrames!,
      clip.startFrame + duration);
  }
  const sorted = [...points].sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < sorted.length; i++) out.push([sorted[i]!, sorted[i + 1]!]);
  return out;
}

/**
 * Walk every media clip overlapping [rangeStart, rangeEnd) of the top
 * sequence, flattening nested sequences. Timing is computed in frame
 * coordinates of each containing sequence and mapped back to top-sequence
 * frames through the affine nesting map; callers convert to seconds with
 * the top sequence's fps. Nested intervals are converted by the fps ratio
 * and the sequence clip's speed/source offset, so a nested segment's
 * position/duration in top time is exact up to the frame rounding already
 * present in clip durations (clipEndFrame). Cycle/depth overflow branches
 * are skipped silently here (evaluateScene reports them as warnings).
 */
function collectRangeHits(
  project: Project, sequenceId: string, rangeStart: number, rangeEnd: number,
): { top: Sequence; hits: RangeHit[] } {
  const top = requireSequence(project, sequenceId);
  const hits: RangeHit[] = [];
  if (!(rangeEnd > rangeStart)) return { top, hits };
  const assets = new Map(project.mediaPool.map((a) => [a.id, a]));
  const sequences = new Map(project.sequences.map((s) => [s.id, s]));

  const visit = (current: Sequence, from: number, to: number, ctx: NestContext): void => {
    const anySolo = current.tracks.some((t) => t.audioMix.solo);
    for (let ti = current.tracks.length - 1; ti >= 0; ti--) {
      const track = current.tracks[ti]!;
      for (const clip of track.clips) {
        if (clip.enabled === false) continue; // phase 6
        const end = clipEndFrame(clip);
        const overlapStart = Math.max(clip.startFrame, from);
        const overlapEnd = Math.min(end, to);
        if (!(overlapEnd > overlapStart)) continue;
      if (clip.kind === 'sequence') {
          const inner = clip.sequenceId ? sequences.get(clip.sequenceId) : undefined;
          if (!inner) continue;
          // Subdivide at container fade steps so the exported gain follows
          // the fade (midpoint value per subrange, as with keyframes).
          for (const [subStart, subEnd] of fadeSubranges(clip, overlapStart, overlapEnd)) {
            const child = enterNested(clip, track, current, inner, ctx, null,
              evaluateClipAnimated(clip, (subStart + subEnd) / 2 - clip.startFrame));
            if (!child || (!child.visualEnabled && !child.audioEnabled)) continue;
            if (clip.frozen) {
              // Frozen container: inner content sits on one frame; give the
              // walk an epsilon window so active leaves are still found
              // (audio is already disabled by enterNested).
              const at = innerFrameAt(clip, current, inner, subStart);
              visit(inner, at, at + 0.001, child);
            } else {
              visit(
                inner,
                innerFrameAt(clip, current, inner, subStart),
                innerFrameAt(clip, current, inner, subEnd),
                child,
              );
            }
          }
          continue;
        }
        if (clip.kind === 'tiles' && clip.tileComposer) {
          const clipDuration = clipDurationFrames(clip);
          for (const tile of clip.tileComposer.tiles) {
            if (tile.hidden || tile.content.type !== 'media') continue;
            const content = tile.content;
            const asset = assets.get(content.mediaId);
            if (!asset) continue;
            const visual = ctx.visualEnabled && track.kind === 'video' && !track.hidden;
            const audio = ctx.audioEnabled
              && (track.kind === 'video' || track.kind === 'audio')
              && !track.muted && !clip.muted && !clip.frozen && !content.muted
              && assetHasAudio(asset) && (!anySolo || track.audioMix.solo);
            if (!visual && !audio) continue;
            const tileStart = clip.startFrame + tile.startOffsetFrames;
            const tileEnd = Math.min(clipEndFrame(clip),
              tileStart + (tile.durationFrames ?? clipDuration));
            const winStart = Math.max(tileStart, overlapStart);
            const winEnd = Math.min(tileEnd, overlapEnd);
            if (!(winEnd > winStart)) continue;
            const assetDurationFrames = asset.probe.durationSec
              ? asset.probe.durationSec * fpsValue(current.fps) : null;
            const sourceSpanFrames = assetDurationFrames
              ? Math.max(0, assetDurationFrames - content.sourceInFrames)
              : null;
            // Loop: one hit per iteration. No loop: a single hit
            // clipped where the source runs out (last frame holds
            // visually, audio ends), like a plain media clip.
            const iterationFrames = sourceSpanFrames !== null
              && sourceSpanFrames > 0
              ? sourceSpanFrames / content.speed : Infinity;
            // One hit per loop iteration (or a single hit otherwise);
            // each synthetic clip re-bases sourceIn at its iteration.
            let iterStart = tileStart;
            for (let guard = 0; guard < 1000; guard++) {
              const iterEnd = Math.min(tileEnd, iterStart + iterationFrames);
              const hitStart = Math.max(iterStart, winStart);
              const hitEnd = Math.min(iterEnd, winEnd);
              if (hitEnd > hitStart) {
                const intoIteration = hitStart - iterStart;
                const synthetic: Clip = {
                  ...clip, kind: 'media', mediaId: asset.id,
                  id: `${clip.id}:${tile.id}`,
                  startFrame: hitStart,
                  sourceIn: Math.round(content.sourceInFrames
                    + intoIteration * content.speed),
                  sourceOut: Math.round(content.sourceInFrames
                    + (hitEnd - iterStart) * content.speed),
                  speed: content.speed, muted: false,
                  audio: {
                    gainDb: clip.audio.gainDb,
                    pan: clamp(clip.audio.pan + content.pan, -1, 1),
                  },
                  keyframes: undefined, speedCurve: undefined,
                  audioFx: undefined, tileComposer: undefined,
                  fadeInFrames: Math.max(0,
                    (clip.fadeInFrames ?? 0) - (hitStart - clip.startFrame)),
                  fadeOutFrames: Math.max(0,
                    (clip.fadeOutFrames ?? 0) - (clipEndFrame(clip) - hitEnd)),
                };
                if (synthetic.sourceOut > synthetic.sourceIn) {
                  hits.push({
                    clip: synthetic, track, seq: current, asset,
                    overlapStart: hitStart, overlapEnd: hitEnd,
                    map: ctx.map, speed: ctx.speed * content.speed,
                    gainDb: ctx.gainDb + content.gainDb,
                    pan: ctx.pan, visual, audio,
                  });
                }
              }
              if (!content.loop || !Number.isFinite(iterationFrames)
                || iterEnd >= tileEnd) break;
              iterStart = iterEnd;
            }
          }
          continue;
        }
        if (clip.studioPromo) {
          // Studio Promo slide audio for export range collection.
          const promo = normalizeStudioPromo(clip.studioPromo);
          promo.slides.forEach((slide, i) => {
            if (slide.muted || !slide.mediaId) return;
            const asset = assets.get(slide.mediaId);
            if (!asset || !assetHasAudio(asset)) return;
            const audio = ctx.audioEnabled
              && (track.kind === 'video' || track.kind === 'audio')
              && !track.muted && !clip.muted && !clip.frozen
              && (!anySolo || track.audioMix.solo);
            if (!audio) return;
            const slideStart = clip.startFrame + i * promo.slideDurationFrames;
            const slideEnd = Math.min(clipEndFrame(clip),
              slideStart + promo.slideDurationFrames);
            const hitStart = Math.max(slideStart, overlapStart);
            const hitEnd = Math.min(slideEnd, overlapEnd);
            if (!(hitEnd > hitStart)) return;
            const synthetic: Clip = {
              ...clip, kind: 'media', mediaId: asset.id,
              id: `${clip.id}:studio-audio-${i}`,
              startFrame: hitStart,
              sourceIn: Math.round(slide.sourceInFrames
                + (hitStart - slideStart) * slide.speed),
              sourceOut: Math.round(slide.sourceInFrames
                + (hitEnd - slideStart) * slide.speed),
              speed: slide.speed, muted: false,
              keyframes: undefined, speedCurve: undefined,
              audioFx: undefined, tileComposer: undefined,
              studioPromo: undefined,
              fadeInFrames: 0, fadeOutFrames: 0,
            };
            if (synthetic.sourceOut > synthetic.sourceIn) {
              hits.push({
                clip: synthetic, track, seq: current, asset,
                overlapStart: hitStart, overlapEnd: hitEnd,
                map: ctx.map, speed: ctx.speed * slide.speed,
                gainDb: ctx.gainDb, pan: ctx.pan,
                visual: false, audio,
              });
            }
          });
          continue;
        }
        if (clip.kind === 'sfx' && clip.restore63?.sfxId) {
          const audio = ctx.audioEnabled && track.kind === 'audio'
            && !track.muted && !clip.muted && (!anySolo || track.audioMix.solo);
          if (audio) {
            hits.push({
              clip, track, seq: current, sfxId: clip.restore63.sfxId,
              overlapStart, overlapEnd, map: ctx.map,
              speed: ctx.speed * clip.speed, gainDb: ctx.gainDb, pan: ctx.pan,
              visual: false, audio,
            });
          }
          continue;
        }
        if (clip.kind !== 'media') continue;
        const asset = clip.mediaId ? assets.get(clip.mediaId) : undefined;
        if (!asset) continue;
        const visual = ctx.visualEnabled && track.kind === 'video' && !track.hidden;
        const audio = ctx.audioEnabled && (track.kind === 'video' || track.kind === 'audio')
          && !track.muted && !clip.muted && !clip.frozen && assetHasAudio(asset)
          && (!anySolo || track.audioMix.solo);
        if (!visual && !audio) continue;
        hits.push({
          clip, track, seq: current, asset, overlapStart, overlapEnd,
          map: ctx.map,
          speed: ctx.speed * clip.speed,
          gainDb: ctx.gainDb,
          pan: ctx.pan,
          visual, audio,
        });
      }
    }
  };

  visit(top, rangeStart, rangeEnd, rootContext(top.id));
  return { top, hits };
}

/**
 * Audio segments overlapping [rangeStart, rangeEnd) top-sequence frames,
 * clipped to the range. `startSec`/`durationSec` use the top sequence's
 * fps; `sourceInSec` is adjusted for a clipped start (and clip speed):
 * source frame at the clipped start divided by the containing sequence's
 * fps. Offline/unsupported assets are included (see collectRangeWarnings);
 * muted tracks/clips and audio-less assets are excluded.
 */
export function collectAudioSegments(
  project: Project, sequenceId: string, rangeStart: number, rangeEnd: number,
): AudioSegment[] {
  const { top, hits } = collectRangeHits(project, sequenceId, rangeStart, rangeEnd);
  const topFps = fpsValue(top.fps);
  const segments: AudioSegment[] = [];
  for (const hit of hits) {
    if (!hit.audio) continue;
    const topStart = clamp(mapFrame(hit.map, hit.overlapStart), rangeStart, rangeEnd);
    const topEnd = clamp(mapFrame(hit.map, hit.overlapEnd), rangeStart, rangeEnd);
    if (!(topEnd > topStart)) continue;
    // Subdivide at audio gain/pan keyframe boundaries; each subsegment
    // carries the animated value at its midpoint (documented approximation
    // of a continuous ramp in the export mix).
    const boundaries = new Set<number>([hit.overlapStart, hit.overlapEnd]);
    const wholeReverse = Boolean(hit.clip.audioFx?.reverse && !hit.clip.speedCurve?.reverse);
    for (const [subStart, subEnd] of wholeReverse
      ? [] : fadeSubranges(hit.clip, hit.overlapStart, hit.overlapEnd)) {
      boundaries.add(subStart); boundaries.add(subEnd);
    }
    for (const kf of hit.clip.speedCurve?.keyframes ?? []) {
      const at = hit.clip.startFrame + kf.at * clipDurationFrames(hit.clip);
      if (at > hit.overlapStart && at < hit.overlapEnd) boundaries.add(at);
    }
    for (const prop of wholeReverse ? [] : ['audioGainDb', 'audioPan'] as const) {
      for (const kf of hit.clip.keyframes?.[prop] ?? []) {
        const at = hit.clip.startFrame + kf.frame;
        if (at > hit.overlapStart && at < hit.overlapEnd) boundaries.add(at);
      }
    }
    const sorted = [...boundaries].sort((a, b) => a - b);
    for (let i = 0; i + 1 < sorted.length; i++) {
      const subStart = sorted[i]!, subEnd = sorted[i + 1]!;
      const subTopStart = clamp(mapFrame(hit.map, subStart), rangeStart, rangeEnd);
      const subTopEnd = clamp(mapFrame(hit.map, subEnd), rangeStart, rangeEnd);
      if (!(subTopEnd > subTopStart)) continue;
      const midLocal = (subStart + subEnd) / 2 - hit.clip.startFrame;
      const animatedAudio = evaluateClipAnimated(hit.clip, midLocal).audio;
      const reverse51 = Boolean(hit.clip.speedCurve?.reverse || hit.clip.audioFx?.reverse);
      const frameAtSub = (f: number) => hit.clip.speedCurve
        ? sourceFrameAt(hit.clip.speedCurve, f - hit.clip.startFrame,
            clipDurationFrames(hit.clip), hit.clip.sourceIn, hit.clip.sourceOut)
        : hit.clip.sourceIn + (f - hit.clip.startFrame) * hit.clip.speed;
      // areverse flips the trimmed forward interval, so a reversed
      // subsegment must trim [sourceAt(subEnd), sourceAt(subStart)].
      const sourceFrame = reverse51 && hit.clip.speedCurve
        ? frameAtSub(subEnd)
        : frameAtSub(subStart);
      const segSpeed = hit.clip.speedCurve
        ? Math.abs(hit.speed / hit.clip.speed * effectiveSpeedAt(hit.clip.speedCurve,
            midLocal / Math.max(1, clipDurationFrames(hit.clip)), hit.clip.speed, 'fixed'))
        : hit.speed;
      segments.push({
        clipId: hit.clip.id,
        assetId: hit.asset?.id ?? `sfx63:${hit.sfxId}`,
        ...(hit.sfxId ? { sfxId: hit.sfxId } : {}),
        startSec: (subTopStart - rangeStart) / topFps,
        durationSec: (subTopEnd - subTopStart) / topFps,
        sourceInSec: sourceFrame / fpsValue(hit.seq.fps),
        speed: segSpeed,
        gainDb: Math.max(-96, hit.gainDb + animatedAudio.gainDb
          + fadeGainDb(fadeFactorAt(hit.clip, midLocal))),
        pan: clamp(hit.pan + animatedAudio.pan, -1, 1),
        trackId: hit.track.id,
        trackAudio: hit.track.audioMix,
        ...(hit.clip.audioFx ? { audioFx: hit.clip.audioFx } : {}),
        reverse: reverse51,
      });
    }
  }
  segments.sort((a, b) => a.startSec - b.startSec || a.clipId.localeCompare(b.clipId));
  return segments;
}

/**
 * Unique Arabic warnings for offline/unsupported assets that actually
 * contribute (visually or audibly) inside [rangeStart, rangeEnd).
 */
export function collectRangeWarnings(
  project: Project, sequenceId: string, rangeStart: number, rangeEnd: number,
): string[] {
  const { hits } = collectRangeHits(project, sequenceId, rangeStart, rangeEnd);
  const warnings: string[] = [];
  const seenAssets = new Set<string>();
  for (const hit of hits) {
    if (!hit.asset || seenAssets.has(hit.asset.id)) continue;
    const w = hit.asset ? assetWarning(hit.asset) : null;
    if (w) { seenAssets.add(hit.asset.id); warnings.push(w); }
  }
  return warnings;
}

// ------------------------------------------------------------ pixel math

export type RgbPixel = [number, number, number];

/**
 * Apply a color adjustment to one 0..255 RGB pixel: brightness adds
 * `brightness * 255`, contrast scales around 127.5, saturation scales
 * around Rec.709 luma (0.2126, 0.7152, 0.0722), then the result is mixed
 * with the original by `opacity` and clamped to 0..255. Values are not
 * rounded; callers round when writing bytes.
 */
export function applyColorAdjustPixel(pixel: RgbPixel, adjustment: ColorAdjust, opacity: number): RgbPixel {
  const [r, g, b] = pixel;
  const bright = adjustment.brightness * 255;
  const contrasted = [r, g, b].map((c) => (c + bright - 127.5) * adjustment.contrast + 127.5);
  const luma = 0.2126 * contrasted[0]! + 0.7152 * contrasted[1]! + 0.0722 * contrasted[2]!;
  const t = clamp(opacity, 0, 1);
  const out = contrasted.map((c, i) => {
    const saturated = luma + (c - luma) * adjustment.saturation;
    return clamp(pixel[i]! + (saturated - pixel[i]!) * t, 0, 255);
  });
  return [out[0]!, out[1]!, out[2]!];
}

/**
 * Blend `src` over `dst` (0..255 RGB) with the given mode per channel
 * (multiply/screen/overlay on normalized values, overlay keyed on dst),
 * then mix with `dst` by `opacity` and clamp to 0..255. Not rounded.
 */
export function blendPixel(dst: RgbPixel, src: RgbPixel, mode: BlendMode, opacity: number): RgbPixel {
  const out = blendPixel51(
    { r: dst[0], g: dst[1], b: dst[2] }, { r: src[0], g: src[1], b: src[2] }, mode, opacity);
  return [out.r, out.g, out.b];
}
