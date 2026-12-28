// 6.1 phase A (color): HSL secondary, global wheel, LUT 65/enabled/hover
// wiring, curve presets, wheel numeric fields, colour-space declaration
// + BT.709 export tags. CPU reference is tested directly; the WebGL2
// shader mirror is source-guarded (no GPU in this environment).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyGradePixel, applyHslSecondary, defaultColorGrade, hslMaskWeight,
  hslRangeWeight, hslSecondaryIsNeutral, hslToRgb, isIdentityGrade,
  lutPresetWarning, parseCube, rgbToHsl, sampleLut,
  type ColorGrade,
} from '../src/core/color.js';
import { clone } from '../src/core/model.js';
import { validateGrade, validateProject } from '../src/core/validate.js';
import { EditorStore, setClipGrade } from '../src/core/timeline.js';
import {
  defaultPreferences, deleteCurvePreset61, parsePreferencesJson,
  saveCurvePreset61, serializePreferences, validatePreferences,
} from '../src/core/preferences.js';
import {
  applyProjectSettings, validateProjectSettingsPatch,
} from '../src/core/projectSettings.js';
import { buildExportArgs, validateExportSettings } from '../src/main/mediaJobs.js';
import { parseExportRequest } from '../src/main/ipcValidation.js';
import {
  tripletFromWheelHsl61, wheelHsl61,
} from '../src/renderer/colorPanel.js';
import { addMediaClip, clipOf, makeFixture } from './helpers.js';

const grade = (over: Partial<ColorGrade>): ColorGrade => ({ ...defaultColorGrade(), ...over });
const approx = (a: number, e: number, tol = 1e-6): void => {
  assert.ok(Math.abs(a - e) <= tol, `expected ${e}, got ${a}`);
};

// ------------------------------------------------------------- HSL core
test('6.1 HSL: red pixel moves with red range, untouched by blue range', () => {
  const redShift = grade({ hsl: { red: { hue: 60, saturation: 0, luminance: 0 } } });
  const out = applyGradePixel([255, 0, 0], redShift);
  // Hue 0 + 60 = yellow.
  approx(out[0], 255, 0.01); approx(out[1], 255, 0.01); approx(out[2], 0, 0.01);
  const blueShift = grade({ hsl: { blue: { hue: 60, saturation: 1, luminance: 0.5 } } });
  assert.deepEqual(applyGradePixel([255, 0, 0], blueShift), [255, 0, 0]);
  assert.equal(isIdentityGrade(blueShift), false);
});

test('6.1 HSL: absent field and feather-only are identity; gray untouched', () => {
  assert.equal(hslSecondaryIsNeutral(undefined), true);
  assert.equal(hslSecondaryIsNeutral({}), true);
  assert.equal(hslSecondaryIsNeutral({ red: { hue: 0, saturation: 0, luminance: 0, feather: 1 } }), true);
  assert.equal(isIdentityGrade(grade({})), true);
  assert.deepEqual(applyGradePixel([12, 130, 250], grade({})), [12, 130, 250]);
  const wild = grade({
    hsl: { red: { hue: 180, saturation: 1, luminance: 1 }, blue: { hue: -180, saturation: -1, luminance: -1 } },
  });
  assert.deepEqual(applyGradePixel([128, 128, 128], wild), [128, 128, 128]);
});

test('6.1 HSL: smooth falloff at range boundaries, feather widens support', () => {
  const w0 = hslRangeWeight('red', 0, 1);
  const w15 = hslRangeWeight('red', 15, 1);
  const w30 = hslRangeWeight('red', 30, 1);
  const w45 = hslRangeWeight('red', 45, 1);
  approx(w0, 1);
  assert.ok(w0 > w15 && w15 > w30 && w30 > w45, 'monotonic falloff');
  approx(w45, 0); // default radius 45 degrees
  assert.ok(hslRangeWeight('red', 45, 1, 1) > 0, 'feather 1 reaches 45 degrees');
  approx(hslRangeWeight('red', 45, 1, 0), 0); // feather 0 radius 22.5
  // No jump across the boundary: neighbouring hues differ smoothly.
  const a = hslRangeWeight('red', 44, 1);
  const b = hslRangeWeight('red', 46, 1);
  assert.ok(Math.abs(a - b) < 0.05);
  // Saturation scaling: neutrals get zero weight.
  approx(hslRangeWeight('red', 0, 0), 0);
  approx(hslMaskWeight(1, 0, 0, 'red'), 1);
  approx(hslMaskWeight(0, 0, 1, 'red'), 0);
});

