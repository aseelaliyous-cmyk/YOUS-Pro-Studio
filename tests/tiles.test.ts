// Advanced Tile Composer: geometry, animation, validation, scene
// expansion, audio collection, project round-trip and preferences.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultTextStyle, newId } from '../src/core/model.js';
import { addClip, splitClip, updateClipProps } from '../src/core/timeline.js';
import { validateProject } from '../src/core/validate.js';
import {
  collectAudioSegments, evaluateScene,
} from '../src/core/scene.js';
import {
  TILE_TEMPLATE_CATALOG, alignTiles, defaultTileContentTransform,
  distributeTiles, dragTileEdge, duplicateTile, effectiveTileRect,
  equalizeTiles, evaluateTile, hitTestTile, makeTile, makeTileComposer,
  mergeTiles, parseTileTemplate, resizeTileRect, retileComposer,
  serializeTileTemplate, snapTileRect, splitTile, tileAnimationAt,
  tileContentDraw, tileCountRects, tileGridRects, tileSourceFrame,
  tileStyleOf, tileTemplateRects, validateTileComposer,
  type Tile, type TileComposer, type TileContent,
} from '../src/core/tiles.js';
import {
  defaultPreferences, deleteTileTemplate, saveTileTemplate,
  validatePreferences,
} from '../src/core/preferences.js';
import { makeAsset, makeFixture } from './helpers.js';

const approx = (a: number, b: number, eps = 1e-9): void =>
  assert.ok(Math.abs(a - b) < eps, `expected ${b}, got ${a}`);

function mediaContent(mediaId: string, over: Partial<Extract<TileContent, { type: 'media' }>> = {}): TileContent {
  return {
    type: 'media', mediaId, sourceInFrames: 0, speed: 1, muted: false,
    gainDb: 0, pan: 0, loop: false,
    transform: defaultTileContentTransform(), ...over,
  };
}
function gridTiles(cols: number, rows: number): Tile[] {
  return tileGridRects(cols, rows)
    .map((rect, i) => makeTile(newId(), `بلاطة ${i + 1}`, rect, i));
}
function composerOf(tiles: Tile[]): TileComposer {
  const c = makeTileComposer(tiles);
  c.gap = 0;
  return c;
}

// ------------------------------------------------------------ templates

test('tiles: catalog templates cover 2/4/6/9/16 and unequal splits', () => {
  const counts = new Map(TILE_TEMPLATE_CATALOG.map((e) => [e.id, e.cellCount]));
  assert.equal(counts.get('tiles-2-side'), 2);
  assert.equal(counts.get('tiles-4-grid'), 4);
  assert.equal(counts.get('tiles-6-grid'), 6);
  assert.equal(counts.get('tiles-9-grid'), 9);
  assert.equal(counts.get('tiles-16-grid'), 16);
  for (const entry of TILE_TEMPLATE_CATALOG) {
    const rects = tileTemplateRects(entry.id);
    assert.equal(rects.length, entry.cellCount, entry.id);
    for (const r of rects) {
      assert.ok(r.w > 0 && r.h > 0 && r.x >= 0 && r.y >= 0, entry.id);
      assert.ok(r.x + r.w <= 1 + 1e-9 && r.y + r.h <= 1 + 1e-9, entry.id);
    }
  }
  const big = tileTemplateRects('tiles-big-left-4');
  assert.ok(big[0]!.w > big[1]!.w * 2, 'main tile is much wider');
  assert.throws(() => tileTemplateRects('nope'));
});

test('tiles: custom count 1..25 covers the frame, rejects outside', () => {
  for (const n of [1, 2, 3, 5, 7, 9, 13, 16, 20, 25]) {
    const rects = tileCountRects(n);
    assert.equal(rects.length, n);
    const area = rects.reduce((s, r) => s + r.w * r.h, 0);
    approx(area, 1, 1e-9);
  }
  assert.throws(() => tileCountRects(0));
  assert.throws(() => tileCountRects(26));
  assert.throws(() => tileCountRects(2.5));
});

