// Studio Promo template: blueprint slides with tilted media planes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultStudioPromo, evaluateStudioPromo, normalizeStudioPromo,
  evaluateGallery, studioPlaneQuad, studioPromoDuration,
  validateStudioPromo,
} from '../src/core/studioPromo.js';
import { addElementClip, updateClipProps } from '../src/core/timeline.js';
import { evaluateScene, collectAudioSegments } from '../src/core/scene.js';
import { validateProject } from '../src/core/validate.js';
import { clone } from '../src/core/model.js';
import { defaultMotionStyle } from '../src/core/content51.js';
import { makeFixture, makeAsset, clipOf } from './helpers.js';
import { buildBrowserCatalog } from '../src/renderer/ui54-browser.js';

function studioState() {
  const fx = makeFixture();
  const img = makeAsset({
    name: 'photo.png', kind: 'image',
    probe: { width: 1280, height: 720 },
  });
  fx.state.project.mediaPool.push(img);
  fx.asset.probe = {
    ...fx.asset.probe, channels: 2, audioCodec: 'aac',
  };
  const promo = defaultStudioPromo(30);
  promo.slides[0]!.mediaId = fx.asset.id; // real moving video slide
  promo.slides[0]!.muted = false;
  promo.slides[1]!.mediaId = img.id; // still image slide
  const added = addElementClip(fx.state, {
    kind: 'motion', name: 'قالب استديو الشرائح',
    sourceIn: 0, sourceOut: studioPromoDuration(promo),
    motion: { ...defaultMotionStyle('stat') },
    studioPromo: promo,
  });
  return { fx, img, promo, state: added.state, clipId: added.clipId };
}

test('studio promo defaults: 7 slides, duration, outro', () => {
  const promo = defaultStudioPromo(30);
  assert.equal(promo.slides.length, 7);
  assert.equal(promo.slideDurationFrames, 150);
  assert.equal(studioPromoDuration(promo), 7 * 150 + 90);
  assert.equal(promo.gridCols, 3);
  assert.equal(promo.gridRows, 2);
  assert.equal(promo.mode, 'promo');
  assert.ok(promo.slides.every((s) => s.title.length > 0));
});

test('studio promo normalize clamps and validate rejects hostile input', () => {
  const n = normalizeStudioPromo({
    slides: Array.from({ length: 30 }, () => ({
      title: 'x', subtitle: 'y', mediaId: 42, speed: 99,
    })),
    tilt: 99, cameraSpeed: -3, gridCols: 99, bgColor: 'red',
    slideDurationFrames: 1, transitionFrames: 9999,
  });
  assert.equal(n.slides.length, 12);
  assert.equal(n.tilt, 1.6);
  assert.equal(n.cameraSpeed, 0);
  assert.equal(n.gridCols, 8);
  assert.equal(n.bgColor, '#eef1ea');
  assert.equal(n.slides[0]!.mediaId, undefined);
  assert.ok(validateStudioPromo({ slides: 'nope' }).length > 0);
  assert.ok(validateStudioPromo({ slides: [{ title: 1 }] }).length > 0);
  assert.equal(validateStudioPromo(defaultStudioPromo()).length, 0);
});

test('studio evaluation: camera sweeps, transition, outro', () => {
  const promo = defaultStudioPromo(30);
  const a = evaluateStudioPromo(promo, 10);
  const b = evaluateStudioPromo(promo, 140);
  assert.equal(a.phase, 'slide');
  assert.equal(a.index, 0);
  assert.ok(a.camera.rotYDeg > 5, `start rotY ${a.camera.rotYDeg}`);
  assert.ok(b.camera.rotYDeg < a.camera.rotYDeg - 10,
    'camera sweeps around the plane');
  assert.ok(b.transition > 0 && b.nextIndex === 1, 'crossfade to next');
  assert.ok(b.titleReveal >= a.titleReveal);
  const outro = evaluateStudioPromo(promo, 7 * 150 + 45);
  assert.equal(outro.phase, 'outro');
  assert.ok(outro.outroProgress > 0.4 && outro.outroProgress < 0.6);
  const flat = evaluateStudioPromo({ ...promo, tilt: 0 }, 75);
  assert.ok(Math.abs(flat.camera.rotYDeg) < 0.001);
});

test('studio plane quad is a convex perspective tilt', () => {
  const promo = defaultStudioPromo(30);
  const st = evaluateStudioPromo(promo, 20);
  const quad = studioPlaneQuad(st.camera, 16 / 9);
  const moved = quad.corners.some(
    (c) => Math.abs(c.x) > 0.01 || Math.abs(c.y) > 0.01);
  assert.ok(moved, 'corners offset by perspective');
  for (const c of quad.corners) {
    assert.ok(Number.isFinite(c.x) && Math.abs(c.x) <= 1);
    assert.ok(Number.isFinite(c.y) && Math.abs(c.y) <= 1);
  }
});

