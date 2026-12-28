// Priorities 1-11 + library drag: motion-in-tile full control, full
// tile text style, free-draw split, group tile transitions, multi-tile
// audio, save/recovery (.bak), circular selection handles, and the
// library drop classification for every category.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultMotionStyle } from '../src/core/content51.js';
import { defaultTextStyle, newId } from '../src/core/model.js';
import { collectAudioSegments, evaluateScene } from '../src/core/scene.js';
import { addClip } from '../src/core/timeline.js';
import {
  animateTilesToRects, defaultTileContentTransform, evaluateTile,
  makeTile, makeTileComposer, staggerTileEntrance, swapTilePositions,
  tileGridRects, tileMotionProgress,
  tileRectsFromDrawnLines, tileTemplateRects, validateTileComposer,
  type Tile, type TileComposer, type TileContent,
} from '../src/core/tiles.js';
import { validateProject } from '../src/core/validate.js';
import {
  loadProjectFromFile, saveProjectToFile,
} from '../src/main/projectStore.js';
import {
  classifyDrop59, encodeDrop59, parseDrop59, type DropPayload59,
} from '../src/renderer/ui59-drop.js';
import { makeAsset, makeFixture, type Fixture } from './helpers.js';

const approx = (a: number, b: number, eps = 1e-9): void =>
  assert.ok(Math.abs(a - b) < eps, `expected ${b}, got ${a}`);

