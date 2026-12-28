# 6.1 Phase A — Color (الألوان)

Base: merged main (6.0.1 + Inspector tabs), working tree `v5/`.
Backup before edits: `../backup-6.0.1-pre-6.1/v5-backup-pre-6.1-phaseA.tar.gz`
(SHA-256 `9908c399f12a0de67008af5806e8b22240bb1a9ddbc072c4c0a028bc0a0087f2`,
640 entries, 137 shape PNGs; excludes node_modules/dist/dist-test/release).
Baseline: typecheck clean, 653/653 tests. Original 4.4.5 untouched (293 files).
Version number NOT raised (final phase owns that). Nothing pushed to GitHub.

## What was implemented

### 1. HSL Secondary (per hue range)
- Model: optional `grade.hsl` — 8 ranges (red 0°, orange 30°, yellow 60°,
  green 120°, cyan 180°, blue 240°, purple 270°, magenta 300°), each
  `{hue -180..180°, saturation -1..1, luminance -1..1, feather? 0..1}`.
  Absent range/field = neutral; old projects load unchanged.
- CPU reference stage 6b in `applyGradePixel` (after hue/saturation/vibrance,
  before curves): weight = smoothstep falloff over support radius
  `22.5 + feather*45` degrees (feather absent = 0.5 → 45°), scaled by
  `clamp01(s*2)` so neutrals are untouched. Shifts accumulate weighted across
  overlapping ranges; saturation/luminance move proportionally toward their
  bound. Input clamps to 0..1 for the HSL round-trip only when a range is
  non-neutral.
- WebGL2 shader mirror (`uHsl[8]`, `applyHsl61`) with identical formulas.
- Validate: allowlisted range ids, bounded fields, unknown keys rejected.
- UI (color workspace): 8 range buttons (adjusted ranges ringed), H/S/L +
  feather sliders, black/white mask canvas computed from real preview pixels
  (`hslMaskWeight`), reset range / reset all. Arabic/English via i18n keys.
  Undo/Redo through the existing grade command path.

### 2. LUT
- 65³ `.cube` accepted at import, **downsampled to 33³ for storage**
  (decision: a stored 65³ adds ~274k triplets to the project and every undo
  snapshot). `LutData.sourceSize` records 65 and the import status announces
  the downsample. Sizes ≤ 64 keep their previous stored size. Main-process
  file cap raised 8MB → 32MB so a 65³ text file fits.
- `lut.enabled` (explicit LUT) and `grade.lutEnabled` (preset): optional,
  absent = enabled. Honored in CPU, shader, identity check, validate, UI
  checkbox.
- Hover preview: preset buttons preview on the real program frame via a
  preview-only grade override in the renderer (no document change, no undo
  entry — verified in E2E: model unchanged during hover, applied on click).
  Keyboard focus previews too.
- Unknown `lutPreset` id: `lutPresetWarning()` shown as an alert in the
  panel instead of silent ignore (pixel pipeline still ignores it safely).
- **Limit:** the LUT file browser (`listLutFiles`/`loadLutFile`) has no IPC
  behind it — only the `lut:import` file dialog exists. It stays unwired
  with its existing honest hint; no fake UI was added. Wiring it needs a
  new main-process channel (folder listing + path validation) — a later
  phase decision.

### 3. Curves
- Delete point: right-click (existing), double-click, and Delete/Backspace
  on the selected point (click selects, drawn larger/teal). Endpoints fixed.
- Other channels drawn faint (25% alpha) behind the active channel.
- Saved curve presets (all 4 channels, named, delete) in **Preferences**
  (`curvePresets61`, max 32, strict validation, old preference files load
  with `[]`). Recall writes through the undoable grade path.

### 4. Wheels
- Fourth **Global** wheel: optional `grade.globalWheel` additive per-channel
  offset ±0.5, stage 5b after Lift/Gamma/Gain, CPU + shader, master slider,
  independent reset.
- Numeric Hue/Saturation/Luminance fields per wheel (hue = puck angle,
  saturation = puck radius in wheel units, luminance = common offset).
  Numeric entry clamps to the full validate range.
- Drag scales widened toward validate ranges: Lift/Global 0.5 (full ±0.5),
  Gamma/Gain 1.2. Documented difference: the puck is chroma-only and
  common+chroma combine, so Gamma/Gain drag does not span the whole
  0.2..3 / 0..3 validate range; numeric fields + master sliders do.

### 5. Colour management (honest minimum)
- `sequence.colorSpace?: 'rec709' | 'srgb'` (absent = rec709), editable in
  Project Settings with an explicit note.
- Export: frames convert full-range RGB → limited-range YUV with BT.709
  matrix via `scale=...out_color_matrix=bt709:out_primaries=bt709:
  out_transfer=bt709|iec61966-2-1` plus `-color_*` options. Generic
  `-color_*` alone does not reach x264/VP9 VUI (verified); the scale filter
  stamps frame metadata so all encoders write the tags. Verified with a
  real encode through `buildExportArgs` + ffprobe:
  `color_range=tv, color_space=bt709, color_transfer=bt709,
  color_primaries=bt709`.
- **Limit:** no conversion between colour spaces anywhere. Declaring sRGB
  changes only the transfer tag; pixel values are not re-encoded between
  transfer functions, and import does not convert source spaces.

## Verification
- `npm run typecheck` clean; `npm test` **668/668** (653 baseline + 15 new
  in `tests/color61.test.ts`).
- Electron/Xvfb smoke (`--smoke-test`): ok:true, 4 wheels, 0 console errors
  (smoke expectation updated 3 → 4 wheels).
- Electron/Xvfb DOM E2E (built renderer, staged scene): color panel opens,
  8 HSL ranges, mask canvas, 12 wheel numeric fields, 7 LUT preset buttons,
  HSL hue slider writes `{red:{hue:60,...}}` to the model, LUT hover leaves
  the document unchanged, click applies preset, curve-preset save UI present,
  no horizontal overflow, 0 console errors.
- WebGL2 shader paths are mirrored + source-guarded but **not GPU-proven**
  (WebGL2 blocklisted in this environment; preview ran Canvas2D/CPU).
- Not tested on the user's device, Windows, or macOS.
