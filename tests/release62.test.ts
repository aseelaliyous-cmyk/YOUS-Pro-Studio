// 6.2 GPU & Windows Reliability: real colour-space conversion, compiled
// grade equivalence, LUT library IPC security, golden diff stats, and
// source guards for the three WebGL2/Canvas2D bugs found by measuring
// Canvas2D-vs-WebGL2 (software SwiftShader) pixel diffs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyChromaPixel, applyGradePixel, applyGradeRgba62, bt709Decode62,
  bt709Encode62, colorSpaceShaderCode62, colorSpaceTable62,
  compileCurve62, compileGrade62, convertColorSpaceRgba62,
  convertColorValue62, defaultColorGrade, evaluateCurve,
  generatedLutPresets, pixelDiffStats62, srgbDecode62, srgbEncode62,
  type ColorGrade,
} from '../src/core/color.js';
import { clone } from '../src/core/model.js';
import { evaluateScene } from '../src/core/scene.js';
import {
  applyProjectSettings, validateProjectSettingsPatch,
} from '../src/core/projectSettings.js';
import { validateProject } from '../src/core/validate.js';
import { buildExportArgs, validateExportSettings } from '../src/main/mediaJobs.js';
import { parseExportRequest, parseLutLoadRequest62 } from '../src/main/ipcValidation.js';
import {
  addLutToLibrary62, assertLutId62, listLutLibrary62,
  loadLutFromLibrary62, lutLibraryId62,
} from '../src/main/lutLibrary62.js';
import { deserializeProject, serializeProject } from '../src/main/projectStore.js';
import { addMediaClip, clipOf, makeFixture } from './helpers.js';

const approx = (a: number, e: number, tol = 1e-6): void => {
  assert.ok(Math.abs(a - e) <= tol, `expected ${e}, got ${a}`);
};

// ------------------------------------------------------- colour conversion
test('6.2 transfer functions match known reference values', () => {
  // BT.709 OETF: linear 0.18 -> 1.099*0.18^0.45-0.099 = 0.40877...
  approx(bt709Encode62(0.18), 0.4088, 1e-3);
  approx(bt709Decode62(0.4088), 0.18, 1e-3);
  // sRGB: encoded 0.5 -> linear 0.21404; linear 0.18 -> encoded 0.46136.
  approx(srgbDecode62(0.5), 0.21404, 1e-4);
  approx(srgbEncode62(0.18), 0.46136, 1e-4);
  // Endpoints and piecewise joins are continuous.
  for (const fn of [bt709Encode62, bt709Decode62, srgbEncode62, srgbDecode62]) {
    approx(fn(0), 0, 1e-9);
    approx(fn(1), 1, 1e-9);
  }
  approx(bt709Encode62(0.018), 4.5 * 0.018, 1e-3);
  approx(srgbEncode62(0.0031308), 12.92 * 0.0031308, 1e-3);
});

test('6.2 rec709->srgb/gamma22 conversion values and round-trip', () => {
  // Mid gray 128/255 in BT.709 transfer -> sRGB / gamma2.2 encodings.
  const v = 128 / 255;
  approx(convertColorValue62(v, 'rec709', 'srgb'), 0.54828, 1e-4);
  approx(convertColorValue62(v, 'rec709', 'gamma22'), 0.54350, 1e-4);
  approx(convertColorValue62(v, 'rec709', 'rec709'), v, 1e-12);
  for (const target of ['srgb', 'gamma22', 'gamma24'] as const) {
    for (let i = 0; i <= 255; i += 17) {
      const there = convertColorValue62(i / 255, 'rec709', target);
      const back = convertColorValue62(there, target, 'rec709');
      assert.ok(Math.abs(back - i / 255) < 1e-9, `${target} round-trip ${i}`);
    }
  }
  // Byte table matches the float conversion exactly.
  const table = colorSpaceTable62('rec709', 'srgb');
  for (let i = 0; i < 256; i++) {
    assert.equal(table[i], Math.round(convertColorValue62(i / 255, 'rec709', 'srgb') * 255));
  }
  assert.equal(colorSpaceShaderCode62('rec709'), 0);
  assert.equal(colorSpaceShaderCode62('srgb'), 1);
  assert.equal(colorSpaceShaderCode62('gamma22'), 2);
});

