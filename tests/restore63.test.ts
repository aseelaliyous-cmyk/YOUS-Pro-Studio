// Restore-63: 4.4.5 absent/partial features rebuilt on the new engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SFX_CATALOG63, synthSfxPcm63, sfxWavBytes63, MOTION63_CATALOG,
  defaultMotion63, PHOTO_SHOW63_CATALOG, photoShowLayout63,
  TEXT_ANIM63_CATALOG, evaluateTextAnim63, VFX63_CATALOG, GEO_SHAPES63,
  geoShapePoints63, SOCIAL63, applyFilter63Pixel, distributeCaptionLines63,
  decodeRisk63, normalizeRestore63, validateRestore63,
  trimToPlayheadDelta63, rotationFromPoints63, matchRelinkCandidates63,
  isHeicName63, transitionLayerState63,
} from '../src/core/restore63.js';
import {
  groupClips63, ungroupClips63, expandGroupSelection63, deleteAsset63,
  trimClipToPlayhead63, flipClip63, setClipTransitionOut63, moveClips,
  addElementClip,
} from '../src/core/timeline.js';
import { evaluateScene, collectAudioSegments } from '../src/core/scene.js';
import { validateProject } from '../src/core/validate.js';
import { clone } from '../src/core/model.js';
import { makeFixture, addMediaClip, clipOf } from './helpers.js';

test('SFX catalog: 40 synthesized, non-silent, WAV header', () => {
  assert.equal(SFX_CATALOG63.length, 40);
  const ids = new Set(SFX_CATALOG63.map((s) => s.id));
  assert.equal(ids.size, 40);
  for (const id of ['whoosh', 'pop', 'hit', 'riser', 'heartbeat']) {
    assert.ok(ids.has(id), id);
  }
  for (const entry of SFX_CATALOG63) {
    const pcm = synthSfxPcm63(entry.id, 8000);
    assert.ok(pcm.length > 100, entry.id);
    let peak = 0;
    for (const v of pcm) peak = Math.max(peak, Math.abs(v));
    assert.ok(peak > 0.05, `${entry.id} silent`);
    assert.ok(peak <= 1.01, `${entry.id} clipping`);
  }
  const wav = sfxWavBytes63('whoosh', 8000);
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE');
});

test('motion63 catalog: 7 specialized elements with defaults', () => {
  assert.equal(MOTION63_CATALOG.length, 7);
  for (const m of MOTION63_CATALOG) {
    const d = defaultMotion63(m.kind);
    assert.equal(d.kind, m.kind);
    assert.ok(d.title.length > 0);
  }
});

test('photo show: 6 styles, layout per photo', () => {
  assert.equal(PHOTO_SHOW63_CATALOG.length, 6);
  for (const p of PHOTO_SHOW63_CATALOG) {
    const layout = photoShowLayout63(p.style, 5, 0.3);
    assert.equal(layout.length, 5, p.style);
    for (const item of layout) {
      assert.ok(Number.isFinite(item.x) && Number.isFinite(item.scale));
      assert.ok(item.opacity >= 0 && item.opacity <= 1);
    }
  }
});

test('text anim63: 26 new (48 total), loop keeps moving', () => {
  assert.equal(TEXT_ANIM63_CATALOG.length, 26);
  const loops = TEXT_ANIM63_CATALOG.filter((a) => a.loop);
  assert.ok(loops.length >= 4);
  for (const a of TEXT_ANIM63_CATALOG) {
    const mid = evaluateTextAnim63(a.id, 0.5, 0.6);
    assert.ok(Number.isFinite(mid.opacity), a.id);
  }
  const a = evaluateTextAnim63(loops[0]!.id, 1, 0.2);
  const b = evaluateTextAnim63(loops[0]!.id, 1, 1.1);
  assert.notDeepEqual(
    [a.dyFrac, a.scale, a.opacity], [b.dyFrac, b.scale, b.opacity]);
});

test('vfx63 geo social filter content', () => {
  assert.equal(VFX63_CATALOG.length, 6);
  assert.equal(GEO_SHAPES63.length, 10);
  for (const g of GEO_SHAPES63) {
    assert.ok(geoShapePoints63(g.id).length >= 3, g.id);
  }
  assert.equal(SOCIAL63.length, 8);
  const sepia = applyFilter63Pixel([200, 100, 50], 'sepia', 1);
  assert.ok(sepia[0] >= sepia[1] && sepia[1] >= sepia[2]);
  const neg = applyFilter63Pixel([10, 200, 90], 'negative', 1);
  assert.deepEqual(neg, [245, 55, 165]);
  const rec = applyFilter63Pixel([255, 0, 0], 'recolor', 1, 120);
  assert.ok(rec[1] > 100 && rec[0] < 10);
});

test('transition layer state peaks mid-clip', () => {
  const mid = transitionLayerState63(
    { type: 'flash', color: '#ffffff', direction: 'left' }, 0.5);
  const edge = transitionLayerState63(
    { type: 'flash', color: '#ffffff', direction: 'left' }, 0);
  assert.ok(mid.opacity > edge.opacity);
});

