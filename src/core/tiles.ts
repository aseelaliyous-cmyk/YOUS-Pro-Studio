/**
 * Advanced Video Tiling / Advanced Tile Composer (6.2 feature release).
 *
 * A tile composer is ONE timeline clip (kind 'tiles') whose document holds
 * independent tile objects — never a flattened composite image. Scene
 * evaluation expands it into one visual layer per tile (plus one audio
 * layer per unmuted media tile), so preview and export share exactly the
 * same geometry, timing and animation. Tile rects are frame fractions
 * (0..1, shown as % in the UI) and convert to real export pixels through
 * the sequence size, so 1080p/2K/4K exports scale the same layout.
 *
 * This module is pure: geometry, templates, split/merge/edge-drag,
 * alignment, animation evaluation, content fitting and strict validation
 * of untrusted tile data (project files, imported templates, preferences).
 * It performs no I/O and never mutates its inputs.
 *
 * Gap model: tile rects are authored full-bleed; the composer `gap`
 * insets every tile by gap/2 at evaluation time. Changing the gap is
 * therefore non-destructive and gap 0 means tiles touch exactly.
 *
 * Style model: border/radius/shadow/background live on the composer as
 * the global style; a tile may carry its own override object. Absent
 * override = inherit global (clearing the override restores inheritance).
 */
import type {
  BackgroundStyle, MotionStyle, TextStyle,
} from './model.js';
import { validateMotionStyle, validateBackgroundStyle51 } from './content51.js';
import { validateBackground52 } from './content52.js';
import { normalizeTextFilters, validateTextFilters } from './fx51.js';
import {
  evaluateTrack, validateTrack, type KeyframeTrack,
} from './keyframes.js';

export class TileError extends Error {
  readonly code = 'TILES';
  constructor(message: string) { super(message); this.name = 'TileError'; }
}
function fail(msg: string): never { throw new TileError(msg); }

export const TILE_LIMITS = {
  maxTiles: 64,
  /** Custom-count templates are offered for 1..25 (spec); split may go
   *  beyond that up to maxTiles. */
  maxCustomCount: 25,
  minSize: 0.02,
  maxGap: 0.1,
} as const;

export interface TileRect { x: number; y: number; w: number; h: number; }
export interface TileBorder { widthPx: number; color: string; opacity: number; }
export interface TileShadow {
  enabled: boolean; color: string; opacity: number;
  blurPx: number; offsetXPx: number; offsetYPx: number;
}
export interface TileStyle {
  border: TileBorder;
  radiusPx: number;
  shadow: TileShadow;
  backgroundColor: string;
  backgroundOpacity: number;
}
export type TileFit = 'cover' | 'contain' | 'stretch';
export interface TileCrop { x: number; y: number; w: number; h: number; }

/** How media content sits inside its tile (move/scale/rotate/crop). */
export interface TileContentTransform {
  fit: TileFit;
  /** Content scale multiplier on top of the fit (1 = exact fit). */
  scale: number;
  /** Offset as fractions of tile width/height (-1..1). */
  offsetX: number; offsetY: number;
  rotationDeg: number;
  /** Source crop rect in 0..1 media fractions, applied before fit. */
  crop: TileCrop;
}

export type TileContent =
  | { type: 'empty' }
  | {
    type: 'media'; mediaId: string;
    /** Start point inside the source, in sequence-fps frames. */
    sourceInFrames: number;
    speed: number;
    muted: boolean; gainDb: number; pan: number;
    loop: boolean;
    transform: TileContentTransform;
  }
  | { type: 'text'; text: string; textStyle: TextStyle; transform: TileContentTransform }
  | { type: 'color'; color: string; color2?: string; angleDeg?: number }
  | {
    type: 'motion'; motion: MotionStyle; transform: TileContentTransform;
    /** Playback speed multiplier for the motion animation (absent = 1). */
    speed?: number;
    /** Animation direction (absent = 'normal'). */
    direction?: 'normal' | 'reverse';
    /** Extra opacity multiplier for the motion content (absent = 1). */
    opacity?: number;
  }
  | { type: 'background'; background: BackgroundStyle; transform: TileContentTransform };

export type TileAnimPreset =
  | 'none' | 'fade' | 'slide-left' | 'slide-right' | 'slide-up' | 'slide-down'
  | 'zoom-in' | 'zoom-out' | 'spin-in' | 'drop' | 'bounce' | 'shake' | 'pulse';
export type TileEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'back' | 'bounce';

export interface TileAnimationSide {
  preset: TileAnimPreset;
  /** Tile-local frame where the animation starts. */
  startFrame: number;
  durationFrames: number;
  easing: TileEasing;
}
export interface TileAnimation {
  in: TileAnimationSide;
  out?: TileAnimationSide;
}

/** Keyframable tile properties (same KeyframeTrack engine as clips). */
export type TileAnimProp =
  | 'x' | 'y' | 'w' | 'h' | 'opacity' | 'rotation' | 'scale'
  | 'contentScale' | 'contentOffsetX' | 'contentOffsetY';
export const TILE_ANIM_PROPS: readonly TileAnimProp[] = [
  'x', 'y', 'w', 'h', 'opacity', 'rotation', 'scale',
  'contentScale', 'contentOffsetX', 'contentOffsetY',
];
export type TileKeyframes = Partial<Record<TileAnimProp, KeyframeTrack>>;

export interface Tile {
  id: string;
  name: string;
  rect: TileRect;
  /** Paint order inside the composer (higher = on top). */
  z: number;
  locked: boolean;
  hidden: boolean;
  opacity: number;
  /** Whole-tile rotation (frame + content), degrees. */
  rotationDeg: number;
  /** Whole-tile scale around its center. */
  scale: number;
  /** Per-tile style overrides; absent = inherit composer style. */
  border?: TileBorder;
  radiusPx?: number;
  shadow?: TileShadow;
  backgroundColor?: string;
  backgroundOpacity?: number;
  content: TileContent;
  /** Delay after composer start (frames) before this tile appears. */
  startOffsetFrames: number;
  /** Visible length in frames; absent = until composer end. */
  durationFrames?: number;
  animation?: TileAnimation;
  keyframes?: TileKeyframes;
}

export interface TileComposer {
  tiles: Tile[];
  /** Gap between tiles as a frame fraction (0 = touching). */
  gap: number;
  /** Colour painted behind all tiles (visible through gaps/empty). */
  backgroundColor: string;
  backgroundOpacity: number;
  style: TileStyle;
  /** Template the layout came from (informational). */
  templateId?: string;
}

/** Geometry handed from scene evaluation to the compositor per tile layer.
 *  Pixel values are sequence px already multiplied by composer/tile scale. */
export interface TileLayerGeometry {
  composerClipId: string;
  tileId: string;
  contentType: TileContent['type'];
  border: TileBorder;
  radiusPx: number;
  shadow: TileShadow;
  backgroundColor: string;
  backgroundOpacity: number;
  transform: TileContentTransform;
}

export function defaultTileBorder(): TileBorder {
  return { widthPx: 0, color: '#ffffff', opacity: 1 };
}
export function defaultTileShadow(): TileShadow {
  return {
    enabled: false, color: '#000000', opacity: 0.45,
    blurPx: 24, offsetXPx: 0, offsetYPx: 10,
  };
}
export function defaultTileStyle(): TileStyle {
  return {
    border: defaultTileBorder(), radiusPx: 0, shadow: defaultTileShadow(),
    backgroundColor: '#111827', backgroundOpacity: 1,
  };
}
export function defaultTileContentTransform(): TileContentTransform {
  return {
    fit: 'cover', scale: 1, offsetX: 0, offsetY: 0, rotationDeg: 0,
    crop: { x: 0, y: 0, w: 1, h: 1 },
  };
}
export function makeTile(
  id: string, name: string, rect: TileRect, z: number,
  content: TileContent = { type: 'empty' },
): Tile {
  return {
    id, name, rect: { ...rect }, z, locked: false, hidden: false,
    opacity: 1, rotationDeg: 0, scale: 1, content,
    startOffsetFrames: 0,
  };
}
export function makeTileComposer(tiles: Tile[], templateId?: string): TileComposer {
  return {
    tiles, gap: 0.008, backgroundColor: '#000000', backgroundOpacity: 1,
    style: defaultTileStyle(),
    ...(templateId ? { templateId } : {}),
  };
}

const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

// --------------------------------------------------------------- templates

export interface TileTemplateEntry {
  id: string; nameAr: string; description: string;
  keywords: string[]; cellCount: number;
}
const tpl = (
  id: string, nameAr: string, description: string,
  keywords: string[], cellCount: number,
): TileTemplateEntry => ({ id, nameAr, description, keywords, cellCount });