test('tiles: retile keeps content by order and reports dropped', () => {
  const tiles = gridTiles(3, 3);
  tiles.forEach((t, i) => { t.content = { type: 'color', color: `#00000${i}` }; });
  const smaller = retileComposer(composerOf(tiles), tileGridRects(2, 2), newId);
  assert.equal(smaller.dropped, 5);
  assert.equal(smaller.composer.tiles.length, 4);
  assert.deepEqual(
    smaller.composer.tiles.map((t) => (t.content as { color: string }).color),
    ['#000000', '#000001', '#000002', '#000003']);
  const bigger = retileComposer(smaller.composer, tileGridRects(3, 3), newId);
  assert.equal(bigger.dropped, 0);
  assert.equal(bigger.composer.tiles.length, 9);
  assert.equal(bigger.composer.tiles[8]!.content.type, 'empty');
});

test('tiles: gap zero touches, gap insets every side by half', () => {
  const rect = { x: 0, y: 0, w: 0.5, h: 0.5 };
  assert.deepEqual(effectiveTileRect(rect, 0), rect);
  const g = effectiveTileRect(rect, 0.02);
  approx(g.x, 0.01); approx(g.y, 0.01); approx(g.w, 0.48); approx(g.h, 0.48);
});

// ------------------------------------------------------------- geometry

test('tiles: split one tile leaves the others untouched', () => {
  const tiles = gridTiles(2, 2);
  const before = JSON.parse(JSON.stringify(tiles)) as Tile[];
  const out = splitTile(tiles, tiles[0]!.id, 'vertical', newId);
  assert.equal(out.length, 5);
  const halves = out.filter((t) => t.rect.y === 0 && t.rect.h === 0.5
    && t.rect.x < 0.5);
  assert.equal(halves.length, 2);
  approx(halves[0]!.rect.w + halves[1]!.rect.w, 0.5);
  for (const t of out.slice(2)) {
    const orig = before.find((b) => b.id === t.id)!;
    assert.deepEqual(t.rect, orig.rect);
  }
  const locked = gridTiles(2, 1);
  locked[0]!.locked = true;
  assert.throws(() => splitTile(locked, locked[0]!.id, 'vertical', newId), /مقفلة/);
  const tiny = [makeTile(newId(), 'صغيرة', { x: 0, y: 0, w: 0.03, h: 1 }, 0)];
  assert.throws(() => splitTile(tiny, tiny[0]!.id, 'vertical', newId));
});

test('tiles: merge adjacent tiles, reject non-adjacent', () => {
  const tiles = gridTiles(2, 2);
  const merged = mergeTiles(tiles, tiles[0]!.id, tiles[1]!.id);
  assert.equal(merged.length, 3);
  const top = merged.find((t) => t.id === tiles[0]!.id)!;
  assert.deepEqual(top.rect, { x: 0, y: 0, w: 1, h: 0.5 });
  assert.throws(() => mergeTiles(tiles, tiles[0]!.id, tiles[3]!.id));
});

test('tiles: dragging a shared grid edge moves the whole line', () => {
  const tiles = gridTiles(3, 3);
  const out = dragTileEdge(tiles, tiles[0]!.id, 'right', 0.1);
  // Column 0 widens, column 1 narrows, column 2 untouched — all rows.
  for (let r = 0; r < 3; r++) {
    approx(out[r * 3]!.rect.w, 1 / 3 + 0.1);
    approx(out[r * 3 + 1]!.rect.x, 1 / 3 + 0.1);
    approx(out[r * 3 + 1]!.rect.w, 1 / 3 - 0.1);
    approx(out[r * 3 + 2]!.rect.x, 2 / 3);
  }
  // Clamped at minimum size.
  const clamped = dragTileEdge(tiles, tiles[0]!.id, 'right', 0.9);
  assert.ok(clamped[1]!.rect.w >= 0.02 - 1e-9);
  const locked = gridTiles(2, 1);
  locked[1]!.locked = true;
  assert.throws(() => dragTileEdge(locked, locked[0]!.id, 'right', 0.1), /مقفلة/);
});

test('tiles: resize preserves aspect with Shift semantics', () => {
  const rect = { x: 0, y: 0, w: 0.5, h: 0.5 };
  const free = resizeTileRect(rect, 'se', 0.1, 0.02, false, 16 / 9);
  approx(free.w, 0.6); approx(free.h, 0.52);
  const kept = resizeTileRect(rect, 'se', 0.1, 0.02, true, 16 / 9);
  // Pixel aspect (w*16/9)/h stays constant.
  approx((kept.w * (16 / 9)) / kept.h, (0.5 * (16 / 9)) / 0.5, 1e-9);
});

