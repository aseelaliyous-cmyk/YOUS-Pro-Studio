// 6.1 phase B (effects/shadows/appearance): effect order, copy/paste,
// saved effect presets, directional blur / lens / noise / distortion,
// Gaussian blur improvement, drop/inner/multiple shadows, gradient
// stroke, keyframed new params, export-quality caps. CPU reference is
// tested directly; the WebGL2 shader mirror is source-guarded (no GPU
// in this environment).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyClipEffects, applyLayerStyleRaster59, boxBlurRgba,
  cloneClipEffects61, defaultClipEffects, defaultLayerStyle59,
  directionalBlurRgba, distortionRgba, enabledEffectIds61,
  gaussianBlurRgba, hasCustomEffectOrder61, isActiveLayerStyle59,
  isIdentityClipEffects, lensDistortionRgba, noiseRgba,
  normalizeClipEffects, normalizeLayerStyle59, resolveEffectOrder61,
  shadowAngleDistance61, shadowOffsetFromAngle61, validateClipEffects,
  validateLayerStyle59, type ClipEffects, type LayerStyle59,
} from '../src/core/fx51.js';
import { evaluateClipAnimated, staticPropValue } from '../src/core/animated.js';
import { clone } from '../src/core/model.js';
import { validateProject } from '../src/core/validate.js';
import { EditorStore, updateClipProps } from '../src/core/timeline.js';
import {
  defaultPreferences, deleteEffectPreset61, parsePreferencesJson,
  saveEffectPreset61, serializePreferences, validatePreferences,
} from '../src/core/preferences.js';
import { addMediaClip, makeFixture } from './helpers.js';

const px = (d: Uint8ClampedArray, w: number, x: number, y: number): number[] => {
  const i = (y * w + x) * 4;
  return [d[i]!, d[i + 1]!, d[i + 2]!, d[i + 3]!];
};
function frame(w: number, h: number, fill: (x: number, y: number) => number[]): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    d.set(fill(x, y), (y * w + x) * 4);
  }
  return d;
}
const fx = (over: Partial<ClipEffects>): ClipEffects =>
  normalizeClipEffects({ ...defaultClipEffects(), ...over });

// ------------------------------------------------------------- order
test('6.1 order: absent = default, partial order resolves, custom detected', () => {
  assert.deepEqual(resolveEffectOrder61(undefined), [
    'pixelate', 'blur', 'directionalBlur', 'lens', 'distortion',
    'sharpen', 'chromatic', 'glow', 'noise', 'grain',
  ]);
  const partial = resolveEffectOrder61(['grain', 'blur']);
  assert.equal(partial[0], 'grain');
  assert.equal(partial[1], 'blur');
  assert.equal(new Set(partial).size, 10);
  assert.equal(hasCustomEffectOrder61(defaultClipEffects()), false);
  assert.equal(hasCustomEffectOrder61(fx({ effectOrder: ['grain'] })), true);
  // Old relative order preserved in the default permutation.
  const def = resolveEffectOrder61(undefined);
  const oldSix = def.filter((id) =>
    ['pixelate', 'blur', 'sharpen', 'chromatic', 'glow', 'grain'].includes(id));
  assert.deepEqual(oldSix,
    ['pixelate', 'blur', 'sharpen', 'chromatic', 'glow', 'grain']);
});

test('6.1 order: reordering changes the result (pixelate vs grain)', () => {
  const img = frame(24, 24, (x) => [x * 10, 128, 64, 255]);
  const base = fx({
    pixelate: { enabled: true, blockSizePx: 8 },
    grain: { enabled: true, amount: 0.5, sizePx: 1, seed: 7, monochrome: true },
  });
  const grainLast = applyClipEffects(img, 24, 24, base, 3);
  const grainFirst = applyClipEffects(img, 24, 24,
    fx({ ...base, effectOrder: ['grain', 'pixelate'] }), 3);
  assert.notDeepEqual([...grainLast], [...grainFirst]);
  // Grain first then pixelate averages the grain inside blocks: variance
  // inside one block is zero after pixelate.
  const block = [px(grainFirst, 24, 1, 1)[0], px(grainFirst, 24, 6, 6)[0]];
  assert.equal(block[0], block[1]);
});

