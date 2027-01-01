import {
  defaultColorGrade, type ColorGrade,
} from './color.js';
import {
  defaultDucking, defaultMasterAudio, defaultTrackAudio,
  type DuckingSettings, type MasterAudio, type TrackAudio,
} from './audio.js';
import type { Keyframe, KeyframeTrack } from './keyframes.js';
import type { CaptionCue } from './captions.js';
import type { MotionStyle, ProceduralBackgroundStyle, VfxStyle } from './content51.js';
import type {
  ClipEffects, LayerStyle59, SkewQuad, TextFilterSettings,
} from './fx51.js';
import type { FreeMask } from './mask.js';
import type { AudioFxSettings, SpeedCurve } from './timeAudio51.js';
import type { UserFontRecord51, UserTemplateRecord51 } from './tools51.js';
import type {
  BackgroundStyle52, CinematicPreset52, ParticleStyle52,
  Transition52Id, TransitionParams52,
} from './content52.js';
import type { BlurBrushMask52, VectorShape52 } from './gaps52.js';
import type { MotionBlurSettings61 } from './motion61.js';
import type { TileComposer } from './tiles.js';
import type { Restore63Clip } from './restore63.js';
import type { StudioPromo } from './studioPromo.js';
export type { StudioPromo, StudioSlide } from './studioPromo.js';
export type { Restore63Clip } from './restore63.js';

export type { MotionBlurSettings61 } from './motion61.js';
export type {
  Tile, TileAnimation, TileAnimPreset, TileAnimProp, TileBorder,
  TileComposer, TileContent, TileContentTransform, TileCrop, TileEasing,
  TileFit, TileKeyframes, TileLayerGeometry, TileRect, TileShadow, TileStyle,
} from './tiles.js';

export type { Keyframe, KeyframeTrack, EasingType, BezierHandles, SpatialHandles } from './keyframes.js';
export type { CaptionCue } from './captions.js';
export type { MotionStyle, ProceduralBackgroundStyle, VfxStyle } from './content51.js';
export type {
  ClipEffects, LayerStyle59, SkewQuad, TextFilterSettings,
} from './fx51.js';
export type { FreeMask } from './mask.js';
export type { AudioFxSettings, SpeedCurve } from './timeAudio51.js';
export type { UserFontRecord51, UserTemplateRecord51 } from './tools51.js';
export type {
  BackgroundStyle52, CinematicPreset52, ParticleStyle52,
  Transition52Id, TransitionParams52,
} from './content52.js';
export type { BlurBrushMask52, VectorShape52 } from './gaps52.js';

export type {
  ColorGrade, ChromaKey, CurvePoint, GradeCurves, HslRangeAdjust, HslRangeId,
  HslSecondary, LutData, RgbTriplet,
} from './color.js';
export type {
  CompressorSettings, DuckingSettings, EqBand, MasterAudio, TrackAudio, TrackRole,
} from './audio.js';
export { defaultColorGrade } from './color.js';
export { defaultDucking, defaultMasterAudio, defaultTrackAudio } from './audio.js';

export const SCHEMA_VERSION = 8;

/** Application release version. package.json and native/CMakeLists.txt mirror this value. */
export const APP_VERSION = '6.2.0';

export interface Rational { num: number; den: number; }
export type TrackKind = 'video' | 'audio' | 'adjustment' | 'caption';
export type ClipKind = 'media' | 'sequence' | 'adjustment' | 'caption' | 'text' | 'shape' | 'background' | 'motion' | 'vfx' | 'vector' | 'particles' | 'tiles' | 'sfx';
export type AssetKind = 'video' | 'audio' | 'image';
export type AssetState = 'online' | 'offline' | 'unsupported';

export interface Transform {
  x: number; y: number; scale: number; rotation: number;
  /** Anchor offset in sequence px from the layer center (phase 5). */
  anchorX?: number; anchorY?: number;
  /** 5.9 preview handles: non-uniform stretch multipliers (edge drag).
   *  Absent = 1. Effective width scale = scale * scaleX (likewise Y). */
  scaleX?: number; scaleY?: number;
}

