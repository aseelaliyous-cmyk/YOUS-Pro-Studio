// YOUS-PRO Studio 6.1 phase D: Inspector polish + release version.
//
// Covers: tooltip dictionary coverage for the main property families,
// scrub math (step/fine/coarse/clamp/precision), persisted group
// open-state parse/merge, Preferences backward compatibility for
// inspectorGroups, Alt+1..5 tab commands without shortcut conflicts,
// Version consistency (6.2.0) across package/model/shell/trial, and
// source guards that reset/scrub/group wiring stays on the real
// undoable paths (DOM behaviour itself is verified in Electron E2E).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  inspectorGroupIds61, inspectorTooltip61, mergeInspectorGroups61,
  parseInspectorGroups61, scrubValue61, INSPECTOR_TABS_60,
} from '../src/renderer/ui60-inspector.js';
import {
  defaultPreferences, parsePreferencesJson, serializePreferences,
  validateUiState58,
} from '../src/core/preferences.js';
import {
  COMMAND_DEFINITIONS, findShortcutConflicts, resolveCommandId,
} from '../src/core/commands.js';
import { APP_VERSION, SCHEMA_VERSION } from '../src/core/model.js';
import { translate57 } from '../src/renderer/ui57-translate.js';
import { EN57 } from '../src/renderer/ui57-en.js';

const read = (rel: string): string =>
  readFileSync(join(__dirname, '..', '..', rel), 'utf8');

test('6.1 tooltips explain the main property families', () => {
  for (const label of [
    'الموضع X (بكسل)', 'المقياس Scale', 'الدوران °', 'ارتكاز Y (بكسل)',
    'الشفافية Opacity', 'وضع المزج', 'استدارة زوايا العنصر ٪',
    'التعريض EV', 'التباين', 'التشبع', 'حيوية اللون', 'الحرارة',
    'إزاحة الصبغة °', 'الإضاءات', 'الظلال', 'البياض', 'السواد',
    'تشابه الكروما', 'ريشة القناع', 'تمويه', 'حدة', 'توهج',
    'حبيبات', 'انحراف لوني', 'بكسلة', 'السرعة ×', 'تلاشي دخول (إطار)',
    'كسب الصوت dB', 'التوازن Pan', 'الاسم', 'مدة العنصر (إطار)',
    'حركة الدخول', 'زاوية الغالق ° (القوة)', 'حجم الخط', 'لون النص',
  ]) {
    const tip = inspectorTooltip61(label);
    assert.ok(tip && tip.length > 8, `tooltip for ${label}`);
    // Every tooltip must translate for the English UI.
    assert.ok(translate57(tip!, EN57), `EN tooltip for ${label}: ${tip}`);
  }
  assert.equal(inspectorTooltip61(''), null);
  assert.equal(inspectorTooltip61('شيء مجهول تماماً'), null);
});

test('6.1 scrub math: step per pixel, fine/coarse, clamp, precision', () => {
  assert.equal(scrubValue61(0, 10, 1, -2000, 2000), 10);
  assert.equal(scrubValue61(0.5, 10, 0.01, 0, 1), 0.6);
  assert.equal(scrubValue61(0.5, 10, 0.01, 0, 1, true), 1); // coarse clamps
  assert.equal(scrubValue61(0.5, 10, 0.01, 0, 1, false, true), 0.51);
  assert.equal(scrubValue61(1, -50, 0.05, 0.1, 4), 0.1); // min clamp
  assert.equal(scrubValue61(0, 3, 0.01, 0, 1), 0.03); // no float dust
  assert.equal(scrubValue61(100, -20, 1, Number.NaN, Number.NaN), 80);
  assert.equal(scrubValue61(0, 5, 0, -10, 10), 5); // bad step -> 1
});

test('6.1 group state parse: null default, unknown ids dropped', () => {
  assert.equal(parseInspectorGroups61(null), null);
  assert.equal(parseInspectorGroups61(undefined), null);
  assert.equal(parseInspectorGroups61('basic:transform'), null);
  const parsed = parseInspectorGroups61([
    'basic:transform', 'motion:motion-blur', 'bogus:group',
    'basic:nope', 42, 'basic:transform',
  ]);
  assert.deepEqual([...parsed!].sort(),
    ['basic:transform', 'motion:motion-blur']);
  assert.deepEqual([...parseInspectorGroups61([])!], []);
  assert.equal(inspectorGroupIds61().length,
    INSPECTOR_TABS_60.length * 0
    + 3 + 4 + 4 + 2 + 5); // groups per tab in INSPECTOR_GROUPS_60
});

test('6.1 group state merge preserves unrendered groups', () => {
  const stored = ['basic:transform', 'motion:keyframes', 'color:grade'];
  const current = ['basic:identity', 'basic:transform', 'basic:align'];
  const open = ['basic:align'];
  assert.deepEqual(
    mergeInspectorGroups61(stored, current, open).sort(),
    ['basic:align', 'color:grade', 'motion:keyframes']);
  // Hostile stored ids never survive a merge.
  assert.deepEqual(
    mergeInspectorGroups61(['../etc', 'basic:transform'], [], []),
    ['basic:transform']);
});

