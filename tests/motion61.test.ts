// 6.1 phase C (motion): temporal motion blur (sub-frame scene variants
// + premultiplied accumulation reference), named ease presets,
// multi-keyframe selection ops, floating/fade/bounce/smooth/camera-shake
// presets, custom motion presets in Preferences, visible motion path
// geometry. The compositor paths (Canvas2D 'lighter' / WebGL2 additive)
// are source-guarded; pixel behaviour is proven on the core reference
// they mirror, plus Electron E2E screenshots in the phase report.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  EASE_PRESETS61, accumulatePremultiplied61, applyCustomMotionPreset61,
  applyEasePreset61, applyEasePresetToTrack61, applyMotionPresetToCamera61,
  applyMotionPresetToClip61, captureMotionPreset61,
  compositePremultiplied61, copySelectedKeyframes61, defaultMotionBlur61,
  deleteKeyframes61, detectEasePreset61, insertMotionPathKeyframe61,
  isMotionBlurActive61, motionBlurOffsets61, motionPathPoints61,
  moveKeyframes61, nearestMotionPathFrame61, normalizeMotionBlur61,
  pickMotionBlurVariants61, sampleMotionPath61,
  selectKeyframesInRange61, validateMotionBlur61, validateMotionPreset61,
} from '../src/core/motion61.js';
import {
  MOTION_PRESETS, generateMotionPreset,
} from '../src/core/fx51.js';
import {
  evaluatePositionTrack, pasteKeyframesAt, validateTrack,
  type KeyframeTrack,
} from '../src/core/keyframes.js';
import { evaluateScene } from '../src/core/scene.js';
import {
  clone, defaultCamera, makeSequence, type Clip,
} from '../src/core/model.js';
import { validateProject } from '../src/core/validate.js';
import {
  EditorStore, addClip, setClipKeyframes, updateClipProps,
} from '../src/core/timeline.js';
import {
  defaultPreferences, deleteMotionPreset61, parsePreferencesJson,
  saveMotionPreset61, serializePreferences, validatePreferences,
} from '../src/core/preferences.js';
import { ANIMATION_CATALOG } from '../src/core/effects.js';
import { addMediaClip, clipOf, makeFixture } from './helpers.js';

const MB = { enabled: true, shutterAngleDeg: 180, samples: 8 };

/** Fixture with one fast-moving media clip (0 -> 600px over 60 frames). */
function movingFixture(motionBlur: Clip['motionBlur'] | null = MB) {
  const fixture = makeFixture();
  const added = addMediaClip(fixture, fixture.state, 0, 0, 300);
  let state = setClipKeyframes(added.state, added.clipId, {
    position: [
      { frame: 0, value: [-300, 0], easing: 'linear' },
      { frame: 60, value: [300, 0], easing: 'linear' },
    ],
  });
  if (motionBlur) {
    state = updateClipProps(state, added.clipId, { motionBlur });
  }
  return { fixture, state, clipId: added.clipId };
}

// ---------------------------------------------------------- settings
test('6.1 motion blur settings: validate strict, normalize clamps', () => {
  assert.deepEqual(validateMotionBlur61(MB), []);
  assert.ok(validateMotionBlur61({ ...MB, samples: 99 }).length > 0);
  assert.ok(validateMotionBlur61({ ...MB, samples: 2.5 }).length > 0);
  assert.ok(validateMotionBlur61({ ...MB, shutterAngleDeg: 361 }).length > 0);
  assert.ok(validateMotionBlur61({ ...MB, evil: 1 }).length > 0);
  assert.ok(validateMotionBlur61(null).length > 0);
  assert.deepEqual(normalizeMotionBlur61({ enabled: true, samples: 99 }),
    { enabled: true, shutterAngleDeg: 180, samples: 32 });
  assert.deepEqual(normalizeMotionBlur61(null), defaultMotionBlur61());
  assert.equal(isMotionBlurActive61(MB), true);
  assert.equal(isMotionBlurActive61({ ...MB, enabled: false }), false);
  assert.equal(isMotionBlurActive61({ ...MB, shutterAngleDeg: 0 }), false);
  assert.equal(isMotionBlurActive61(undefined), false);
});

