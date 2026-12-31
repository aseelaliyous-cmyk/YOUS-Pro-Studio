// Smoothness release: guards for the measured hot-path fixes.
//  - clone() keeps exact JSON semantics while being a fast plain-data
//    clone (every edit/drag-move clones the whole document).
//  - cachedSequenceDurationFrames never outlives its project object.
//  - searchCommands keeps registry order on ties and finds the new
//    quick commands; no shortcut conflicts are introduced.
//  - serializeProject writes compact JSON and still reads the old
//    pretty-printed container (and vice versa by JSON.parse).
//  - AdaptivePreviewScale52 reset restores full quality (paused
//    still frame) after stepping down during playback.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cachedSequenceDurationFrames, clone, makeEditorState, makeProject, newId,
  sequenceDurationFrames, type Clip,
} from '../src/core/model.js';
import { defaultColorGrade } from '../src/core/color.js';
import { moveClips } from '../src/core/timeline.js';
import {
  COMMAND_DEFINITIONS, findShortcutConflicts, resolveCommandId, searchCommands,
} from '../src/core/commands.js';
import { AdaptivePreviewScale52 } from '../src/core/engine52.js';
import { deserializeProject, serializeProject } from '../src/main/projectStore.js';
import { createZip } from '../src/main/zip.js';
import { makeAsset } from './helpers.js';

function projectWithClips(total: number) {
  const project = makeProject('سلاسة');
  const asset = makeAsset({ probe: { durationSec: 100000 } });
  project.mediaPool.push(asset);
  const seq = project.sequences[0]!;
  const tracks = seq.tracks.filter((t) => t.kind === 'video');
  let n = 0;
  while (n < total) {
    for (const track of tracks) {
      if (n >= total) break;
      const i = track.clips.length;
      const clip: Clip = {
        id: newId(), kind: 'media', name: `clip-${n++}`, trackId: track.id,
        mediaId: asset.id, startFrame: i * 100, sourceIn: i * 90,
        sourceOut: i * 90 + 90, speed: 1,
        transform: { x: 0, y: 0, scale: 1, rotation: 0 }, opacity: 1,
        blendMode: 'normal', muted: false,
        adjustment: { brightness: 0, contrast: 1, saturation: 1 },
        audio: { gainDb: 0, pan: 0 }, grade: defaultColorGrade(),
      };
      track.clips.push(clip);
    }
  }
  return { project, seq };
}

test('smoothness: clone matches JSON round-trip on a real project', () => {
  const { project } = projectWithClips(50);
  const copy = clone(project);
  assert.deepEqual(copy, JSON.parse(JSON.stringify(project)));
  // Deep independence: mutating the clone never touches the source.
  copy.sequences[0]!.tracks[2]!.clips[0]!.startFrame = 99999;
  assert.notEqual(project.sequences[0]!.tracks[2]!.clips[0]!.startFrame, 99999);
});

test('smoothness: clone preserves JSON edge semantics', () => {
  const input = {
    keep: 1, drop: undefined, nan: Number.NaN, inf: Infinity,
    list: [1, undefined, Number.NaN, 'نص', null, { nested: undefined, ok: true }],
    negZero: -0,
  };
  const copy = clone(input) as Record<string, unknown>;
  assert.equal('drop' in copy, false);
  assert.equal(copy.nan, null);
  assert.equal(copy.inf, null);
  assert.deepEqual(copy.list, [1, null, null, 'نص', null, { ok: true }]);
  assert.equal(JSON.stringify(copy), JSON.stringify(JSON.parse(JSON.stringify(input))));
  assert.equal(clone('نص'), 'نص');
  assert.equal(clone(42), 42);
  assert.equal(clone(null), null);
});