export const TILE_TEMPLATE_CATALOG: readonly TileTemplateEntry[] = [
  tpl('tiles-2-side', 'بلاطتان جنباً إلى جنب', 'تقسيم عمودي: يمين ويسار', ['اثنان', 'عمودي', 'مقارنة'], 2),
  tpl('tiles-2-stack', 'بلاطتان فوق وتحت', 'تقسيم أفقي: أعلى وأسفل', ['اثنان', 'أفقي'], 2),
  tpl('tiles-4-grid', 'أربع بلاطات 2×2', 'شبكة اثنين في اثنين', ['أربعة', 'شبكة'], 4),
  tpl('tiles-6-grid', 'ست بلاطات 3×2', 'ثلاثة أعمدة في صفين', ['ستة', 'شبكة'], 6),
  tpl('tiles-9-grid', 'تسع بلاطات 3×3', 'شبكة ثلاثة في ثلاثة', ['تسعة', 'جدار'], 9),
  tpl('tiles-16-grid', 'ست عشرة بلاطة 4×4', 'شبكة أربعة في أربعة', ['ستة عشر', 'جدار'], 16),
  tpl('tiles-big-left-4', 'كبيرة يساراً وأربع صغيرة يميناً', 'تقسيم غير متساوٍ: رئيسية وشبكة جانبية', ['رئيسية', 'غير متساو'], 5),
  tpl('tiles-big-right-4', 'كبيرة يميناً وأربع صغيرة يساراً', 'تقسيم غير متساوٍ معكوس', ['رئيسية', 'غير متساو'], 5),
  tpl('tiles-big-top-4', 'كبيرة أعلى وأربع صغيرة أسفل', 'رئيسية عريضة وشريط سفلي', ['رئيسية', 'شريط'], 5),
  tpl('tiles-main-side', 'رئيسية وجانبيتان', 'كبيرة واثنتان مكدستان بجانبها', ['رئيسية', 'جانبي'], 3),
  tpl('tiles-3-columns', 'ثلاثة أعمدة', 'ثلاث بلاطات متساوية عمودياً', ['ثلاثة', 'أعمدة'], 3),
  tpl('tiles-3-rows', 'ثلاثة صفوف', 'ثلاث بلاطات متساوية أفقياً', ['ثلاثة', 'صفوف'], 3),
  tpl('tiles-4-columns', 'أربعة أعمدة', 'أربع بلاطات متجاورة', ['أربعة', 'أعمدة'], 4),
  tpl('tiles-pip', 'صورة داخل صورة', 'رئيسية كاملة ونافذة صغيرة بالزاوية', ['نافذة', 'تعليق'], 2),
  tpl('tiles-single', 'بلاطة واحدة كاملة', 'إطار واحد بكل خصائص البلاطات', ['واحدة', 'كاملة'], 1),
];

/** Full-bleed grid rects (gap is applied at evaluation, not here). */
export function tileGridRects(cols: number, rows: number): TileRect[] {
  if (!Number.isInteger(cols) || !Number.isInteger(rows)
    || cols < 1 || rows < 1 || cols * rows > TILE_LIMITS.maxTiles) {
    fail('أبعاد شبكة البلاطات غير صالحة');
  }
  const rects: TileRect[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      rects.push({ x: c / cols, y: r / rows, w: 1 / cols, h: 1 / rows });
    }
  }
  return rects;
}

/**
 * Rects for an arbitrary count 1..25: near-square grid for a 16:9 frame;
 * the last row stretches so the frame is always fully covered.
 */
export function tileCountRects(count: number): TileRect[] {
  if (!Number.isInteger(count) || count < 1 || count > TILE_LIMITS.maxCustomCount) {
    fail(`عدد البلاطات المخصص يجب أن يكون 1..${TILE_LIMITS.maxCustomCount}`);
  }
  if (count === 1) return [{ x: 0, y: 0, w: 1, h: 1 }];
  let cols = Math.round(Math.sqrt(count * (16 / 9)));
  cols = clamp(cols, 1, count);
  const rows = Math.ceil(count / cols);
  const rects: TileRect[] = [];
  let placed = 0;
  for (let r = 0; r < rows; r++) {
    const inRow = Math.min(cols, count - placed);
    for (let c = 0; c < inRow; c++) {
      rects.push({ x: c / inRow, y: r / rows, w: 1 / inRow, h: 1 / rows });
    }
    placed += inRow;
  }
  return rects;
}

export function tileTemplateRects(templateId: string): TileRect[] {
  switch (templateId) {
    case 'tiles-2-side': return tileGridRects(2, 1);
    case 'tiles-2-stack': return tileGridRects(1, 2);
    case 'tiles-4-grid': return tileGridRects(2, 2);
    case 'tiles-6-grid': return tileGridRects(3, 2);
    case 'tiles-9-grid': return tileGridRects(3, 3);
    case 'tiles-16-grid': return tileGridRects(4, 4);
    case 'tiles-3-columns': return tileGridRects(3, 1);
    case 'tiles-3-rows': return tileGridRects(1, 3);
    case 'tiles-4-columns': return tileGridRects(4, 1);
    case 'tiles-single': return [{ x: 0, y: 0, w: 1, h: 1 }];
    case 'tiles-pip': return [
      { x: 0, y: 0, w: 1, h: 1 },
      { x: 0.68, y: 0.64, w: 0.3, h: 0.32 },
    ];
    case 'tiles-main-side': return [
      { x: 0, y: 0, w: 0.66, h: 1 },
      { x: 0.66, y: 0, w: 0.34, h: 0.5 },
      { x: 0.66, y: 0.5, w: 0.34, h: 0.5 },
    ];
    case 'tiles-big-left-4': return [
      { x: 0, y: 0, w: 0.58, h: 1 },
      { x: 0.58, y: 0, w: 0.21, h: 0.5 },
      { x: 0.79, y: 0, w: 0.21, h: 0.5 },
      { x: 0.58, y: 0.5, w: 0.21, h: 0.5 },
      { x: 0.79, y: 0.5, w: 0.21, h: 0.5 },
    ];
    case 'tiles-big-right-4': return [
      { x: 0.42, y: 0, w: 0.58, h: 1 },
      { x: 0, y: 0, w: 0.21, h: 0.5 },
      { x: 0.21, y: 0, w: 0.21, h: 0.5 },
      { x: 0, y: 0.5, w: 0.21, h: 0.5 },
      { x: 0.21, y: 0.5, w: 0.21, h: 0.5 },
    ];
    case 'tiles-big-top-4': return [
      { x: 0, y: 0, w: 1, h: 0.62 },
      { x: 0, y: 0.62, w: 0.25, h: 0.38 },
      { x: 0.25, y: 0.62, w: 0.25, h: 0.38 },
      { x: 0.5, y: 0.62, w: 0.25, h: 0.38 },
      { x: 0.75, y: 0.62, w: 0.25, h: 0.38 },
    ];
    default: return fail(`قالب بلاطات غير معروف: ${templateId}`);
  }
}

/**
 * Map existing tiles onto new rects by order: content, style overrides,
 * animation and timing of tile i move to rect i; extra rects become empty
 * tiles; surplus tiles are dropped (caller reports the count). Locked
 * tiles keep their rect only when the count is unchanged — a layout
 * change is an explicit user action on the whole composer.
 */
export function retileComposer(
  composer: TileComposer, rects: TileRect[], idGen: () => string,
  templateId?: string,
): { composer: TileComposer; dropped: number } {
  if (rects.length < 1 || rects.length > TILE_LIMITS.maxTiles) {
    fail('عدد بلاطات التخطيط غير صالح');
  }
  const sorted = [...composer.tiles].sort((a, b) => a.z - b.z);
  const tiles = rects.map((rect, i) => {
    const prev = sorted[i];
    if (prev) return { ...clone(prev), rect: { ...rect }, z: i };
    return makeTile(idGen(), `بلاطة ${i + 1}`, rect, i);
  });
  return {
    composer: {
      ...clone(composer), tiles,
      ...(templateId ? { templateId } : {}),
    },
    dropped: Math.max(0, sorted.length - rects.length),
  };
}

// ------------------------------------------------------------ geometry ops

export function effectiveTileRect(rect: TileRect, gap: number): TileRect {
  const inset = clamp(gap, 0, TILE_LIMITS.maxGap) / 2;
  return {
    x: rect.x + inset, y: rect.y + inset,
    w: Math.max(0.001, rect.w - inset * 2),
    h: Math.max(0.001, rect.h - inset * 2),
  };
}

export function clampTileRect(rect: TileRect): TileRect {
  const w = clamp(rect.w, TILE_LIMITS.minSize, 1.5);
  const h = clamp(rect.h, TILE_LIMITS.minSize, 1.5);
  return {
    x: clamp(rect.x, -0.5, 1.5 - TILE_LIMITS.minSize),
    y: clamp(rect.y, -0.5, 1.5 - TILE_LIMITS.minSize),
    w, h,
  };
}

function findTile(tiles: readonly Tile[], id: string): Tile {
  const tile = tiles.find((t) => t.id === id);
  if (!tile) fail('البلاطة غير موجودة');
  return tile!;
}
function assertUnlocked(tile: Tile): void {
  if (tile.locked) fail(`البلاطة «${tile.name}» مقفلة — افتح قفلها أولاً`);
}

/** Split one tile into two along an axis; the new tile copies the content
 *  (same video in both halves) and style, with a fresh id. Other tiles
 *  are untouched. Ratio is the first part's share (0.1..0.9). */