test('captions paste distribution + HEVC risk + heic + relink match', () => {
  const cues = distributeCaptionLines63('سطر أول\n\nسطر ثانٍ أطول قليلاً\nثالث', 1000);
  assert.equal(cues.length, 3);
  assert.equal(cues[0]!.startMs, 1000);
  assert.ok(cues[1]!.startMs >= cues[0]!.endMs);
  assert.equal(decodeRisk63({ videoCodec: 'hevc', width: 1920, height: 1080 }).risky, true);
  assert.equal(decodeRisk63({ videoCodec: 'hevc', width: 1920, height: 1080 }).autoProxy, true);
  assert.equal(decodeRisk63({ videoCodec: 'h264', width: 1920, height: 1080 }).risky, false);
  assert.equal(decodeRisk63({ videoCodec: 'h264', width: 3840, height: 2160 }).risky, true);
  assert.ok(isHeicName63('IMG_1.HEIC'));
  assert.ok(!isHeicName63('a.jpg'));
  const match = matchRelinkCandidates63(
    [{ id: 'a', name: 'x/clip.mp4', contentHash: 'h1' }, { id: 'b', name: 'y.mp4' }],
    [{ name: 'other.mp4', contentHash: 'h1' }, { name: 'Y.MP4' }]);
  assert.equal(match.get('a'), 0);
  assert.equal(match.get('b'), 1);
});

test('normalize/validate restore63 rejects unknown fields', () => {
  assert.deepEqual(validateRestore63({ flipX: true }), []);
  assert.ok(validateRestore63({ bogus: 1 }).length > 0);
  assert.ok(validateRestore63({ sfxId: 'nope' }).length > 0);
  const n = normalizeRestore63({ flipX: true, filter63: 'sepia', junk: 2 });
  assert.equal(n?.flipX, true);
  assert.equal(n?.filter63, 'sepia');
});

test('daily tools: group/ungroup/delete asset/trim/flip/transition out', () => {
  const fx = makeFixture();
  let r = addMediaClip(fx, fx.state, 0, 0, 90);
  let state = r.state; const a = r.clipId;
  r = addMediaClip(fx, state, 90, 90, 180);
  state = r.state; const b = r.clipId;
  state = groupClips63(state, [a, b]);
  assert.ok(clipOf(state, a).restore63?.groupId);
  assert.equal(clipOf(state, a).restore63?.groupId,
    clipOf(state, b).restore63?.groupId);
  assert.deepEqual(
    [...expandGroupSelection63(state, [a])].sort(), [a, b].sort());
  state = ungroupClips63(state, [a, b]);
  assert.equal(clipOf(state, a).restore63?.groupId, undefined);
  state = flipClip63(state, a, 'x');
  assert.equal(clipOf(state, a).restore63?.flipX, true);
  state = flipClip63(state, a, 'x');
  assert.equal(clipOf(state, a).restore63?.flipX, undefined);
  state = setClipTransitionOut63(state, a,
    { type: 'wipe', durationFrames: 12, direction: 'left' });
  assert.equal(clipOf(state, a).restore63?.transitionOut?.type, 'wipe');
  // trim end to playhead 60
  state = trimClipToPlayhead63(state, a, 'end', 60);
  assert.equal(clipOf(state, a).sourceOut - clipOf(state, a).sourceIn, 60);
  assert.equal(trimToPlayheadDelta63(0, 90, 30, 'start'), 30);
  assert.equal(trimToPlayheadDelta63(0, 90, 0, 'start'), null);
  // delete asset in use refuses, with clips removes both
  assert.throws(() => deleteAsset63(state, fx.asset.id, false));
  const after = deleteAsset63(state, fx.asset.id, true);
  assert.ok(!after.project.mediaPool.some((x) => x.id === fx.asset.id));
  assert.throws(() => clipOf(after, a));
});

test('scene: SFX audio segment, transition out, photo show, caption style', () => {
  const fx = makeFixture();
  let r = addMediaClip(fx, fx.state, 0, 0, 90);
  let state = r.state; const a = r.clipId;
  state = setClipTransitionOut63(state, a,
    { type: 'cross-dissolve', durationFrames: 15, direction: 'left' });
  const sfx = addElementClip(state, {
    kind: 'sfx', name: 'whoosh', atFrame: 10, sourceIn: 0, sourceOut: 15,
    restore63: { sfxId: 'whoosh', sfxAnchorClipId: a },
  } as never);
  state = sfx.state;
  const seq = state.project.sequences[0]!;
  const segments = collectAudioSegments(state.project, seq.id, 0, 90);
  assert.ok(segments.some((s) => s.sfxId === 'whoosh'));
  const scene = evaluateScene(state.project, seq.id, 80);
  assert.ok(scene.layers.length >= 1);
  // anchor follows move
  const moved = moveClips(state, [a], 30);
  assert.equal(clipOf(moved, sfx.clipId).startFrame, 40);
  // caption per-line style
  const project = clone(state.project);
  project.sequences[0]!.captions.cues = [{
    id: 'c1', startMs: 0, endMs: 2000, text: 'مرحبا',
    style63: { color: '#ff0000', anim: 'loop-float' as never },
  }];
  const capScene = evaluateScene(project, project.sequences[0]!.id, 10);
  const cap = capScene.layers.find((l) => l.kind === 'caption');
  assert.ok(cap);
  assert.equal(cap!.captionStyle?.color, '#ff0000');
  assert.ok(cap!.textAnim63State);
});

test('save/reopen: restore63 survives validateProject round-trip', () => {
  const fx = makeFixture();
  const r = addMediaClip(fx, fx.state, 0, 0, 90);
  let state = flipClip63(r.state, r.clipId, 'y');
  state = setClipTransitionOut63(state, r.clipId,
    { type: 'zoom', durationFrames: 10, direction: 'in' });
  const reopened = validateProject(clone(state.project));
  const clip = reopened.sequences[0]!.tracks
    .flatMap((t) => t.clips).find((c) => c.id === r.clipId);
  assert.equal(clip?.restore63?.flipY, true);
  assert.equal(clip?.restore63?.transitionOut?.type, 'zoom');
});

test('rotation from two points', () => {
  const d = rotationFromPoints63(
    { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 10 });
  assert.ok(Math.abs(d - 90) < 0.001);
});
