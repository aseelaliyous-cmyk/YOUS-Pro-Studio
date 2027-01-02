// Smoothness bench (run after `npm run build`): daily-path timings on
// synthetic projects of 500 / 2000 / 5000 clips — scene evaluation
// (preview frame + export frame), sequence duration (playback tick),
// a timeline edit (move = clone+validate), project serialize/deserialize
// (save/open), validation, and command-palette search.
// Numbers are this machine only (build VM, no real GPU); the report
// names the hardware class. Medians of repeated runs after a warm-up.
import { performance } from 'node:perf_hooks';
import { makeProject, newId, makeEditorState, sequenceDurationFrames } from '../dist/core/model.js';
import { moveClips, splitClip } from '../dist/core/timeline.js';
import { evaluateScene } from '../dist/core/scene.js';
import { defaultColorGrade } from '../dist/core/color.js';
import { validateProject } from '../dist/core/validate.js';
import { serializeProject, deserializeProject } from '../dist/main/projectStore.js';
import { COMMAND_DEFINITIONS, searchCommands } from '../dist/core/commands.js';

const bench = (label, fn, reps = 7) => {
  fn(); // warm
  const times = [];
  for (let i = 0; i < reps; i++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)];
  console.log(`${label}: median ${median.toFixed(3)}ms `
    + `(min ${times[0].toFixed(3)}, max ${times[times.length - 1].toFixed(3)}, n=${reps})`);
  return median;
};

function projectWithClips(total) {
  const project = makeProject('bench-smoothness');
  const asset = {
    id: newId(), name: 'bench.mp4', kind: 'video', state: 'online',
    size: 1024, mtimeMs: 1700000000000, contentHash: 'a'.repeat(64),
    probe: { durationSec: 100000, width: 1920, height: 1080, fps: { num: 30, den: 1 }, audioCodec: 'aac', channels: 2 },
  };
  project.mediaPool.push(asset);
  const seq = project.sequences[0];
  const tracks = seq.tracks.filter((t) => t.kind === 'video');
  let n = 0;
  while (n < total) {
    for (const track of tracks) {
      if (n >= total) break;
      const i = track.clips.length;
      track.clips.push({
        id: newId(), kind: 'media', name: `clip-${n++}`, trackId: track.id,
        mediaId: asset.id, startFrame: i * 100, sourceIn: i * 90,
        sourceOut: i * 90 + 90, speed: 1,
        transform: { x: 0, y: 0, scale: 1, rotation: 0 }, opacity: 1,
        blendMode: 'normal', muted: false,
        adjustment: { brightness: 0, contrast: 1, saturation: 1 },
        audio: { gainDb: 0, pan: 0 }, grade: defaultColorGrade(),
      });
    }
  }
  return { project, seq };
}

for (const total of [500, 2000, 5000]) {
  const { project, seq } = projectWithClips(total);
  const state = makeEditorState(project);
  const firstId = seq.tracks.find((t) => t.kind === 'video').clips[0].id;
  let frame = 450;
  bench(`evaluateScene ${total} clips (preview/export frame)`, () => {
    evaluateScene(project, seq.id, frame += 1);
  }, 15);
  bench(`sequenceDurationFrames ${total} clips (x4 per playback tick)`, () => {
    sequenceDurationFrames(seq);
  }, 15);
  bench(`moveClips ${total} clips (one edit)`, () => {
    moveClips(state, [firstId], 5);
  }, 5);
  bench(`splitClip ${total} clips (one edit)`, () => {
    splitClip(state, firstId, 45);
  }, 5);
  bench(`validateProject ${total} clips`, () => {
    validateProject(project);
  }, 5);
  let serialized = null;
  bench(`serializeProject ${total} clips (save)`, () => {
    serialized = serializeProject(project);
  }, 5);
  bench(`deserializeProject ${total} clips (open, ${serialized.length} bytes)`, () => {
    deserializeProject(serialized);
  }, 5);
}

// Realistic preview scene: stacked video + text + grade + transition,
// evaluated at consecutive frames like playback.
{
  const { project, seq } = projectWithClips(300);
  const track = seq.tracks.find((t) => t.kind === 'video');
  for (const clip of track.clips.slice(0, 4)) {
    clip.grade = { ...defaultColorGrade(), exposure: 0.3, saturation: 1.2 };
  }
  let frame = 10;
  bench('evaluateScene realistic 300-clip project, consecutive frames', () => {
    evaluateScene(project, seq.id, frame += 1);
  }, 31);
}

bench(`searchCommands over ${COMMAND_DEFINITIONS.length} commands (palette keystroke)`, () => {
  searchCommands(COMMAND_DEFINITIONS, 'نص', 80);
  searchCommands(COMMAND_DEFINITIONS, 'export', 80);
  searchCommands(COMMAND_DEFINITIONS, 'انتقال', 80);
}, 15);