test('6.1 HSL: saturation/luminance move proportionally toward bounds', () => {
  const desat = applyHslSecondary(1, 0, 0, { red: { hue: 0, saturation: -1, luminance: 0 } });
  approx(desat[0], 0.5, 1e-9); approx(desat[1], 0.5, 1e-9); approx(desat[2], 0.5, 1e-9);
  const darker = applyHslSecondary(1, 0, 0, { red: { hue: 0, saturation: 0, luminance: -0.5 } });
  assert.ok(darker[0] < 1 && darker[0] > 0);
  const brighter = applyHslSecondary(0.5, 0, 0, { red: { hue: 0, saturation: 0, luminance: 0.5 } });
  assert.ok(brighter[0] > 0.5);
  // RGB<->HSL round trip.
  const [h, s, l] = rgbToHsl(0.2, 0.6, 0.9);
  const back = hslToRgb(h, s, l);
  approx(back[0], 0.2, 1e-9); approx(back[1], 0.6, 1e-9); approx(back[2], 0.9, 1e-9);
});

test('6.1 HSL + global wheel validate: allowlist and bounds', () => {
  const g = grade({
    hsl: { red: { hue: 30, saturation: 0.2, luminance: -0.1, feather: 0.7 } },
    globalWheel: { r: 0.1, g: -0.05, b: 0 },
    lutEnabled: false,
  });
  const round = validateGrade(clone(g), 'grade');
  assert.deepEqual(round.hsl, g.hsl);
  assert.deepEqual(round.globalWheel, g.globalWheel);
  assert.equal(round.lutEnabled, false);
  const badRange = clone(g) as unknown as Record<string, unknown>;
  badRange.hsl = { pink: { hue: 0, saturation: 0, luminance: 0 } };
  assert.throws(() => validateGrade(badRange, 'grade'));
  const badHue = clone(g);
  badHue.hsl = { red: { hue: 181, saturation: 0, luminance: 0 } };
  assert.throws(() => validateGrade(badHue, 'grade'));
  const badFeather = clone(g);
  badFeather.hsl = { red: { hue: 0, saturation: 0, luminance: 0, feather: 2 } };
  assert.throws(() => validateGrade(badFeather, 'grade'));
  const badGlobal = clone(g);
  badGlobal.globalWheel = { r: 0.6, g: 0, b: 0 };
  assert.throws(() => validateGrade(badGlobal, 'grade'));
});

test('6.1 old project without new fields loads; new fields round-trip', () => {
  const fx = makeFixture();
  const added = addMediaClip(fx, fx.state, 0, 0, 90);
  // Simulate a pre-6.1 project file: no hsl/globalWheel/colorSpace keys.
  const oldJson = JSON.parse(JSON.stringify(added.state.project)) as Record<string, unknown>;
  const loaded = validateProject(oldJson);
  assert.equal(loaded.sequences[0]!.colorSpace, undefined);
  const clip = loaded.sequences[0]!.tracks.flatMap((t) => t.clips)[0]!;
  assert.equal(clip.grade.hsl, undefined);
  assert.equal(isIdentityGrade(clip.grade), true);
  // New fields survive a full project round-trip.
  const store = new EditorStore(added.state);
  const g = defaultColorGrade();
  g.hsl = { orange: { hue: -20, saturation: 0.3, luminance: 0.1, feather: 0.4 } };
  g.globalWheel = { r: 0.02, g: 0, b: -0.02 };
  store.execute('HSL', (s) => setClipGrade(s, added.clipId, g));
  const withColor = applyProjectSettings(store.state, { colorSpace: 'srgb' }).state;
  const round = validateProject(clone(withColor.project));
  assert.equal(round.sequences[0]!.colorSpace, 'srgb');
  const roundClip = round.sequences[0]!.tracks.flatMap((t) => t.clips)[0]!;
  assert.deepEqual(roundClip.grade.hsl, g.hsl);
  assert.deepEqual(roundClip.grade.globalWheel, g.globalWheel);
  // Undo/redo through the existing system.
  assert.ok(store.undo());
  assert.equal(clipOf(store.state, added.clipId).grade.hsl, undefined);
  assert.ok(store.redo());
  assert.deepEqual(clipOf(store.state, added.clipId).grade.hsl, g.hsl);
});

// ------------------------------------------------------------- global wheel
test('6.1 global wheel is a real additive offset, absent = identity', () => {
  const g = grade({ globalWheel: { r: 0.1, g: 0, b: -0.1 } });
  const out = applyGradePixel([100, 100, 100], g);
  approx(out[0], 125.5, 0.01); approx(out[1], 100, 0.01); approx(out[2], 74.5, 0.01);
  assert.equal(isIdentityGrade(g), false);
  assert.equal(isIdentityGrade(grade({ globalWheel: { r: 0, g: 0, b: 0 } })), true);
});