test('tiles: snap, align, distribute, equalize', () => {
  const snapped = snapTileRect(
    { x: 0.495, y: 0.01, w: 0.25, h: 0.25 }, []);
  approx(snapped.x, 0.5); approx(snapped.y, 0);
  const tiles = gridTiles(3, 1);
  tiles[1]!.rect.y = 0.2; tiles[2]!.rect.y = 0.1;
  const aligned = alignTiles(tiles, tiles.map((t) => t.id), 'top');
  assert.ok(aligned.every((t) => t.rect.y === 0));
  const spread = gridTiles(3, 1);
  spread[1]!.rect.x = 0.4;
  const dist = distributeTiles(spread, spread.map((t) => t.id), 'x');
  const gaps = [dist[1]!.rect.x - (dist[0]!.rect.x + dist[0]!.rect.w),
    dist[2]!.rect.x - (dist[1]!.rect.x + dist[1]!.rect.w)];
  approx(gaps[0]!, gaps[1]!, 1e-9);
  const uneven = gridTiles(2, 1);
  uneven[0]!.rect.w = 0.7; uneven[1]!.rect.w = 0.3;
  const eq = equalizeTiles(uneven, uneven.map((t) => t.id));
  approx(eq[0]!.rect.w, 0.5); approx(eq[1]!.rect.w, 0.5);
  assert.throws(() => distributeTiles(uneven, uneven.map((t) => t.id), 'x'));
});

test('tiles: duplicate and hit test respect z-order and hidden', () => {
  const tiles = tileTemplateRects('tiles-pip')
    .map((rect, i) => makeTile(newId(), `ب${i}`, rect, i));
  const hit = hitTestTile(tiles, { x: 0.8, y: 0.8 });
  assert.equal(hit!.id, tiles[1]!.id, 'pip window is on top');
  tiles[1]!.hidden = true;
  assert.equal(hitTestTile(tiles, { x: 0.8, y: 0.8 })!.id, tiles[0]!.id);
  const dup = duplicateTile(tiles, tiles[0]!.id, newId);
  assert.equal(dup.tiles.length, 3);
  assert.equal(dup.tiles.find((t) => t.id === dup.newId)!.locked, false);
});

// ------------------------------------------------------------ animation

test('tiles: entrance presets, easing, exit mirror, shake and pulse', () => {
  const tile = makeTile(newId(), 'ب', { x: 0.5, y: 0, w: 0.5, h: 1 }, 0);
  tile.animation = {
    in: { preset: 'slide-right', startFrame: 0, durationFrames: 30, easing: 'linear' },
  };
  assert.ok(tileAnimationAt(tile, 0).dx > 0.4, 'starts off right');
  approx(tileAnimationAt(tile, 30).dx, 0);
  tile.animation = {
    in: { preset: 'fade', startFrame: 10, durationFrames: 20, easing: 'ease-in' },
    out: { preset: 'fade', startFrame: 80, durationFrames: 20, easing: 'linear' },
  };
  approx(tileAnimationAt(tile, 10).opacityMul, 0);
  approx(tileAnimationAt(tile, 30).opacityMul, 1);
  approx(tileAnimationAt(tile, 90).opacityMul, 0.5, 1e-9);
  tile.animation = {
    in: { preset: 'shake', startFrame: 0, durationFrames: 60, easing: 'linear' },
  };
  const shaken = [5, 10, 15, 20].map((f) => tileAnimationAt(tile, f).dx);
  assert.ok(shaken.some((d) => Math.abs(d) > 0.001), 'shake moves');
  tile.animation = {
    in: { preset: 'pulse', startFrame: 0, durationFrames: 60, easing: 'linear' },
  };
  assert.ok([7, 15, 22].some((f) => tileAnimationAt(tile, f).scaleMul !== 1));
  tile.animation = {
    in: { preset: 'spin-in', startFrame: 0, durationFrames: 30, easing: 'bounce' },
  };
  assert.ok(tileAnimationAt(tile, 0).rotationDeg < -100);
  approx(tileAnimationAt(tile, 30).rotationDeg, 0, 1e-6);
});