test('smoothness: cached duration is correct and keyed by project identity', () => {
  const { project, seq } = projectWithClips(20);
  const expected = sequenceDurationFrames(seq);
  assert.equal(cachedSequenceDurationFrames(project, seq), expected);
  assert.equal(cachedSequenceDurationFrames(project, seq), expected);
  // An edit produces a new project object; the cache must not serve
  // the old duration for it.
  const state = makeEditorState(project);
  const firstId = seq.tracks.find((t) => t.kind === 'video')!.clips[0]!.id;
  const moved = moveClips(state, [firstId], 5000);
  const movedSeq = moved.project.sequences[0]!;
  assert.equal(
    cachedSequenceDurationFrames(moved.project, movedSeq),
    sequenceDurationFrames(movedSeq));
  assert.ok(sequenceDurationFrames(movedSeq) > expected);
});

test('smoothness: command search order, quick commands, no conflicts', () => {
  assert.deepEqual(findShortcutConflicts(COMMAND_DEFINITIONS, {}), []);
  const ids = (q: string) => searchCommands(COMMAND_DEFINITIONS, q, 80)
    .map((h) => h.definition.id);
  // «حفظ» still ranks before «حفظ باسم» (registry order on ties).
  const save = ids('حفظ');
  assert.ok(save.indexOf('project.save') < save.indexOf('project.saveAs'));
  // New quick paths are findable in Arabic and English.
  assert.ok(ids('نص حر').includes('clip.addText'));
  assert.ok(ids('free text').includes('clip.addText'));
  assert.ok(ids('تصدير').includes('project.exportStart'));
  assert.ok(ids('انتقال').includes('clip.crossfade'));
  // Default bindings resolve and do not collide with existing ones.
  const ev = (code: string, mods: Partial<{ ctrl: boolean; shift: boolean; alt: boolean }> = {}) => ({
    code, ctrlKey: Boolean(mods.ctrl), metaKey: false,
    shiftKey: Boolean(mods.shift), altKey: Boolean(mods.alt),
  });
  assert.equal(resolveCommandId(COMMAND_DEFINITIONS, {}, ev('KeyX')), 'clip.addText');
  assert.equal(
    resolveCommandId(COMMAND_DEFINITIONS, {}, ev('KeyE', { ctrl: true, shift: true })),
    'project.exportStart');
  assert.equal(
    resolveCommandId(COMMAND_DEFINITIONS, {}, ev('KeyE', { ctrl: true })),
    'project.exportOpen');
  assert.equal(
    resolveCommandId(COMMAND_DEFINITIONS, {}, ev('KeyD', { alt: true })),
    'clip.crossfade');
  assert.equal(
    resolveCommandId(COMMAND_DEFINITIONS, {}, ev('KeyD', { ctrl: true })),
    'edit.duplicate');
});

test('smoothness: compact project file round-trips and old pretty file loads', () => {
  const { project } = projectWithClips(30);
  const bytes = serializeProject(project);
  const loaded = deserializeProject(bytes);
  assert.equal(loaded.project.id, project.id);
  assert.equal(
    loaded.project.sequences[0]!.tracks.reduce((n, t) => n + t.clips.length, 0), 30);
  // Old container form: pretty-printed JSON entries.
  const meta = {
    format: 'youspro', formatVersion: 1, app: 'YOUS-PRO Studio',
    appVersion: '6.2.0', savedAt: new Date().toISOString(),
    projectId: project.id, projectName: project.name,
  };
  const oldBytes = createZip([
    { name: 'meta.json', data: Buffer.from(JSON.stringify(meta, null, 2), 'utf8') },
    { name: 'project.json', data: Buffer.from(JSON.stringify(project, null, 2), 'utf8') },
  ]);
  assert.equal(deserializeProject(oldBytes).project.id, project.id);
  assert.ok(bytes.length < oldBytes.length,
    `compact ${bytes.length} should beat pretty ${oldBytes.length}`);
});

test('smoothness: adaptive preview reset restores full quality', () => {
  const adaptive = new AdaptivePreviewScale52(1000 / 30);
  assert.equal(adaptive.scale, 1);
  adaptive.observe(120); // one very heavy frame steps down
  assert.ok(adaptive.scale < 1);
  adaptive.reset(); // pause: still frame back to full quality
  assert.equal(adaptive.scale, 1);
  assert.equal(adaptive.emaFrameMs, null);
});