test('6.1 motion blur offsets: symmetric span, preview cap keeps span', () => {
  const offsets = motionBlurOffsets61(MB);
  assert.equal(offsets.length, 8);
  assert.ok(Math.abs(offsets[0]! + offsets[7]!) < 1e-12, 'symmetric');
  assert.ok(offsets[0]! > -0.25 && offsets[7]! < 0.25, '180deg = half frame');
  const capped = motionBlurOffsets61({ ...MB, samples: 32 }, 8);
  assert.equal(capped.length, 8);
  assert.ok(Math.abs(capped[0]! - offsets[0]!) < 1e-12, 'same span');
  const full = motionBlurOffsets61({ ...MB, shutterAngleDeg: 360 });
  assert.ok(full[0]! > -0.5 && full[full.length - 1]! < 0.5);
  assert.deepEqual(motionBlurOffsets61({ ...MB, enabled: false }), []);
  assert.deepEqual(pickMotionBlurVariants61([0, 1, 2, 3, 4, 5, 6, 7], 4),
    [1, 3, 5, 7]);
});

// ---------------------------------------------------------- scene variants
test('6.1 motion blur: scene variants re-evaluate sub-frame motion', () => {
  const { state, clipId } = movingFixture();
  const seqId = state.project.sequences[0]!.id;
  const scene = evaluateScene(state.project, seqId, 30);
  const layer = scene.layers.find((l) => l.clipId === clipId)!;
  assert.ok(layer.motionBlur, 'variants attached');
  assert.equal(layer.motionBlur!.variants.length, 8);
  const xs = layer.motionBlur!.variants.map((v) => v!.transform.x);
  // 10px/frame, shutter spans half a frame: spread ~4.4px, monotonic,
  // centred on the frame position (x=0 at frame 30).
  for (let i = 1; i < xs.length; i++) assert.ok(xs[i]! > xs[i - 1]!);
  assert.ok(xs[xs.length - 1]! - xs[0]! > 4 && xs[xs.length - 1]! - xs[0]! < 5);
  assert.ok(Math.abs((xs[0]! + xs[xs.length - 1]!) / 2) < 0.01);
  assert.equal(layer.transform.x, 0);
  // Variants do not recursively carry motion blur.
  assert.equal(layer.motionBlur!.variants[0]!.motionBlur, undefined);
});

test('6.1 motion blur: absent/disabled/shutter-0 = no variants (identity)', () => {
  for (const mb of [null, { ...MB, enabled: false },
    { ...MB, shutterAngleDeg: 0 }]) {
    const { state, clipId } = movingFixture(mb);
    const scene = evaluateScene(
      state.project, state.project.sequences[0]!.id, 30);
    const layer = scene.layers.find((l) => l.clipId === clipId)!;
    assert.equal(layer.motionBlur, undefined);
  }
});

test('6.1 motion blur: preview cap vs full export sample count', () => {
  const { state, clipId } = movingFixture({ ...MB, samples: 32 });
  const seqId = state.project.sequences[0]!.id;
  const preview = evaluateScene(state.project, seqId, 30,
    { motionBlurSampleCap: 8 });
  assert.equal(preview.layers.find((l) => l.clipId === clipId)!
    .motionBlur!.variants.length, 8);
  const full = evaluateScene(state.project, seqId, 30);
  assert.equal(full.layers.find((l) => l.clipId === clipId)!
    .motionBlur!.variants.length, 32);
});