test('tiles: keyframes drive rect, opacity, rotation, content', () => {
  const tile = makeTile(newId(), 'ب', { x: 0, y: 0, w: 0.5, h: 0.5 }, 0,
    mediaContent(newId()));
  tile.keyframes = {
    x: [{ frame: 0, value: 0, easing: 'linear' }, { frame: 60, value: 0.5, easing: 'linear' }],
    opacity: [{ frame: 0, value: 0, easing: 'linear' }, { frame: 60, value: 1, easing: 'linear' }],
    rotation: [{ frame: 0, value: 0, easing: 'linear' }, { frame: 60, value: 90, easing: 'linear' }],
    contentScale: [{ frame: 0, value: 1, easing: 'linear' }, { frame: 60, value: 2, easing: 'linear' }],
    contentOffsetX: [{ frame: 0, value: 0, easing: 'linear' }, { frame: 60, value: 0.2, easing: 'linear' }],
  };
  const composer = composerOf([tile]);
  const mid = evaluateTile(composer, tile, 30);
  approx(mid.rect.x, 0.25); approx(mid.opacity, 0.5);
  approx(mid.rotationDeg, 45);
  approx(mid.contentTransform!.scale, 1.5);
  approx(mid.contentTransform!.offsetX, 0.1);
  // Timing window.
  tile.startOffsetFrames = 10;
  tile.durationFrames = 20;
  assert.equal(evaluateTile(composer, tile, 5).visible, false);
  assert.equal(evaluateTile(composer, tile, 15).visible, true);
  assert.equal(evaluateTile(composer, tile, 35).visible, false);
  tile.hidden = true;
  assert.equal(evaluateTile(composer, tile, 15).visible, false);
});

// -------------------------------------------------------------- content

test('tiles: content fit cover/contain/stretch with crop and offset', () => {
  const base = defaultTileContentTransform();
  const cover = tileContentDraw(640, 360, 1920, 1080, base);
  approx(cover.dw, 640); approx(cover.dh, 360);
  const tall = tileContentDraw(640, 360, 1080, 1920, base);
  approx(tall.dw, 640); assert.ok(tall.dh > 360, 'cover overflows vertically');
  const contain = tileContentDraw(640, 360, 1080, 1920,
    { ...base, fit: 'contain' });
  approx(contain.dh, 360); assert.ok(contain.dw < 640);
  const cropped = tileContentDraw(640, 360, 1920, 1080,
    { ...base, crop: { x: 0.25, y: 0, w: 0.5, h: 1 } });
  approx(cropped.sx, 480); approx(cropped.sw, 960);
  const moved = tileContentDraw(640, 360, 1920, 1080,
    { ...base, scale: 2, offsetX: 0.1 });
  approx(moved.dw, 1280);
  approx(moved.dx, (640 - 1280) / 2 + 64);
});

test('tiles: source frame honours start point, speed, loop, clamp', () => {
  const content = mediaContent(newId(), { sourceInFrames: 100, speed: 2 }) as
    Extract<TileContent, { type: 'media' }>;
  approx(tileSourceFrame(content, 10, 1000), 120);
  approx(tileSourceFrame(content, 10000, 1000), 999.999, 1e-6);
  const looping = { ...content, loop: true };
  // span 900 from 100: 100 + (20000 mod 900) = 100 + 200
  approx(tileSourceFrame(looping, 10000, 1000), 300);
});

test('tiles: per-tile style overrides inherit the composer style', () => {
  const tile = makeTile(newId(), 'ب', { x: 0, y: 0, w: 1, h: 1 }, 0);
  const composer = composerOf([tile]);
  composer.style.border = { widthPx: 4, color: '#ff0000', opacity: 0.5 };
  composer.style.radiusPx = 12;
  assert.equal(tileStyleOf(composer, tile).border.widthPx, 4);
  tile.border = { widthPx: 1, color: '#00ff00', opacity: 1 };
  const resolved = tileStyleOf(composer, tile);
  assert.equal(resolved.border.widthPx, 1);
  assert.equal(resolved.radiusPx, 12, 'radius still inherited');
});

// ----------------------------------------------------------- validation

