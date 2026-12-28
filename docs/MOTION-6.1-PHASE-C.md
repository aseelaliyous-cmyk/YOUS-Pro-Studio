# 6.1 Phase C — Motion (الحركة)

Base: phase B tree (687/687). Backup before edits:
`../backup-6.1-phaseB-pre-C/v5-backup-pre-6.1-phaseC.tar.gz`
(SHA-256 `ff4cc6c641e3cfbce2790ce35cd3f1511c6693d32d1544a1bbb5f43f5a0331e0`,
644 entries, excludes node_modules/dist/dist-test/release).
Original 4.4.5 untouched (293 files), 137 shape PNGs untouched,
version NOT raised (still 6.0.1), nothing pushed to GitHub.

## 1. Temporal Motion Blur (real, sub-frame)

- Optional neutral model: `clip.motionBlur {enabled, shutterAngleDeg
  0..360 (default 180), samples 2..32 (default 8)}`, strict validation
  (unknown keys / out-of-range / non-integer samples rejected), absent
  in old projects = off, round-trips through project validation.
- Semantics: shutter angle is the exposure span in frames
  (180° = half a frame, 360° = a full frame) centred on the frame.
  `evaluateScene` re-evaluates the whole scene at symmetric midpoint
  sub-frame offsets and attaches the matching layer variants
  (`layer.motionBlur {settings, offsets, variants}`); clip activity,
  keyframes, entrance/exit animation, transitions, camera,
  tracking/stabilization all evaluate continuously at fractional
  times (caption cue lookup floors). Strength therefore follows the
  element's actual speed automatically; a static element's variants
  are identical and the compositor detects that and draws it once,
  sharp. A variant may be `null` when the element does not exist at
  that sub-time; it still counts toward N, so clip edges dim during
  the exposure like a real shutter.
