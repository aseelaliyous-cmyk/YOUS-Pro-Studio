/**
 * Studio Promo template (قالب استديو الشرائح): an elegant technical
 * blueprint promo in the spirit of the reference اصيل supplied — a light
 * schematic background (lines, circles, numbers, bar charts), one main
 * media plane tilted in 3D perspective split by a white tile grid, a
 * smooth camera that sweeps around each slide, a big title beside the
 * plane, fade/wipe transitions between slides, and a logo outro inside
 * a circle. Original implementation and content: no reference footage,
 * logos or protected text are copied; every slide's media, title and
 * subtitle are replaceable, and all look/motion values are editable.
 *
 * The clip carries this document in `clip.studioPromo` (optional field,
 * schema stays v8). Scene evaluation expands it into ordinary layers
 * (blueprint raster, shadow, warped media/placeholder plane, grid
 * overlay, title/subtitle text, outro raster) so preview, snapshot and
 * export share one path, exactly like the Tile Composer.
 */
import type { SkewQuad } from './fx51.js';

export interface StudioSlide {
  id: string;
  title: string;
  subtitle: string;
  /** Media-pool asset id; absent = generated placeholder plane. */
  mediaId?: string;
  /** Source start inside the asset, in sequence frames. */
  sourceInFrames: number;
  speed: number;
  muted: boolean;
}

export type StudioMode = 'promo' | 'gallery';
export type StudioPathStyle = 'free' | 'orbit' | 'wave';

export interface StudioPromo {
  /** promo: one tilted plane per slide; gallery: many 3D planes laid
   *  out in open space with a free camera flying between them. */
  mode: StudioMode;
  /** Gallery camera path character. */
  pathStyle: StudioPathStyle;
  /** Gallery spacing between laid-out planes (0.6..2). */
  spacing: number;
  slides: StudioSlide[];
  /** Frames per slide (transition overlaps the tail of each slide). */
  slideDurationFrames: number;
  transitionFrames: number;
  outroDurationFrames: number;
  showOutro: boolean;
  outroTitle: string;
  outroSubtitle: string;
  bgColor: string;
  bgColor2: string;
  inkColor: string;
  accentColor: string;
  /** 0 = flat plane, 1 = reference-like tilt, up to 1.6. */
  tilt: number;
  /** Camera sweep amount/speed multiplier 0..2. */
  cameraSpeed: number;
  gridCols: number;
  gridRows: number;
}

export const STUDIO_LIMITS = {
  slides: { min: 1, max: 12 },
  slideDurationFrames: { min: 30, max: 1800 },
  transitionFrames: { min: 0, max: 240 },
  outroDurationFrames: { min: 0, max: 900 },
  tilt: { min: 0, max: 1.6 },
  cameraSpeed: { min: 0, max: 2 },
  gridCols: { min: 1, max: 8 },
  gridRows: { min: 1, max: 6 },
} as const;

const DEFAULT_SLIDES: [string, string][] = [
  ['VIDEO PROMO', 'ELEGANT TECH STYLE'],
  ['TRENDING', 'MODERN DESIGN'],
  ['MEDIA', 'PLACEHOLDERS'],
  ['TEXT', 'TITLES & SUBTITLES'],
  ['COLOR', 'CONTROL LAYER'],
  ['FAST RENDER', 'SAVE YOUR TIME'],
  ['SHOWCASE', 'YOUR STORY HERE'],
];

let slideSeq = 0;
export function newStudioSlide(
  title = 'NEW SLIDE', subtitle = 'SUBTITLE',
): StudioSlide {
  slideSeq += 1;
  return {
    id: `slide-${Date.now().toString(36)}-${slideSeq}`,
    title, subtitle, sourceInFrames: 0, speed: 1, muted: true,
  };
}