test('6.2 RGBA conversion is in-place, alpha-safe, identity is a no-op', () => {
  const data = new Uint8ClampedArray([128, 64, 32, 200, 0, 255, 128, 255]);
  assert.equal(convertColorSpaceRgba62(data, 'rec709', 'rec709'), false);
  assert.deepEqual([...data], [128, 64, 32, 200, 0, 255, 128, 255]);
  assert.equal(convertColorSpaceRgba62(data, 'rec709', 'srgb'), true);
  assert.equal(data[3], 200);
  assert.equal(data[7], 255);
  assert.equal(data[0], colorSpaceTable62('rec709', 'srgb')[128]);
  assert.equal(data[4], 0);
  assert.equal(data[5], 255);
});

test('6.2 gamma22 is a valid project space; gamma24/rec2020 are not', () => {
  const fx = makeFixture();
  const seq = fx.state.project.sequences[0]!;
  assert.deepEqual(validateProjectSettingsPatch({ colorSpace: 'gamma22' }, seq), []);
  assert.ok(validateProjectSettingsPatch(
    { colorSpace: 'gamma24' as never }, seq).length > 0);
  const applied = applyProjectSettings(fx.state, { colorSpace: 'gamma22' });
  assert.equal(applied.state.project.sequences[0]!.colorSpace, 'gamma22');
  // Scene evaluation carries the space to the compositor.
  const scene = evaluateScene(applied.state.project, seq.id, 0);
  assert.equal(scene.colorSpace, 'gamma22');
  // Old project without the field: absent = rec709 identity.
  const plain = evaluateScene(fx.state.project, seq.id, 0);
  assert.equal(plain.colorSpace, undefined);
  // Project file round-trip keeps gamma22; hostile value rejected.
  const round = validateProject(JSON.parse(JSON.stringify(applied.state.project)));
  assert.equal(round.sequences[0]!.colorSpace, 'gamma22');
  const hostile = JSON.parse(JSON.stringify(applied.state.project));
  hostile.sequences[0].colorSpace = 'gamma24';
  assert.throws(() => validateProject(hostile));
});

function exportSettings62(over: Record<string, unknown> = {}): Record<string, unknown> {
  const fx = makeFixture();
  const seq = fx.state.project.sequences[0]!;
  return {
    format: 'mp4', width: 1280, height: 720, fps: { num: 30, den: 1 },
    frameCount: 30, includeAudio: false, qualityMode: 'crf', crf: 18,
    videoBitrateKbps: 8000, audio: [],
    masterAudio: clone(seq.masterAudio), ducking: clone(seq.ducking),
    ...over,
  };
}

test('6.2 export tags describe converted pixels; ffmpeg does not re-convert', () => {
  for (const [space, transfer] of [
    ['rec709', 'bt709'], ['srgb', 'iec61966-2-1'], ['gamma22', 'gamma22'],
  ] as const) {
    const joined = buildExportArgs(
      validateExportSettings(exportSettings62({ colorSpace: space })),
      '/tmp/out.mp4').join(' ');
    assert.ok(joined.includes(`-color_trc ${transfer}`), space);
    assert.ok(joined.includes(`in_transfer=${transfer}`), `${space} in_transfer`);
    assert.ok(joined.includes(`out_transfer=${transfer}`), `${space} out_transfer`);
    assert.ok(joined.includes('-color_primaries bt709'), space);
    const req = parseExportRequest({
      ...exportSettings62({ colorSpace: space }), suggestedName: 'x',
    });
    assert.equal(req.colorSpace, space);
  }
  assert.throws(() => validateExportSettings(
    exportSettings62({ colorSpace: 'gamma24' })));
});