test('tiles: strict validation rejects hostile and malformed composers', () => {
  const good = composerOf(gridTiles(2, 2));
  assert.deepEqual(validateTileComposer(JSON.parse(JSON.stringify(good))), good);
  const bad = (mutate: (c: Record<string, unknown>) => void): void => {
    const c = JSON.parse(JSON.stringify(good)) as Record<string, unknown>;
    mutate(c);
    assert.throws(() => validateTileComposer(c));
  };
  bad((c) => { c.extra = 1; });
  bad((c) => { (c.tiles as unknown[]).length = 0; });
  bad((c) => { c.gap = 0.5; });
  bad((c) => { c.backgroundColor = 'red'; });
  bad((c) => {
    (c.tiles as Record<string, unknown>[])[0]!.id = 'not-a-uuid';
  });
  bad((c) => {
    ((c.tiles as Record<string, unknown>[])[0]!.rect as Record<string, unknown>).w = 0;
  });
  bad((c) => {
    (c.tiles as Record<string, unknown>[])[0]!.content = { type: 'media' };
  });
  bad((c) => {
    (c.tiles as Record<string, unknown>[])[0]!.keyframes = {
      x: [{ frame: 0, value: 99, easing: 'linear' }],
    };
  });
  const hostile = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
  assert.throws(() => validateTileComposer(hostile));
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('tiles: template file export/import round-trip and rejection', () => {
  const composer = composerOf(gridTiles(3, 2));
  composer.gap = 0.01;
  const raw = serializeTileTemplate('قالب الاختبار', composer);
  const parsed = parseTileTemplate(raw);
  assert.equal(parsed.name, 'قالب الاختبار');
  assert.deepEqual(parsed.composer, composer);
  assert.throws(() => parseTileTemplate('{"format":"other"}'));
  assert.throws(() => parseTileTemplate('not json'));
});

// -------------------------------------------------------- scene + audio

function addComposer(
  fx: ReturnType<typeof makeFixture>, composer: TileComposer,
  start = 0, duration = 150,
) {
  return addClip(fx.state, {
    trackId: fx.videoTrackId, kind: 'tiles', name: 'بلاطات',
    startFrame: start, sourceIn: 0, sourceOut: duration,
    tileComposer: composer,
  });
}

test('tiles: scene expands 3x3 into nine independent layers + audio', () => {
  const fx = makeFixture();
  fx.asset.probe.audioCodec = 'aac';
  fx.asset.probe.channels = 2;
  const assets = Array.from({ length: 9 }, (_, i) =>
    makeAsset({ name: `v${i}.mp4` }));
  assets.forEach((a) => {
    a.probe.audioCodec = 'aac'; a.probe.channels = 2;
    fx.state.project.mediaPool.push(a);
  });
  const tiles = gridTiles(3, 3);
  tiles.forEach((t, i) => {
    t.content = mediaContent(assets[i]!.id, {
      sourceInFrames: i * 10, speed: 1 + i * 0.1,
      muted: i > 0, gainDb: -i, pan: i / 10 - 0.4,
    });
    t.border = { widthPx: 2 + i, color: '#ffffff', opacity: 1 };
    t.rotationDeg = i * 2;
    t.opacity = 1 - i * 0.05;
  });
  const { state, clipId } = addComposer(fx, composerOf(tiles));
  const scene = evaluateScene(state.project, state.project.activeSequenceId, 30);
  const tileLayers = scene.layers.filter((l) => l.tile);
  assert.equal(tileLayers.length, 9);
  assert.deepEqual(
    tileLayers.map((l) => (l.kind === 'media' ? l.assetId : '')),
    assets.map((a) => a.id));
  assert.equal(tileLayers[0]!.tile!.composerClipId, clipId);
  assert.equal(tileLayers[4]!.tile!.border.widthPx, 6);
  // Percent rects become sequence pixels: centre tile starts at 640,360.
  approx(tileLayers[4]!.box!.width, 1920 / 3, 1e-6);
  approx(tileLayers[4]!.transform.x, 0, 1e-6);
  approx(tileLayers[0]!.transform.x, -640, 1e-6);
  // Only the unmuted tile contributes audio.
  assert.equal(scene.audioLayers.length, 1);
  assert.equal(scene.audioLayers[0]!.assetId, assets[0]!.id);
});

test('tiles: scene handles text/color/motion/background/empty/hidden', () => {
  const fx = makeFixture();
  const tiles = gridTiles(3, 2);
  tiles[0]!.content = {
    type: 'text', text: 'مرحباً', textStyle: defaultTextStyle(),
    transform: defaultTileContentTransform(),
  };
  tiles[1]!.content = { type: 'color', color: '#123456', color2: '#abcdef', angleDeg: 45 };
  tiles[2]!.content = { type: 'empty' };
  tiles[3]!.hidden = true;
  tiles[3]!.content = { type: 'color', color: '#ff0000' };
  const composer = composerOf(tiles);
  composer.backgroundColor = '#101010';
  composer.backgroundOpacity = 1;
  const { state } = addComposer(fx, composer);
  const scene = evaluateScene(state.project, state.project.activeSequenceId, 10);
  const kinds = scene.layers.map((l) => l.kind);
  assert.ok(kinds.includes('text'), kinds.join(','));
  assert.ok(scene.layers.some((l) => l.tile?.contentType === 'color'));
  assert.ok(scene.layers.some((l) => l.tile?.contentType === 'empty'));
  assert.ok(!scene.layers.some(
    (l) => l.tile?.tileId === tiles[3]!.id), 'hidden tile not painted');
});

test('tiles: missing asset warns and paints an empty tile, never crashes', () => {
  const fx = makeFixture();
  const tiles = gridTiles(2, 1);
  tiles[0]!.content = mediaContent(fx.asset.id);
  const { state } = addComposer(fx, composerOf(tiles));
  // Asset deleted from the pool after the composer was built.
  state.project.mediaPool = state.project.mediaPool
    .filter((a) => a.id !== fx.asset.id);
  // Project validation refuses unknown media, but scene evaluation of an
  // in-memory state must degrade gracefully.
  const scene = evaluateScene(state.project, state.project.activeSequenceId, 0);
  assert.ok(scene.warnings.length > 0);
  assert.ok(scene.layers.some((l) => l.tile?.tileId === tiles[0]!.id));
  assert.throws(() => validateProject(state.project));
});

test('tiles: collectAudioSegments honours mute, gain, pan, loop, end', () => {
  const fx = makeFixture();
  fx.asset.probe.audioCodec = 'aac';
  fx.asset.probe.channels = 2;
  fx.asset.probe.durationSec = 2; // 60 frames at 30fps
  const tiles = gridTiles(2, 1);
  tiles[0]!.content = mediaContent(fx.asset.id, {
    sourceInFrames: 30, speed: 1, gainDb: -6, pan: 0.5, loop: true,
  });
  tiles[1]!.content = mediaContent(fx.asset.id, { muted: true });
  const { state } = addComposer(fx, composerOf(tiles), 0, 150);
  const segments = collectAudioSegments(
    state.project, state.project.activeSequenceId, 0, 150);
  // Source span 30..60 (1s) loops over 5s of timeline: 5 segments.
  assert.equal(segments.length, 5);
  approx(segments[0]!.sourceInSec, 1);
  approx(segments[0]!.durationSec, 1);
  approx(segments[0]!.gainDb, -6);
  approx(segments[0]!.pan, 0.5);
  approx(segments[1]!.startSec, 1);
  // Without loop the segment is clipped at the source end.
  const tiles2 = gridTiles(1, 1);
  tiles2[0]!.content = mediaContent(fx.asset.id, { sourceInFrames: 30 });
  const fx2 = makeFixture();
  fx2.asset.probe.audioCodec = 'aac';
  fx2.asset.probe.channels = 2;
  fx2.asset.probe.durationSec = 2;
  tiles2[0]!.content = mediaContent(fx2.asset.id, { sourceInFrames: 30 });
  const added = addComposer(fx2, composerOf(tiles2), 0, 150);
  const segs2 = collectAudioSegments(
    added.state.project, added.state.project.activeSequenceId, 0, 150);
  assert.equal(segs2.length, 1);
  approx(segs2[0]!.durationSec, 1);
});

// ------------------------------------------------- project compatibility

test('tiles: project round-trips a full composer; old projects unchanged', () => {
  const fx = makeFixture();
  const tiles = gridTiles(3, 3);
  tiles.forEach((t, i) => {
    t.content = mediaContent(fx.asset.id, { muted: i > 0 });
    t.border = { widthPx: 3, color: '#00ff00', opacity: 0.8 };
    t.radiusPx = 16;
    t.animation = {
      in: { preset: 'zoom-in', startFrame: i * 5, durationFrames: 20, easing: 'back' },
    };
    t.keyframes = {
      rotation: [
        { frame: 0, value: 0, easing: 'linear' },
        { frame: 90, value: 10, easing: 'bezier' },
      ],
    };
  });
  const composer = composerOf(tiles);
  composer.gap = 0.012;
  const { state } = addComposer(fx, composer);
  const reopened = validateProject(
    JSON.parse(JSON.stringify(state.project)) as unknown);
  const clip = reopened.sequences[0]!.tracks
    .flatMap((t) => t.clips).find((c) => c.kind === 'tiles')!;
  assert.deepEqual(clip.tileComposer, composer);
  // A pre-tiles project (no tileComposer anywhere) validates as before.
  const fxOld = makeFixture();
  const old = addClip(fxOld.state, {
    trackId: fxOld.videoTrackId, kind: 'media', name: 'قديم',
    mediaId: fxOld.asset.id, startFrame: 0, sourceOut: 90,
  }).state;
  assert.ok(validateProject(JSON.parse(JSON.stringify(old.project))));
  // tileComposer on a non-tiles clip is refused; tiles on audio refused.
  const wrong = JSON.parse(JSON.stringify(state.project)) as {
    sequences: { tracks: { kind: string; clips: Record<string, unknown>[] }[] }[];
  };
  const tilesClip = wrong.sequences[0]!.tracks
    .flatMap((t) => t.clips).find((c) => c.kind === 'tiles')!;
  tilesClip.kind = 'media';
  assert.throws(() => validateProject(wrong));
});

test('tiles: blade split rebases delay, source start and keyframes', () => {
  const fx = makeFixture();
  const tiles = gridTiles(2, 1);
  tiles[0]!.startOffsetFrames = 10;
  tiles[0]!.content = mediaContent(fx.asset.id, { sourceInFrames: 100, speed: 2 });
  tiles[0]!.keyframes = {
    x: [
      { frame: 0, value: 0, easing: 'linear' },
      { frame: 100, value: 0.5, easing: 'linear' },
    ],
  };
  tiles[1]!.content = { type: 'color', color: '#222222' };
  const { state, clipId } = addComposer(fx, composerOf(tiles), 0, 150);
  const split = splitClip(state, clipId, 60);
  const clips = split.state.project.sequences[0]!.tracks
    .flatMap((t) => t.clips).filter((c) => c.kind === 'tiles');
  assert.equal(clips.length, 2);
  const right = clips.find((c) => c.id === split.rightClipId)!;
  const rightTile = right.tileComposer!.tiles[0]!;
  assert.equal(rightTile.startOffsetFrames, 0);
  const content = rightTile.content as Extract<TileContent, { type: 'media' }>;
  // 50 tile-local frames at speed 2 past sourceIn 100.
  approx(content.sourceInFrames, 200);
  const track = rightTile.keyframes!.x!;
  assert.equal(track[0]!.frame, 0);
  approx(track[0]!.value as number, 0.25, 1e-6);
  // Left half keeps its delay.
  const left = clips.find((c) => c.id !== split.rightClipId)!;
  assert.equal(left.tileComposer!.tiles[0]!.startOffsetFrames, 10);
});

test('tiles: updateClipProps edits the composer as one undoable patch', () => {
  const fx = makeFixture();
  const { state, clipId } = addComposer(fx, composerOf(gridTiles(2, 2)));
  const composer = composerOf(gridTiles(3, 3));
  const next = updateClipProps(state, clipId, { tileComposer: composer });
  const clip = next.project.sequences[0]!.tracks
    .flatMap((t) => t.clips).find((c) => c.id === clipId)!;
  assert.equal(clip.tileComposer!.tiles.length, 9);
});

// ------------------------------------------------------------ preferences

test('tiles: personal templates persist in preferences with guards', () => {
  const prefs = defaultPreferences();
  assert.deepEqual(prefs.tileTemplates, []);
  const composer = composerOf(gridTiles(3, 3));
  const saved = saveTileTemplate(prefs, 'جداري', composer);
  assert.equal(saved.tileTemplates.length, 1);
  assert.deepEqual(saved.tileTemplates[0]!.composer, composer);
  // Saving under an existing name replaces that template in place.
  const replaced = saveTileTemplate(saved, 'جداري', composerOf(gridTiles(2, 2)));
  assert.equal(replaced.tileTemplates.length, 1);
  assert.equal(replaced.tileTemplates[0]!.composer.tiles.length, 4);
  const removed = deleteTileTemplate(saved, 'جداري');
  assert.equal(removed.tileTemplates.length, 0);
  // Old preference files without the field load with an empty list.
  const raw = JSON.parse(JSON.stringify(defaultPreferences())) as Record<string, unknown>;
  delete raw.tileTemplates;
  assert.deepEqual(validatePreferences(raw).tileTemplates, []);
  const roundTrip = validatePreferences(JSON.parse(JSON.stringify(saved)));
  assert.equal(roundTrip.tileTemplates.length, 1);
});