function mediaContent(
  mediaId: string,
  over: Partial<Extract<TileContent, { type: 'media' }>> = {},
): TileContent {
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
function addComposer(
  fx: Fixture, composer: TileComposer, start = 0, duration = 150,
) {
  return addClip(fx.state, {
    trackId: fx.videoTrackId, kind: 'tiles', name: 'بلاطات',
    startFrame: start, sourceIn: 0, sourceOut: duration,
    tileComposer: composer,
  });
}

// ------------------------------------------------------------- priority 4
test('priorities: motion-in-tile speed/direction/opacity are real', () => {
  const content: Extract<TileContent, { type: 'motion' }> = {
    type: 'motion', motion: defaultMotionStyle('bar'),
    transform: defaultTileContentTransform(),
    speed: 2, direction: 'reverse', opacity: 0.5,
  };
  approx(tileMotionProgress(0, content), 1);
  approx(tileMotionProgress(0.25, content), 0.5);
  approx(tileMotionProgress(0.5, content), 0);
  approx(tileMotionProgress(1, content), 0);
  const normal = { ...content, direction: 'normal' as const, speed: 0.5 };
  approx(tileMotionProgress(1, normal), 0.5);
  // Absent fields (older projects) are identity.
  const legacy: Extract<TileContent, { type: 'motion' }> = {
    type: 'motion', motion: defaultMotionStyle('pie'),
    transform: defaultTileContentTransform(),
  };
  approx(tileMotionProgress(0.3, legacy), 0.3);

  // Scene evaluation applies progress + opacity; export shares it.
  const fx = makeFixture();
  const tiles = gridTiles(1, 1);
  tiles[0]!.content = content;
  const { state } = addComposer(fx, composerOf(tiles), 0, 100);
  const scene = evaluateScene(state.project, state.project.activeSequenceId, 25);
  const layer = scene.layers.find((l) => l.kind === 'motion')!;
  approx(layer.progress!, 0.5, 0.02);
  approx(layer.opacity, 0.5, 1e-9);

  // Validation: fields round-trip; hostile values refused.
  const composer = composerOf(tiles);
  const round = validateTileComposer(JSON.parse(JSON.stringify(composer)));
  assert.deepEqual(round.tiles[0]!.content, content);
  const bad = JSON.parse(JSON.stringify(composer)) as {
    tiles: { content: Record<string, unknown> }[];
  };
  bad.tiles[0]!.content.speed = 999;
  assert.throws(() => validateTileComposer(bad));
  bad.tiles[0]!.content.speed = 1;
  bad.tiles[0]!.content.direction = 'sideways';
  assert.throws(() => validateTileComposer(bad));
});

// ------------------------------------------------------------- priority 5
test('priorities: full tile TextStyle incl. letter spacing round-trips', () => {
  const fx = makeFixture();
  const tiles = gridTiles(1, 1);
  const style = {
    ...defaultTextStyle(), fontFamily: 'Amiri', fontSize: 96,
    fontWeight: 700 as const, color: '#ffee00', direction: 'ltr' as const,
    align: 'end' as const, lineHeight: 1.6, strokeColor: '#000000',
    strokeWidth: 3, shadowColor: '#111111', shadowBlur: 12,
    shadowOffsetX: 4, shadowOffsetY: 6, backgroundColor: '#222222',
    backgroundOpacity: 0.6, padding: 20, cornerRadius: 18,
    letterSpacingEm: 0.12,
  };
  tiles[0]!.content = {
    type: 'text', text: 'عنوان', textStyle: style,
    transform: defaultTileContentTransform(),
  };
  const composer = composerOf(tiles);
  const round = validateTileComposer(JSON.parse(JSON.stringify(composer)));
  const content = round.tiles[0]!.content;
  assert.equal(content.type, 'text');
  if (content.type === 'text') assert.deepEqual(content.textStyle, style);
  // Scene carries the full style to the raster (box fitted to tile).
  const { state } = addComposer(fx, composer);
  const scene = evaluateScene(state.project, state.project.activeSequenceId, 0);
  const layer = scene.layers.find((l) => l.kind === 'text')!;
  assert.equal(layer.kind, 'text');
  if (layer.kind === 'text') {
    assert.equal(layer.textStyle.fontFamily, 'Amiri');
    assert.equal(layer.textStyle.letterSpacingEm, 0.12);
    assert.equal(layer.textStyle.strokeWidth, 3);
  }
  const bad = JSON.parse(JSON.stringify(composer)) as {
    tiles: { content: { textStyle: Record<string, unknown> } }[];
  };
  bad.tiles[0]!.content.textStyle.letterSpacingEm = 5;
  assert.throws(() => validateTileComposer(bad));
});

// ------------------------------------------------------------- priority 6
test('priorities: free-draw lines partition the frame into regions', () => {
  // One vertical + one horizontal full line = 4 quadrants.
  const quad = tileRectsFromDrawnLines([
    { x1: 0.4, y1: 0, x2: 0.42, y2: 1 },
    { x1: 0, y1: 0.6, x2: 1, y2: 0.58 },
  ]);
  assert.equal(quad.applied, 2);
  assert.equal(quad.rects.length, 4);
  approx(quad.rects.reduce((s, r) => s + r.w * r.h, 0), 1, 1e-9);
  // A short stroke inside one region splits only that region.
  const partial = tileRectsFromDrawnLines([
    { x1: 0.5, y1: 0, x2: 0.5, y2: 1 },
    { x1: 0.6, y1: 0.25, x2: 0.95, y2: 0.27 },
  ]);
  assert.equal(partial.rects.length, 3);
  approx(partial.rects.reduce((s, r) => s + r.w * r.h, 0), 1, 1e-9);
  // Sliver / dot lines are ignored, never create invalid tiles.
  const ignored = tileRectsFromDrawnLines([
    { x1: 0.01, y1: 0, x2: 0.01, y2: 1 },
    { x1: 0.5, y1: 0.5, x2: 0.51, y2: 0.51 },
  ]);
  assert.equal(ignored.applied, 0);
  assert.equal(ignored.rects.length, 1);
  // Many lines stay within the tile cap and keep partitioning.
  const lines = Array.from({ length: 30 }, (_, i) => ({
    x1: (i + 1) / 31, y1: 0, x2: (i + 1) / 31, y2: 1,
  }));
  const many = tileRectsFromDrawnLines(lines);
  assert.ok(many.rects.length <= 64);
  approx(many.rects.reduce((s, r) => s + r.w * r.h, 0), 1, 1e-9);
});

// ------------------------------------------------------------- priority 7
test('priorities: group transitions swap/layout/stagger with easing', () => {
  const tiles = gridTiles(2, 2);
  const [a, b] = [tiles[0]!, tiles[3]!];
  const swapped = swapTilePositions(tiles, [a.id, b.id], {
    startFrame: 10, durationFrames: 20, easing: 'ease-in-out',
  });
  assert.equal(swapped.animated, 2);
  const composer = composerOf(swapped.tiles);
  const tileA = swapped.tiles.find((t) => t.id === a.id)!;
  // Before the transition A sits at its old rect; after, at B's rect;
  // midway it is between them (real animated motion, not a jump).
  approx(evaluateTile(composer, tileA, 5).rect.x, a.rect.x, 1e-9);
  approx(evaluateTile(composer, tileA, 40).rect.x, b.rect.x, 1e-9);
  const mid = evaluateTile(composer, tileA, 20).rect.x;
  assert.ok(mid > a.rect.x + 0.05 && mid < b.rect.x - 0.05, `mid ${mid}`);
  // Base rect is the target so later edits start from the new place.
  assert.deepEqual(tileA.rect, b.rect);

  // Layout transition: 2x2 -> 3 columns targets.
  const targets = new Map(
    tiles.map((t, i) => [t.id, tileTemplateRects('tiles-3-columns')[i % 3]!]));
  const moved = animateTilesToRects(tiles, targets, {
    startFrame: 0, durationFrames: 30, easing: 'back', staggerFrames: 3,
  });
  assert.equal(moved.animated, 4);
  const movedComposer = composerOf(moved.tiles);
  const last = moved.tiles[3]!;
  approx(evaluateTile(movedComposer, last, 100).rect.x,
    targets.get(last.id)!.x, 1e-9);

  // Locked tiles are skipped and reported, never moved.
  const lockedTiles = gridTiles(2, 1);
  lockedTiles[0]!.locked = true;
  const lockedSwap = swapTilePositions(
    lockedTiles, lockedTiles.map((t) => t.id),
    { startFrame: 0, durationFrames: 10, easing: 'linear' });
  assert.equal(lockedSwap.skippedLocked, 1);
  assert.deepEqual(
    lockedSwap.tiles[0]!.rect, lockedTiles[0]!.rect);

  // Staggered entrance: delays increase by z, reverse flips order,
  // exit animations survive, locked skipped.
  const stagTiles = gridTiles(3, 1);
  stagTiles[1]!.locked = true;
  stagTiles[0]!.animation = {
    in: { preset: 'fade', startFrame: 0, durationFrames: 10, easing: 'linear' },
    out: { preset: 'fade', startFrame: 80, durationFrames: 10, easing: 'linear' },
  };
  const stag = staggerTileEntrance(stagTiles, {
    preset: 'zoom-in', durationFrames: 18, easing: 'ease-out',
    staggerFrames: 6, startFrame: 5,
  });
  assert.equal(stag.applied, 2);
  assert.equal(stag.skippedLocked, 1);
  assert.equal(stag.tiles[0]!.animation!.in.startFrame, 5);
  assert.equal(stag.tiles[2]!.animation!.in.startFrame, 17);
  assert.equal(stag.tiles[0]!.animation!.out!.startFrame, 80);
  const rev = staggerTileEntrance(gridTiles(3, 1), {
    preset: 'fade', durationFrames: 10, easing: 'linear',
    staggerFrames: 6, reverseOrder: true,
  });
  assert.equal(rev.tiles[0]!.animation!.in.startFrame, 12);
  assert.equal(rev.tiles[2]!.animation!.in.startFrame, 0);
});

// ------------------------------------------------- priorities 8 (geometry)
test('priorities: tile layout scales to 2560x1440 and 3840x2160', () => {
  for (const [w, h] of [[2560, 1440], [3840, 2160]] as const) {
    const fx = makeFixture();
    const seq = fx.state.project.sequences[0]!;
    seq.width = w;
    seq.height = h;
    const tiles = tileGridRects(3, 3).map((rect, i) =>
      makeTile(newId(), `بلاطة ${i + 1}`, rect, i,
        { type: 'color', color: '#123456' }));
    const { state } = addComposer(fx, composerOf(tiles));
    const scene = evaluateScene(state.project, state.project.activeSequenceId, 0);
    const tileLayers = scene.layers.filter((l) => l.tile);
    assert.equal(tileLayers.length, 9);
    approx(tileLayers[4]!.box!.width, w / 3, 1e-6);
    approx(tileLayers[4]!.box!.height, h / 3, 1e-6);
    approx(tileLayers[0]!.transform.x, -w / 3, 1e-6);
  }
});

// ------------------------------------------------------------- priority 9
test('priorities: multi-tile audio honours tone asset, mute, gain, delay', () => {
  const fx = makeFixture();
  const assets = [0, 1, 2].map((i) => {
    const asset = makeAsset({
      name: `tone-${i}.mp4`,
      probe: {
        durationSec: 10, width: 320, height: 180, fps: { num: 30, den: 1 },
        audioCodec: 'aac', channels: 2,
      },
    });
    fx.state.project.mediaPool.push(asset);
    return asset;
  });
  const tiles = gridTiles(3, 1);
  tiles[0]!.content = mediaContent(assets[0]!.id, { gainDb: -3 });
  tiles[1]!.content = mediaContent(assets[1]!.id, { muted: true });
  tiles[2]!.content = mediaContent(assets[2]!.id, { gainDb: -12, pan: -0.5 });
  tiles[2]!.startOffsetFrames = 30; // starts 1s later
  const { state } = addComposer(fx, composerOf(tiles), 0, 150);
  const segments = collectAudioSegments(
    state.project, state.project.activeSequenceId, 0, 150);
  assert.equal(segments.length, 2, 'muted tile contributes nothing');
  const byAsset = new Map(segments.map((s) => [s.assetId, s]));
  approx(byAsset.get(assets[0]!.id)!.gainDb, -3, 0.6);
  approx(byAsset.get(assets[0]!.id)!.startSec, 0, 1e-6);
  approx(byAsset.get(assets[2]!.id)!.gainDb, -12, 0.6);
  approx(byAsset.get(assets[2]!.id)!.startSec, 1, 1e-6);
  approx(byAsset.get(assets[2]!.id)!.pan, -0.5, 1e-9);
});

// ------------------------------------------------------------ priority 10
test('priorities: corrupt main project recovers from .bak; old opens', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'yous-priorities-'));
  const target = join(dir, 'مشروع.youspro');
  const fx = makeFixture();
  const tiles = gridTiles(2, 2);
  tiles[0]!.content = {
    type: 'motion', motion: defaultMotionStyle('counter'),
    transform: defaultTileContentTransform(),
    speed: 1.5, direction: 'reverse', opacity: 0.8,
  };
  const { state } = addComposer(fx, composerOf(tiles));
  state.project.name = 'نسخة سليمة';
  await saveProjectToFile(target, state.project);
  // Second save rotates the good copy into .bak1.
  const renamed = JSON.parse(JSON.stringify(state.project)) as typeof state.project;
  renamed.name = 'نسخة أحدث';
  await saveProjectToFile(target, renamed);
  // Simulate corruption of the main file only.
  await writeFile(target, Buffer.from('corrupt-not-a-zip'));
  const recovered = await loadProjectFromFile(target);
  assert.equal(recovered.project.name, 'نسخة سليمة');
  assert.ok(recovered.recoveredFromBackup?.endsWith('.bak1'));
  // The recovered project keeps the new optional tile fields.
  const clip = recovered.project.sequences[0]!.tracks
    .flatMap((t) => t.clips).find((c) => c.kind === 'tiles')!;
  const content = clip.tileComposer!.tiles[0]!.content;
  assert.equal(content.type, 'motion');
  if (content.type === 'motion') assert.equal(content.speed, 1.5);
  // Corrupt everything: the original error surfaces, no fake success.
  await writeFile(`${target}.bak1`, Buffer.from('x'));
  await assert.rejects(() => loadProjectFromFile(target));
  // A pre-tiles project still validates unchanged.
  const old = makeFixture();
  const oldState = addClip(old.state, {
    trackId: old.videoTrackId, kind: 'media', name: 'قديم',
    mediaId: old.asset.id, startFrame: 0, sourceOut: 90,
  }).state;
  assert.ok(validateProject(JSON.parse(JSON.stringify(oldState.project))));
});