/** Properties that carry keyframe tracks on a clip (phase 5). Frames in a
 *  track are clip-local timeline frames (0 = clip start on the timeline). */
export type AnimatableProp =
  | 'position' | 'scale' | 'scaleX' | 'scaleY' | 'rotation' | 'opacity' | 'anchorX' | 'anchorY'
  | 'fontSize' | 'shapeWidth' | 'shapeHeight' | 'fillColor'
  | 'exposure' | 'brightness' | 'contrast' | 'saturation'
  | 'audioGainDb' | 'audioPan'
  | 'maskX' | 'maskY' | 'maskW' | 'maskH' | 'maskFeather'
  | 'fxBlur' | 'fxSharpen' | 'fxGlow' | 'fxGrain' | 'fxChromatic' | 'fxPixelate' | 'depth'
  | 'fxDirectionalBlur' | 'fxDirectionalAngle' | 'fxLens' | 'fxNoise'
  | 'fxDistortion' | 'fxGlowRadius';
export const ANIMATABLE_PROPS: readonly AnimatableProp[] = [
  'position', 'scale', 'scaleX', 'scaleY', 'rotation', 'opacity', 'anchorX', 'anchorY',
  'fontSize', 'shapeWidth', 'shapeHeight', 'fillColor',
  'exposure', 'brightness', 'contrast', 'saturation', 'audioGainDb', 'audioPan',
  'maskX', 'maskY', 'maskW', 'maskH', 'maskFeather',
  'fxBlur', 'fxSharpen', 'fxGlow', 'fxGrain', 'fxChromatic', 'fxPixelate', 'depth',
  'fxDirectionalBlur', 'fxDirectionalAngle', 'fxLens', 'fxNoise',
  'fxDistortion', 'fxGlowRadius',
];
export type ClipKeyframes = Partial<Record<AnimatableProp, KeyframeTrack>>;

/** Link from a clip to a stored tracking analysis (phase 5). */
export interface TrackingLink {
  trackId: string;
  offsetX: number; offsetY: number;
  useScale: boolean; useRotation: boolean;
  /** Element scale when the link was made; track scale multiplies it. */
  baseScale: number;
  baseRotation: number;
}
/** Stabilization settings + reference to stored analysis (phase 5). */
export interface StabilizationSettings {
  analysisId: string;
  enabled: boolean;
  strength: number;   // 0..1
  smoothing: number;  // window frames (odd)
  cropZoom: number;   // >=1 compensating zoom
  /** Restore-63: also correct camera rotation when analysis has it. */
  correctRotation?: boolean;
}
export interface TrackingPointData {
  frame: number; x: number; y: number; scale: number; rotation: number;
  confidence: number; lost: boolean;
}
export interface TrackingAnalysis {
  id: string; name: string;
  sourceClipId: string;
  /** Box in sequence px at analysis time; points are centers in sequence px,
   *  frames are sequence frames. */
  box: { x: number; y: number; w: number; h: number };
  points: TrackingPointData[];
  createdAt: string;
}
export interface StabilizationPointData {
  frame: number; dx: number; dy: number; confidence: number; sceneCut: boolean;
  /** Restore-63 rotation correction in degrees (absent in old analyses). */
  rotationDeg?: number;
}
export interface StabilizationAnalysis {
  id: string; sourceClipId: string;
  /** Per-frame corrections in sequence px (full strength), sequence frames. */
  points: StabilizationPointData[];
  jitterBefore: number; jitterAfter: number;
  createdAt: string;
}
export interface CameraSettings {
  x: number; y: number; scale: number; rotation: number;
  keyframes: Partial<Record<'position' | 'scale' | 'rotation', KeyframeTrack>>;
}
export function defaultCamera(): CameraSettings {
  return { x: 0, y: 0, scale: 1, rotation: 0, keyframes: {} };
}
export interface CaptionStyle {
  fontFamily: FontFamily; fontSize: number; color: string;
  backgroundColor: string; backgroundOpacity: number;
  position: 'bottom' | 'center' | 'top';
  burnIn: boolean;
}
export function defaultCaptionStyle(): CaptionStyle {
  return {
    fontFamily: 'Cairo', fontSize: 44, color: '#ffffff',
    backgroundColor: '#000000', backgroundOpacity: 0.72,
    position: 'bottom', burnIn: true,
  };
}
export interface SequenceCaptions { cues: CaptionCue[]; style: CaptionStyle; }
export function defaultSequenceCaptions(): SequenceCaptions {
  return { cues: [], style: defaultCaptionStyle() };
}
export interface AudioProps { gainDb: number; pan: number; }
/** 5.1: widened from the original 4 modes. NOTE for integration:
 *  validate.ts / scene.blendPixel / compositor still know only the first
 *  four; the blend math for every mode lives in content51.blendPixel51. */