export function defaultStudioPromo(fps = 30): StudioPromo {
  return {
    mode: 'promo',
    pathStyle: 'free',
    spacing: 1,
    slides: DEFAULT_SLIDES.map(([t, s]) => newStudioSlide(t, s)),
    slideDurationFrames: Math.round(5 * fps),
    transitionFrames: Math.round(0.6 * fps),
    outroDurationFrames: Math.round(3 * fps),
    showOutro: true,
    outroTitle: 'YOUS-PRO',
    outroSubtitle: 'THX FOR WATCHING',
    bgColor: '#eef1ea',
    bgColor2: '#cfd8d2',
    inkColor: '#1d2a30',
    accentColor: '#2e7f8f',
    tilt: 1,
    cameraSpeed: 1,
    gridCols: 3,
    gridRows: 2,
  };
}

const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));
const finiteOr = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const hexOr = (v: unknown, fallback: string): string =>
  typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : fallback;
const textOr = (v: unknown, fallback: string, max = 120): string =>
  typeof v === 'string' ? v.slice(0, max) : fallback;

export function normalizeStudioPromo(input: unknown): StudioPromo {
  const d = defaultStudioPromo();
  if (!input || typeof input !== 'object') return d;
  const p = input as Partial<StudioPromo>;
  const rawSlides = Array.isArray(p.slides) ? p.slides : d.slides;
  const slides = rawSlides
    .slice(0, STUDIO_LIMITS.slides.max)
    .map((raw, i) => {
      const s = (raw ?? {}) as Partial<StudioSlide>;
      const fallback = d.slides[i % d.slides.length]!;
      return {
        id: textOr(s.id, fallback.id, 80) || fallback.id,
        title: textOr(s.title, fallback.title),
        subtitle: textOr(s.subtitle, fallback.subtitle),
        ...(typeof s.mediaId === 'string' && s.mediaId
          ? { mediaId: s.mediaId.slice(0, 200) } : {}),
        sourceInFrames: Math.max(0, Math.round(finiteOr(s.sourceInFrames, 0))),
        speed: clamp(finiteOr(s.speed, 1), 0.1, 4),
        muted: s.muted !== false,
      } satisfies StudioSlide;
    });
  while (slides.length < STUDIO_LIMITS.slides.min) {
    slides.push(newStudioSlide());
  }
  const slideDurationFrames = Math.round(clamp(
    finiteOr(p.slideDurationFrames, d.slideDurationFrames),
    STUDIO_LIMITS.slideDurationFrames.min,
    STUDIO_LIMITS.slideDurationFrames.max));
  return {
    mode: p.mode === 'gallery' ? 'gallery' : 'promo',
    pathStyle: p.pathStyle === 'orbit' || p.pathStyle === 'wave'
      ? p.pathStyle : 'free',
    spacing: clamp(finiteOr(p.spacing, d.spacing), 0.6, 2),
    slides,
    slideDurationFrames,
    transitionFrames: Math.round(clamp(
      finiteOr(p.transitionFrames, d.transitionFrames), 0,
      Math.min(STUDIO_LIMITS.transitionFrames.max, slideDurationFrames - 1))),
    outroDurationFrames: Math.round(clamp(
      finiteOr(p.outroDurationFrames, d.outroDurationFrames),
      STUDIO_LIMITS.outroDurationFrames.min,
      STUDIO_LIMITS.outroDurationFrames.max)),
    showOutro: p.showOutro !== false,
    outroTitle: textOr(p.outroTitle, d.outroTitle),
    outroSubtitle: textOr(p.outroSubtitle, d.outroSubtitle),
    bgColor: hexOr(p.bgColor, d.bgColor),
    bgColor2: hexOr(p.bgColor2, d.bgColor2),
    inkColor: hexOr(p.inkColor, d.inkColor),
    accentColor: hexOr(p.accentColor, d.accentColor),
    tilt: clamp(finiteOr(p.tilt, d.tilt),
      STUDIO_LIMITS.tilt.min, STUDIO_LIMITS.tilt.max),
    cameraSpeed: clamp(finiteOr(p.cameraSpeed, d.cameraSpeed),
      STUDIO_LIMITS.cameraSpeed.min, STUDIO_LIMITS.cameraSpeed.max),
    gridCols: Math.round(clamp(finiteOr(p.gridCols, d.gridCols),
      STUDIO_LIMITS.gridCols.min, STUDIO_LIMITS.gridCols.max)),
    gridRows: Math.round(clamp(finiteOr(p.gridRows, d.gridRows),
      STUDIO_LIMITS.gridRows.min, STUDIO_LIMITS.gridRows.max)),
  };
}