test('6.1 wheel numeric H/S/L round-trip and reach validate bounds', () => {
  const t = { r: 1.3, g: 0.85, b: 0.85 };
  const hsl = wheelHsl61(t, 1, 1.2);
  const back = tripletFromWheelHsl61(hsl.hue, hsl.saturation, hsl.luminance, 1, 1.2, 0, 3);
  approx(back.r, t.r, 1e-9); approx(back.g, t.g, 1e-9); approx(back.b, t.b, 1e-9);
  // Luminance field alone can reach the full gamma range.
  const maxed = tripletFromWheelHsl61(0, 0, 2, 1, 1.2, 0.2, 3);
  assert.deepEqual(maxed, { r: 3, g: 3, b: 3 });
  const clamped = tripletFromWheelHsl61(0, 5, 0, 0, 0.5, -0.5, 0.5);
  assert.ok(clamped.r <= 0.5 && clamped.g >= -0.5 && clamped.b >= -0.5);
  const neutral = wheelHsl61({ r: 1, g: 1, b: 1 }, 1, 1.2);
  approx(neutral.saturation, 0); approx(neutral.luminance, 0);
});

// ------------------------------------------------------------- LUT
function cubeText(size: number, fn: (r: number, g: number, b: number) => [number, number, number]): string {
  const lines = [`LUT_3D_SIZE ${size}`];
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const [or, og, ob] = fn(r / (size - 1), g / (size - 1), b / (size - 1));
        lines.push(`${or.toFixed(6)} ${og.toFixed(6)} ${ob.toFixed(6)}`);
      }
    }
  }
  return lines.join('\n');
}

test('6.1 LUT 65^3 accepted at import, stored as 33^3 with sourceSize', () => {
  const lut = parseCube(cubeText(65, (r, g, b) => [r, g, b]), 'identity65');
  assert.equal(lut.size, 33);
  assert.equal(lut.sourceSize, 65);
  assert.equal(lut.data.length, 33 ** 3 * 3);
  // Identity survives downsampling (tetrahedral resample of identity).
  const sampled = sampleLut(lut, [0.25, 0.5, 0.75]);
  approx(sampled[0], 0.25, 1e-6); approx(sampled[1], 0.5, 1e-6); approx(sampled[2], 0.75, 1e-6);
  // Stored form validates inside a grade.
  const round = validateGrade(clone(grade({ lut })), 'grade');
  assert.equal(round.lut?.size, 33);
  assert.equal(round.lut?.sourceSize, 65);
  // 66 is still rejected; 64 keeps its stored size (previous behaviour).
  assert.throws(() => parseCube('LUT_3D_SIZE 66\n0 0 0\n', 'x'));
  const lut64 = parseCube(cubeText(64, (r, g, b) => [r, g, b]), 'id64');
  assert.equal(lut64.size, 64);
  assert.equal(lut64.sourceSize, undefined);
});

test('6.1 lut.enabled / lutEnabled switch the stage off independently', () => {
  const mono = parseCube(cubeText(2, () => [0, 0, 0]), 'black');
  const on = grade({ lut: mono });
  assert.deepEqual(applyGradePixel([200, 100, 50], on), [0, 0, 0]);
  const off = grade({ lut: { ...mono, enabled: false } });
  assert.deepEqual(applyGradePixel([200, 100, 50], off), [200, 100, 50]);
  assert.equal(isIdentityGrade(off), true);
  const presetOff = grade({ lutPreset: 'mono', lutEnabled: false });
  assert.deepEqual(applyGradePixel([255, 0, 0], presetOff), [255, 0, 0]);
  assert.equal(isIdentityGrade(presetOff), true);
  const presetOn = grade({ lutPreset: 'mono' });
  const out = applyGradePixel([255, 0, 0], presetOn);
  assert.ok(Math.abs(out[0] - out[1]) < 0.01 && Math.abs(out[1] - out[2]) < 0.01,
    'mono preset still applies');
  // Validate keeps enabled flags.
  const round = validateGrade(clone(off), 'grade');
  assert.equal(round.lut?.enabled, false);
});

test('6.1 unknown LUT preset warns explicitly instead of silent ignore', () => {
  assert.ok(lutPresetWarning(grade({ lutPreset: 'nope' }))?.includes('nope'));
  assert.equal(lutPresetWarning(grade({ lutPreset: 'warm' })), null);
  assert.equal(lutPresetWarning(grade({})), null);
  assert.equal(lutPresetWarning(grade({ lutPreset: 'nope', lutEnabled: false })), null);
});

