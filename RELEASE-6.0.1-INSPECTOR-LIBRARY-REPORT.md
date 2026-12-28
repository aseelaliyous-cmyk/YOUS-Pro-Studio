# YOUS-PRO Studio 6.0.1 — Inspector Tabs + Library Scroll Fix

Date: 2026-12-28. Base: 6.0.1 on `main` (Windows fixes included).
Original 4.4.5 untouched (293 files); Asil's shapes untouched (137 PNG).

## 1. Library scrolling — real root cause

Reproduced first in Electron/Xvfb: opening the Shapes section and
scrolling emptied the content (137 shape cells → 0, scrollHeight
6021 → 212) while the toolbar stayed — exactly the reported bug.

Cause: `Library54` (media) attached a permanent scroll listener to the
shared `#library-list` container, which every library section reuses
(media, text, shapes, templates, elements, layouts, animations,
transitions, content52 visual browser). Scrolling any other section
fired the media listener, whose `renderWindow()` found no media spacer
and replaced the container content with the media toolbar + spacer,
wiping the visible section. The media virtual-window math itself was
verified correct with 300 assets before the fix.

Secondary defects fixed at the same time:

- `#library-list` / `#inspector-body` lacked `flex: 1; min-height: 0`,
  so huge virtual content could shrink panel siblings.
- `virtualWindow()` could return an empty window when a stale
  scrollTop sat beyond a filter-shrunken list.
- No ResizeObserver: panel resize left stale columns/viewport.
- Grid/List switching reset scroll to top; now anchors the first
  visible item.
- Switching sections lost the media scroll position; now saved and
  restored on return (filter change still resets, as requested).
- Thumbnail/waveform arrival rebuilt the window even for off-window
  assets, fighting active scrolling.
- Returning to media after another section left the other section's
  content on screen (host strips `lib54-virtual`; media render now
  reclaims it) — found by the E2E harness.

The two-level library (section opens alone + Back) is preserved.

## 2. Five-tab Inspector

`src/renderer/ui60-inspector.ts` moves the existing DOM controls —
never recreates them — into five horizontal tabs with SVG icons:
أساسي Basic / المظهر Appearance / الحركة Motion / الألوان Color /
متقدم Advanced. Active tab is identity turquoise `#00c2a8`
(`#00806d` in light theme; the 5.7 layer had redefined `--teal` to
the blue accent, so the tab pins the brand turquoise explicitly).
Collapsible groups per tab, roving-tabindex tablist with RTL-aware
arrow keys, last tab persisted in Preferences `uiState.inspectorTab`
(old preference files without the field still load). Selection change
always rebuilds the Inspector, even with focus inside it. Bulk
(multi-selection) editing is tabified the same way; the no-selection
project/sequence view is unchanged. Unknown/future controls fall back
to Advanced/type options — nothing silently vanishes.

### Distribution map

- **Basic** — identity/timing (name, start, source in/out, duration,
  end frame), position/size/rotation (X/Y, scale, rotation, effective
  width/height px where a real base box exists), align/lock/show
  (center H/V/both, reset transform, show element, track lock/hide).
- **Appearance** — opacity/blend (opacity, blend mode, fades),
  stroke/shadow/fill/gradient (layer style stroke, color/gradient
  overlay, outer glow, text shadow/outline/gradient, rounded element
  corners), crop/mask (crop, mask type/invert/feather, free mask),
  visual effects (blur/sharpen/glow/grain/chromatic/pixelate, VFX,
  cinematic, particles, blur brush).
- **Motion** — animation/transition (in/out animation, transition
  params), keyframes/easing (diamond rows, copy/paste motion filtered
  by target kind, easing at playhead, keyframe timing fields, anchor
  point), motion/camera presets (motion presets, camera, tracking
  links, motion-element data).
- **Color** — color correction (exposure/brightness/contrast/
  saturation/vibrance/temperature/tint/hue/vignette sliders,
  Highlights/Shadows/Whites/Blacks, reset color), wheels/curves/LUT/
  chroma (opens the existing color workspace: Lift/Gamma/Gain wheels,
  RGB curves, LUT browser/presets, chroma key, scopes, grade
  copy/paste — the drawer is kept, not duplicated).