export function splitTile(
  tiles: readonly Tile[], tileId: string, axis: 'vertical' | 'horizontal',
  idGen: () => string, ratio = 0.5,
): Tile[] {
  if (tiles.length >= TILE_LIMITS.maxTiles) {
    fail(`الحد الأقصى ${TILE_LIMITS.maxTiles} بلاطة في المؤلّف الواحد`);
  }
  const r = clamp(ratio, 0.1, 0.9);
  const out: Tile[] = [];
  for (const tile of tiles) {
    if (tile.id !== tileId) { out.push(clone(tile)); continue; }
    assertUnlocked(tile);
    const a = clone(tile);
    const b = clone(tile);
    b.id = idGen();
    b.name = `${tile.name} · 2`;
    b.z = tile.z + 0.5;
    if (axis === 'vertical') {
      a.rect = { ...tile.rect, w: tile.rect.w * r };
      b.rect = {
        ...tile.rect, x: tile.rect.x + tile.rect.w * r,
        w: tile.rect.w * (1 - r),
      };
    } else {
      a.rect = { ...tile.rect, h: tile.rect.h * r };
      b.rect = {
        ...tile.rect, y: tile.rect.y + tile.rect.h * r,
        h: tile.rect.h * (1 - r),
      };
    }
    if (a.rect.w < TILE_LIMITS.minSize || a.rect.h < TILE_LIMITS.minSize
      || b.rect.w < TILE_LIMITS.minSize || b.rect.h < TILE_LIMITS.minSize) {
      fail('البلاطة صغيرة جداً لتقسيمها أكثر');
    }
    out.push(a, b);
  }
  return renumberZ(out);
}

const EPS = 1e-6;
/** Union rect when two tiles share a full edge, else null. */
export function mergeableRect(a: TileRect, b: TileRect): TileRect | null {
  const sameY = Math.abs(a.y - b.y) < EPS && Math.abs(a.h - b.h) < EPS;
  const sameX = Math.abs(a.x - b.x) < EPS && Math.abs(a.w - b.w) < EPS;
  if (sameY && Math.abs(a.x + a.w - b.x) < EPS) {
    return { x: a.x, y: a.y, w: a.w + b.w, h: a.h };
  }
  if (sameY && Math.abs(b.x + b.w - a.x) < EPS) {
    return { x: b.x, y: a.y, w: a.w + b.w, h: a.h };
  }
  if (sameX && Math.abs(a.y + a.h - b.y) < EPS) {
    return { x: a.x, y: a.y, w: a.w, h: a.h + b.h };
  }
  if (sameX && Math.abs(b.y + b.h - a.y) < EPS) {
    return { x: a.x, y: b.y, w: a.w, h: a.h + b.h };
  }
  return null;
}

/** Merge two adjacent tiles; the first tile's content/style survive. */
export function mergeTiles(
  tiles: readonly Tile[], idA: string, idB: string,
): Tile[] {
  const a = findTile(tiles, idA);
  const b = findTile(tiles, idB);
  assertUnlocked(a); assertUnlocked(b);
  const union = mergeableRect(a.rect, b.rect);
  if (!union) {
    fail('الدمج يحتاج بلاطتين متجاورتين تتشاركان حداً كاملاً ومتساويتين في البعد الآخر');
  }
  return renumberZ(tiles
    .filter((t) => t.id !== idB)
    .map((t) => (t.id === idA ? { ...clone(t), rect: union! } : clone(t))));
}

export function renumberZ(tiles: Tile[]): Tile[] {
  return [...tiles]
    .sort((a, b) => a.z - b.z)
    .map((t, i) => ({ ...t, z: i }));
}

/**
 * Drag a shared boundary: every tile ending at the boundary coordinate
 * (on the dragged segment's span) and every tile starting there moves
 * together, so a grid line stays a grid line. Locked participants block
 * the drag. Returns new tiles; delta is clamped to minimum sizes.
 */
export function dragTileEdge(
  tiles: readonly Tile[], tileId: string,
  side: 'left' | 'right' | 'top' | 'bottom', delta: number,
): Tile[] {
  const tile = findTile(tiles, tileId);
  assertUnlocked(tile);
  const vertical = side === 'left' || side === 'right';
  const boundary = vertical
    ? (side === 'right' ? tile.rect.x + tile.rect.w : tile.rect.x)
    : (side === 'bottom' ? tile.rect.y + tile.rect.h : tile.rect.y);
  // Participants: tiles ending/starting at the boundary whose span
  // overlaps or touches the dragged segment, expanded iteratively so
  // a full grid line (3x3 column boundary) moves as one line while
  // unrelated tiles that merely share the coordinate stay put.
  let spanLo = vertical ? tile.rect.y : tile.rect.x;
  let spanHi = vertical ? tile.rect.y + tile.rect.h : tile.rect.x + tile.rect.w;
  const before: Tile[] = []; // tiles ending at the boundary
  const after: Tile[] = [];  // tiles starting at the boundary
  const included = new Set<string>();
  for (let pass = 0; pass < tiles.length; pass++) {
    let grew = false;
    for (const t of tiles) {
      if (included.has(t.id)) continue;
      const lo = vertical ? t.rect.y : t.rect.x;
      const hi = vertical ? t.rect.y + t.rect.h : t.rect.x + t.rect.w;
      if (hi < spanLo - 1e-4 || lo > spanHi + 1e-4) continue;
      const end = vertical ? t.rect.x + t.rect.w : t.rect.y + t.rect.h;
      const start = vertical ? t.rect.x : t.rect.y;
      if (Math.abs(end - boundary) < 1e-4) before.push(t);
      else if (Math.abs(start - boundary) < 1e-4) after.push(t);
      else continue;
      included.add(t.id);
      if (lo < spanLo) { spanLo = lo; grew = true; }
      if (hi > spanHi) { spanHi = hi; grew = true; }
    }
    if (!grew) break;
  }
  if (before.length === 0 || after.length === 0) {
    fail('لا حد مشترك هنا — اسحب حداً بين بلاطتين متجاورتين');
  }
  for (const t of [...before, ...after]) assertUnlocked(t);
  let d = delta;
  for (const t of before) {
    const size = vertical ? t.rect.w : t.rect.h;
    d = Math.max(d, TILE_LIMITS.minSize - size);
  }
  for (const t of after) {
    const size = vertical ? t.rect.w : t.rect.h;
    d = Math.min(d, size - TILE_LIMITS.minSize);
  }
  d = clamp(d, -boundary + TILE_LIMITS.minSize, 1 - boundary - TILE_LIMITS.minSize + 1);
  const beforeIds = new Set(before.map((t) => t.id));
  const afterIds = new Set(after.map((t) => t.id));
  return tiles.map((t) => {
    const next = clone(t);
    if (beforeIds.has(t.id)) {
      if (vertical) next.rect.w += d; else next.rect.h += d;
    } else if (afterIds.has(t.id)) {
      if (vertical) { next.rect.x += d; next.rect.w -= d; }
      else { next.rect.y += d; next.rect.h -= d; }
    }
    return next;
  });
}

/** Resize one tile by a corner/edge handle; Shift preserves tile aspect. */
export function resizeTileRect(
  rect: TileRect, handle: string, dx: number, dy: number,
  preserveAspect: boolean, frameAspect: number,
): TileRect {
  let { x, y, w, h } = rect;
  const right = x + w, bottom = y + h;
  if (handle.includes('e')) w += dx;
  if (handle.includes('s')) h += dy;
  if (handle.includes('w')) { x += dx; w -= dx; }
  if (handle.includes('n')) { y += dy; h -= dy; }
  if (preserveAspect && handle.length === 2 && frameAspect > 0) {
    const aspect = (rect.w * frameAspect) / rect.h;
    const newH = (w * frameAspect) / aspect;
    if (handle.includes('n')) y = bottom - newH;
    h = newH;
    if (handle.includes('w')) x = right - w;
  }
  w = Math.max(TILE_LIMITS.minSize, w);
  h = Math.max(TILE_LIMITS.minSize, h);
  if (handle.includes('w')) x = right - w;
  if (handle.includes('n')) y = bottom - h;
  return clampTileRect({ x, y, w, h });
}

/** Snap a moving rect to frame edges/center and neighbour edges. */
export function snapTileRect(
  rect: TileRect, others: readonly TileRect[], threshold = 0.012,
): TileRect {
  const xs = [0, 0.5, 1];
  const ys = [0, 0.5, 1];
  for (const o of others) {
    xs.push(o.x, o.x + o.w, o.x + o.w / 2);
    ys.push(o.y, o.y + o.h, o.y + o.h / 2);
  }
  const snapAxis = (
    pos: number, size: number, lines: number[],
  ): number => {
    let best = pos, bestDist = threshold;
    for (const line of lines) {
      for (const cand of [line, line - size, line - size / 2]) {
        const dist = Math.abs(cand - pos);
        if (dist < bestDist) { bestDist = dist; best = cand; }
      }
    }
    return best;
  };
  return {
    ...rect,
    x: snapAxis(rect.x, rect.w, xs),
    y: snapAxis(rect.y, rect.h, ys),
  };
}

export type TileAlignMode =
  | 'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom';