- Nested-sequence containers pass their settings to leaf layers
  (a leaf's own active settings win). Adjustment/caption clips do not
  carry motion blur; cinematic letterbox/fade solids never inherit it.
- Compositor (same path preview + export + snapshot): variants are
  averaged premultiplied. Canvas2D draws each variant into a reused
  accumulation canvas with `'lighter'` at alpha `opacity/N`, then
  composites once with the layer blend mode (reveal clip applied
  once). WebGL2 adds premultiplied samples (`uKind=3`, additive
  `ONE,ONE`) into an accumulation target and composites (`uKind=4`);
  normal blend is exact, non-normal blend modes blend the averaged
  colour at the averaged alpha (documented approximation). The core
  reference (`accumulatePremultiplied61`/`compositePremultiplied61`
  in `src/core/motion61.ts`) is what the pixel tests measure.
- Preview caps sampling at 8 (same shutter span, coarser sampling);
  export/snapshot use the full count up to 32. This is the only
  preview/export difference and it is stated in the UI hint.
- Source media frame is held during the exposure (transform /
  opacity / box / effects / grade / mask / animation / camera motion
  is sampled; the video frame itself does not advance) — standard
  transform motion-blur semantics.
- Cost: disabled/absent = zero extra scene evaluations and zero
  extra draws. Enabled: layers sharing a shutter/sample signature
  share sub-scene evaluations; the union of distinct offsets is
  capped at 96 (groups halve samples deterministically; if still too
  many distinct settings, later groups in layer order fall back to
  sharp rather than unbounded cost). Measured on this machine:
  scene evaluation 0.025 ms/frame without, 0.13 ms with 8 capped
  samples, 0.45 ms with 32 (one blurred layer); Electron preview
  render at 1280×720 full quality 2.5 ms with blur (8 samples)
  vs 1.6 ms without, median of 25. The dominant cost is N layer
  draws, so heavy layers (effects/grade) cost roughly N× their
  single draw.
- UI: Motion panel section + Inspector Motion tab group
  «التمويه الحركي» (enable, shutter slider 0..360, samples 2..32;
  moving a slider enables it). One undo step per change (coalesced
  while sliding).

## 2. Named Ease Presets

Motion panel select: Linear, Ease In `[0.42,0,1,1]`, Ease Out
`[0,0,0.58,1]`, Ease In Out `[0.42,0,0.58,1]`, Hold, and Custom
(shown when handles were hand-edited; not itself applicable).
Shows the current type of the keyframe at the playhead (or the
selected group). Applying writes ordinary editable bezier handles
(or linear/hold), preserves value + spatial handles, one undo step,
applies to the whole selected group when one is selected.

## 3. Multi-keyframe selection

- Shift-click diamonds in the strip toggles selection; dragging on
  empty strip space is a marquee time-range selection (Shift+marquee
  adds). Plain click on empty space still seeks; single-diamond drag
  unchanged. Curve editor: Shift-click points toggles; selected
  points render teal/larger with a white ring (the visible-curve
  improvement for this phase).
- Group time move: drag any selected diamond; spacing preserved,
  clamped to `[0, maxFrame]`, stops one frame before unselected
  neighbours instead of landing on/leapfrogging them. One coalesced
  undo per drag.
- Group delete / group copy buttons appear with a selection; copy
  uses the existing clipboard and paste-at-playhead (spacing
  preserved). Each operation is one undo step (unit-tested).

## 4. Motion presets + custom presets

Catalog is now 14 (`src/core/fx51.ts`), all generating ordinary
editable keyframes spanning the clip; applying replaces
position/scale/rotation (and opacity only for presets that animate
it — other tracks are preserved), offset by the element's current
position. Where each requested item lives:

- Fade: new `fade` (opacity in over first ~25%, max 45 frames).
- Zoom: existing `slow-zoom-in/out`, `push-in`.
- Slide: existing `pan-left/right`.
- Rotate: existing `rotate-slow`.
- Bounce: new `bounce` (drop, decaying rebounds, opacity in).
- Smooth Entrance/Exit: new `smooth-entrance`/`smooth-exit`
  (opacity + rise/sink + 0.96 scale, ease-out/in).
- Floating: new `floating` (quarter-period keyframes approximating
  a sine bob with slight x drift/rotation; starts/ends at rest so
  it loops).
- Camera Shake: new `camera-shake` (stronger deterministic shake,
  camera target), plus existing `gentle-shake` (clip) and
  `camera-pan-zoom`.

Behaviour correction: camera-target presets previously wrote clip
keyframes despite their documented target; they now write editable
sequence camera tracks starting at the selected clip, offset by the
current camera position/scale/rotation, preserving other camera
settings. Applying any preset is one undo step.

Custom Motion Presets: save the selected element's keyframes +
entrance/exit animation + motion blur by name into Preferences
(`motionPresets61`, max 24, name ≤40, ≤384 keyframes per preset,
128 KB serialized cap, strict validation incl. unknown
props/animation presets, replace-by-name, delete). Old preference
files load with `[]`. Applying filters to props applicable to the
target kind, clamps frames inside the target duration, replaces the
target's keyframes (stated in the UI), and everything remains
ordinary editable keyframes afterwards. Animation/motion-blur parts
are skipped for caption/adjustment targets.

## 5. Visible Motion Path in preview

When the selected element has position keyframes, the preview
overlay draws the evaluated path (dashed teal polyline sampled
through the real easing + spatial Bézier, so sample spacing shows
speed and direction follows keyframe timing), a point button per
keyframe, and — for the selected point — its spatial in/out handle
diamonds with connector lines. Dragging a point moves that position
keyframe; dragging a handle bends the path (mirrored creation when
the keyframe had no spatial handles); one coalesced undo per drag,
Escape cancels. Clicking a point without dragging seeks to its
frame. Double-clicking the path line inserts a keyframe at the
nearest evaluated frame by exact segment subdivision (motion
unchanged, unit-tested to <1e-6); the Motion panel button
«إضافة نقطة مسار عند المؤشر» does the same at the playhead.
Locked tracks show the path but refuse edits with an explanation.
The 8-point selection rectangle, click selection and Warp are
untouched (verified in the screenshot + smoke).

Known approximation: the path is offset by the constant display
delta between the painted layer and the clip's animated position at
the playhead (parent/animation/transition/camera at that instant);
if those change over the clip's life the drawn path can drift from
where the element will actually be at other times. The keyframe
positions themselves are exact. Double-click insertion only lands
where the line is not covered by the selection interior; the panel
button always works.

## Verification

- `npm run typecheck`: clean (main + renderer + tests).
- `npm test`: **707/707 pass** (687 baseline + 20 new in
  `tests/motion61.test.ts`: settings/validation, offsets/cap, scene
  variants spread/static identity/absent-disabled identity, preview
  cap vs full, clip-edge nulls, sub-time animation, nested
  inheritance, offset-union cap, pixel spread + smoothness +
  static identity + dimming, old-project compat, ease
  apply/detect/custom, group move/delete/copy/paste + one-undo,
  preset generation/application, custom presets + preferences
  strictness, path geometry/exact insert, compositor source guards).
  One existing test updated: preset catalog count 8 → 14.
- Electron/Xvfb smoke: `ok:true`, 0 console errors, 0 unnamed
  controls, backend Canvas2D (WebGL2 still blocklisted here, so the
  GL accumulation shader is source-guarded/mirrored, not GPU-proven).
- Phase C E2E (`window.__yousTest.stage61Motion`, main hook
  `YOUS_61_DIR`): `ok:true` — preview bright-pixel spread 587 px
  with blur vs 584 px without at a high threshold (edges dim below
  it; unit pixel tests measure the full spread), render 2.5 ms vs
  1.6 ms, 2 path points + visible line + 2 spatial handles after
  selecting a point, Motion panel contains blur/presets/floating
  and the six ease options, Inspector Motion tab contains the blur
  group. Screenshot reviewed:
  `../motion61-e2e.png` (path arc, selected point + handle,
  8-point rectangle, visibly blurred moving text, Motion panel).
- Not tested: user's device, Windows/macOS, real GPU/WebGL2 path,
  export file with motion blur end-to-end (export uses the same
  compositor/scene path with full samples; snapshot/export wiring
  is by construction, not measured here).