test('6.1 validate: bad order / new groups rejected, absent groups valid', () => {
  assert.deepEqual(validateClipEffects(defaultClipEffects()), []);
  assert.ok(validateClipEffects({
    ...defaultClipEffects(), effectOrder: ['blur', 'blur'],
  }).length > 0);
  assert.ok(validateClipEffects({
    ...defaultClipEffects(), effectOrder: ['nope'],
  }).length > 0);
  assert.ok(validateClipEffects({
    ...defaultClipEffects(),
    lens: { enabled: true, strength: 5, zoom: 1 },
  }).length > 0);
  assert.ok(validateClipEffects({
    ...defaultClipEffects(),
    distortion: {
      enabled: true, mode: 'spiral', amount: 8, wavelengthPx: 96, angleDeg: 0,
    },
  }).length > 0);
  assert.ok(validateClipEffects({
    ...defaultClipEffects(),
    noise: { enabled: true, amount: 0.5, sizePx: 1, seed: -1, monochrome: true },
  }).length > 0);
  // Normalize keeps absence (neutral) and clamps present groups.
  const n = normalizeClipEffects({ lens: { enabled: true, strength: 9, zoom: 9 } });
  assert.equal(n.lens?.strength, 1);
  assert.equal(n.noise, undefined);
  assert.equal(n.effectOrder, undefined);
});

// ------------------------------------------------------------- new effects
test('6.1 directional blur smears along angle only', () => {
  const img = frame(41, 41, (x, y) => (x === 20 && y === 20)
    ? [255, 255, 255, 255] : [0, 0, 0, 255]);
  const horiz = directionalBlurRgba(img, 41, 41, { angleDeg: 0, distancePx: 10 });
  assert.ok(px(horiz, 41, 28, 20)[0]! > 0, 'energy along +x');
  assert.equal(px(horiz, 41, 20, 28)[0], 0, 'no energy along +y');
  const vert = directionalBlurRgba(img, 41, 41, { angleDeg: 90, distancePx: 10 });
  assert.ok(px(vert, 41, 20, 28)[0]! > 0);
  assert.equal(px(vert, 41, 28, 20)[0], 0);
  assert.deepEqual([...directionalBlurRgba(img, 41, 41, { distancePx: 0 })], [...img]);
});

test('6.1 lens: centre fixed, strength moves edge sample, zoom scales', () => {
  const img = frame(41, 41, (x) => [x * 6, 0, 0, 255]);
  const out = lensDistortionRgba(img, 41, 41, { strength: 0.5, zoom: 1 });
  assert.equal(px(out, 41, 20, 20)[0], px(img, 41, 20, 20)[0], 'centre unchanged');
  // strength > 0 samples farther out: right edge gets brighter (x larger).
  assert.ok(px(out, 41, 34, 20)[0]! > px(img, 41, 34, 20)[0]!);
  const zoomed = lensDistortionRgba(img, 41, 41, { strength: 0, zoom: 2 });
  assert.ok(px(zoomed, 41, 34, 20)[0]! < px(img, 41, 34, 20)[0]!);
  assert.deepEqual(
    [...lensDistortionRgba(img, 41, 41, { strength: 0, zoom: 1 })], [...img]);
});

test('6.1 noise: deterministic per seed+frame, amount 1 replaces, mono equal', () => {
  const img = frame(16, 16, () => [100, 100, 100, 255]);
  const a = noiseRgba(img, 16, 16, { amount: 1, seed: 42, frame: 5 });
  const b = noiseRgba(img, 16, 16, { amount: 1, seed: 42, frame: 5 });
  const c = noiseRgba(img, 16, 16, { amount: 1, seed: 42, frame: 6 });
  assert.deepEqual([...a], [...b]);
  assert.notDeepEqual([...a], [...c]);
  for (let i = 0; i < a.length; i += 4) {
    assert.equal(a[i], a[i + 1]);
    assert.equal(a[i + 1], a[i + 2]);
    assert.equal(a[i + 3], 255, 'alpha preserved');
  }
  const color = noiseRgba(img, 16, 16,
    { amount: 1, seed: 42, frame: 5, monochrome: false });
  let differs = false;
  for (let i = 0; i < color.length; i += 4) {
    if (color[i] !== color[i + 1]) differs = true;
  }
  assert.ok(differs, 'color noise decorrelates channels');
  assert.deepEqual([...noiseRgba(img, 16, 16, { amount: 0 })], [...img]);
});