test('6.1 preferences: inspectorGroups round-trip + old files load', () => {
  const prefs = defaultPreferences();
  assert.equal(prefs.uiState.inspectorGroups, null);
  prefs.uiState.inspectorGroups = ['basic:transform', 'motion:motion-blur'];
  const round = parsePreferencesJson(serializePreferences(prefs));
  assert.deepEqual(round.uiState.inspectorGroups,
    ['basic:transform', 'motion:motion-blur']);
  prefs.uiState.inspectorGroups = [];
  assert.deepEqual(
    parsePreferencesJson(serializePreferences(prefs))
      .uiState.inspectorGroups, []);
  // A preferences file written before 6.1 (no inspectorGroups) loads.
  const old = JSON.parse(serializePreferences(defaultPreferences())) as
    { uiState: Record<string, unknown> };
  delete old.uiState.inspectorGroups;
  assert.equal(
    parsePreferencesJson(JSON.stringify(old)).uiState.inspectorGroups,
    null);
  // Strict validation: bad tab, bad group, oversized, non-array.
  const good = defaultPreferences().uiState;
  assert.throws(() => validateUiState58(
    { ...good, inspectorGroups: ['bogus:transform'] }));
  assert.throws(() => validateUiState58(
    { ...good, inspectorGroups: ['basic:../etc'] }));
  assert.throws(() => validateUiState58(
    { ...good, inspectorGroups: 'basic:transform' }));
  assert.throws(() => validateUiState58(
    { ...good, inspectorGroups: Array(33).fill('basic:align') }));
});

test('6.1 Alt+1..5 inspector tab commands, no conflicts', () => {
  const ids = ['inspector.tabBasic', 'inspector.tabAppearance',
    'inspector.tabMotion', 'inspector.tabColor', 'inspector.tabAdvanced'];
  ids.forEach((id, i) => {
    const def = COMMAND_DEFINITIONS.find((d) => d.id === id);
    assert.ok(def, id);
    assert.deepEqual(def!.defaultBinding,
      { code: `Digit${i + 1}`, mod: false, shift: false, alt: true });
    assert.equal(resolveCommandId(COMMAND_DEFINITIONS, {}, {
      code: `Digit${i + 1}`, ctrlKey: false, metaKey: false,
      shiftKey: false, altKey: true,
    }), id);
  });
  assert.deepEqual(findShortcutConflicts(COMMAND_DEFINITIONS, {}), []);
  const main = read('src/renderer/main.ts');
  for (const id of ids) assert.ok(main.includes(`'${id}':`), id);
});

test('6.2.0 version is consistent; project schema unchanged', () => {
  assert.equal(APP_VERSION, '6.2.0');
  const pkg = JSON.parse(read('package.json')) as { version: string };
  assert.equal(pkg.version, '6.2.0');
  const shell = read('src/renderer/index.html');
  assert.ok(shell.includes('<title>YOUS-PRO Studio 6.2.0</title>'));
  assert.ok(shell.includes('brand-ver55">6.2.0<'));
  assert.ok(!shell.includes('6.0.1'));
  const trial = read('scripts/build-trial.mjs');
  assert.ok(trial.includes('YOUS-PRO-Studio-6.2.0-Trial-index.html'));
  assert.ok(trial.includes('YOUS-PRO Studio 6.2.0'));
  // 6.1 fields are all optional; the document schema stays v8 so
  // 6.0.1 projects open unchanged.
  assert.equal(SCHEMA_VERSION, 8);
});

test('6.1 reset/scrub/group wiring stays on undoable paths', () => {
  const insp54 = read('src/renderer/ui54-inspector.ts');
  // Per-property reset button only where a real default exists, and
  // it applies through the same apply() -> patch path as dragging.
  assert.ok(insp54.includes("el('button', 'insp61-reset'"));
  assert.ok(insp54.includes('resetBtn.disabled'));
  assert.ok(insp54.includes('row.dataset.default61'));
  const ui60 = read('src/renderer/ui60-inspector.ts');
  // Scrub dispatches the control's own input/change events.
  assert.ok(ui60.includes("new Event('input', { bubbles: true })"));
  assert.ok(ui60.includes("new Event('change', { bubbles: true })"));
  // Group reset clicks the per-property resets (each undoable).
  assert.ok(ui60.includes("'.insp61-reset'"));
  assert.ok(ui60.includes('reset.click()'));
  // Group persistence goes through the host callback.
  assert.ok(ui60.includes('onGroupsChange'));
  const main = read('src/renderer/main.ts');
  assert.ok(main.includes(
    'onGroupsChange: (open) => syncUiState58({ inspectorGroups: open })'));
  assert.ok(main.includes(
    'groupState: preferences.uiState.inspectorGroups'));
});