export type BlendMode =
  | 'normal' | 'multiply' | 'screen' | 'overlay'
  | 'darken' | 'lighten' | 'soft-light' | 'hard-light'
  | 'difference' | 'exclusion' | 'color-dodge' | 'color-burn';
export interface ColorAdjust { brightness: number; contrast: number; saturation: number; }

/** Built-in OFL families or a user-imported family name (5.1). */
export type FontFamily = string;
export type TextDirection = 'rtl' | 'ltr';
export type TextAlign = 'start' | 'center' | 'end';
export interface TextStyle {
  fontFamily: FontFamily;
  fontSize: number;
  fontWeight: 400 | 500 | 700 | 800 | 900;
  color: string;
  direction: TextDirection;
  align: TextAlign;
  lineHeight: number;
  boxWidth: number;
  boxHeight: number;
  strokeColor: string;
  strokeWidth: number;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  backgroundColor: string;
  backgroundOpacity: number;
  padding: number;
  cornerRadius: number;
  /** 5.1 text filters (shadow/glow/outline/gradient). */
  filters?: TextFilterSettings;
  /** Extra letter spacing in em (absent = 0; older projects unchanged). */
  letterSpacingEm?: number;
}
export interface ShapeStyle {
  /** Stable catalog id from the user-supplied Word_Shapes_2 stickers. */
  catalogId: string;
  width: number;
  height: number;
  flipX: boolean;
  flipY: boolean;
}
export interface BackgroundStyle {
  type: 'solid' | 'gradient';
  color1: string;
  color2: string;
  angle: number;
  /** 5.1 procedural background; when present it supersedes type/colors. */
  procedural?: ProceduralBackgroundStyle;
  /** 5.2 procedural background; supersedes procedural/type/colors. */
  background52?: BackgroundStyle52;
}
/** 5.1: widened from the original 6 presets (+ 'none'). NOTE for
 *  integration: validate.ts still accepts only the original 6; widen its
 *  allow-list together with the schema bump. */
export type AnimationPreset =
  | 'none' | 'fade' | 'slide' | 'rise' | 'scale' | 'words' | 'lines'
  | 'drop' | 'bounce' | 'pop' | 'spin' | 'blur-in' | 'typewriter'
  | 'wave' | 'swing' | 'zoom-out' | 'slide-left' | 'slide-right'
  | 'flip' | 'elastic' | 'shake' | 'glow' | 'tracking';
export type Easing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';
export interface AnimationSide { preset: AnimationPreset; durationFrames: number; easing: Easing; }
export interface ClipAnimation { in: AnimationSide; out: AnimationSide; }
/** 5.1: widened from the original 6 types. NOTE for integration:
 *  validate.ts still accepts only the original 6; widen its allow-list
 *  together with the schema bump. */
export type TransitionType =
  | 'cross-dissolve' | 'fade-black' | 'fade-white' | 'wipe' | 'slide' | 'zoom'
  | 'iris-circle' | 'iris-diamond' | 'barn-door' | 'cover' | 'uncover'
  | 'whip-pan' | 'spin-zoom' | 'blur-dissolve' | 'glitch-cut' | 'flash'
  | 'page-turn' | 'cube-rotate' | 'diagonal-wipe' | 'blinds'
  | 'mosaic-dissolve' | 'zoom-blur' | 'dip-color' | 'split-reveal';