// ---------------------------------------------------------- compiled grade
function richGrade62(): ColorGrade {
  const g = defaultColorGrade();
  g.exposure = 0.3; g.brightness = 0.02; g.contrast = 1.12;
  g.saturation = 1.25; g.vibrance = 0.2; g.temperature = 0.3; g.tint = -0.1;
  g.hue = 12; g.highlights = -0.3; g.shadows = 0.25;
  g.whites = 0.1; g.blacks = -0.15;
  g.lift = { r: 0.02, g: 0, b: -0.01 };
  g.gamma = { r: 1.1, g: 1, b: 0.95 };
  g.gain = { r: 1.05, g: 1, b: 0.98 };
  g.globalWheel = { r: 0.03, g: 0, b: -0.02 };
  g.hsl = {
    red: { hue: 10, saturation: 0.25, luminance: 0.05 },
    blue: { hue: -8, saturation: 0.2, luminance: 0 },
    green: { hue: 5, saturation: -0.1, luminance: 0.03, feather: 0.8 },
  };
  g.curves.master = [{ x: 0, y: 0.02 }, { x: 0.5, y: 0.55 }, { x: 1, y: 0.98 }];
  g.curves.red = [{ x: 0, y: 0 }, { x: 0.6, y: 0.66 }, { x: 1, y: 1 }];
  g.lut = { ...generatedLutPresets()[2]!.lut, intensity: 0.8 };
  g.vignette = { amount: 0.35, midpoint: 0.55, feather: 0.6 };
  g.chroma = {
    enabled: true, keyColor: '#00ff00', similarity: 0.25,
    smoothness: 0.1, spill: 0.5,
  };
  return g;
}

test('6.2 compiled grade matches the per-pixel reference (random pixels)', () => {
  const grade = richGrade62();
  const compiled = compileGrade62(grade);
  assert.equal(compiled.identity, false);
  const out: [number, number, number] = [0, 0, 0];
  let seed = 42;
  const rand = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  let maxDiff = 0;
  for (let i = 0; i < 4000; i++) {
    const px: [number, number, number] = [
      Math.floor(rand() * 256), Math.floor(rand() * 256), Math.floor(rand() * 256),
    ];
    const uv = { x: rand(), y: rand() };
    const opacity = 0.3 + rand() * 0.7;
    const ref = applyGradePixel(px, grade, opacity, uv);
    compiled.apply(px[0], px[1], px[2], opacity, uv.x, uv.y, true, out);
    for (let c = 0; c < 3; c++) {
      maxDiff = Math.max(maxDiff, Math.abs(out[c]! - ref[c]!));
    }
  }
  // Curve tables (8192 entries) are the only approximation: < 0.05/255.
  assert.ok(maxDiff < 0.05, `max compiled-vs-reference diff ${maxDiff}`);
});

test('6.2 applyGradeRgba62 matches chroma+grade loop incl. alpha preview', () => {
  const grade = richGrade62();
  const w = 64; const h = 48;
  const base = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < base.length; i++) base[i] = (i * 37) % 256;
  for (const alphaPreview of [false, true]) {
    const fast = new Uint8ClampedArray(base);
    applyGradeRgba62(fast, w, h, grade, 1, { chroma: true, alphaPreview });
    const slow = new Uint8ClampedArray(base);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const keyed = applyChromaPixel(
          [slow[i]!, slow[i + 1]!, slow[i + 2]!], grade.chroma);
        const graded = applyGradePixel([keyed[0], keyed[1], keyed[2]], grade, 1,
          { x: (x + 0.5) / w, y: (y + 0.5) / h });
        if (alphaPreview) {
          const checker = ((x >> 3) + (y >> 3)) % 2 === 0 ? 217 : 115;
          const a = keyed[3] * (slow[i + 3]! / 255);
          slow[i] = Math.round(checker + (graded[0] - checker) * a);
          slow[i + 1] = Math.round(checker + (graded[1] - checker) * a);
          slow[i + 2] = Math.round(checker + (graded[2] - checker) * a);
          slow[i + 3] = 255;
        } else {
          slow[i] = Math.round(graded[0]);
          slow[i + 1] = Math.round(graded[1]);
          slow[i + 2] = Math.round(graded[2]);
          slow[i + 3] = Math.round(slow[i + 3]! * keyed[3]);
        }
      }
    }
    const stats = pixelDiffStats62(fast, slow);
    assert.ok(stats.max <= 1, `alphaPreview=${alphaPreview} max diff ${stats.max}`);
  }
  assert.throws(() => applyGradeRgba62(new Uint8ClampedArray(4), 64, 48, grade));
});