test('6.1 distortion: wave offsets rows, swirl rotates, 0 is identity', () => {
  const img = frame(65, 65, (x) => (x === 32 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
  const wave = distortionRgba(img, 65, 65,
    { mode: 'wave', amount: 6, wavelengthPx: 64, angleDeg: 90 });
  // Wave travelling down (angle 90) offsets x by sin(y): some row's white
  // column moved away from x=32.
  let moved = false;
  for (let y = 0; y < 65; y++) if (px(wave, 65, 38, y)[0]! > 100) moved = true;
  assert.ok(moved, 'wave displaced the stripe');
  const swirl = distortionRgba(img, 65, 65, { mode: 'swirl', amount: 90 });
  assert.notDeepEqual([...swirl], [...img]);
  assert.equal(px(swirl, 65, 32, 32)[0], 255, 'swirl centre fixed');
  assert.deepEqual(
    [...distortionRgba(img, 65, 65, { mode: 'wave', amount: 0 })], [...img]);
});

test('6.1 gaussian blur: smoother kernel than one box, energy conserved', () => {
  // Step edge: a single box gives a linear ramp with hard corners; the
  // 3-box Gaussian gives an S-curve (slower near the ends, steeper in
  // the middle) at the same nominal radius.
  const img = frame(61, 21, (x) => (x >= 30 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
  const gauss = gaussianBlurRgba(img, 61, 21, 6);
  const box = boxBlurRgba(img, 61, 21, 6);
  const g = (x: number): number => px(gauss, 61, x, 10)[0]!;
  const b = (x: number): number => px(box, 61, x, 10)[0]!;
  assert.ok(g(25) < b(25), `gaussian tail lower: ${g(25)} vs box ${b(25)}`);
  assert.ok(g(32) > b(32), `gaussian shoulder higher: ${g(32)} vs box ${b(32)}`);
  assert.ok(g(20) > b(20), 'gaussian tail extends smoothly past box edge');
  assert.ok(g(24) < g(28) && g(28) < g(32) && g(32) < g(36), 'monotonic ramp');
  // Energy: a white block keeps its total (within rounding).
  const block = frame(61, 61, (x, y) => (x >= 28 && x < 33 && y >= 28 && y < 33)
    ? [255, 255, 255, 255] : [0, 0, 0, 255]);
  const blurred = gaussianBlurRgba(block, 61, 61, 4);
  let sum = 0;
  for (let i = 0; i < blurred.length; i += 4) sum += blurred[i]!;
  assert.ok(Math.abs(sum - 25 * 255) < 25 * 30, `energy kept, got ${sum}`);
  const flat = frame(16, 16, () => [80, 90, 100, 255]);
  assert.deepEqual([...gaussianBlurRgba(flat, 16, 16, 5)], [...flat]);
});

test('6.1 identity: new groups absent/disabled change nothing', () => {
  const img = frame(12, 12, (x, y) => [x * 20, y * 20, 50, 255]);
  assert.equal(isIdentityClipEffects(defaultClipEffects()), true);
  assert.deepEqual([...applyClipEffects(img, 12, 12, defaultClipEffects())], [...img]);
  const off = fx({
    directionalBlur: { enabled: false, angleDeg: 30, distancePx: 20 },
    lens: { enabled: false, strength: 0.8, zoom: 1.5 },
    noise: { enabled: false, amount: 1, sizePx: 2, seed: 1, monochrome: true },
    distortion: {
      enabled: false, mode: 'swirl', amount: 90, wavelengthPx: 64, angleDeg: 0,
    },
  });
  assert.equal(isIdentityClipEffects(off), true);
  assert.deepEqual([...applyClipEffects(img, 12, 12, off)], [...img]);
  assert.deepEqual(enabledEffectIds61(off), []);
});

// ------------------------------------------------- copy/paste + presets
test('6.1 copy/paste effects: one undo step restores the target', () => {
  const fixture = makeFixture();
  const a = addMediaClip(fixture, fixture.state, 0, 0, 300);
  const b = addMediaClip(fixture, a.state, 300, 0, 300);
  const source = fx({
    blur: { enabled: true, radiusPx: 9 },
    noise: { enabled: true, amount: 0.4, sizePx: 2, seed: 5, monochrome: false },
    effectOrder: ['noise', 'blur'],
  });
  const store = new EditorStore(b.state);
  store.execute('source fx', (s) => updateClipProps(s, a.clipId, { effects: source }));
  const copied = cloneClipEffects61(source);
  store.execute('paste fx', (s) => updateClipProps(s, b.clipId, { effects: copied }));
  const clipOf = (id: string) => store.state.project.sequences[0]!.tracks
    .flatMap((t) => t.clips).find((c) => c.id === id)!;
  assert.deepEqual(clipOf(b.clipId).effects, source);
  assert.ok(store.undo());
  assert.equal(clipOf(b.clipId).effects, undefined, 'one undo removes the paste');
  assert.ok(store.redo());
  assert.deepEqual(clipOf(b.clipId).effects, source);
});

test('6.1 effect presets: save/apply data/delete, strict validation', () => {
  const presetFx = fx({
    glow: { enabled: true, radiusPx: 20, intensity: 0.9, threshold: 0.5 },
    effectOrder: ['glow', 'grain'],
  });
  let prefs = saveEffectPreset61(defaultPreferences(), 'توهج ليلي', presetFx);
  assert.equal(prefs.effectPresets61.length, 1);
  assert.deepEqual(prefs.effectPresets61[0]!.effects, presetFx);
  // Round-trip through JSON validation.
  prefs = parsePreferencesJson(serializePreferences(prefs));
  assert.deepEqual(prefs.effectPresets61[0]!.effects, presetFx);
  // Replace by name, then delete.
  prefs = saveEffectPreset61(prefs, 'توهج ليلي', defaultClipEffects());
  assert.equal(prefs.effectPresets61.length, 1);
  prefs = deleteEffectPreset61(prefs, 'توهج ليلي');
  assert.equal(prefs.effectPresets61.length, 0);
  // Old preferences without the field load with [].
  const old = clone(defaultPreferences()) as unknown as Record<string, unknown>;
  delete old.effectPresets61;
  assert.deepEqual(validatePreferences(old).effectPresets61, []);
  // Hostile preset rejected.
  const bad = clone(defaultPreferences()) as unknown as Record<string, unknown>;
  bad.effectPresets61 = [{ name: 'x', effects: { ...defaultClipEffects(), evil: {} } }];
  assert.throws(() => validatePreferences(bad));
  assert.throws(() => saveEffectPreset61(defaultPreferences(), '  ', presetFx));
});

// ------------------------------------------------------------- shadows
const square = (w = 60, h = 60): Uint8ClampedArray =>
  frame(w, h, (x, y) => (x >= 20 && x < 40 && y >= 20 && y < 40)
    ? [255, 255, 255, 255] : [0, 0, 0, 0]);
const style = (over: Partial<LayerStyle59>): LayerStyle59 =>
  normalizeLayerStyle59({ ...defaultLayerStyle59(), ...over });

test('6.1 drop shadow: offset darkens outside, pad grows, angle round-trip', () => {
  const st = style({
    dropShadow: {
      enabled: true, color: '#000000', offsetX: 10, offsetY: 0,
      blurPx: 0, spreadPx: 0, opacity: 1,
    },
  });
  assert.equal(isActiveLayerStyle59(st), true);
  const r = applyLayerStyleRaster59(square(), 60, 60, st, 1);
  assert.ok(r.pad >= 10);
  // Shadow copy of the square shifted +10x: pixel right of the square,
  // inside the shifted silhouette, is opaque black.
  const sh = px(r.data, r.width, r.pad + 45, r.pad + 30);
  assert.deepEqual(sh, [0, 0, 0, 255]);
  // Left side has no shadow.
  assert.equal(px(r.data, r.width, r.pad + 15, r.pad + 30)[3], 0);
  // Content intact.
  assert.deepEqual(px(r.data, r.width, r.pad + 30, r.pad + 30), [255, 255, 255, 255]);
  const ad = shadowAngleDistance61({ offsetX: 10, offsetY: 0 });
  assert.equal(Math.round(ad.angleDeg), 0);
  assert.equal(ad.distancePx, 10);
  const off = shadowOffsetFromAngle61(90, 12);
  assert.ok(Math.abs(off.offsetX) < 0.01 && Math.abs(off.offsetY - 12) < 0.01);
});

test('6.1 drop shadow spread dilates and blur softens the edge', () => {
  const hard = applyLayerStyleRaster59(square(), 60, 60, style({
    dropShadow: {
      enabled: true, color: '#000000', offsetX: 0, offsetY: 0,
      blurPx: 0, spreadPx: 6, opacity: 1,
    },
  }), 1);
  // 4px outside the square the spread shadow is fully opaque.
  assert.equal(px(hard.data, hard.width, hard.pad + 44, hard.pad + 30)[3], 255);
  const soft = applyLayerStyleRaster59(square(), 60, 60, style({
    dropShadow: {
      enabled: true, color: '#000000', offsetX: 0, offsetY: 0,
      blurPx: 16, spreadPx: 0, opacity: 1,
    },
  }), 1);
  const edge = px(soft.data, soft.width, soft.pad + 44, soft.pad + 30)[3]!;
  assert.ok(edge > 0 && edge < 255, `soft edge alpha ${edge}`);
});

test('6.1 inner shadow shades edges, centre stays, outside untouched', () => {
  const r = applyLayerStyleRaster59(square(), 60, 60, style({
    innerShadow: {
      enabled: true, color: '#000000', offsetX: 0, offsetY: 0,
      blurPx: 8, opacity: 1,
    },
  }), 1);
  const edge = px(r.data, r.width, r.pad + 21, r.pad + 30);
  assert.ok(edge[0]! < 200, `inner edge darkened: ${edge[0]}`);
  assert.equal(px(r.data, r.width, r.pad + 30, r.pad + 30)[0], 255, 'centre white');
  assert.equal(px(r.data, r.width, r.pad + 5, r.pad + 5)[3], 0, 'outside transparent');
});

test('6.1 multiple shadows + gradient stroke paint their colours', () => {
  const r = applyLayerStyleRaster59(square(), 60, 60, style({
    shadows: [
      {
        enabled: true, color: '#ff0000', offsetX: -12, offsetY: 0,
        blurPx: 0, spreadPx: 0, opacity: 1,
      },
      {
        enabled: true, color: '#0000ff', offsetX: 12, offsetY: 0,
        blurPx: 0, spreadPx: 0, opacity: 1,
      },
    ],
    gradientStroke: {
      enabled: true, color1: '#ff0000', color2: '#0000ff',
      angleDeg: 0, sizePx: 4, opacity: 1,
    },
  }), 1);
  // Far left shadow is red, far right shadow blue (outside stroke ring).
  assert.deepEqual(px(r.data, r.width, r.pad + 10, r.pad + 30), [255, 0, 0, 255]);
  assert.deepEqual(px(r.data, r.width, r.pad + 50, r.pad + 30), [0, 0, 255, 255]);
  // Gradient stroke ring: left side redder, right side bluer.
  const left = px(r.data, r.width, r.pad + 18, r.pad + 30);
  const right = px(r.data, r.width, r.pad + 42, r.pad + 30);
  assert.ok(left[0]! > left[2]!, `left ring red-ish ${left}`);
  assert.ok(right[2]! > right[0]!, `right ring blue-ish ${right}`);
});

test('6.1 layer style validate: optional parts bounded, absence valid', () => {
  assert.deepEqual(validateLayerStyle59(defaultLayerStyle59()), []);
  assert.ok(validateLayerStyle59({
    ...defaultLayerStyle59(),
    dropShadow: {
      enabled: true, color: 'red', offsetX: 9999, offsetY: 0,
      blurPx: 0, spreadPx: 0, opacity: 2,
    },
  }).length > 0);
  assert.ok(validateLayerStyle59({
    ...defaultLayerStyle59(),
    shadows: Array.from({ length: 5 }, () => ({
      enabled: true, color: '#000000', offsetX: 0, offsetY: 0,
      blurPx: 0, spreadPx: 0, opacity: 1,
    })),
  }).length > 0);
  const n = normalizeLayerStyle59(defaultLayerStyle59());
  assert.equal(n.dropShadow, undefined, 'absence preserved');
  assert.equal(isActiveLayerStyle59(defaultLayerStyle59()), false);
});

// ------------------------------------------------- keyframes + projects
test('6.1 keyframes drive new effect params', () => {
  const fixture = makeFixture();
  const added = addMediaClip(fixture, fixture.state, 0, 0, 300);
  const clip = added.state.project.sequences[0]!.tracks
    .flatMap((t) => t.clips).find((c) => c.id === added.clipId)!;
  clip.keyframes = {
    fxDirectionalBlur: [
      { frame: 0, value: 0, easing: 'linear' },
      { frame: 100, value: 40, easing: 'linear' },
    ],
    fxLens: [{ frame: 0, value: 0.6, easing: 'linear' }],
    fxNoise: [{ frame: 0, value: 0.5, easing: 'linear' }],
    fxDistortion: [{ frame: 0, value: 20, easing: 'linear' }],
    fxGlowRadius: [{ frame: 0, value: 30, easing: 'linear' }],
  };
  const at50 = evaluateClipAnimated(clip, 50);
  assert.equal(at50.effects?.directionalBlur?.enabled, true);
  assert.ok(Math.abs(at50.effects!.directionalBlur!.distancePx - 20) < 0.01);
  assert.equal(at50.effects?.lens?.strength, 0.6);
  assert.equal(at50.effects?.noise?.amount, 0.5);
  assert.equal(at50.effects?.distortion?.amount, 20);
  assert.equal(at50.effects?.glow.radiusPx, 30);
  assert.equal(staticPropValue(clip, 'fxLens'), 0.35, 'static default');
});

test('6.1 old project loads; new fields round-trip through validate', () => {
  const fixture = makeFixture();
  const added = addMediaClip(fixture, fixture.state, 0, 0, 300);
  const project = clone(added.state.project);
  const clip = project.sequences[0]!.tracks.flatMap((t) => t.clips)[0]!;
  // Pre-6.1 shape: six groups only, old layer style.
  clip.effects = defaultClipEffects();
  clip.layerStyle = defaultLayerStyle59();
  const loadedOld = validateProject(clone(project));
  const oldClip = loadedOld.sequences[0]!.tracks.flatMap((t) => t.clips)[0]!;
  assert.equal(oldClip.effects?.noise, undefined);
  assert.equal(oldClip.layerStyle?.dropShadow, undefined);
  // New shape round-trips.
  clip.effects = fx({
    noise: { enabled: true, amount: 0.3, sizePx: 2, seed: 9, monochrome: false },
    effectOrder: ['noise', 'blur'],
  });
  clip.layerStyle = style({
    dropShadow: {
      enabled: true, color: '#111111', offsetX: 6, offsetY: 8,
      blurPx: 10, spreadPx: 2, opacity: 0.6,
    },
    shadows: [{
      enabled: true, color: '#222222', offsetX: -6, offsetY: 8,
      blurPx: 10, spreadPx: 0, opacity: 0.4,
    }],
  });
  clip.keyframes = { fxNoise: [{ frame: 0, value: 0.5, easing: 'linear' }] };
  const loaded = validateProject(clone(project));
  const newClip = loaded.sequences[0]!.tracks.flatMap((t) => t.clips)[0]!;
  assert.deepEqual(newClip.effects, clip.effects);
  assert.deepEqual(newClip.layerStyle, clip.layerStyle);
  assert.deepEqual(newClip.keyframes, clip.keyframes);
});

// ------------------------------------------------------- source guards
test('6.1 shader mirror + export caps are wired (source guard)', () => {
  const src = readFileSync(
    join(__dirname, '..', '..', 'src', 'renderer', 'compositor.ts'), 'utf8');
  for (const needle of [
    'uFxC', 'uFxD', 'uFxE', 'uFxF',
    'hasCustomEffectOrder61', "quality61 === 'export' ? 4096 : 960",
    "quality61 === 'export' ? 4096 : 1600",
    'Directional blur (6.1)', 'Lens radial remap (6.1)',
    'bright-pass ring blur',
  ]) {
    assert.ok(src.includes(needle), needle);
  }
  const main = readFileSync(
    join(__dirname, '..', '..', 'src', 'renderer', 'main.ts'), 'utf8');
  for (const needle of [
    'ترتيب المؤثرات والمجموعات', 'نسخ المؤثرات', 'لصق المؤثرات',
    'ظل ساقط', 'ظل داخلي', 'حد متدرج', 'إضافة ظل إضافي',
    "quality: 'export'",
  ]) {
    assert.ok(main.includes(needle), needle);
  }
});