- **Advanced** — speed/time (speed, speed curve, reverse, freeze),
  element audio (gain/pan, audio FX, VAD), compositing/layer order
  (track, layer up/down), type options (text/shape/motion/caption/
  vector/particles specifics, compound, parent layer, depth),
  technical/operations (kind, id, source range, asset probe info).

### Newly implemented real functions

- **Highlights/Shadows/Whites/Blacks**: optional `ColorGrade` fields
  (-1..1, absent = neutral, old projects unchanged), CPU
  `applyGradePixel` tonal stage mirrored exactly in the WebGL2
  shader (`uTonal`), validator range checks, Inspector fields +
  Reset Color. Preview and export share the grade pipeline.
- **Rounded element corners**: optional `ClipMask.cornerRadius`
  (0..0.5 of the smaller side), exact rounded-rect SDF in CPU mask
  and shader (`uMaskRadius`); Inspector percent field creates/updates
  a full-frame rect mask and removes it cleanly at 0 when it is the
  rounding mask. Text keeps its own existing corner radius.
- **Copy/paste motion** between elements on the existing keyframe
  system, filtered by target kind, clamped to target duration, one
  undo step.

### Not shown (no real function — no fake controls)

- **Motion Blur**: no temporal multi-sample engine in preview/export;
  implementing it safely is a major rendering change, out of scope.
- **Per-range HSL**: global hue/saturation/vibrance exist; true HSL
  ranges need new schema + CPU/shader/export parity work.
- **General drop shadow for non-text**: text shadow filters and outer
  glow exist; a general layer drop-shadow does not.
- **Shape fill**: shapes are Asil's supplied PNG stickers; color and
  gradient overlay are the existing fill-like treatments.
- Audio media clips keep the shared media Inspector controls
  (pre-existing behavior); bulk editing already excludes inapplicable
  properties per kind.

## 3. Verification (2026-12-28, this environment)

- `npm run typecheck`: clean.
- `npm test`: **653/653 pass** (642 baseline + 11 new in
  `tests/ui60-inspector-library.test.ts`: tabs/groups, tab
  persistence + old-file compatibility, distribution map, DOM tab
  shell, copy/paste motion, tonal ranges, rounded mask, virtual
  window clamping, section-scroll wipe regression, Grid/List anchor,
  source guards).
- Electron/Xvfb E2E (staged scene via smoke-only `stage60`: video,
  audio, background, text, shape, motion, adjustment, caption clips
  + 300 library assets):
  - All 8 kinds show the five tabs with type-appropriate groups.
  - Edited one property per tab with Undo/Redo verified in the model:
    Basic X 0→120→undo 0→redo 120; Appearance corner radius
    0→0.2→undo→redo 0.2; Motion copy→paste onto text; Color
    Highlights 0→0.5→undo→redo 0.5; Advanced Reverse on→undo→redo.
  - Last tab (Motion) persisted across selection change and full
    page reload.
  - English LTR tabs Basic/Appearance/Motion/Color/Advanced; back to
    Arabic RTL. No horizontal Inspector overflow at 1600×950,
    1200×760, 900×640. Zero console errors.
  - Library: media Grid (300 assets, scrollHeight 74520) fast/slow
    scroll keeps items; Grid→List anchors position; search after
    scroll filters correctly and resets; Shapes scroll keeps all
    137 cells; leaving media at scrollTop 5000 and returning restores
    ~5044 with cards rendered; text/templates/elements/layouts/
    animations/transitions/content52 all scroll without emptying.
- Trial HTML: `npm run build:trial` →
  `trial/YOUS-PRO-Studio-6.0.1-Trial-index.html`,
  4,781,899 bytes, SHA-256
  `874dc75982bbf1cc156e89f7d41ff30336aaf62c1f1a90cef346186dcfb91e52`,
  137 embedded shapes. Verified via `file://` in Electron/Xvfb:
  title 6.0.1, 137 shapes before/after scroll, five Inspector tabs
  after adding free text, zero external requests, zero console
  errors.

## 4. Limits (explicit)

- Not tested on Asil's device, Windows, macOS, or real DPI scaling.
- Preview here ran on Canvas2D fallback; the WebGL2 tonal/mask shader
  paths are code-mirrored and unit/source-guarded but not visually
  proven on a real GPU in this environment.
- Media assets in E2E were staged offline/online records (no real
  decode); inspector/library behavior, not decoding, was verified.
- Packages remain unsigned; no NSIS/DMG or update server changes.