test('scene expands template: blueprint, video plane, grid, titles', () => {
  const { fx, state } = studioState();
  const seqId = state.project.sequences[0]!.id;
  const scene = evaluateScene(state.project, seqId, 60);
  const parts = scene.layers.map((l) => l.studio?.part).filter(Boolean);
  assert.ok(parts.includes('blueprint'), JSON.stringify(parts));
  assert.ok(parts.includes('grid'));
  const media = scene.layers.find((l) => l.kind === 'media');
  assert.ok(media, 'video slide layer');
  assert.equal(media!.kind === 'media' && media!.assetId, fx.asset.id);
  assert.ok(media!.skewQuad, 'plane is perspective-warped');
  assert.ok(media!.sourceFrame > 0, 'video advances inside the slide');
  const title = scene.layers.find(
    (l) => l.kind === 'text' && l.text === 'VIDEO PROMO');
  assert.ok(title, 'title layer');
  // Image slide at its midpoint.
  const scene2 = evaluateScene(state.project, seqId, 150 + 75);
  const imgLayer = scene2.layers.find((l) => l.kind === 'media');
  assert.ok(imgLayer && imgLayer.kind === 'media'
    && imgLayer.assetKind === 'image', 'image slide layer');
  // Outro layer near the end.
  const scene3 = evaluateScene(state.project, seqId, 7 * 150 + 60);
  assert.ok(scene3.layers.some((l) => l.studio?.part === 'outro'));
  // Placeholder when no media assigned (slide 3).
  const scene4 = evaluateScene(state.project, seqId, 2 * 150 + 75);
  assert.ok(scene4.layers.some((l) => l.studio?.part === 'placeholder'));
});

test('studio slide audio: unmuted video slide exports, muted does not', () => {
  const { state, clipId } = studioState();
  const seqId = state.project.sequences[0]!.id;
  const segments = collectAudioSegments(state.project, seqId, 0, 300);
  assert.ok(segments.some((s) => s.clipId.includes('studio-audio-0')),
    JSON.stringify(segments.map((s) => s.clipId)));
  const clip = clipOf(state, clipId);
  const promo = clone(clip.studioPromo!);
  promo.slides[0]!.muted = true;
  const muted = updateClipProps(state, clipId, { studioPromo: promo });
  const segments2 = collectAudioSegments(muted.project, seqId, 0, 300);
  assert.ok(!segments2.some((s) => s.clipId.includes('studio-audio')));
});

test('studio project round-trips through validation; old projects open', () => {
  const { state } = studioState();
  const validated = validateProject(clone(state.project));
  const clip = validated.sequences[0]!.tracks
    .flatMap((t) => t.clips).find((c) => c.studioPromo);
  assert.ok(clip, 'studioPromo survives validation');
  assert.equal(clip!.studioPromo!.slides.length, 7);
  const fx = makeFixture();
  assert.ok(validateProject(clone(fx.state.project)));
});

test('library catalog exposes the studio template in templates', () => {
  const catalog = buildBrowserCatalog();
  const item = catalog.find((i) => i.id === 'studio:promo');
  assert.ok(item, 'studio item present');
  assert.equal(item!.category, 'template');
  assert.equal(item!.payload.kind, 'studio-promo');
});


test('gallery: free camera presents laid-out planes in turn', () => {
  const promo = defaultStudioPromo(30);
  promo.mode = 'gallery';
  const early = evaluateGallery(promo, 75, 16 / 9);
  const mid = evaluateGallery(promo, 3 * 150 + 75, 16 / 9);
  const late = evaluateGallery(promo, 6 * 150 + 75, 16 / 9);
  assert.ok(early.planes.length >= 2, 'several planes visible at once');
  assert.equal(early.focusIndex, 0);
  assert.equal(mid.focusIndex, 3);
  assert.equal(late.focusIndex, 6);
  for (const st of [early, mid, late]) {
    const focused = st.planes.find((pl) => pl.index === st.focusIndex);
    assert.ok(focused, 'focused plane projected');
    assert.ok(focused!.alpha > 0.5);
    const cx = focused!.corners.reduce((a, c) => a + c.x, 0) / 4;
    assert.ok(cx > 0.2 && cx < 0.8, `focused centred-ish ${cx}`);
    // Depth order: far planes first.
    for (let i = 1; i < st.planes.length; i++) {
      assert.ok(st.planes[i - 1]!.depth >= st.planes[i]!.depth);
    }
  }
  // Camera actually moves between moments (corners shift).
  const a = early.planes.find((pl) => pl.index === 1);
  const b = evaluateGallery(promo, 150 + 75, 16 / 9)
    .planes.find((pl) => pl.index === 1);
  assert.ok(a && b && Math.abs(a.corners[0]!.x - b.corners[0]!.x) > 0.05);
  // Path styles all evaluate; outro phase reached.
  for (const pathStyle of ['free', 'orbit', 'wave'] as const) {
    const st = evaluateGallery({ ...promo, pathStyle }, 300, 16 / 9);
    assert.ok(st.planes.length >= 1, pathStyle);
  }
  assert.equal(evaluateGallery(promo, 7 * 150 + 45, 16 / 9).phase, 'outro');
  // Normalize/validate guard the new fields.
  assert.equal(normalizeStudioPromo({ mode: 'x' }).mode, 'promo');
  assert.ok(validateStudioPromo({ slides: [{}], mode: 'x' }).length > 0);
});

test('gallery scene: multiple warped planes, video + image, title', () => {
  const { fx, state, clipId } = studioState();
  const clip = clipOf(state, clipId);
  const promo = clone(clip.studioPromo!);
  promo.mode = 'gallery';
  const gallery = updateClipProps(state, clipId, { studioPromo: promo });
  const seqId = gallery.project.sequences[0]!.id;
  const scene = evaluateScene(gallery.project, seqId, 75);
  const media = scene.layers.filter((l) => l.kind === 'media');
  assert.ok(media.length >= 2, `planes ${media.length}`);
  assert.ok(media.every((l) => l.skewQuad), 'all planes warped');
  assert.ok(media.some((l) => l.kind === 'media'
    && l.assetId === fx.asset.id), 'video plane present');
  assert.ok(scene.layers.some((l) => l.kind === 'text'
    && l.text === 'VIDEO PROMO'), 'focused title');
  const catalog = buildBrowserCatalog();
  const item = catalog.find((i) => i.id === 'studio:gallery');
  assert.ok(item && item.payload.ref === 'gallery');
});