test('6.1 motion blur: samples before clip start are absent (null)', () => {
  const fixture = makeFixture();
  const added = addMediaClip(fixture, fixture.state, 10, 0, 300);
  let state = setClipKeyframes(added.state, added.clipId, {
    position: [
      { frame: 0, value: [0, 0], easing: 'linear' },
      { frame: 60, value: [600, 0], easing: 'linear' },
    ],
  });
  state = updateClipProps(state, added.clipId,
    { motionBlur: { enabled: true, shutterAngleDeg: 360, samples: 8 } });
  const scene = evaluateScene(
    state.project, state.project.sequences[0]!.id, 10);
  const layer = scene.layers.find((l) => l.clipId === added.clipId)!;
  const variants = layer.motionBlur!.variants;
  assert.ok(variants.slice(0, 4).every((v) => v === null),
    'shutter open before the element exists');
  assert.ok(variants.slice(4).every((v) => v !== null));
});

test('6.1 motion blur: entrance animation is sampled at sub-times', () => {
  const fixture = makeFixture();
  const added = addMediaClip(fixture, fixture.state, 0, 0, 300);
  let state = updateClipProps(added.state, added.clipId, {
    animation: {
      in: { preset: 'fade', durationFrames: 30, easing: 'linear' },
      out: { preset: 'none', durationFrames: 15, easing: 'ease-in' },
    },
    motionBlur: { enabled: true, shutterAngleDeg: 360, samples: 8 },
  });
  state = setClipKeyframes(state, added.clipId, {
    position: [
      { frame: 0, value: [0, 0], easing: 'linear' },
      { frame: 60, value: [0, 0], easing: 'linear' },
    ],
  });
  const scene = evaluateScene(
    state.project, state.project.sequences[0]!.id, 15);
  const layer = scene.layers.find((l) => l.clipId === added.clipId)!;
  const opacities = layer.motionBlur!.variants
    .map((v) => v!.opacity);
  for (let i = 1; i < opacities.length; i++) {
    assert.ok(opacities[i]! >= opacities[i - 1]!);
  }
  assert.ok(opacities[opacities.length - 1]! > opacities[0]!,
    'fade progresses inside the exposure');
});

test('6.1 motion blur: nested sequence clip settings reach leaf layers', () => {
  const fixture = makeFixture();
  const added = addMediaClip(fixture, fixture.state, 0, 0, 300);
  const project = clone(added.state.project);
  const inner = makeSequence('داخلي');
  const innerVideo = inner.tracks.find((t) => t.kind === 'video')!;
  const leaf = clone(clipOf(added.state, added.clipId)!);
  leaf.trackId = innerVideo.id;
  leaf.keyframes = {
    position: [
      { frame: 0, value: [-300, 0], easing: 'linear' },
      { frame: 60, value: [300, 0], easing: 'linear' },
    ],
  };
  innerVideo.clips.push(leaf);
  project.sequences.push(inner);
  // Outer clip becomes a nested-sequence container carrying the blur.
  const outer = project.sequences[0]!;
  const container = outer.tracks.flatMap((t) => t.clips)
    .find((c) => c.id === added.clipId)!;
  container.kind = 'sequence';
  container.sequenceId = inner.id;
  delete container.mediaId;
  container.motionBlur = MB;
  const scene = evaluateScene(project, outer.id, 30);
  const layer = scene.layers.find((l) => l.clipId === leaf.id)!;
  assert.ok(layer.motionBlur, 'leaf inherits container motion blur');
  const xs = layer.motionBlur!.variants.map((v) => v!.transform.x);
  assert.ok(xs[xs.length - 1]! - xs[0]! > 4);
});

test('6.1 motion blur: union of offsets is capped across layers', () => {
  const fixture = makeFixture();
  const added = addMediaClip(fixture, fixture.state, 0, 0, 300);
  const project = clone(added.state.project);
  const seq = project.sequences[0]!;
  const template = clone(clipOf(added.state, added.clipId)!);
  seq.tracks = seq.tracks.filter((t) => t.kind !== 'video');
  for (let i = 0; i < 12; i++) {
    const track = {
      ...clone(seq.tracks[0]!), id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      kind: 'video' as const, name: `V${i}`, clips: [] as Clip[],
    };
    const clip = clone(template);
    clip.id = `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`;
    clip.trackId = track.id;
    clip.motionBlur = {
      enabled: true, shutterAngleDeg: 30 * (i + 1), samples: 32,
    };
    clip.keyframes = {
      position: [
        { frame: 0, value: [0, 0], easing: 'linear' },
        { frame: 60, value: [600, 0], easing: 'linear' },
      ],
    };
    track.clips.push(clip);
    seq.tracks.push(track);
  }
  const scene = evaluateScene(project, seq.id, 30);
  const distinct = new Set<string>();
  for (const layer of scene.layers) {
    for (const o of layer.motionBlur?.offsets ?? []) {
      distinct.add(o.toFixed(6));
    }
  }
  assert.ok(distinct.size <= 96, `distinct offsets ${distinct.size} <= 96`);
  assert.ok(scene.layers.some((l) => l.motionBlur), 'some layers keep blur');
});