export type TransitionDirection = 'left' | 'right' | 'up' | 'down';
export interface TransitionIn {
  type: TransitionType;
  durationFrames: number;
  direction: TransitionDirection;
}
/** 5.2 transition (content52): evaluated by evaluateTransition52 in scene. */
export interface Transition52In {
  id: Transition52Id;
  durationFrames: number;
  params: TransitionParams52;
}

/** Phase-6 clip mask: rect/ellipse in fractions of the layer rect.
 *  x/y are the top-left corner (-1..2), w/h sizes (0.01..2), feather is a
 *  fraction (0..0.5) of the layer's smaller dimension; invert flips alpha
 *  inside the layer rect. Keyframable via maskX/maskY/maskW/maskH/maskFeather. */
export interface ClipMask {
  type: 'rect' | 'ellipse';
  x: number; y: number; w: number; h: number;
  feather: number;
  invert: boolean;
  /** 6.0.1 rounded corners for rect masks: radius as a fraction
   *  (0..0.5) of the layer's smaller dimension. Absent = 0, so masks
   *  saved before it load and render unchanged. */
  cornerRadius?: number;
}
export function defaultClipMask(): ClipMask {
  return { type: 'rect', x: 0.1, y: 0.1, w: 0.8, h: 0.8, feather: 0, invert: false };
}

export interface MediaProbe {
  container?: string;
  videoCodec?: string;
  audioCodec?: string;
  width?: number;
  height?: number;
  fps?: Rational;
  durationSec?: number;
  channels?: number;
  sampleRate?: number;
  rotation?: number;
}

export interface MediaAsset {
  id: string;
  name: string;
  kind: AssetKind;
  state: AssetState;
  size: number;
  mtimeMs: number;
  contentHash: string;
  probe: MediaProbe;
  /** Present only inside a saved .youspro file / main-process registry.
   *  The renderer receives sanitized assets without this field. */
  absPath?: string;
  relPath?: string;
}