// ------------------------------------------------------------ priority 11
test('priorities: every preview selection point is a small circle', () => {
  const css = readFileSync(
    join(__dirname, '..', '..', 'src', 'renderer', 'styles.css'), 'utf8');
  const block = (selector: string): string => {
    const at = css.indexOf(selector);
    assert.ok(at >= 0, selector);
    return css.slice(at, css.indexOf('}', at));
  };
  for (const selector of [
    '.transform59-handle {', '.motionpath61-point {',
    '.motionpath61-handle {', '.tiles-overlay-resize {',
  ]) {
    const rule = block(selector);
    assert.ok(rule.includes('border-radius: 50%'), `${selector} circle`);
    assert.ok(!/rotate\(45deg\)/.test(rule), `${selector} not a diamond`);
    const size = /width: (\d+)px/.exec(rule);
    assert.ok(size && Number(size[1]) <= 12, `${selector} small`);
  }
  assert.ok(block('.transform59-overlay.warp59 .transform59-handle')
    .includes('border-radius: 50%'), 'warp handles stay circular');
});

// --------------------------------------------------------- library drag
test('library drag: every category classifies to its real action', () => {
  const cases: [DropPayload59, string][] = [
    [{ v: 1, source: 'asset', ref: 'a' }, 'create'],
    [{ v: 1, source: 'text-preset', ref: 'title' }, 'create'],
    [{ v: 1, source: 'shape', ref: '031_heart' }, 'create'],
    [{ v: 1, source: 'template', ref: 't1' }, 'create'],
    [{ v: 1, source: 'background-preset', ref: 'bg' }, 'create'],
    [{ v: 1, source: 'font', ref: 'Amiri' }, 'font'],
    [{ v: 1, source: 'layout', ref: 'grid-2x2' }, 'layout'],
    [{ v: 1, source: 'tiles', ref: 'tiles:tiles-9-grid' }, 'layout'],
    [{ v: 1, source: 'montage', ref: 'auto' }, 'create'],
    // Browser catalog families: apply-items land on a clip…
    [{ v: 1, source: 'browser', ref: 'tr51:cross-dissolve' }, 'apply-clip'],
    [{ v: 1, source: 'browser', ref: 'tr52:ink-reveal' }, 'apply-clip'],
    [{ v: 1, source: 'browser', ref: 'anim51:rise' }, 'apply-clip'],
    [{ v: 1, source: 'browser', ref: 'fx51:blur' }, 'apply-clip'],
    [{ v: 1, source: 'browser', ref: 'cine52:teal' }, 'apply-clip'],
    // …create-items land at the drop position.
    [{ v: 1, source: 'browser', ref: 'tpl52:x' }, 'create'],
    [{ v: 1, source: 'browser', ref: 'bg51:aurora' }, 'create'],
    [{ v: 1, source: 'browser', ref: 'bg52:waves' }, 'create'],
    [{ v: 1, source: 'browser', ref: 'part52:snow' }, 'create'],
    [{ v: 1, source: 'browser', ref: 'motion51:bar' }, 'create'],
    [{ v: 1, source: 'browser', ref: 'vfx51:glow' }, 'create'],
    [{ v: 1, source: 'browser', ref: 'shape:031_heart' }, 'create'],
    [{ v: 1, source: 'browser', ref: 'emoji:smile' }, 'create'],
    [{ v: 1, source: 'browser', ref: 'social:subscribe' }, 'create'],
  ];
  for (const [payload, action] of cases) {
    assert.equal(classifyDrop59(payload), action, payload.ref);
    assert.deepEqual(parseDrop59(encodeDrop59(payload)), payload);
  }
  assert.equal(parseDrop59('{"v":1,"source":"nope","ref":"x"}'), null);
});