// ---------------------------------------------------------- pixels
function barImage(w: number, h: number, cx: number, halfW: number) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (Math.abs(x - cx) <= halfW) d.set([255, 255, 255, 255], (y * w + x) * 4);
    }
  }
  return d;
}
const alphaProfile = (d: Uint8ClampedArray, w: number, y: number) =>
  Array.from({ length: w }, (_, x) => d[(y * w + x) * 4 + 3]!);

test('6.1 motion blur pixels: fast element spreads, static stays sharp', () => {
  const w = 120, h = 20;
  const bg = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < bg.length; i += 4) bg.set([0, 0, 0, 255], i);
  // Sharp: one sample. Blurred: 8 samples sweeping 40px (fast motion).
  const sharp = compositePremultiplied61(bg,
    accumulatePremultiplied61([{ data: barImage(w, h, 60, 4), opacity: 1 }], w, h));
  const samples = Array.from({ length: 8 }, (_, i) => ({
    data: barImage(w, h, 40 + (40 * i) / 7, 4), opacity: 1,
  }));
  const blurred = compositePremultiplied61(bg,
    accumulatePremultiplied61(samples, w, h));
  const litWidth = (d: Uint8ClampedArray) =>
    alphaProfile(d, w, 10).filter((a) => a > 0).length;
  // Composite over opaque bg: alpha is 255 everywhere; measure red.
  const redWidth = (d: Uint8ClampedArray, threshold: number) =>
    Array.from({ length: w }, (_, x) => d[(10 * w + x) * 4]!)
      .filter((r) => r > threshold).length;
  assert.equal(redWidth(sharp, 10), 9, 'sharp bar width');
  assert.ok(redWidth(blurred, 10) > 40, 'blurred spread is measurable');
  assert.ok(redWidth(blurred, 200) < redWidth(sharp, 200),
    'peak intensity drops as energy spreads');
  void litWidth;
  // Static identity: identical samples average to the sharp image.
  const statik = compositePremultiplied61(bg, accumulatePremultiplied61(
    Array.from({ length: 8 }, () => ({
      data: barImage(w, h, 60, 4), opacity: 1,
    })), w, h));
  assert.deepEqual([...statik], [...sharp]);
  // Disabled/absent = single sample identity already proven above;
  // null samples dim (element absent part of the exposure).
  const dimmed = compositePremultiplied61(bg, accumulatePremultiplied61(
    [{ data: barImage(w, h, 60, 4), opacity: 1 }, null, null, null], w, h));
  assert.ok(dimmed[(10 * w + 60) * 4]! < 80, 'quarter exposure dims');
});

test('6.1 motion blur pixels: more samples = smoother gradient', () => {
  const w = 160, h = 8;
  const bg = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < bg.length; i += 4) bg.set([0, 0, 0, 255], i);
  const profile = (count: number) => {
    const samples = Array.from({ length: count }, (_, i) => ({
      data: barImage(w, h, 40 + (80 * (i + 0.5)) / count, 3), opacity: 1,
    }));
    const out = compositePremultiplied61(bg,
      accumulatePremultiplied61(samples, w, h));
    return Array.from({ length: w }, (_, x) => out[(4 * w + x) * 4]!);
  };
  const maxJump = (p: number[]) => Math.max(
    ...p.slice(1).map((v, i) => Math.abs(v - p[i]!)));
  assert.ok(maxJump(profile(24)) < maxJump(profile(4)),
    '24 samples smoother than 4 over the same span');
});