export interface Clip {
  id: string;
  kind: ClipKind;
  name: string;
  trackId: string;
  mediaId?: string;
  sequenceId?: string;
  startFrame: number;
  sourceIn: number;
  sourceOut: number;
  speed: number;
  transform: Transform;
  opacity: number;
  blendMode: BlendMode;
  muted: boolean;
  adjustment: ColorAdjust;
  /** Phase-4 professional grade (supersedes `adjustment`, kept in sync). */
  grade: ColorGrade;
  audio: AudioProps;
  text?: string;
  textStyle?: TextStyle;
  shape?: ShapeStyle;
  background?: BackgroundStyle;
  animation?: ClipAnimation;
  transitionIn?: TransitionIn;
  /** Phase-5 keyframe tracks (clip-local frames). */
  keyframes?: ClipKeyframes;
  trackingLink?: TrackingLink;
  stabilization?: StabilizationSettings;
  /** Phase 6: absent = enabled. Disabled clips contribute neither picture
   *  nor sound (preview and export share the scene evaluation). */
  enabled?: boolean;
  /** Phase 6: layer mask (see ClipMask). */
  mask?: ClipMask;
  /** Phase 6: visual + audio fade lengths in timeline frames (>= 0). */
  fadeInFrames?: number;
  fadeOutFrames?: number;
  /** Phase 6: freeze frame — sourceFrame stays at sourceIn, audio is
   *  silent, and duration is sourceOut-sourceIn frames regardless of speed. */
  frozen?: boolean;
  /** 5.1 motion-graphics element (kind 'motion'). */
  motion?: MotionStyle;
  /** 5.1 procedural VFX overlay (kind 'vfx'). */
  vfx?: VfxStyle;
  /** 5.1 clip effects (blur/sharpen/glow/grain/chromatic/pixelate). */
  effects?: ClipEffects;
  /** 5.1 free-path mask; supersedes rect/ellipse mask when present. */
  freeMask?: FreeMask;
  /** 5.1 skew/perspective quad. */
  skewQuad?: SkewQuad;
  /** 5.1 parent clip id (same sequence) and camera-parallax depth 0..1. */
  parentClipId?: string;
  depth?: number;
  /** 5.1 speed curve / reverse (fixed-duration remap) and audio FX. */
  speedCurve?: SpeedCurve;
  audioFx?: AudioFxSettings;
  /** 5.2 painted blur-brush mask (layer-rect fractions). */
  blurBrush?: BlurBrushMask52;
  /** 5.2 editable Bézier vector shape (kind 'vector'). */
  vectorShape?: VectorShape52;
  /** 5.2 particle/light overlay style (kind 'particles'). */
  particles52?: ParticleStyle52;
  /** 5.2 transition at clip head; supersedes transitionIn when present. */
  transition52?: Transition52In;
  /** 5.2 cinematic preset stored on an adjustment clip; its grade/effects
   *  are mirrored onto grade/effects and letterbox/fades render in scene. */
  cinematic52?: CinematicPreset52;
  /** 5.9 blending options (stroke/color+gradient overlay/outer glow).
   *  Optional: absent = no layer style, so schema-8 projects from
   *  before 5.9 load unchanged (no schema bump needed). */
  layerStyle?: LayerStyle59;
  /** 6.1 temporal motion blur (shutter angle + sub-frame samples).
   *  Optional: absent = off, so older projects load and render
   *  unchanged with zero extra cost. */
  motionBlur?: MotionBlurSettings61;
  /** Advanced Tile Composer (kind 'tiles'): independent tile objects
   *  expanded by scene evaluation into per-tile layers. Optional field;
   *  schema stays v8 and older projects load unchanged. */
  tileComposer?: TileComposer;
  /** Restore-63 restored 4.4.5 features (optional; old projects unchanged). */
  restore63?: Restore63Clip;
  /** Studio Promo template (kind 'motion'): blueprint slides expanded
   *  by scene evaluation. Optional; schema stays v8. */
  studioPromo?: StudioPromo;
}

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  locked: boolean;
  muted: boolean;
  hidden: boolean;
  height: number;
  /** 5.1 track color label (#rrggbb). */
  color?: string;
  /** Phase-4 mixer channel (gain/pan/solo/role/EQ/compressor). */
  audioMix: TrackAudio;
  clips: Clip[];
}

export interface Marker { id: string; frame: number; label: string; /** Phase 6: chapter marker for chapter export. */ chapter?: boolean; }

export interface Sequence {
  id: string;
  name: string;
  width: number;
  height: number;
  fps: Rational;
  sampleRate: number;
  /** 5.9 project settings: frame background colour (#rrggbb) painted
   *  behind every layer in preview and export. Absent = black (the
   *  pre-5.9 behaviour), so old projects need no migration. */
  backgroundColor?: string;
  /** 6.1 declared colour space; 6.2 makes it real: the working space is
   *  BT.709 and the finished frame is converted to this space in preview,
   *  snapshot and export before the export tags are stamped (see
   *  core/color.ts ColorSpace62). Absent = 'rec709' = historical output,
   *  byte-identical. Schema stays v8 (optional field, new enum value). */
  colorSpace?: 'rec709' | 'srgb' | 'gamma22';
  tracks: Track[];
  markers: Marker[];
  /** Phase-4 master bus + music ducking. */
  masterAudio: MasterAudio;
  ducking: DuckingSettings;
  /** Phase-5 camera, motion analyses and caption cues. */
  camera: CameraSettings;
  trackingAnalyses: TrackingAnalysis[];
  stabilizationAnalyses: StabilizationAnalysis[];
  captions: SequenceCaptions;
}

export interface Project {
  schemaVersion: number;
  id: string;
  name: string;
  createdAt: string;
  modifiedAt: string;
  activeSequenceId: string;
  sequences: Sequence[];
  mediaPool: MediaAsset[];
  /** 5.1 user templates stored inside the project file. */
  userTemplates?: UserTemplateRecord51[];
  /** 5.1 user font metadata; font bytes live in main/trial storage. */
  userFonts?: UserFontRecord51[];
}