test('6.2 compiled curve matches evaluateCurve and known values', () => {
  const points = [{ x: 0, y: 0.1 }, { x: 0.4, y: 0.7 }, { x: 1, y: 0.9 }];
  const fn = compileCurve62(points);
  for (let i = 0; i <= 100; i++) approx(fn(i / 100), evaluateCurve(points, i / 100), 1e-12);
  approx(fn(0), 0.1, 1e-12);
  approx(fn(1), 0.9, 1e-12);
  approx(compileCurve62([])(0.37), 0.37, 1e-12);
});

test('6.2 pixelDiffStats62 measures mean/max/over8', () => {
  const a = new Uint8ClampedArray([0, 0, 0, 255, 100, 100, 100, 255]);
  const b = new Uint8ClampedArray([10, 0, 0, 255, 100, 90, 100, 255]);
  const stats = pixelDiffStats62(a, b);
  assert.equal(stats.max, 10);
  assert.equal(stats.over8, 2);
  approx(stats.mean, 20 / 6, 1e-9);
  assert.throws(() => pixelDiffStats62(a, new Uint8ClampedArray(4)));
});

// ------------------------------------------------------------- LUT library
const CUBE_2 = [
  'TITLE "test"', 'LUT_3D_SIZE 2',
  '0 0 0', '1 0 0', '0 1 0', '1 1 0',
  '0 0 1', '1 0 1', '0 1 1', '1 1 1', '',
].join('\n');