// ---------------------------------------------------------- project compat
test('6.1 motion blur: old project loads, new field round-trips, bad rejected', () => {
  const { state } = movingFixture(null);
  const oldJson = clone(state.project);
  assert.ok(validateProject(oldJson), 'pre-6.1 project validates');
  const { state: withMb } = movingFixture();
  const roundTrip = validateProject(clone(withMb.project));
  const clip = roundTrip.sequences[0]!.tracks
    .flatMap((t) => t.clips)[0]!;
  assert.deepEqual(clip.motionBlur, MB);
  const bad = clone(withMb.project);
  (bad.sequences[0]!.tracks.flatMap((t) => t.clips)[0]!
    .motionBlur as { samples: number }).samples = 99;
  assert.throws(() => validateProject(bad));
});

// ---------------------------------------------------------- ease presets
test('6.1 ease presets: apply/detect/custom, spatial preserved', () => {
  const kf = {
    frame: 10, value: [5, 5], easing: 'linear' as const,
    spatial: { in: [-10, 0] as [number, number], out: [10, 0] as [number, number] },
  };
  for (const info of EASE_PRESETS61) {
    const applied = applyEasePreset61(kf, info.id);
    assert.equal(detectEasePreset61(applied), info.id);
    assert.deepEqual(applied.spatial, kf.spatial);
    assert.deepEqual(applied.value, [5, 5]);
  }
  const custom = applyEasePreset61(kf, 'ease-out');
  custom.bezier = [0.1, 0.9, 0.2, 0.1];
  assert.equal(detectEasePreset61(custom), 'custom');
  assert.equal(detectEasePreset61(
    { frame: 0, value: 0, easing: 'bezier' }), 'ease-in-out',
    'handle-less bezier is the engine default');
  const track: KeyframeTrack = [
    { frame: 0, value: 0, easing: 'linear' },
    { frame: 10, value: 1, easing: 'linear' },
    { frame: 20, value: 2, easing: 'linear' },
  ];
  const eased = applyEasePresetToTrack61(track, 'ease-in', [0, 20]);
  assert.equal(detectEasePreset61(eased[0]!), 'ease-in');
  assert.equal(detectEasePreset61(eased[1]!), 'linear');
  assert.equal(detectEasePreset61(eased[2]!), 'ease-in');
});

// ---------------------------------------------------------- multi-select
test('6.1 multi-keyframe: group move clamps, delete/copy/range/paste', () => {
  const track: KeyframeTrack = [0, 10, 20, 30, 40].map((frame) => ({
    frame, value: frame, easing: 'linear' as const,
  }));
  assert.deepEqual(selectKeyframesInRange61(track, 25, 5), [10, 20]);
  const moved = moveKeyframes61(track, [10, 20], 5, 100);
  assert.equal(moved.deltaApplied, 5);
  assert.deepEqual(moved.track.map((k) => k.frame), [0, 15, 25, 30, 40]);
  // Collision with unselected at 30: stops before overwriting it.
  const blocked = moveKeyframes61(track, [10, 20], 15, 100);
  assert.equal(blocked.deltaApplied, 9);
  assert.deepEqual(blocked.track.map((k) => k.frame), [0, 19, 29, 30, 40]);
  // Bounds: stops before the unselected neighbour at 0, and cannot
  // pass maxFrame.
  assert.equal(moveKeyframes61(track, [10, 20], -50).deltaApplied, -9);
  assert.equal(moveKeyframes61(track, [30, 40], 50, 45).deltaApplied, 5);
  assert.deepEqual(deleteKeyframes61(track, [10, 30]).map((k) => k.frame),
    [0, 20, 40]);
  const copied = copySelectedKeyframes61(track, [10, 20]);
  const pasted = pasteKeyframesAt(
    deleteKeyframes61(track, [10, 20]), copied, 12);
  assert.deepEqual(pasted.map((k) => k.frame), [0, 12, 22, 30, 40],
    'group paste preserves spacing');
  // Input untouched.
  assert.deepEqual(track.map((k) => k.frame), [0, 10, 20, 30, 40]);
});