// ------------------------------------------------------------- curve presets
test('6.1 curve presets save/recall/delete in Preferences, old files load', () => {
  const curves = defaultColorGrade().curves;
  curves.master = [{ x: 0, y: 0 }, { x: 0.5, y: 0.7 }, { x: 1, y: 1 }];
  let prefs = saveCurvePreset61(defaultPreferences(), 'تباين ناعم', curves);
  assert.equal(prefs.curvePresets61.length, 1);
  assert.deepEqual(prefs.curvePresets61[0]!.curves.master, curves.master);
  // Replace by name, serialize/parse round-trip.
  prefs = saveCurvePreset61(prefs, 'تباين ناعم', defaultColorGrade().curves);
  assert.equal(prefs.curvePresets61.length, 1);
  const round = parsePreferencesJson(serializePreferences(prefs));
  assert.equal(round.curvePresets61[0]!.name, 'تباين ناعم');
  prefs = deleteCurvePreset61(round, 'تباين ناعم');
  assert.equal(prefs.curvePresets61.length, 0);
  // Pre-6.1 preferences file (no curvePresets61 key) still loads.
  const old = JSON.parse(serializePreferences(defaultPreferences())) as Record<string, unknown>;
  delete old.curvePresets61;
  assert.deepEqual(validatePreferences(old).curvePresets61, []);
  // Hostile preset data is rejected.
  const bad = JSON.parse(serializePreferences(defaultPreferences())) as Record<string, unknown>;
  bad.curvePresets61 = [{ name: 'x', curves: { master: [{ x: 0, y: 0 }], red: [], green: [], blue: [] } }];
  assert.throws(() => validatePreferences(bad));
});

// ------------------------------------------------------------- colour space + export tags
test('6.1 colour space setting validates and applies as one undoable patch', () => {
  const fx = makeFixture();
  assert.deepEqual(
    validateProjectSettingsPatch({ colorSpace: 'srgb' }, fx.state.project.sequences[0]!), []);
  assert.ok(validateProjectSettingsPatch(
    { colorSpace: 'rec2020' as never }, fx.state.project.sequences[0]!).length > 0);
  const applied = applyProjectSettings(fx.state, { colorSpace: 'rec709' });
  assert.equal(applied.state.project.sequences[0]!.colorSpace, 'rec709');
});

function exportSettings(over: Record<string, unknown> = {}): Record<string, unknown> {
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

test('6.1 export args carry BT.709 tags; sRGB changes transfer only', () => {
  const args = buildExportArgs(
    validateExportSettings(exportSettings()), '/tmp/out.mp4');
  const joined = args.join(' ');
  assert.ok(joined.includes('-color_primaries bt709'));
  assert.ok(joined.includes('-color_trc bt709'));
  assert.ok(joined.includes('-colorspace bt709'));
  assert.ok(joined.includes('-color_range tv'));
  assert.ok(joined.includes(
    'scale=in_range=full:out_range=limited:in_primaries=bt709'
    + ':in_transfer=bt709:out_color_matrix=bt709'
    + ':out_primaries=bt709:out_transfer=bt709'));
  const srgb = buildExportArgs(
    validateExportSettings(exportSettings({ colorSpace: 'srgb' })), '/tmp/out.mp4');
  assert.ok(srgb.join(' ').includes('-color_trc iec61966-2-1'));
  assert.ok(srgb.join(' ').includes('-color_primaries bt709'));
  assert.throws(() => validateExportSettings(exportSettings({ colorSpace: 'rec2020' })));
  // IPC layer allowlists and validates the field too.
  const req = parseExportRequest({
    ...exportSettings({ colorSpace: 'srgb' }), suggestedName: 'x',
  });
  assert.equal(req.colorSpace, 'srgb');
  assert.throws(() => parseExportRequest({
    ...exportSettings({ colorSpace: 'rec2020' }), suggestedName: 'x',
  }));
});

// ------------------------------------------------------------- source guards
test('6.1 shader mirrors HSL/global/LUT-enabled; UI wiring present', () => {
  const root = join(__dirname, '..', '..');
  const compositor = readFileSync(join(root, 'src/renderer/compositor.ts'), 'utf8');
  for (const needle of ['uHsl[8]', 'applyHsl61', 'uGlobalWheel', 'lut.enabled !== false']) {
    assert.ok(compositor.includes(needle), `compositor missing ${needle}`);
  }
  const panel = readFileSync(join(root, 'src/renderer/colorPanel.ts'), 'utf8');
  for (const needle of [
    'hslColumn', 'drawHslMask', 'previewGrade', 'curvePresets',
    'lutPresetWarning', 'wheelHsl61', 'color.wheelGlobal',
  ]) {
    assert.ok(panel.includes(needle), `colorPanel missing ${needle}`);
  }
  const main = readFileSync(join(root, 'src/renderer/main.ts'), 'utf8');
  assert.ok(main.includes('lutHoverGrade61'), 'hover preview override wired');
  assert.ok(main.includes("colorSpace: s.colorSpace ?? 'rec709'"), 'export passes colour space');
});