test('6.2 LUT library list/load/add with opaque ids only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yous62-lut-'));
  try {
    assert.deepEqual(await listLutLibrary62(join(dir, 'missing')), []);
    writeFileSync(join(dir, 'warm.cube'), CUBE_2);
    writeFileSync(join(dir, 'notes.txt'), 'not a lut');
    writeFileSync(join(dir, 'broken.cube'), 'LUT_3D_SIZE 2\nnope\n');
    const entries = await listLutLibrary62(dir);
    assert.deepEqual(entries.map((e) => e.name), ['broken', 'warm']);
    for (const e of entries) {
      assert.match(e.id, /^[a-f0-9]{24}$/);
      assert.ok(!JSON.stringify(e).includes(dir), 'no path leaks to renderer');
    }
    const warm = entries.find((e) => e.name === 'warm')!;
    assert.equal(warm.id, lutLibraryId62('warm.cube'));
    const loaded = await loadLutFromLibrary62(dir, warm.id);
    assert.equal(loaded.lut.size, 2);
    assert.equal(loaded.lut.data.length, 24);
    assert.equal(loaded.fileName, 'warm.cube');
    // Malformed content is rejected by main validation, not delivered.
    const broken = entries.find((e) => e.name === 'broken')!;
    await assert.rejects(loadLutFromLibrary62(dir, broken.id));
    // Add: validates, dedupes identical, suffixes collisions.
    const added = await addLutToLibrary62(dir, 'cool.cube', CUBE_2);
    assert.equal(added.name, 'cool');
    const again = await addLutToLibrary62(dir, 'cool.cube', CUBE_2);
    assert.equal(again.id, added.id);
    const other = CUBE_2.replace('TITLE "test"', 'TITLE "other"');
    const collided = await addLutToLibrary62(dir, 'cool.cube', other);
    assert.equal(collided.name, 'cool-2');
    await assert.rejects(addLutToLibrary62(dir, 'evil.exe', CUBE_2));
    await assert.rejects(addLutToLibrary62(dir, 'bad.cube', 'garbage'));
    await assert.rejects(addLutToLibrary62(
      dir, 'huge.cube', 'x'.repeat(33 * 1024 * 1024)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('6.2 LUT IPC rejects paths, bad ids, unknown ids, symlinks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yous62-lut-sec-'));
  try {
    writeFileSync(join(dir, 'warm.cube'), CUBE_2);
    const outside = join(dir, '..', `outside-${Date.now()}.cube`);
    writeFileSync(outside, CUBE_2);
    try {
      symlinkSync(outside, join(dir, 'escape.cube'));
    } catch { /* symlink may be unavailable; list check still applies */ }
    const entries = await listLutLibrary62(dir);
    assert.ok(!entries.some((e) => e.name === 'escape'),
      'symlinked LUT is never listed');
    // Renderer payload validation: only {id: 24 hex}.
    assert.deepEqual(parseLutLoadRequest62({ id: 'a'.repeat(24) }),
      { id: 'a'.repeat(24) });
    for (const bad of [
      { id: '../../etc/passwd' }, { id: '/etc/passwd' },
      { id: 'warm.cube' }, { id: 'A'.repeat(24) }, { id: 'a'.repeat(23) },
      { id: 'a'.repeat(24), path: '/etc/passwd' }, {}, null, 'warm',
      { id: 42 },
    ]) {
      assert.throws(() => parseLutLoadRequest62(bad), JSON.stringify(bad));
    }
    await assert.rejects(loadLutFromLibrary62(dir, '../../etc/passwd'));
    await assert.rejects(loadLutFromLibrary62(dir, '0'.repeat(24)));
    assert.throws(() => assertLutId62('warm.cube'));
    rmSync(outside, { force: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('6.2 applied library LUT survives library file deletion (embedded)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yous62-lut-embed-'));
  try {
    const entry = await addLutToLibrary62(dir, 'warm.cube', CUBE_2);
    const { lut } = await loadLutFromLibrary62(dir, entry.id);
    const fx = makeFixture();
    const added = addMediaClip(fx, fx.state, 0, 0, 90);
    const clip = clipOf(added.state, added.clipId);
    clip.grade = { ...defaultColorGrade(), lut };
    const saved = serializeProject(added.state.project);
    // Library file disappears (moved machine): project still opens
    // with the full LUT embedded.
    rmSync(dir, { recursive: true, force: true });
    const reopened = deserializeProject(saved).project;
    const reopenedClip = reopened.sequences[0]!.tracks
      .flatMap((t) => t.clips).find((c) => c.id === added.clipId)!;
    assert.equal(reopenedClip.grade.lut?.name, 'warm');
    assert.equal(reopenedClip.grade.lut?.data.length, 24);
    await assert.rejects(loadLutFromLibrary62(dir, entry.id));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------ source guards
test('6.2 compositor guards: LUT mode, mask size, fx+grade, colour pass', () => {
  const root = join(__dirname, '..', '..');
  const compositor = readFileSync(join(root, 'src/renderer/compositor.ts'), 'utf8');
  for (const needle of [
    "lut.dimension === 3 ? 2 : 1", // 3D LUT actually applies on WebGL2
    'uColorConv', 'convertColor62', 'bt709Decode62',
    'convertColorSpaceRgba62', 'applyGradeRgba62',
    'grade the effects/brush output',
  ]) {
    assert.ok(compositor.includes(needle), `compositor missing ${needle}`);
  }
  // uMaskSize is set before the no-mask early return.
  const maskFn = compositor.slice(compositor.indexOf('private setMaskUniforms'));
  assert.ok(maskFn.indexOf("u('uMaskSize')") < maskFn.indexOf('if (!mask) return;'),
    'uMaskSize set for unmasked layers too');
  const main = readFileSync(join(root, 'src/main/main.ts'), 'utf8');
  for (const needle of ['CHANNELS.lutList', 'CHANNELS.lutLoad', 'parseLutLoadRequest62']) {
    assert.ok(main.includes(needle), `main missing ${needle}`);
  }
  const preload = readFileSync(join(root, 'src/main/preload.ts'), 'utf8');
  assert.ok(preload.includes("lutList: 'lut:list'"));
  assert.ok(preload.includes("lutLoad: 'lut:load'"));
  const panel = readFileSync(join(root, 'src/renderer/colorPanel.ts'), 'utf8');
  assert.ok(!panel.includes('file.path'), 'renderer never sees LUT paths');
  assert.ok(panel.includes('file.id'), 'browser loads by opaque id');
});