export function validateStudioPromo(input: unknown): string[] {
  if (!input || typeof input !== 'object') {
    return ['studio promo: expected an object'];
  }
  const p = input as Partial<StudioPromo>;
  const errors: string[] = [];
  if (!Array.isArray(p.slides) || p.slides.length < 1
    || p.slides.length > STUDIO_LIMITS.slides.max) {
    errors.push('studio promo: slides must be 1..12');
  } else {
    for (const s of p.slides as Partial<StudioSlide>[]) {
      if (!s || typeof s.title !== 'string' || typeof s.subtitle !== 'string') {
        errors.push('studio promo: slide title/subtitle must be strings');
        break;
      }
      if (s.mediaId !== undefined && typeof s.mediaId !== 'string') {
        errors.push('studio promo: slide mediaId must be a string');
        break;
      }
    }
  }
  if (p.mode !== undefined && p.mode !== 'promo' && p.mode !== 'gallery') {
    errors.push('studio promo: mode is invalid');
  }
  if (p.pathStyle !== undefined
    && !['free', 'orbit', 'wave'].includes(p.pathStyle)) {
    errors.push('studio promo: pathStyle is invalid');
  }
  for (const field of [
    'slideDurationFrames', 'transitionFrames', 'outroDurationFrames',
    'tilt', 'cameraSpeed', 'gridCols', 'gridRows', 'spacing',
  ] as const) {
    const v = p[field];
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) {
      errors.push(`studio promo: ${field} must be a finite number`);
    }
  }
  for (const field of ['bgColor', 'bgColor2', 'inkColor', 'accentColor'] as const) {
    const v = p[field];
    if (v !== undefined && (typeof v !== 'string'
      || !/^#[0-9a-fA-F]{6}$/.test(v))) {
      errors.push(`studio promo: ${field} must be #rrggbb`);
    }
  }
  return errors;
}

export function studioPromoDuration(promo: StudioPromo): number {
  const p = normalizeStudioPromo(promo);
  return p.slides.length * p.slideDurationFrames
    + (p.showOutro ? p.outroDurationFrames : 0);
}

const easeInOut = (t: number): number => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};
const easeOut = (t: number): number => 1 - Math.pow(1 - clamp(t, 0, 1), 3);

export interface StudioCamera {
  rotYDeg: number;
  rotXDeg: number;
  zoom: number;
  /** Frame fractions. */
  panX: number;
  panY: number;
  rollDeg: number;
}

export interface StudioState {
  phase: 'slide' | 'outro';
  /** Active slide index (last slide during outro). */
  index: number;
  /** 0..1 inside the active slide. */
  slideProgress: number;
  /** 0..1 crossfade/wipe into the next slide (0 = none). */
  transition: number;
  nextIndex: number | null;
  /** 0..1 inside the outro (0 during slides). */
  outroProgress: number;
  camera: StudioCamera;
  nextCamera: StudioCamera | null;
  /** Title reveal 0..1 (bar + letters sweep in, like the reference). */
  titleReveal: number;
  /** Blueprint background drift seed progress 0..1 over the clip. */
  blueprintProgress: number;
}

function cameraFor(
  promo: StudioPromo, index: number, progress: number,
): StudioCamera {
  const dir = index % 2 === 0 ? 1 : -1;
  const sweep = easeInOut(clamp(
    progress * (0.55 + 0.45 * promo.cameraSpeed), 0, 1));
  const amp = promo.tilt * (0.35 + 0.65 * Math.min(1.4, promo.cameraSpeed));
  return {
    // Sweep from one side to the other around the plane, as the
    // reference camera glides and turns around each slide.
    rotYDeg: dir * amp * (17 - 30 * sweep),
    rotXDeg: amp * (13 - 5 * sweep),
    zoom: 1.09 - 0.13 * sweep * Math.min(1.5, promo.cameraSpeed || 0.001),
    panX: dir * (0.035 - 0.07 * sweep),
    panY: 0.012 - 0.024 * sweep,
    rollDeg: dir * amp * (2.2 - 4.4 * sweep),
  };
}

