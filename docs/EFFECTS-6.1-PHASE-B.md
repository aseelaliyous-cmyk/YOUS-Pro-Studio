# 6.1 Phase B — Effects, shadows, appearance (المؤثرات والظلال والمظهر)

Base: phase A tree (668/668). Backup `../backup-6.0.1-pre-6.1` already
existed. Original 4.4.5 untouched (293 files), 137 shape PNGs untouched,
version NOT raised (still 6.0.1), nothing pushed to GitHub.

## What was implemented

### 1. Effect order
- Optional `effects.effectOrder: EffectId61[]` (10 ids). Absent = default
  order; the relative order of the six pre-6.1 effects is unchanged
  (pixelate → blur → sharpen → chromatic → glow → grain), new effects
  slot in as directionalBlur/lens/distortion after blur and noise
  before grain. Partial orders resolve deterministically
  (`resolveEffectOrder61`); duplicates/unknown ids rejected by validate.
- CPU `applyClipEffects` applies in the resolved order. Canvas2D uses
  the same CPU path. WebGL2: a custom order cannot be honoured by the
  single-pass shader, so the layer is routed through the exact CPU
  pipeline as a texture (shader effects off for that layer); adjustment
  clips with a custom order — or with effects outside the shader subset
  (blur/sharpen/pixelate/directional/lens/distortion, previously ignored
  on adjustments in WebGL) — run the CPU reference on the accumulated
  frame with the same opacity/mask mix as Canvas2D.
- Inspector (Appearance tab): 10-row order list with up/down buttons,
  each move one undo step. Independent enable toggles exist for every
  effect, old and new.

### 2. Copy/paste + saved presets
- Copy Effects / Paste Effects in the Appearance tab; paste is a single
  undoable patch (verified in unit test and DOM E2E). The clipboard
  carries all groups + effectOrder.
- Named effect presets in Preferences (`effectPresets61`, max 32, name
  ≤40, strict validation incl. unknown group keys, replace-by-name,
  apply/delete). Old preference files load with `[]`. Applying writes
  through the undoable clip patch. Cinematic presets untouched.

### 3. New effects (all optional neutral groups, validate + limits)
- **Directional Blur** `{angleDeg, distancePx 0..64}`: bilinear taps
  along the angle (spacing ≤1px).
- **Lens Distortion** `{strength -1..1, zoom 0.5..2}`: radial remap
  `r' = r(1+strength·r²)/zoom`, r in half-min-dimension units.
- **Noise** `{amount 0..1, sizePx 1..16, seed, monochrome}`: mix toward
  deterministic static (seed+frame, like grain); distinct from grain's
  additive swing. Amount 1 replaces the picture.
- **Distortion** `{mode wave|swirl, amount, wavelengthPx, angleDeg}`:
  wave = sinusoidal offset perpendicular to the direction; swirl =
  centre rotation with radial falloff.
- Keyframes (main params + extras): `fxDirectionalBlur`,
  `fxDirectionalAngle`, `fxLens`, `fxNoise`, `fxDistortion`,
  `fxGlowRadius` — model, validate ranges, animated evaluation,
  static values, Motion panel + Inspector keyframe lists.

### 4. Gaussian blur + shader mirror + caps
- Clip blur is now `gaussianBlurRgba`: three box passes whose radii
  square-sum to radius² (same nominal strength/variance as the old
  single box, S-curve step response instead of a linear ramp; still
  O(w·h)). `boxBlurRgba` itself unchanged for glow/brush callers.
- Shader: chromatic aberration now uses the angle (was horizontal
  only); glow is a bright-pass 8-tap ring blur + screen blend (was a
  point brighten); grain/noise honour cell size + monochrome and the
  CPU swing amplitude; directional blur (9 taps), lens and
  wave/swirl remaps mirrored.
- Caps: `RenderOptions.quality: 'export'` (passed by export streaming
  and snapshot) lifts the Canvas2D effects cap 960 → 4096px and the
  layer-style raster cap 1600 → 4096px. Preview keeps the smoothness
  caps. 4096 is the CPU frame guard (`MAX_FX_PIXELS` 4096²), so export
  is full-resolution for sources up to 4096px on the long edge.

### 5. Shadows & appearance (layer-style raster, preview = export)
- **Drop Shadow** for every non-caption kind: colour, offset X/Y,
  angle/distance (derived views of the same vector, both editable),
  blur, spread (distance-field dilation), opacity.
- **Inner Shadow**: blurred inverted alpha clipped to the silhouette.
- **Multiple Shadows**: `shadows[]` up to 4 extra drop shadows painted
  under the main one, add/remove + per-shadow fields in the UI.
- **Gradient Stroke**: two colours, angle, size, opacity, painted over
  the solid stroke ring.
- Gradient *fill*: the existing gradient overlay is the fill (tint
  inside the silhouette; shape stickers are PNGs, so overlay is the
  honest treatment); text keeps its gradient filter. Documented, no
  fake fill control added.
- All optional neutral fields; absence preserved by normalize; validate
  bounds every part; pad grows to fit shadow reach (cap 768 raster px).

## Remaining preview/export differences (explicit)
- WebGL2 default-order effects are shader approximations of the CPU
  reference: blur is a 9-tap kernel (not the 3-box Gaussian), glow ring
  is 8 taps (not a full blur), grain/noise hash differs from CPU
  (same cell/seed/frame semantics, different pattern), directional
  blur 9 taps, sharpen/chromatic sample the unprocessed source.
  Custom order and adjustment CPU paths are exact. Canvas2D is exact.
- Preview caps (960/1600) still soften radii/shadows vs export (4096).
- Drop shadow shows through semi-transparent content (no knockout);
  inner-shadow offset shifts the inverted alpha (Photoshop-style
  direction may feel mirrored at extreme offsets).
- WebGL2 paths are mirrored + source-guarded but **not GPU-proven**
  (WebGL2 blocklisted here; preview ran Canvas2D). The adjustment CPU
  readback path likewise only runs where WebGL2 exists.
- Not tested on the user's device, Windows, or macOS.

## Verification
- `npm run typecheck` clean; `npm test` **687/687** (668 + 19 new in
  `tests/fx61.test.ts`: order changes result, each new effect's pixels,
  Gaussian S-curve, copy/paste one-undo, presets strict/round-trip,
  drop/inner/multiple shadows + gradient stroke pixels, keyframes,
  old-project load + new-field round-trip, shader/cap source guards).
- Electron/Xvfb smoke (`--no-sandbox --smoke-test`): ok:true,
  0 console errors, 0 unnamed interactive controls.
- Electron/Xvfb DOM E2E (built renderer): Appearance tab shows order
  list (10 rows), copy/paste, preset save, all four new effects, drop/
  inner shadow, gradient stroke, add-shadow; toggling noise, moving an
  effect up (pixelate→blur swap visible), drop shadow and paste each
  land as their own undo step; no horizontal overflow, 0 console errors.