export function alignTiles(
  tiles: readonly Tile[], ids: readonly string[], mode: TileAlignMode,
): Tile[] {
  const sel = tiles.filter((t) => ids.includes(t.id));
  if (sel.length < 2) fail('المحاذاة تحتاج بلاطتين محددتين على الأقل');
  sel.forEach(assertUnlocked);
  const minX = Math.min(...sel.map((t) => t.rect.x));
  const maxX = Math.max(...sel.map((t) => t.rect.x + t.rect.w));
  const minY = Math.min(...sel.map((t) => t.rect.y));
  const maxY = Math.max(...sel.map((t) => t.rect.y + t.rect.h));
  return tiles.map((t) => {
    if (!ids.includes(t.id)) return clone(t);
    const next = clone(t);
    if (mode === 'left') next.rect.x = minX;
    if (mode === 'right') next.rect.x = maxX - t.rect.w;
    if (mode === 'center-x') next.rect.x = (minX + maxX) / 2 - t.rect.w / 2;
    if (mode === 'top') next.rect.y = minY;
    if (mode === 'bottom') next.rect.y = maxY - t.rect.h;
    if (mode === 'center-y') next.rect.y = (minY + maxY) / 2 - t.rect.h / 2;
    return next;
  });
}

/** Equal gaps between selected tiles along an axis (order preserved). */
export function distributeTiles(
  tiles: readonly Tile[], ids: readonly string[], axis: 'x' | 'y',
): Tile[] {
  const sel = tiles.filter((t) => ids.includes(t.id))
    .sort((a, b) => (axis === 'x' ? a.rect.x - b.rect.x : a.rect.y - b.rect.y));
  if (sel.length < 3) fail('التوزيع المتساوي يحتاج ثلاث بلاطات محددة على الأقل');
  sel.forEach(assertUnlocked);
  const start = axis === 'x' ? sel[0]!.rect.x : sel[0]!.rect.y;
  const last = sel[sel.length - 1]!;
  const end = axis === 'x' ? last.rect.x + last.rect.w : last.rect.y + last.rect.h;
  const totalSize = sel.reduce(
    (sum, t) => sum + (axis === 'x' ? t.rect.w : t.rect.h), 0);
  const gap = (end - start - totalSize) / (sel.length - 1);
  const positions = new Map<string, number>();
  let cursor = start;
  for (const t of sel) {
    positions.set(t.id, cursor);
    cursor += (axis === 'x' ? t.rect.w : t.rect.h) + gap;
  }
  return tiles.map((t) => {
    const pos = positions.get(t.id);
    if (pos === undefined) return clone(t);
    const next = clone(t);
    if (axis === 'x') next.rect.x = pos; else next.rect.y = pos;
    return next;
  });
}

/** Make selected tiles the same size (average), keeping centers. */
export function equalizeTiles(
  tiles: readonly Tile[], ids: readonly string[],
): Tile[] {
  const sel = tiles.filter((t) => ids.includes(t.id));
  if (sel.length < 2) fail('التسوية تحتاج بلاطتين محددتين على الأقل');
  sel.forEach(assertUnlocked);
  const w = sel.reduce((s, t) => s + t.rect.w, 0) / sel.length;
  const h = sel.reduce((s, t) => s + t.rect.h, 0) / sel.length;
  return tiles.map((t) => {
    if (!ids.includes(t.id)) return clone(t);
    const next = clone(t);
    next.rect = {
      x: t.rect.x + (t.rect.w - w) / 2, y: t.rect.y + (t.rect.h - h) / 2, w, h,
    };
    return next;
  });
}

export function duplicateTile(
  tiles: readonly Tile[], tileId: string, idGen: () => string,
): { tiles: Tile[]; newId: string } {
  if (tiles.length >= TILE_LIMITS.maxTiles) {
    fail(`الحد الأقصى ${TILE_LIMITS.maxTiles} بلاطة في المؤلّف الواحد`);
  }
  const src = findTile(tiles, tileId);
  const copy = clone(src);
  copy.id = idGen();
  copy.name = `${src.name} · نسخة`;
  copy.locked = false;
  copy.z = Math.max(...tiles.map((t) => t.z)) + 1;
  copy.rect = clampTileRect({
    ...src.rect, x: src.rect.x + 0.03, y: src.rect.y + 0.03,
  });
  return { tiles: renumberZ([...tiles.map(clone), copy]), newId: copy.id };
}

/** Topmost visible tile at a frame-fraction point, or null. */
export function hitTestTile(
  tiles: readonly Tile[], point: { x: number; y: number }, gap = 0,
): Tile | null {
  const sorted = [...tiles].sort((a, b) => b.z - a.z);
  for (const tile of sorted) {
    if (tile.hidden) continue;
    const r = effectiveTileRect(tile.rect, gap);
    if (point.x >= r.x && point.x <= r.x + r.w
      && point.y >= r.y && point.y <= r.y + r.h) return tile;
  }
  return null;
}

// --------------------------------------------------------------- animation

export function tileEasingAt(easing: TileEasing, t: number): number {
  let x = clamp(t, 0, 1);
  switch (easing) {
    case 'linear': return x;
    case 'ease-in': return x * x;
    case 'ease-out': return 1 - (1 - x) * (1 - x);
    case 'ease-in-out': return x < 0.5 ? 2 * x * x : 1 - ((-2 * x + 2) ** 2) / 2;
    case 'back': {
      const c = 1.70158;
      return 1 + (c + 1) * ((x - 1) ** 3) + c * ((x - 1) ** 2);
    }
    case 'bounce': {
      const n1 = 7.5625, d1 = 2.75;
      if (x < 1 / d1) return n1 * x * x;
      if (x < 2 / d1) return n1 * ((x -= 1.5 / d1) * x) + 0.75;
      if (x < 2.5 / d1) return n1 * ((x -= 2.25 / d1) * x) + 0.9375;
      return n1 * ((x -= 2.625 / d1) * x) + 0.984375;
    }
    default: return x;
  }
}

export interface TileAnimState {
  dx: number; dy: number; scaleMul: number;
  opacityMul: number; rotationDeg: number;
}
const IDENTITY_ANIM: TileAnimState = {
  dx: 0, dy: 0, scaleMul: 1, opacityMul: 1, rotationDeg: 0,
};

/** Entrance state at progress p (0 = fully out, 1 = settled). */
function entranceAt(preset: TileAnimPreset, p: number, rect: TileRect): TileAnimState {
  const q = 1 - p;
  switch (preset) {
    case 'none': return { ...IDENTITY_ANIM };
    case 'fade': return { ...IDENTITY_ANIM, opacityMul: clamp(p, 0, 1) };
    case 'slide-left': return { ...IDENTITY_ANIM, dx: -q * (rect.x + rect.w + 0.05) };
    case 'slide-right': return { ...IDENTITY_ANIM, dx: q * (1 - rect.x + 0.05) };
    case 'slide-up': return { ...IDENTITY_ANIM, dy: -q * (rect.y + rect.h + 0.05) };
    case 'slide-down': return { ...IDENTITY_ANIM, dy: q * (1 - rect.y + 0.05) };
    case 'zoom-in': return {
      ...IDENTITY_ANIM, scaleMul: Math.max(0.01, p), opacityMul: clamp(p * 1.5, 0, 1),
    };
    case 'zoom-out': return {
      ...IDENTITY_ANIM, scaleMul: 1 + q * 0.8, opacityMul: clamp(p * 1.5, 0, 1),
    };
    case 'spin-in': return {
      ...IDENTITY_ANIM, rotationDeg: -q * 180,
      scaleMul: Math.max(0.01, p), opacityMul: clamp(p * 1.5, 0, 1),
    };
    case 'drop': return { ...IDENTITY_ANIM, dy: -q * (rect.y + rect.h + 0.05) };
    case 'bounce': return { ...IDENTITY_ANIM, dy: -q * (rect.y + rect.h + 0.05) };
    case 'shake': return { ...IDENTITY_ANIM };
    case 'pulse': return { ...IDENTITY_ANIM };
    default: return { ...IDENTITY_ANIM };
  }
}

/**
 * Tile animation at a tile-local frame: entrance preset, exit preset
 * (mirror of entrance), continuous shake/pulse during their window.
 */
export function tileAnimationAt(
  tile: Tile, localFrame: number,
): TileAnimState {
  const anim = tile.animation;
  if (!anim) return { ...IDENTITY_ANIM };
  let state: TileAnimState = { ...IDENTITY_ANIM };
  const side = anim.in;
  if (side.preset === 'shake' || side.preset === 'pulse') {
    const t = localFrame - side.startFrame;
    if (t >= 0 && t < side.durationFrames) {
      const phase = t / Math.max(1, side.durationFrames);
      const envelope = Math.sin(Math.PI * clamp(phase, 0, 1));
      if (side.preset === 'shake') {
        state = {
          ...state,
          dx: Math.sin(t * 1.7) * 0.012 * envelope,
          dy: Math.cos(t * 2.3) * 0.008 * envelope,
          rotationDeg: Math.sin(t * 1.3) * 1.5 * envelope,
        };
      } else {
        state = { ...state, scaleMul: 1 + Math.sin(phase * Math.PI * 4) * 0.05 * envelope };
      }
    }
  } else if (side.preset !== 'none') {
    const raw = side.durationFrames <= 0
      ? (localFrame >= side.startFrame ? 1 : 0)
      : (localFrame - side.startFrame) / side.durationFrames;
    state = entranceAt(side.preset, tileEasingAt(side.easing, raw), tile.rect);
  }
  const out = anim.out;
  if (out && out.preset !== 'none' && out.preset !== 'shake' && out.preset !== 'pulse') {
    const raw = out.durationFrames <= 0
      ? (localFrame >= out.startFrame ? 1 : 0)
      : (localFrame - out.startFrame) / out.durationFrames;
    if (raw > 0) {
      const exit = entranceAt(out.preset, 1 - tileEasingAt(out.easing, raw), tile.rect);
      state = {
        dx: state.dx + exit.dx, dy: state.dy + exit.dy,
        scaleMul: state.scaleMul * exit.scaleMul,
        opacityMul: state.opacityMul * exit.opacityMul,
        rotationDeg: state.rotationDeg + exit.rotationDeg,
      };
    }
  }
  return state;
}