export function evaluateStudioPromo(
  promoInput: StudioPromo, localFrame: number,
): StudioState {
  const promo = normalizeStudioPromo(promoInput);
  const total = studioPromoDuration(promo);
  const frame = clamp(localFrame, 0, Math.max(0, total - 1));
  const slidesSpan = promo.slides.length * promo.slideDurationFrames;
  const blueprintProgress = total > 1 ? frame / (total - 1) : 0;
  if (promo.showOutro && frame >= slidesSpan) {
    const outroProgress = promo.outroDurationFrames > 0
      ? clamp((frame - slidesSpan) / promo.outroDurationFrames, 0, 1) : 1;
    const index = promo.slides.length - 1;
    return {
      phase: 'outro', index, slideProgress: 1, transition: 0,
      nextIndex: null, outroProgress,
      camera: cameraFor(promo, index, 1), nextCamera: null,
      titleReveal: 1, blueprintProgress,
    };
  }
  const index = Math.min(
    promo.slides.length - 1,
    Math.floor(frame / promo.slideDurationFrames));
  const within = frame - index * promo.slideDurationFrames;
  const slideProgress = clamp(within / promo.slideDurationFrames, 0, 1);
  const transStart = promo.slideDurationFrames - promo.transitionFrames;
  const hasNext = index + 1 < promo.slides.length;
  const transition = hasNext && promo.transitionFrames > 0
    && within >= transStart
    ? easeInOut((within - transStart) / promo.transitionFrames) : 0;
  return {
    phase: 'slide', index, slideProgress, transition,
    nextIndex: transition > 0 ? index + 1 : null,
    outroProgress: 0,
    camera: cameraFor(promo, index, slideProgress),
    nextCamera: transition > 0
      ? cameraFor(promo, index + 1, 0) : null,
    titleReveal: easeOut(clamp(within / (promo.slideDurationFrames * 0.22), 0, 1)),
    blueprintProgress,
  };
}

/**
 * Perspective-projected plane corners as a SkewQuad (offsets in box
 * fractions, [tl, tr, br, bl]). The plane is rotated around Y then X
 * and projected with a simple pinhole camera, giving the reference's
 * tilted floating-slide look. Aspect = planeW/planeH in frame px.
 */
export function studioPlaneQuad(
  camera: StudioCamera, aspect: number,
): SkewQuad {
  const ry = (camera.rotYDeg * Math.PI) / 180;
  const rx = (camera.rotXDeg * Math.PI) / 180;
  const f = 2.4;
  const corners: [number, number][] = [
    [-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5],
  ];
  const projected = corners.map(([x, y]) => {
    // Work in height units so rotation foreshortening is physical.
    const px = x * aspect;
    const py = y;
    const x1 = px * Math.cos(ry);
    const z1 = -px * Math.sin(ry);
    const y2 = py * Math.cos(rx) - z1 * Math.sin(rx);
    const z2 = py * Math.sin(rx) + z1 * Math.cos(rx);
    const s = f / (f + z2);
    return { x: (x1 * s) / aspect, y: y2 * s };
  });
  const base: [number, number][] = [
    [-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5],
  ];
  return {
    skewXDeg: 0, skewYDeg: 0,
    corners: projected.map((p, i) => ({
      x: clamp(p.x - base[i]![0], -1, 1),
      y: clamp(p.y - base[i]![1], -1, 1),
    })) as SkewQuad['corners'],
  };
}

/** Deterministic pseudo-random in [0,1) from an integer seed. */
export function studioRand(seed: number): number {
  let x = (seed * 2654435761) >>> 0;
  x ^= x >> 15;
  x = (x * 2246822519) >>> 0;
  x ^= x >> 13;
  return (x >>> 0) / 4294967296;
}