test('6.1 multi-keyframe: group move is one undo step', () => {
  const fixture = makeFixture();
  const added = addMediaClip(fixture, fixture.state, 0, 0, 300);
  const track: KeyframeTrack = [0, 10, 20].map((frame) => ({
    frame, value: [frame, 0], easing: 'linear' as const,
  }));
  const store = new EditorStore(
    setClipKeyframes(added.state, added.clipId, { position: track }));
  const result = moveKeyframes61(track, [10, 20], 7, 299);
  store.execute('group move', (s) => setClipKeyframes(
    s, added.clipId, { position: result.track }));
  assert.deepEqual(
    clipOf(store.state, added.clipId)!.keyframes!.position!
      .map((k) => k.frame),
    [0, 17, 27]);
  assert.ok(store.undo());
  assert.deepEqual(
    clipOf(store.state, added.clipId)!.keyframes!.position!
      .map((k) => k.frame),
    [0, 10, 20], 'one undo restores the whole group');
});

// ---------------------------------------------------------- presets
test('6.1 presets: fade/bounce/smooth/floating/camera-shake generate valid editable tracks', () => {
  const ids = MOTION_PRESETS.map((p) => p.id);
  for (const id of ['fade', 'bounce', 'smooth-entrance', 'smooth-exit',
    'floating', 'camera-shake', 'slow-zoom-in', 'pan-left',
    'rotate-slow', 'gentle-shake'] as const) {
    assert.ok(ids.includes(id), `${id} present`);
  }
  for (const info of MOTION_PRESETS) {
    const tracks = generateMotionPreset(info.id,
      { durationFrames: 90, width: 1920, height: 1080 });
    for (const track of [tracks.position, tracks.scale, tracks.rotation,
      ...(tracks.opacity ? [tracks.opacity] : [])]) {
      assert.ok(validateTrack(track).valid, `${info.id} track valid`);
      assert.ok(track.every((kf) => kf.frame >= 0 && kf.frame <= 89));
    }
  }
  const floating = generateMotionPreset('floating',
    { durationFrames: 144, width: 1920, height: 1080 });
  const ys = floating.position.map((kf) => (kf.value as number[])[1]!);
  assert.equal(ys[0], 0);
  assert.equal(ys[ys.length - 1], 0, 'floating loops back to rest');
  assert.ok(Math.min(...ys) < -5 && Math.max(...ys) > 5, 'bobbing both ways');
  const fade = generateMotionPreset('fade', { durationFrames: 90 });
  assert.equal(fade.opacity![0]!.value, 0);
  assert.equal(fade.opacity![fade.opacity!.length - 1]!.value, 1);
  const bounce = generateMotionPreset('bounce',
    { durationFrames: 90, height: 1080 });
  const bounceYs = bounce.position.map((kf) => (kf.value as number[])[1]!);
  assert.ok(bounceYs[0]! < -200, 'starts above');
  assert.equal(bounceYs[bounceYs.length - 1], 0, 'settles');
  const entrance = generateMotionPreset('smooth-entrance',
    { durationFrames: 90, height: 1080 });
  assert.equal(entrance.opacity![0]!.value, 0);
  assert.ok((entrance.position[0]!.value as number[])[1]! > 0);
  const exit = generateMotionPreset('smooth-exit',
    { durationFrames: 90, height: 1080 });
  assert.equal(exit.opacity![exit.opacity!.length - 1]!.value, 0);
  const shake = generateMotionPreset('camera-shake',
    { durationFrames: 90, width: 1920 });
  const gentle = generateMotionPreset('gentle-shake',
    { durationFrames: 90, width: 1920 });
  const amp = (t: KeyframeTrack) => Math.max(
    ...t.map((kf) => Math.abs((kf.value as number[])[0]!)));
  assert.ok(amp(shake.position) > amp(gentle.position),
    'camera shake stronger than gentle shake');
  assert.equal(MOTION_PRESETS.find((p) => p.id === 'camera-shake')!.target,
    'camera');
});