export interface EvaluatedTile {
  rect: TileRect;
  opacity: number;
  rotationDeg: number;
  scale: number;
  contentTransform: TileContentTransform | null;
  visible: boolean;
}

/**
 * Full tile evaluation at a composer-local frame: timing window,
 * keyframes (rect/opacity/rotation/scale/content), entrance/exit
 * animation, gap inset. Pure; scene evaluation and the preview overlay
 * share it so what is clicked is what is painted.
 */
export function evaluateTile(
  composer: TileComposer, tile: Tile, localFrame: number,
): EvaluatedTile {
  const tileLocal = localFrame - tile.startOffsetFrames;
  const visible = !tile.hidden && tileLocal >= 0
    && (tile.durationFrames === undefined || tileLocal < tile.durationFrames);
  const kf = tile.keyframes ?? {};
  const scalar = (prop: TileAnimProp, fallback: number, angular = false): number => {
    const track = kf[prop];
    return track && track.length > 0
      ? evaluateTrack(track, tileLocal, fallback, { angular })
      : fallback;
  };
  let rect: TileRect = {
    x: scalar('x', tile.rect.x), y: scalar('y', tile.rect.y),
    w: Math.max(0.001, scalar('w', tile.rect.w)),
    h: Math.max(0.001, scalar('h', tile.rect.h)),
  };
  const anim = tileAnimationAt(tile, tileLocal);
  rect = { ...rect, x: rect.x + anim.dx, y: rect.y + anim.dy };
  rect = effectiveTileRect(rect, composer.gap);
  let contentTransform: TileContentTransform | null = null;
  if (tile.content.type === 'media' || tile.content.type === 'text'
    || tile.content.type === 'motion' || tile.content.type === 'background') {
    const base = tile.content.transform;
    contentTransform = {
      ...clone(base),
      scale: scalar('contentScale', base.scale),
      offsetX: scalar('contentOffsetX', base.offsetX),
      offsetY: scalar('contentOffsetY', base.offsetY),
    };
  }
  return {
    rect,
    opacity: clamp(scalar('opacity', tile.opacity), 0, 1) * clamp(anim.opacityMul, 0, 1),
    rotationDeg: scalar('rotation', tile.rotationDeg, true) + anim.rotationDeg,
    scale: Math.max(0.01, scalar('scale', tile.scale)) * anim.scaleMul,
    contentTransform,
    visible,
  };
}

/** Resolved style for a tile (override or composer global). */
export function tileStyleOf(composer: TileComposer, tile: Tile): TileStyle {
  return {
    border: clone(tile.border ?? composer.style.border),
    radiusPx: tile.radiusPx ?? composer.style.radiusPx,
    shadow: clone(tile.shadow ?? composer.style.shadow),
    backgroundColor: tile.backgroundColor ?? composer.style.backgroundColor,
    backgroundOpacity: tile.backgroundOpacity ?? composer.style.backgroundOpacity,
  };
}

// ------------------------------------------------------------ content fit

export interface TileContentDraw {
  /** Destination rect in tile-local px (may overflow; caller clips). */
  dx: number; dy: number; dw: number; dh: number;
  /** Source crop rect in source px. */
  sx: number; sy: number; sw: number; sh: number;
}

/**
 * Where content of srcW×srcH draws inside a tileW×tileH tile: crop first,
 * then cover/contain/stretch fit, then user scale/offset. Rotation is
 * applied by the caller around the tile center.
 */
export function tileContentDraw(
  tileW: number, tileH: number, srcW: number, srcH: number,
  transform: TileContentTransform,
): TileContentDraw {
  const crop = transform.crop;
  const sx = crop.x * srcW, sy = crop.y * srcH;
  const sw = Math.max(1, crop.w * srcW), sh = Math.max(1, crop.h * srcH);
  let dw: number, dh: number;
  if (transform.fit === 'stretch') {
    dw = tileW; dh = tileH;
  } else {
    const scale = transform.fit === 'cover'
      ? Math.max(tileW / sw, tileH / sh)
      : Math.min(tileW / sw, tileH / sh);
    dw = sw * scale; dh = sh * scale;
  }
  dw *= transform.scale; dh *= transform.scale;
  return {
    dx: (tileW - dw) / 2 + transform.offsetX * tileW,
    dy: (tileH - dh) / 2 + transform.offsetY * tileH,
    dw, dh, sx, sy, sw, sh,
  };
}

/** Source frame for a media tile at a tile-local frame (loop/clamp). */
export function tileSourceFrame(
  content: Extract<TileContent, { type: 'media' }>,
  tileLocalFrame: number, assetDurationFrames: number | null,
): number {
  let frame = content.sourceInFrames + Math.max(0, tileLocalFrame) * content.speed;
  if (assetDurationFrames && assetDurationFrames > 0) {
    if (content.loop) {
      const span = Math.max(1, assetDurationFrames - content.sourceInFrames);
      frame = content.sourceInFrames
        + (((frame - content.sourceInFrames) % span) + span) % span;
    } else {
      frame = Math.min(frame, Math.max(0, assetDurationFrames - 0.001));
    }
  }
  return Math.max(0, frame);
}


/**
 * Effective motion-animation progress inside a tile: the tile-local
 * progress scaled by the content speed and optionally reversed.
 * Absent speed/direction (older projects) = identity.
 */
export function tileMotionProgress(
  progress: number,
  content: Extract<TileContent, { type: 'motion' }>,
): number {
  const speed = content.speed ?? 1;
  const scaled = clamp(progress, 0, 1) * speed;
  return content.direction === 'reverse'
    ? clamp(1 - scaled, 0, 1)
    : clamp(scaled, 0, 1);
}

// ------------------------------------------------- free-draw split (draw lines)

/** One user-drawn split line in frame fractions (0..1). */
export interface TileDrawLine {
  x1: number; y1: number; x2: number; y2: number;
}

/**
 * Regions created by drawing split lines on an empty frame
 * (guillotine subdivision): lines are snapped to their dominant axis;
 * each line splits every current region it crosses through (the
 * segment must cover at least 55% of the region's span on the other
 * axis, so a short stroke inside one region splits only that region
 * across its full span). The result always partitions the frame
 * exactly — regions never overlap and their areas sum to 1.
 * Lines that would create slivers below the minimum tile size, or
 * exceed the tile cap, are ignored (reported via `ignored`).
 */
export function tileRectsFromDrawnLines(
  lines: readonly TileDrawLine[],
): { rects: TileRect[]; applied: number; ignored: number } {
  let rects: TileRect[] = [{ x: 0, y: 0, w: 1, h: 1 }];
  let applied = 0;
  let ignored = 0;
  for (const raw of lines) {
    const x1 = clamp(raw.x1, 0, 1), y1 = clamp(raw.y1, 0, 1);
    const x2 = clamp(raw.x2, 0, 1), y2 = clamp(raw.y2, 0, 1);
    const vertical = Math.abs(x2 - x1) <= Math.abs(y2 - y1);
    const next: TileRect[] = [];
    let splitAny = false;
    for (const r of rects) {
      if (vertical) {
        const x = (x1 + x2) / 2;
        const lo = Math.min(y1, y2), hi = Math.max(y1, y2);
        const overlap = Math.min(hi, r.y + r.h) - Math.max(lo, r.y);
        if (x > r.x + TILE_LIMITS.minSize && x < r.x + r.w - TILE_LIMITS.minSize
          && overlap >= r.h * 0.55
          && rects.length + next.length < TILE_LIMITS.maxTiles + 1) {
          next.push(
            { ...r, w: x - r.x },
            { ...r, x, w: r.x + r.w - x },
          );
          splitAny = true;
          continue;
        }
      } else {
        const y = (y1 + y2) / 2;
        const lo = Math.min(x1, x2), hi = Math.max(x1, x2);
        const overlap = Math.min(hi, r.x + r.w) - Math.max(lo, r.x);
        if (y > r.y + TILE_LIMITS.minSize && y < r.y + r.h - TILE_LIMITS.minSize
          && overlap >= r.w * 0.55) {
          next.push(
            { ...r, h: y - r.y },
            { ...r, y, h: r.y + r.h - y },
          );
          splitAny = true;
          continue;
        }
      }
      next.push(r);
    }
    if (splitAny && next.length <= TILE_LIMITS.maxTiles) {
      rects = next;
      applied++;
    } else {
      ignored++;
    }
  }
  // Reading order (top-to-bottom rows, left-to-right) so preserved
  // content maps predictably onto the drawn regions.
  rects.sort((a, b) => (Math.abs(a.y - b.y) > 1e-9 ? a.y - b.y : a.x - b.x));
  return { rects, applied, ignored };
}

// ------------------------------------------- group transitions between layouts

export interface TileGroupTransitionOptions {
  /** Composer-local frame where the transition starts. */
  startFrame: number;
  durationFrames: number;
  easing: TileEasing;
  /** Extra delay per tile in z order (staggered group motion). */
  staggerFrames?: number;
}