/** Payload carried on scene layers the template expands into; the
 *  renderer rasterizes blueprint/grid/placeholder/outro from it. */
export interface StudioLayerPayload {
  part: 'blueprint' | 'grid' | 'placeholder' | 'outro';
  promo: StudioPromo;
  index: number;
  slideProgress: number;
  blueprintProgress: number;
  outroProgress: number;
}

/* ---------- Gallery mode: 3D planes in open space, free camera ----- */

export interface GalleryPlane {
  index: number;
  /** Projected corners in frame fractions [tl, tr, br, bl]. */
  corners: { x: number; y: number }[];
  /** Camera-space depth of the plane centre (smaller = nearer). */
  depth: number;
  alpha: number;
  /** 0..1 how centred/focused this plane is right now. */
  focus: number;
}

export interface GalleryState {
  phase: 'slide' | 'outro';
  focusIndex: number;
  outroProgress: number;
  blueprintProgress: number;
  planes: GalleryPlane[];
}

type Vec3 = [number, number, number];
const clamp01 = (v: number): number => clamp(v, 0, 1);
const vsub = (a: Vec3, b: Vec3): Vec3 =>
  [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vadd = (a: Vec3, b: Vec3): Vec3 =>
  [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const vscale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const vdot = (a: Vec3, b: Vec3): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vcross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const vnorm = (a: Vec3): Vec3 => {
  const len = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / len, a[1] / len, a[2] / len];
};
const vlerp = (a: Vec3, b: Vec3, t: number): Vec3 =>
  vadd(a, vscale(vsub(b, a), t));

interface SlidePose { center: Vec3; yaw: number; pitch: number }

/** Where each plane lies in the open space, per path style. */
function galleryPoses(promo: StudioPromo): SlidePose[] {
  const n = promo.slides.length;
  const gap = 3.1 * promo.spacing;
  return promo.slides.map((_, i) => {
    if (promo.pathStyle === 'orbit') {
      const angle = (i / Math.max(1, n)) * Math.PI * 1.5 - Math.PI * 0.75;
      const radius = 3.4 * promo.spacing;
      return {
        center: [Math.sin(angle) * radius, Math.sin(i * 1.9) * 0.3,
          (1 - Math.cos(angle)) * radius * 0.8] as Vec3,
        yaw: -angle * 0.85 * promo.tilt,
        pitch: Math.sin(i * 2.3) * 0.10 * promo.tilt,
      };
    }
    if (promo.pathStyle === 'wave') {
      return {
        center: [i * gap, Math.sin(i * 1.15) * 0.55,
          Math.sin(i * 0.9) * 1.1] as Vec3,
        yaw: Math.cos(i * 1.15) * 0.38 * promo.tilt,
        pitch: Math.sin(i * 1.4) * 0.12 * promo.tilt,
      };
    }
    // free: winding layout, planes turned at varied angles
    return {
      center: [i * gap, Math.sin(i * 1.3) * 0.4,
        Math.cos(i * 0.85) * 1.35] as Vec3,
      yaw: Math.sin(i * 1.7 + 0.6) * 0.42 * promo.tilt,
      pitch: Math.cos(i * 2.1) * 0.10 * promo.tilt,
    };
  });
}

/**
 * Free-camera fly-through: the camera glides on a smooth open path
 * between framing points in front of each plane, with gentle sway,
 * looking at the plane it is passing. Not a single-direction dolly:
 * it weaves in x/y/z and turns as it goes, presenting the laid-out
 * planes one after another.
 */
export function evaluateGallery(
  promo: StudioPromo,
  within: number,
  aspect: number,
): GalleryState {
  const n = promo.slides.length;
  const slideDur = Math.max(1, promo.slideDurationFrames);
  const slidesEnd = n * slideDur;
  const outro = promo.showOutro ? promo.outroDurationFrames : 0;
  const phase: 'slide' | 'outro' = within >= slidesEnd && outro > 0
    ? 'outro' : 'slide';
  const outroProgress = phase === 'outro'
    ? clamp01((within - slidesEnd) / Math.max(1, outro)) : 0;
  const poses = galleryPoses(promo);
  const dist = 2.85;
  const keys = poses.map((pose) => {
    const front: Vec3 = [
      Math.sin(pose.yaw) * dist, 0.12, -Math.cos(pose.yaw) * dist,
    ];
    return { pos: vadd(pose.center, front), look: pose.center };
  });
  const first = keys[0]!;
  const last = keys[keys.length - 1]!;
  const path = [
    { pos: vadd(first.pos, [-2.6, 0.9, -2.2] as Vec3), look: first.look },
    ...keys,
    { pos: vadd(last.pos, [1.8, 1.6, -4.5] as Vec3), look: last.look },
  ];
  // Path units: key i (framing slide i) sits at travel i+1, reached at
  // the midpoint of slide i; approach/pull-back are the half segments.
  const travel = phase === 'outro'
    ? n + 0.5 + 0.5 * easeInOut(outroProgress)
    : 0.5 + clamp(within, 0, slidesEnd) / slideDur;
  const seg = Math.min(path.length - 2, Math.floor(travel));
  const local = easeInOut(clamp01(travel - seg));
  let camPos = vlerp(path[seg]!.pos, path[seg + 1]!.pos, local);
  const look = vlerp(path[seg]!.look, path[seg + 1]!.look, local);
  // Free sway so the move never reads as a straight rail.
  const sway = 0.16 * promo.cameraSpeed;
  const tSec = within / 30;
  camPos = vadd(camPos, [
    Math.sin(tSec * 0.9) * sway,
    Math.sin(tSec * 1.27 + 1.3) * sway * 0.7,
    Math.cos(tSec * 0.7) * sway * 0.6,
  ] as Vec3);
  const forward = vnorm(vsub(look, camPos));
  const right = vnorm(vcross(forward, [0, 1, 0] as Vec3));
  const up = vcross(right, forward);
  const focal = 2.0;
  const halfW = 1.12;
  const halfH = halfW * 9 / 16;
  const planes: GalleryPlane[] = [];
  poses.forEach((pose, index) => {
    const cy = Math.cos(pose.yaw); const sy = Math.sin(pose.yaw);
    const cp = Math.cos(pose.pitch); const sp = Math.sin(pose.pitch);
    const localCorners: Vec3[] = [
      [-halfW, halfH, 0], [halfW, halfH, 0],
      [halfW, -halfH, 0], [-halfW, -halfH, 0],
    ];
    const world = localCorners.map(([x, y, z]) => {
      const y1 = y * cp - z * sp;
      const z1 = y * sp + z * cp;
      return vadd(pose.center,
        [x * cy + z1 * sy, y1, -x * sy + z1 * cy] as Vec3);
    });
    const cam = world.map((w) => {
      const d = vsub(w, camPos);
      return [vdot(d, right), vdot(d, up), vdot(d, forward)] as Vec3;
    });
    if (cam.some((c) => c[2] < 0.35)) return;
    const corners = cam.map(([x, y, z]) => ({
      x: 0.5 + (focal * x / z) / aspect / 2,
      y: 0.5 - (focal * y / z) / 2,
    }));
    if (corners.every((c) => c.x < -0.4 || c.x > 1.4
      || c.y < -0.4 || c.y > 1.4)) return;
    const centreDepth = vdot(vsub(pose.center, camPos), forward);
    const focus = clamp01(1 - Math.abs(travel - (index + 1)) / 1.2);
    const fade = clamp01((9.5 - centreDepth) / 3.5)
      * clamp01((centreDepth - 0.8) / 0.9);
    planes.push({
      index, corners, depth: centreDepth,
      alpha: fade * (1 - outroProgress), focus,
    });
  });
  planes.sort((a, b) => b.depth - a.depth);
  return {
    phase,
    focusIndex: Math.min(n - 1, Math.max(0, Math.round(travel - 1))),
    outroProgress,
    blueprintProgress: clamp01(within / Math.max(1, slidesEnd + outro)),
    planes,
  };
}