test('6.1 presets: clip apply offsets base, camera apply offsets time/base', () => {
  const clipKeyframes = applyMotionPresetToClip61(
    { transform: { x: 100, y: 50, scale: 1, rotation: 0 } },
    'pan-right', 60, 1920, 1080);
  assert.equal((clipKeyframes.position![0]!.value as number[])[0],
    100 - 1920 * 0.03);
  assert.equal(clipKeyframes.opacity, undefined,
    'pan carries no opacity track');
  const fadeKf = applyMotionPresetToClip61(
    { transform: { x: 0, y: 0, scale: 1, rotation: 0 } },
    'fade', 60, 1920, 1080);
  assert.ok(fadeKf.opacity);
  const camera = { ...defaultCamera(), x: 10, scale: 2 };
  const next = applyMotionPresetToCamera61(
    camera, 'camera-shake', 100, 60, 1920, 1080);
  assert.equal(next.keyframes.position![0]!.frame, 100);
  assert.deepEqual(next.keyframes.position![0]!.value, [10, 0]);
  assert.equal(next.keyframes.scale![0]!.value, 2);
});

// ---------------------------------------------------------- custom presets
test('6.1 custom motion presets: capture/apply filter+clamp, preferences strict', () => {
  const fixture = makeFixture();
  const added = addMediaClip(fixture, fixture.state, 0, 0, 300);
  let state = setClipKeyframes(added.state, added.clipId, {
    position: [
      { frame: 0, value: [0, 0], easing: 'bezier', bezier: [0, 0, 0.58, 1] },
      { frame: 50, value: [200, 0], easing: 'linear' },
    ],
    fontSize: [{ frame: 0, value: 72, easing: 'linear' }],
  });
  state = updateClipProps(state, added.clipId, { motionBlur: MB });
  const clip = clipOf(state, added.clipId)!;
  const preset = captureMotionPreset61('انزلاقي', clip);
  assert.deepEqual(validateMotionPreset61(preset), []);
  // Apply to a shorter media clip: fontSize filtered, frames clamped.
  const applied = applyCustomMotionPreset61('media', preset, 30);
  assert.equal(applied.keyframes.fontSize, undefined);
  assert.equal(applied.keyframes.position![1]!.frame, 29);
  assert.deepEqual(applied.motionBlur, MB);
  // Preferences: save/replace/delete/round-trip/old file.
  let prefs = saveMotionPreset61(defaultPreferences(), preset);
  assert.equal(prefs.motionPresets61.length, 1);
  prefs = saveMotionPreset61(prefs, preset);
  assert.equal(prefs.motionPresets61.length, 1, 'replace by name');
  const roundTrip = parsePreferencesJson(serializePreferences(prefs));
  assert.deepEqual(roundTrip.motionPresets61, prefs.motionPresets61);
  const old = clone(defaultPreferences()) as unknown as Record<string, unknown>;
  delete old.motionPresets61;
  assert.deepEqual(validatePreferences(old).motionPresets61, []);
  prefs = deleteMotionPreset61(prefs, 'انزلاقي');
  assert.equal(prefs.motionPresets61.length, 0);
  // Strict: unknown prop, hostile track, empty preset rejected.
  assert.throws(() => saveMotionPreset61(defaultPreferences(), {
    name: 'x', keyframes: { evil: [] } as never,
  }));
  assert.ok(validateMotionPreset61({
    name: 'x',
    keyframes: { position: [{ frame: -1, value: [0, 0], easing: 'linear' }] },
  }).length > 0);
  assert.ok(validateMotionPreset61({ name: 'x', keyframes: {} }).length > 0);
  // Animation preset ids stay in sync with the catalog.
  for (const entry of ANIMATION_CATALOG) {
    assert.deepEqual(validateMotionPreset61({
      name: 'x',
      keyframes: { opacity: [{ frame: 0, value: 1, easing: 'linear' }] },
      animation: {
        in: { preset: entry.preset, durationFrames: 10, easing: 'ease-out' },
        out: { preset: 'none', durationFrames: 10, easing: 'ease-in' },
      },
    }), [], entry.preset);
  }
});