/**
 * Animate tiles from their current rects to target rects (layout
 * change or position swap) with real x/y/w/h keyframes sampled from
 * the easing curve, so preview and export share the motion and the
 * user can still edit the keyframes afterwards. The tile's base rect
 * becomes the target; keyframes hold the start rect before the
 * transition. Locked tiles are skipped and reported. One call = one
 * undo step at the UI layer.
 */
export function animateTilesToRects(
  tiles: readonly Tile[],
  targets: ReadonlyMap<string, TileRect>,
  options: TileGroupTransitionOptions,
): { tiles: Tile[]; animated: number; skippedLocked: number } {
  const duration = Math.max(1, Math.round(options.durationFrames));
  const start = Math.max(0, Math.round(options.startFrame));
  const stagger = Math.max(0, Math.round(options.staggerFrames ?? 0));
  const ordered = [...tiles].sort((a, b) => a.z - b.z);
  const orderIndex = new Map(ordered.map((t, i) => [t.id, i]));
  let animated = 0;
  let skippedLocked = 0;
  const out = tiles.map((tile) => {
    const target = targets.get(tile.id);
    if (!target) return clone(tile);
    if (tile.locked) { skippedLocked++; return clone(tile); }
    const next = clone(tile);
    const from = { ...tile.rect };
    const to = clampTileRect({ ...target });
    const delay = stagger * (orderIndex.get(tile.id) ?? 0);
    const steps = Math.max(2, Math.min(16, duration));
    const keyframes = { ...(next.keyframes ?? {}) };
    for (const prop of ['x', 'y', 'w', 'h'] as const) {
      const track: { frame: number; value: number; easing: 'linear' }[] = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const eased = tileEasingAt(options.easing, t);
        track.push({
          frame: start + delay + Math.round(t * duration),
          value: from[prop] + (to[prop] - from[prop]) * eased,
          easing: 'linear',
        });
      }
      // De-duplicate frames when duration < steps.
      const dedup = track.filter((kf, i) =>
        i === 0 || kf.frame > track[i - 1]!.frame);
      if (dedup.length > 0 && dedup[dedup.length - 1]!.frame
        < start + delay + duration) {
        dedup.push({
          frame: start + delay + duration, value: to[prop], easing: 'linear',
        });
      }
      keyframes[prop] = dedup;
    }
    next.keyframes = keyframes;
    next.rect = to;
    animated++;
    return next;
  });
  return { tiles: out, animated, skippedLocked };
}

/**
 * Swap/rotate tile positions as an animated group transition: each
 * listed tile moves to the next listed tile's rect (two tiles = a
 * straight swap). Content, style and timing stay with the tile.
 */
export function swapTilePositions(
  tiles: readonly Tile[], ids: readonly string[],
  options: TileGroupTransitionOptions,
): { tiles: Tile[]; animated: number; skippedLocked: number } {
  const listed = ids
    .map((id) => tiles.find((t) => t.id === id))
    .filter((t): t is Tile => Boolean(t));
  if (listed.length < 2) {
    fail('تبديل المواقع يحتاج بلاطتين على الأقل');
  }
  const targets = new Map<string, TileRect>();
  listed.forEach((tile, i) => {
    targets.set(tile.id, { ...listed[(i + 1) % listed.length]!.rect });
  });
  return animateTilesToRects(tiles, targets, options);
}

/**
 * Staggered group entrance: the same entrance preset for every
 * unlocked tile, delayed by `staggerFrames` per tile in z order
 * (or reverse z order). Exit animations are preserved.
 */
export function staggerTileEntrance(
  tiles: readonly Tile[],
  options: {
    preset: TileAnimPreset; durationFrames: number;
    easing: TileEasing; staggerFrames: number;
    startFrame?: number; reverseOrder?: boolean;
  },
): { tiles: Tile[]; applied: number; skippedLocked: number } {
  const ordered = [...tiles].sort((a, b) => a.z - b.z);
  if (options.reverseOrder) ordered.reverse();
  const indexOf = new Map(ordered.map((t, i) => [t.id, i]));
  let applied = 0;
  let skippedLocked = 0;
  const out = tiles.map((tile) => {
    if (tile.locked) { skippedLocked++; return clone(tile); }
    const next = clone(tile);
    next.animation = {
      in: {
        preset: options.preset,
        startFrame: Math.max(0, Math.round(options.startFrame ?? 0))
          + Math.max(0, Math.round(options.staggerFrames))
            * (indexOf.get(tile.id) ?? 0),
        durationFrames: Math.max(1, Math.round(options.durationFrames)),
        easing: options.easing,
      },
      ...(tile.animation?.out ? { out: clone(tile.animation.out) } : {}),
    };
    applied++;
    return next;
  });
  return { tiles: out, applied, skippedLocked };
}

// --------------------------------------------------------------- validation

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COLOR_RE = /^#[0-9a-f]{6}$/i;

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function obj(v: unknown, path: string, allowed: readonly string[]): Record<string, unknown> {
  if (!isObj(v)) fail(`${path}: متوقع كائن`);
  for (const k of Object.keys(v)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
      fail(`${path}.${k}: مفتاح ممنوع`);
    }
    if (!allowed.includes(k)) fail(`${path}.${k}: مفتاح غير معروف`);
  }
  return v;
}
function num(v: unknown, path: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`${path}: متوقع رقم منتهٍ`);
  if (v < min || v > max) fail(`${path}: خارج النطاق ${min}..${max}`);
  return v;
}
function int(v: unknown, path: string, min: number, max: number): number {
  const n = num(v, path, min, max);
  if (!Number.isInteger(n)) fail(`${path}: متوقع عدد صحيح`);
  return n;
}
function bool(v: unknown, path: string): boolean {
  if (typeof v !== 'boolean') fail(`${path}: متوقع منطقي`);
  return v;
}
function str(v: unknown, path: string, max = 512, allowEmpty = false): string {
  if (typeof v !== 'string') fail(`${path}: متوقع نص`);
  if (!allowEmpty && v.length === 0) fail(`${path}: لا يجوز أن يكون فارغاً`);
  if (v.length > max) fail(`${path}: نص طويل جداً`);
  if (v.includes('\0')) fail(`${path}: بايت NUL ممنوع`);
  return v;
}
function color(v: unknown, path: string): string {
  const s = str(v, path, 16);
  if (!COLOR_RE.test(s)) fail(`${path}: متوقع لون #rrggbb`);
  return s.toLowerCase();
}
function uuid(v: unknown, path: string): string {
  const s = str(v, path, 36);
  if (!UUID_RE.test(s)) fail(`${path}: متوقع UUID`);
  return s;
}
function oneOf<T extends string>(v: unknown, path: string, values: readonly T[]): T {
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) {
    fail(`${path}: متوقع واحداً من ${values.join('|')}`);
  }
  return v as T;
}