export interface SessionState {
  activeSequenceId: string;
  selection: string[];
  playheadFrame: number;
  inFrame: number | null;
  outFrame: number | null;
}

export interface EditorState { project: Project; session: SessionState; }

export function newId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  // Fallback only for exotic runtimes; still UUID-shaped.
  const b = new Uint8Array(16);
  for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6]! & 0x0f) | 0x40; b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function fpsValue(fps: Rational): number { return fps.num / fps.den; }

export function clipDurationFrames(
  clip: Pick<Clip, 'sourceIn' | 'sourceOut' | 'speed' | 'frozen'>,
): number {
  // Frozen clips encode their timeline duration directly in the source
  // range; speed does not stretch a still frame.
  if (clip.frozen) return Math.max(1, Math.round(clip.sourceOut - clip.sourceIn));
  return Math.max(1, Math.round((clip.sourceOut - clip.sourceIn) / clip.speed));
}
export function clipEndFrame(clip: Clip): number { return clip.startFrame + clipDurationFrames(clip); }

export function sequenceDurationFrames(seq: Sequence): number {
  let end = 0;
  for (const t of seq.tracks) for (const c of t.clips) end = Math.max(end, clipEndFrame(c));
  return end;
}

export function findSequence(project: Project, sequenceId: string): Sequence | undefined {
  return project.sequences.find((s) => s.id === sequenceId);
}
export function activeSequence(state: EditorState): Sequence {
  const seq = findSequence(state.project, state.session.activeSequenceId)
    ?? findSequence(state.project, state.project.activeSequenceId)
    ?? state.project.sequences[0];
  if (!seq) throw new Error('project has no sequences');
  return seq;
}
export function findTrack(seq: Sequence, trackId: string): Track | undefined {
  return seq.tracks.find((t) => t.id === trackId);
}
export function findClip(seq: Sequence, clipId: string): { track: Track; clip: Clip } | undefined {
  for (const track of seq.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  return undefined;
}

export function defaultTransform(): Transform { return { x: 0, y: 0, scale: 1, rotation: 0 }; }
export function defaultAudio(): AudioProps { return { gainDb: 0, pan: 0 }; }
export function defaultColorAdjust(): ColorAdjust { return { brightness: 0, contrast: 1, saturation: 1 }; }
/** Build a phase-4 grade carrying a legacy brightness/contrast/saturation. */
export function gradeFromAdjustment(adj: ColorAdjust): ColorGrade {
  const g = defaultColorGrade();
  g.brightness = adj.brightness; g.contrast = adj.contrast; g.saturation = adj.saturation;
  return g;
}
export function defaultTextStyle(): TextStyle {
  return {
    fontFamily: 'Cairo', fontSize: 72, fontWeight: 700, color: '#ffffff',
    direction: 'rtl', align: 'center', lineHeight: 1.25,
    boxWidth: 1200, boxHeight: 260,
    strokeColor: '#000000', strokeWidth: 0,
    shadowColor: '#000000', shadowBlur: 12, shadowOffsetX: 0, shadowOffsetY: 4,
    backgroundColor: '#000000', backgroundOpacity: 0, padding: 28, cornerRadius: 18,
  };
}
export function defaultAnimation(): ClipAnimation {
  return {
    in: { preset: 'none', durationFrames: 15, easing: 'ease-out' },
    out: { preset: 'none', durationFrames: 15, easing: 'ease-in' },
  };
}

export function makeTrack(kind: TrackKind, name: string, id: string = newId()): Track {
  return { id, kind, name, locked: false, muted: false, hidden: false, height: kind === 'audio' ? 42 : 48, audioMix: defaultTrackAudio(), clips: [] }; // 5.9: slimmer defaults (was 56/64); existing projects keep stored heights
}

export function makeSequence(name = 'التسلسل الرئيسي', id: string = newId()): Sequence {
  return {
    id, name, width: 1920, height: 1080, fps: { num: 30, den: 1 }, sampleRate: 48000,
    backgroundColor: '#000000',
    // Track array order is top-to-bottom in the timeline / compositing stack:
    // captions above adjustment layers above video, audio below video.
    tracks: [
      makeTrack('caption', 'ترجمة'), makeTrack('adjustment', 'تعديل'),
      makeTrack('video', 'V2'), makeTrack('video', 'V1'),
      makeTrack('audio', 'A1'), makeTrack('audio', 'A2'),
    ],
    markers: [], masterAudio: defaultMasterAudio(), ducking: defaultDucking(),
    camera: defaultCamera(), trackingAnalyses: [], stabilizationAnalyses: [],
    captions: defaultSequenceCaptions(),
  };
}

export function makeProject(name = 'مشروع بلا عنوان'): Project {
  const seq = makeSequence();
  const now = new Date().toISOString();
  return {
    schemaVersion: SCHEMA_VERSION, id: newId(), name,
    createdAt: now, modifiedAt: now, activeSequenceId: seq.id,
    sequences: [seq], mediaPool: [],
  };
}

export function makeSession(project: Project): SessionState {
  return { activeSequenceId: project.activeSequenceId, selection: [], playheadFrame: 0, inFrame: null, outFrame: null };
}
export function makeEditorState(project: Project = makeProject()): EditorState {
  return { project, session: makeSession(project) };
}

/**
 * Deep clone for plain JSON-shaped data (the whole document model).
 * Smoothness release: a tight recursive clone measured ~3.5x faster
 * than JSON.parse(JSON.stringify(...)) on a 5000-clip project, and
 * every edit/drag-move clones the document, so this is the single
 * hottest path in daily use. JSON semantics are preserved exactly:
 * undefined object properties are dropped, undefined/non-finite
 * array items and non-finite numbers become null, and anything that
 * is not a plain object/array (Date, Map, class instance, function)
 * falls back to the JSON round-trip for that subtree.
 */
export function clone<T>(value: T): T {
  return clonePlain(value) as T;
}

function clonePlain(value: unknown): unknown {
  if (value === null) return null;
  const kind = typeof value;
  if (kind === 'number') return Number.isFinite(value as number) ? value : null;
  if (kind !== 'object') {
    // string/boolean pass through; undefined/function/symbol/bigint
    // follow JSON: dropped in objects, null in arrays (handled by
    // the callers below), undefined at the top level.
    return kind === 'string' || kind === 'boolean' ? value : undefined;
  }
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    for (let i = 0; i < value.length; i++) {
      const item = clonePlain(value[i]);
      out[i] = item === undefined ? null : item;
    }
    return out;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) {
    return JSON.parse(JSON.stringify(value)) as unknown;
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>)) {
    const item = clonePlain((value as Record<string, unknown>)[key]);
    if (item !== undefined) out[key] = item;
  }
  return out;
}

/**
 * Sequence-duration cache for playback/scrub/render: duration is a
 * full clip scan, and the playback tick asked for it several times
 * per frame. Keyed by project object identity — every edit produces
 * a new project object (commands clone), so a cached value can never
 * outlive the document it was measured from; during playback the
 * project is unchanged and every lookup hits.
 */
const durationCache = new WeakMap<Project, Map<string, number>>();
export function cachedSequenceDurationFrames(project: Project, seq: Sequence): number {
  let bySeq = durationCache.get(project);
  if (!bySeq) {
    bySeq = new Map();
    durationCache.set(project, bySeq);
  }
  let end = bySeq.get(seq.id);
  if (end === undefined) {
    end = sequenceDurationFrames(seq);
    bySeq.set(seq.id, end);
  }
  return end;
}

export function formatTimecode(frame: number, fps: Rational): string {
  const f = Math.max(0, Math.floor(frame));
  const nominal = Math.max(1, Math.round(fpsValue(fps)));
  const ff = f % nominal;
  const totalSec = Math.floor(f / nominal);
  const s = totalSec % 60, m = Math.floor(totalSec / 60) % 60, h = Math.floor(totalSec / 3600);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(h)}:${p(m)}:${p(s)}:${p(ff)}`;
}