// ---------------------------------------------------------- motion path
test('6.1 motion path: points, speed spacing, nearest, exact insert', () => {
  const track: KeyframeTrack = [
    {
      frame: 0, value: [0, 0], easing: 'bezier', bezier: [0.42, 0, 1, 1],
      spatial: { in: [0, 0], out: [80, -120] },
    },
    {
      frame: 60, value: [400, 0], easing: 'linear',
      spatial: { in: [-80, -120], out: [0, 0] },
    },
  ];
  const points = motionPathPoints61(track);
  assert.equal(points.length, 2);
  assert.deepEqual(points[0]!.spatial!.out, [80, -120]);
  const samples = sampleMotionPath61(track);
  assert.ok(samples.length > 20);
  assert.ok(Math.min(...samples.map((s) => s.y)) < -50,
    'spatial curve bows upward');
  // Ease-in: early samples bunch (slow start), late samples spread.
  const early = Math.hypot(samples[2]!.x - samples[0]!.x,
    samples[2]!.y - samples[0]!.y);
  const late = Math.hypot(
    samples[samples.length - 1]!.x - samples[samples.length - 3]!.x,
    samples[samples.length - 1]!.y - samples[samples.length - 3]!.y);
  assert.ok(late > early, 'sample spacing shows speed');
  const nearest = nearestMotionPathFrame61(track, { x: 200, y: -90 });
  assert.ok(nearest && nearest.frame > 20 && nearest.frame < 45);
  // Insert at frame 30: motion unchanged everywhere, point on path.
  const inserted = insertMotionPathKeyframe61(track, 30);
  assert.equal(inserted.length, 3);
  for (const f of [0, 7, 15, 29, 30, 31, 45, 60]) {
    const before = evaluatePositionTrack(track, f, [0, 0]);
    const after = evaluatePositionTrack(inserted, f, [0, 0]);
    assert.ok(Math.hypot(before[0] - after[0], before[1] - after[1]) < 1e-6,
      `frame ${f} unchanged`);
  }
  assert.ok(inserted[1]!.spatial, 'inserted point carries spatial handles');
  assert.equal(insertMotionPathKeyframe61(track, 0).length, 2,
    'existing frame kept');
});

// ---------------------------------------------------------- source guards
test('6.1 compositor guards: premultiplied accumulation both paths', () => {
  const src = readFileSync(
    join(__dirname, '..', '..', 'src', 'renderer', 'compositor.ts'), 'utf8');
  assert.ok(src.includes('uKind == 3'), 'GL motion-blur sample kind');
  assert.ok(src.includes('uKind == 4'), 'GL motion-blur composite kind');
  assert.ok(src.includes('gl.blendFunc(gl.ONE, gl.ONE)'),
    'GL additive accumulation');
  assert.ok(src.includes("'lighter'"), 'Canvas2D premultiplied accumulation');
  assert.ok(src.includes('motionBlurVariants61'),
    'static-identity skip + preview cap');
  assert.ok(src.includes('previewSampleCap'), 'preview sample cap wired');
  const panel = readFileSync(
    join(__dirname, '..', '..', 'src', 'renderer', 'motionPanel.ts'), 'utf8');
  assert.ok(panel.includes('selectKeyframesInRange61'), 'marquee selection');
  assert.ok(panel.includes('EASE_PRESETS61'), 'named ease presets in panel');
  const main = readFileSync(
    join(__dirname, '..', '..', 'src', 'renderer', 'main.ts'), 'utf8');
  assert.ok(main.includes('syncMotionPath61'), 'visible motion path');
  assert.ok(main.includes('insertMotionPathPoint61'),
    'double-click path insertion');
});