function validateBorder(v: unknown, path: string): TileBorder {
  const o = obj(v, path, ['widthPx', 'color', 'opacity']);
  return {
    widthPx: num(o.widthPx, `${path}.widthPx`, 0, 200),
    color: color(o.color, `${path}.color`),
    opacity: num(o.opacity, `${path}.opacity`, 0, 1),
  };
}
function validateShadow(v: unknown, path: string): TileShadow {
  const o = obj(v, path, ['enabled', 'color', 'opacity', 'blurPx', 'offsetXPx', 'offsetYPx']);
  return {
    enabled: bool(o.enabled, `${path}.enabled`),
    color: color(o.color, `${path}.color`),
    opacity: num(o.opacity, `${path}.opacity`, 0, 1),
    blurPx: num(o.blurPx, `${path}.blurPx`, 0, 400),
    offsetXPx: num(o.offsetXPx, `${path}.offsetXPx`, -400, 400),
    offsetYPx: num(o.offsetYPx, `${path}.offsetYPx`, -400, 400),
  };
}
function validateStyle(v: unknown, path: string): TileStyle {
  const o = obj(v, path, ['border', 'radiusPx', 'shadow', 'backgroundColor', 'backgroundOpacity']);
  return {
    border: validateBorder(o.border, `${path}.border`),
    radiusPx: num(o.radiusPx, `${path}.radiusPx`, 0, 1000),
    shadow: validateShadow(o.shadow, `${path}.shadow`),
    backgroundColor: color(o.backgroundColor, `${path}.backgroundColor`),
    backgroundOpacity: num(o.backgroundOpacity, `${path}.backgroundOpacity`, 0, 1),
  };
}
function validateContentTransform(v: unknown, path: string): TileContentTransform {
  const o = obj(v, path, ['fit', 'scale', 'offsetX', 'offsetY', 'rotationDeg', 'crop']);
  const c = obj(o.crop, `${path}.crop`, ['x', 'y', 'w', 'h']);
  const crop: TileCrop = {
    x: num(c.x, `${path}.crop.x`, 0, 0.99),
    y: num(c.y, `${path}.crop.y`, 0, 0.99),
    w: num(c.w, `${path}.crop.w`, 0.01, 1),
    h: num(c.h, `${path}.crop.h`, 0.01, 1),
  };
  if (crop.x + crop.w > 1.001 || crop.y + crop.h > 1.001) {
    fail(`${path}.crop: يتجاوز حدود المصدر`);
  }
  return {
    fit: oneOf(o.fit, `${path}.fit`, ['cover', 'contain', 'stretch'] as const),
    scale: num(o.scale, `${path}.scale`, 0.05, 20),
    offsetX: num(o.offsetX, `${path}.offsetX`, -2, 2),
    offsetY: num(o.offsetY, `${path}.offsetY`, -2, 2),
    rotationDeg: num(o.rotationDeg, `${path}.rotationDeg`, -3600, 3600),
    crop,
  };
}
function validateTextStyleTile(v: unknown, path: string): TextStyle {
  const o = obj(v, path, ['fontFamily', 'fontSize', 'fontWeight', 'color', 'direction',
    'align', 'lineHeight', 'boxWidth', 'boxHeight', 'strokeColor', 'strokeWidth',
    'shadowColor', 'shadowBlur', 'shadowOffsetX', 'shadowOffsetY',
    'backgroundColor', 'backgroundOpacity', 'padding', 'cornerRadius', 'filters',
    'letterSpacingEm']);
  const family = str(o.fontFamily, `${path}.fontFamily`, 128);
  if (/[<>"'\\;{}()]/.test(family)) fail(`${path}.fontFamily: اسم خط غير آمن`);
  const weight = int(o.fontWeight, `${path}.fontWeight`, 400, 900);
  if (![400, 500, 700, 800, 900].includes(weight)) fail(`${path}.fontWeight: متوقع 400/500/700/800/900`);
  if (o.filters !== undefined) {
    const errs = validateTextFilters(o.filters);
    if (errs.length) fail(`${path}.filters: ${errs[0]}`);
  }
  return {
    fontFamily: family,
    fontSize: num(o.fontSize, `${path}.fontSize`, 8, 800),
    fontWeight: weight as 400 | 500 | 700 | 800 | 900,
    color: color(o.color, `${path}.color`),
    direction: oneOf(o.direction, `${path}.direction`, ['rtl', 'ltr'] as const),
    align: oneOf(o.align, `${path}.align`, ['start', 'center', 'end'] as const),
    lineHeight: num(o.lineHeight, `${path}.lineHeight`, 0.8, 3),
    boxWidth: num(o.boxWidth, `${path}.boxWidth`, 40, 16384),
    boxHeight: num(o.boxHeight, `${path}.boxHeight`, 20, 16384),
    strokeColor: color(o.strokeColor, `${path}.strokeColor`),
    strokeWidth: num(o.strokeWidth, `${path}.strokeWidth`, 0, 60),
    shadowColor: color(o.shadowColor, `${path}.shadowColor`),
    shadowBlur: num(o.shadowBlur, `${path}.shadowBlur`, 0, 200),
    shadowOffsetX: num(o.shadowOffsetX, `${path}.shadowOffsetX`, -200, 200),
    shadowOffsetY: num(o.shadowOffsetY, `${path}.shadowOffsetY`, -200, 200),
    backgroundColor: color(o.backgroundColor, `${path}.backgroundColor`),
    backgroundOpacity: num(o.backgroundOpacity, `${path}.backgroundOpacity`, 0, 1),
    padding: num(o.padding, `${path}.padding`, 0, 400),
    cornerRadius: num(o.cornerRadius, `${path}.cornerRadius`, 0, 400),
    ...(o.filters !== undefined
      ? { filters: normalizeTextFilters(o.filters as never) } : {}),
    ...(o.letterSpacingEm !== undefined
      ? { letterSpacingEm: num(o.letterSpacingEm, `${path}.letterSpacingEm`, -0.05, 0.5) }
      : {}),
  };
}
function validateBackgroundTile(v: unknown, path: string): BackgroundStyle {
  const o = obj(v, path, ['type', 'color1', 'color2', 'angle', 'procedural', 'background52']);
  let background52: BackgroundStyle['background52'];
  if (o.background52 !== undefined) {
    const b = obj(o.background52, `${path}.background52`,
      ['kind', 'colors', 'scale', 'opacity', 'seed', 'animate']);
    try { background52 = validateBackground52(b); }
    catch (e) { fail(`${path}.background52: ${e instanceof Error ? e.message : 'غير صالح'}`); }
  }
  return {
    type: oneOf(o.type, `${path}.type`, ['solid', 'gradient'] as const),
    color1: color(o.color1, `${path}.color1`),
    color2: color(o.color2, `${path}.color2`),
    angle: num(o.angle, `${path}.angle`, -360, 360),
    ...(o.procedural !== undefined
      ? { procedural: validateBackgroundStyle51(o.procedural) } : {}),
    ...(background52 ? { background52 } : {}),
  };
}
function validateContent(v: unknown, path: string): TileContent {
  if (!isObj(v)) fail(`${path}: متوقع كائن محتوى`);
  const type = oneOf(v.type, `${path}.type`,
    ['empty', 'media', 'text', 'color', 'motion', 'background'] as const);
  switch (type) {
    case 'empty': {
      obj(v, path, ['type']);
      return { type: 'empty' };
    }
    case 'media': {
      const o = obj(v, path, ['type', 'mediaId', 'sourceInFrames', 'speed',
        'muted', 'gainDb', 'pan', 'loop', 'transform']);
      return {
        type: 'media',
        mediaId: uuid(o.mediaId, `${path}.mediaId`),
        sourceInFrames: int(o.sourceInFrames, `${path}.sourceInFrames`, 0, 100_000_000),
        speed: num(o.speed, `${path}.speed`, 0.05, 20),
        muted: bool(o.muted, `${path}.muted`),
        gainDb: num(o.gainDb, `${path}.gainDb`, -96, 24),
        pan: num(o.pan, `${path}.pan`, -1, 1),
        loop: bool(o.loop, `${path}.loop`),
        transform: validateContentTransform(o.transform, `${path}.transform`),
      };
    }
    case 'text': {
      const o = obj(v, path, ['type', 'text', 'textStyle', 'transform']);
      return {
        type: 'text',
        text: str(o.text, `${path}.text`, 10000, true),
        textStyle: validateTextStyleTile(o.textStyle, `${path}.textStyle`),
        transform: validateContentTransform(o.transform, `${path}.transform`),
      };
    }
    case 'color': {
      const o = obj(v, path, ['type', 'color', 'color2', 'angleDeg']);
      return {
        type: 'color',
        color: color(o.color, `${path}.color`),
        ...(o.color2 !== undefined ? { color2: color(o.color2, `${path}.color2`) } : {}),
        ...(o.angleDeg !== undefined
          ? { angleDeg: num(o.angleDeg, `${path}.angleDeg`, -360, 360) } : {}),
      };
    }
    case 'motion': {
      const o = obj(v, path, ['type', 'motion', 'transform',
        'speed', 'direction', 'opacity']);
      let motion: MotionStyle;
      try { motion = validateMotionStyle(o.motion); }
      catch (e) { fail(`${path}.motion: ${e instanceof Error ? e.message : 'غير صالح'}`); }
      return {
        type: 'motion', motion: motion!,
        transform: validateContentTransform(o.transform, `${path}.transform`),
        ...(o.speed !== undefined
          ? { speed: num(o.speed, `${path}.speed`, 0.05, 20) } : {}),
        ...(o.direction !== undefined
          ? { direction: oneOf(o.direction, `${path}.direction`,
            ['normal', 'reverse'] as const) } : {}),
        ...(o.opacity !== undefined
          ? { opacity: num(o.opacity, `${path}.opacity`, 0, 1) } : {}),
      };
    }
    case 'background': {
      const o = obj(v, path, ['type', 'background', 'transform']);
      return {
        type: 'background',
        background: validateBackgroundTile(o.background, `${path}.background`),
        transform: validateContentTransform(o.transform, `${path}.transform`),
      };
    }
    default: return fail(`${path}.type: غير مدعوم`);
  }
}
const ANIM_PRESETS: readonly TileAnimPreset[] = [
  'none', 'fade', 'slide-left', 'slide-right', 'slide-up', 'slide-down',
  'zoom-in', 'zoom-out', 'spin-in', 'drop', 'bounce', 'shake', 'pulse',
];
function validateAnimSide(v: unknown, path: string): TileAnimationSide {
  const o = obj(v, path, ['preset', 'startFrame', 'durationFrames', 'easing']);
  return {
    preset: oneOf(o.preset, `${path}.preset`, ANIM_PRESETS),
    startFrame: int(o.startFrame, `${path}.startFrame`, 0, 1_000_000),
    durationFrames: int(o.durationFrames, `${path}.durationFrames`, 0, 1_000_000),
    easing: oneOf(o.easing, `${path}.easing`,
      ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'back', 'bounce'] as const),
  };
}
function validateTileKeyframes(v: unknown, path: string): TileKeyframes {
  const o = obj(v, path, [...TILE_ANIM_PROPS]);
  const ranges: Record<TileAnimProp, [number, number]> = {
    x: [-1, 2], y: [-1, 2], w: [0.001, 2], h: [0.001, 2],
    opacity: [0, 1], rotation: [-3600, 3600], scale: [0.01, 20],
    contentScale: [0.05, 20], contentOffsetX: [-2, 2], contentOffsetY: [-2, 2],
  };
  const out: TileKeyframes = {};
  for (const prop of TILE_ANIM_PROPS) {
    if (o[prop] === undefined) continue;
    if (!Array.isArray(o[prop]) || (o[prop] as unknown[]).length > 10000) {
      fail(`${path}.${prop}: مسار كي فريم كبير جداً أو غير صالح`);
    }
    const result = validateTrack(o[prop] as KeyframeTrack, {
      maxFrame: 1_000_000, maxKeyframes: 10000,
    });
    if (!result.valid) fail(`${path}.${prop}: ${result.errors[0] ?? 'غير صالح'}`);
    const track = clone(o[prop]) as KeyframeTrack;
    for (const [i, kf] of track.entries()) {
      obj(kf, `${path}.${prop}[${i}]`, ['frame', 'value', 'easing', 'bezier', 'spatial']);
      if (typeof kf.value !== 'number') {
        fail(`${path}.${prop}: قيم كي فريم البلاطة أرقام مفردة`);
      }
      const [lo, hi] = ranges[prop];
      if (kf.value < lo || kf.value > hi) {
        fail(`${path}.${prop}[${i}].value: خارج النطاق ${lo}..${hi}`);
      }
      if (kf.spatial !== undefined) {
        fail(`${path}.${prop}[${i}].spatial: مقابض مكانية للموضع فقط`);
      }
    }
    if (track.length > 0) out[prop] = track;
  }
  return out;
}
function validateTile(v: unknown, path: string): Tile {
  const o = obj(v, path, ['id', 'name', 'rect', 'z', 'locked', 'hidden', 'opacity',
    'rotationDeg', 'scale', 'border', 'radiusPx', 'shadow', 'backgroundColor',
    'backgroundOpacity', 'content', 'startOffsetFrames', 'durationFrames',
    'animation', 'keyframes']);
  const r = obj(o.rect, `${path}.rect`, ['x', 'y', 'w', 'h']);
  const tile: Tile = {
    id: uuid(o.id, `${path}.id`),
    name: str(o.name, `${path}.name`, 256),
    rect: {
      x: num(r.x, `${path}.rect.x`, -1, 2),
      y: num(r.y, `${path}.rect.y`, -1, 2),
      w: num(r.w, `${path}.rect.w`, 0.001, 2),
      h: num(r.h, `${path}.rect.h`, 0.001, 2),
    },
    z: num(o.z, `${path}.z`, -1000, 1000),
    locked: bool(o.locked, `${path}.locked`),
    hidden: bool(o.hidden, `${path}.hidden`),
    opacity: num(o.opacity, `${path}.opacity`, 0, 1),
    rotationDeg: num(o.rotationDeg, `${path}.rotationDeg`, -3600, 3600),
    scale: num(o.scale, `${path}.scale`, 0.01, 20),
    content: validateContent(o.content, `${path}.content`),
    startOffsetFrames: int(o.startOffsetFrames, `${path}.startOffsetFrames`, 0, 1_000_000),
  };
  if (o.border !== undefined) tile.border = validateBorder(o.border, `${path}.border`);
  if (o.radiusPx !== undefined) tile.radiusPx = num(o.radiusPx, `${path}.radiusPx`, 0, 1000);
  if (o.shadow !== undefined) tile.shadow = validateShadow(o.shadow, `${path}.shadow`);
  if (o.backgroundColor !== undefined) {
    tile.backgroundColor = color(o.backgroundColor, `${path}.backgroundColor`);
  }
  if (o.backgroundOpacity !== undefined) {
    tile.backgroundOpacity = num(o.backgroundOpacity, `${path}.backgroundOpacity`, 0, 1);
  }
  if (o.durationFrames !== undefined) {
    tile.durationFrames = int(o.durationFrames, `${path}.durationFrames`, 1, 1_000_000);
  }
  if (o.animation !== undefined) {
    const a = obj(o.animation, `${path}.animation`, ['in', 'out']);
    tile.animation = {
      in: validateAnimSide(a.in, `${path}.animation.in`),
      ...(a.out !== undefined
        ? { out: validateAnimSide(a.out, `${path}.animation.out`) } : {}),
    };
  }
  if (o.keyframes !== undefined) {
    const keyframes = validateTileKeyframes(o.keyframes, `${path}.keyframes`);
    if (Object.keys(keyframes).length > 0) tile.keyframes = keyframes;
  }
  return tile;
}

/** Strict validation + normalization of untrusted tile-composer data. */
export function validateTileComposer(v: unknown, path = 'tileComposer'): TileComposer {
  const o = obj(v, path, ['tiles', 'gap', 'backgroundColor', 'backgroundOpacity',
    'style', 'templateId']);
  if (!Array.isArray(o.tiles) || o.tiles.length < 1
    || o.tiles.length > TILE_LIMITS.maxTiles) {
    fail(`${path}.tiles: يجب أن تكون 1..${TILE_LIMITS.maxTiles} بلاطة`);
  }
  const tiles = (o.tiles as unknown[]).map((t, i) => validateTile(t, `${path}.tiles[${i}]`));
  const ids = new Set<string>();
  for (const tile of tiles) {
    if (ids.has(tile.id)) fail(`${path}.tiles: معرّف بلاطة مكرر ${tile.id}`);
    ids.add(tile.id);
  }
  return {
    tiles,
    gap: num(o.gap, `${path}.gap`, 0, TILE_LIMITS.maxGap),
    backgroundColor: color(o.backgroundColor, `${path}.backgroundColor`),
    backgroundOpacity: num(o.backgroundOpacity, `${path}.backgroundOpacity`, 0, 1),
    style: validateStyle(o.style, `${path}.style`),
    ...(o.templateId !== undefined
      ? { templateId: str(o.templateId, `${path}.templateId`, 128) } : {}),
  };
}

/** Personal tile template file format (export/import/reuse). */
export interface TileTemplateFile {
  format: 'youspro-tile-template';
  version: 1;
  name: string;
  composer: TileComposer;
}
export function serializeTileTemplate(name: string, composer: TileComposer): string {
  const file: TileTemplateFile = {
    format: 'youspro-tile-template', version: 1, name,
    composer: validateTileComposer(clone(composer)),
  };
  return JSON.stringify(file, null, 2);
}
export function parseTileTemplate(raw: string): TileTemplateFile {
  if (raw.length > 2_000_000) fail('ملف قالب البلاطات كبير جداً');
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { fail('ملف قالب البلاطات ليس JSON صالحاً'); }
  const o = obj(parsed, 'tileTemplate', ['format', 'version', 'name', 'composer']);
  if (o.format !== 'youspro-tile-template' || o.version !== 1) {
    fail('صيغة قالب البلاطات غير مدعومة');
  }
  return {
    format: 'youspro-tile-template', version: 1,
    name: str(o.name, 'tileTemplate.name', 128),
    composer: validateTileComposer(o.composer, 'tileTemplate.composer'),
  };
}

/**
 * Split a composer at a composer-local frame (timeline blade): the right
 * half's tile timing, media start points, animation windows and keyframe
 * tracks are re-based so both halves reproduce the original exactly.
 */
export function splitTileComposerAt(
  composer: TileComposer, cutLocal: number,
): { left: TileComposer; right: TileComposer } {
  const left = clone(composer);
  const right = clone(composer);
  for (const tile of right.tiles) {
    const originalOffset = tile.startOffsetFrames;
    const tileLocalAtCut = cutLocal - originalOffset;
    if (tile.content.type === 'media' && tileLocalAtCut > 0) {
      tile.content.sourceInFrames += Math.round(tileLocalAtCut * tile.content.speed);
    }
    if (tile.durationFrames !== undefined) {
      tile.durationFrames = Math.max(1, tile.durationFrames - Math.max(0, tileLocalAtCut));
    }
    tile.startOffsetFrames = Math.max(0, tile.startOffsetFrames - cutLocal);
    if (tile.animation) {
      const shiftSide = (side: TileAnimationSide): TileAnimationSide => {
        const localStart = side.startFrame;
        const elapsed = cutLocal - (originalOffset + localStart);
        if (elapsed >= side.durationFrames && side.durationFrames > 0) {
          return { ...side, preset: 'none', startFrame: 0, durationFrames: 1 };
        }
        return {
          ...side,
          startFrame: Math.max(0, localStart - Math.max(0, tileLocalAtCut)),
          durationFrames: Math.max(1,
            side.durationFrames - Math.max(0, elapsed)),
        };
      };
      tile.animation = {
        in: shiftSide(tile.animation.in),
        ...(tile.animation.out ? { out: shiftSide(tile.animation.out) } : {}),
      };
    }
    if (tile.keyframes) {
      const next: TileKeyframes = {};
      for (const prop of TILE_ANIM_PROPS) {
        const track = tile.keyframes[prop];
        if (!track || track.length === 0) continue;
        const shifted = track
          .filter((kf) => kf.frame >= tileLocalAtCut)
          .map((kf) => ({ ...clone(kf), frame: kf.frame - Math.max(0, tileLocalAtCut) }));
        // Preserve the value at the cut when the track started earlier.
        if (tileLocalAtCut > 0 && track[0]!.frame < tileLocalAtCut) {
          const value = evaluateTrack(track, tileLocalAtCut, 0,
            { angular: prop === 'rotation' });
          shifted.unshift({ frame: 0, value, easing: 'bezier' });
        }
        if (shifted.length > 0) next[prop] = shifted;
      }
      if (Object.keys(next).length > 0) tile.keyframes = next;
      else delete tile.keyframes;
    }
  }
  return { left, right };
}
