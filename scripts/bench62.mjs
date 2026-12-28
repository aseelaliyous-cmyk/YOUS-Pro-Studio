// 6.2 performance bench (run after `npm run build`).
// Workloads: large-project scene evaluation (500/2000/5000 clips),
// stacked CPU effects + full grade (curves+HSL+LUT) at 1080p and 4K,
// colour-space conversion table application when available (6.2+).
// Numbers are this machine only; the report names the hardware class.
import { performance } from 'node:perf_hooks';
import { makeProject, newId, makeEditorState } from '../dist/core/model.js';
import { moveClips } from '../dist/core/timeline.js';
import { evaluateScene } from '../dist/core/scene.js';
import { defaultColorGrade, applyGradePixel, generatedLutPresets } from '../dist/core/color.js';
import { defaultClipEffects, applyClipEffects } from '../dist/core/fx51.js';

const bench = (label, fn, reps = 3) => {
  fn(); // warm
  const times = [];
  for (let i = 0; i < reps; i++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  console.log(`${label}: median ${times[Math.floor(times.length / 2)].toFixed(1)}ms `
    + `(min ${times[0].toFixed(1)}, max ${times[times.length - 1].toFixed(1)}, n=${reps})`);
  return times[Math.floor(times.length / 2)];
};

function projectWithClips(total, stacked = false) {
  const project = makeProject('bench62');
  const asset = {
    id: newId(), name: 'bench.mp4', kind: 'video', state: 'online',
    size: 1024, mtimeMs: 1700000000000, contentHash: 'a'.repeat(64),
    probe: { durationSec: 100000, width: 1920, height: 1080, fps: { num: 30, den: 1 } },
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
        mediaId: asset.id, startFrame: stacked ? 0 : i * 100, sourceIn: i * 90,
        sourceOut: i * 90 + (stacked ? 900 : 90), speed: 1,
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
  let layers = 0;
  bench(`evaluateScene ${total} clips (frame 450)`, () => {
    layers = evaluateScene(project, seq.id, 450).layers.length;
  }, 5);
  console.log(`  active layers at frame: ${layers}`);
}

for (const total of [200, 1000]) {
  const { project, seq } = projectWithClips(total, true);
  bench(`evaluateScene ${total} stacked active layers`, () => {
    evaluateScene(project, seq.id, 450);
  }, 5);
}
for (const total of [500, 2000, 5000]) {
  const { project, seq } = projectWithClips(total);
  const state = makeEditorState(project);
  const id = seq.tracks.find((t) => t.kind === 'video').clips[0].id;
  bench(`moveClips in ${total}-clip project (clone+validate)`, () => {
    moveClips(state, [id], 5);
  }, 3);
}
if (process.env.BENCH62_ONLY === 'scene') process.exit(0);

function frame(w, h) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      data[i] = (x * 255 / w) | 0;
      data[i + 1] = (y * 255 / h) | 0;
      data[i + 2] = ((x + y) % 256);
      data[i + 3] = 255;
    }
  }
  return data;
}

const grade = defaultColorGrade();
grade.exposure = 0.3; grade.contrast = 1.1; grade.saturation = 1.2;
grade.temperature = 0.2; grade.highlights = -0.3; grade.shadows = 0.25;
grade.curves.master = [{ x: 0, y: 0.02 }, { x: 0.5, y: 0.55 }, { x: 1, y: 0.98 }];
grade.curves.red = [{ x: 0, y: 0 }, { x: 0.6, y: 0.66 }, { x: 1, y: 1 }];
grade.hsl = { red: { hue: 8, saturation: 0.2, luminance: 0.05 }, blue: { hue: -6, saturation: 0.15, luminance: 0 } };
grade.lut = { ...generatedLutPresets()[0].lut, intensity: 0.8 };
grade.vignette = { amount: 0.35, midpoint: 0.55, feather: 0.6 };

let gradeModule = null;
try { gradeModule = await import('../dist/core/color.js'); } catch { /* older build */ }

for (const [w, h, label] of [[1920, 1080, '1080p'], [3840, 2160, '4K']]) {
  const data = frame(w, h);
  bench(`grade per-pixel ${label} (curves+HSL+LUT+vignette)`, () => {
    const out = new Uint8ClampedArray(data);
    if (gradeModule?.applyGradeRgba62) {
      gradeModule.applyGradeRgba62(out, w, h, grade, 1);
    } else {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const px = applyGradePixel([out[i], out[i + 1], out[i + 2]], grade, 1,
            { x: (x + 0.5) / w, y: (y + 0.5) / h });
          out[i] = px[0]; out[i + 1] = px[1]; out[i + 2] = px[2];
        }
      }
    }
    return out;
  }, label === '4K' ? 1 : 3);

  const fx = defaultClipEffects();
  fx.blur = { enabled: true, radiusPx: 6 };
  fx.sharpen = { enabled: true, amount: 0.6 };
  fx.chromatic = { enabled: true, shiftPx: 3, angleDeg: 0 };
  fx.glow = { enabled: true, intensity: 0.4, threshold: 0.6, radiusPx: 12 };
  fx.grain = { enabled: true, amount: 0.08, sizePx: 1, monochrome: true };
  bench(`stacked effects ${label} (blur+sharpen+chromatic+glow+grain)`, () => {
    applyClipEffects(new Uint8ClampedArray(data), w, h, fx, 12);
  }, label === '4K' ? 1 : 3);

  if (gradeModule?.convertColorSpaceRgba62) {
    bench(`colour conversion rec709->srgb ${label}`, () => {
      const out = new Uint8ClampedArray(data);
      gradeModule.convertColorSpaceRgba62(out, 'rec709', 'srgb');
      return out;
    }, 3);
  }
}
console.log(`node ${process.version}, platform ${process.platform}/${process.arch}`);
