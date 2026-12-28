// YOUS-PRO Studio 6.2 library compact chrome (user screenshot fix).
//
// The open-section header stacked three tall rows and the proxy foot
// wrapped to three lines, leaving the item list a sliver (measured in
// Electron/Xvfb on the trial HTML, animations section open:
// head+back+search+hint 237px and foot 111px at 390x844 with a 16px
// list; 223px/96px/147px at 1440x900). Flex shrink also squashed the
// preview cards themselves so their names were clipped away, and in
// the trial small-screen column layout the library panel collapsed
// to 2px. These tests pin the compact structure and rules; the
// measured before/after numbers live in RELEASE-6.2-LIBRARY-REPORT.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (rel: string): string =>
  readFileSync(join(__dirname, '..', '..', rel), 'utf8');

const html = read('src/renderer/index.html');
const css = read('src/renderer/styles.css');
const main = read('src/renderer/main.ts');
const trialBuild = read('scripts/build-trial.mjs');
const layer62 = css.slice(css.indexOf('6.2 library compact chrome'));

test('6.2 library head is one row: back + title inside the panel head', () => {
  const head = html.slice(
    html.indexOf('lib-head62'), html.indexOf('id="library-tabs"'));
  // Back button and section title live in the head row itself, so the
  // old separate back bar row is gone from the layout.
  assert.ok(head.includes('id="library-back59"'));
  assert.ok(head.includes('id="btn-library-back59"'));
  assert.ok(head.includes('id="library-section-title59"'));
  assert.ok(head.includes('رجوع إلى قائمة التبويبات'));
  // Every previous head control is still present and named.
  for (const id of ['btn-lib-grid', 'btn-lib-list', 'btn-import-2',
    'btn-library-collapse56']) {
    assert.ok(head.includes(`id="${id}"`), id);
  }
  assert.ok(head.includes('aria-label="استيراد وسائط"'));
  assert.ok(head.includes('aria-label="عرض شبكي"'));
  assert.ok(head.includes('aria-label="عرض قائمة"'));
  // Compact rules: no wrap, icon-only actions, title replaces heading.
  assert.match(layer62, /\.lib-head62 \{\s+flex-wrap: nowrap;/);
  assert.match(layer62,
    /#library-panel\.lib-open59 \.lib-head62 h2 \{ display: none; \}/);
  assert.match(layer62, /#btn-import-2 \.btn-label55 \{ display: none; \}/);
  assert.match(layer62, /#btn-library-back59 \.btn-label55 \{ display: none; \}/);
});

test('6.2 search row and hint are compact, full hint kept as tooltip', () => {
  assert.ok(html.includes('id="library-search"'));
  assert.ok(html.includes('placeholder="بحث في القسم…"'));
  assert.ok(html.includes('id="library-category"'));
  assert.match(layer62, /#library-tools \{ gap: 4px; padding: 5px 6px 3px; \}/);
  assert.match(layer62, /#library-search \{\s+height: 30px;/);
  assert.match(layer62,
    /#library-hint \{[^}]*white-space: nowrap; overflow: hidden; text-overflow: ellipsis;/);
  // The full hint sentence is synced into the tooltip, not deleted.
  assert.ok(main.includes('hint62.title = hint62.textContent'));
  assert.ok(main.includes('new MutationObserver(syncHintTitle62)'));
});

test('6.2 proxy foot is one short line, no function removed', () => {
  const foot = html.slice(
    html.indexOf('lib-foot62'), html.indexOf('id="preview-panel"'));
  // Short visible label, full wording preserved for a11y/translation.
  assert.ok(foot.includes('class="proxy-short62"'));
  assert.ok(foot.includes('البروكسي'));
  assert.ok(foot.includes('استخدام النسخ الخفيفة في المعاينة (بروكسي)'));
  assert.ok(foot.includes('id="chk-use-proxy"'));
  assert.ok(foot.includes('id="btn-proxy-info59"'));
  // Clear is a trash icon button with its full name in aria-label.
  assert.ok(foot.includes('id="btn-clear-proxy"'));
  assert.ok(foot.includes('data-icon="trash"'));
  assert.ok(foot.includes('aria-label="مسح النسخ الخفيفة المخزنة"'));
  assert.match(layer62, /\.lib-foot62 \{\s+flex-wrap: nowrap;/);
  assert.match(layer62, /\.proxy-full62 \{ display: none; \}/);
  // Wiring unchanged.
  assert.ok(main.includes("on('btn-clear-proxy', () => executeCommand('app.clearProxyCache'))"));
  assert.ok(main.includes("on('btn-proxy-info59'"));
  assert.ok(main.includes("on('btn-import-2', () => executeCommand('project.import'))"));
  assert.ok(main.includes("on('btn-lib-grid'"));
  assert.ok(main.includes("on('btn-lib-list'"));
});

test('6.2 item list keeps natural card height and gets the space', () => {
  // The list stays the only scroll area of the panel.
  assert.match(css, /#library-list \{ flex: 1 1 auto; min-height: 0; \}/);
  // Children no longer flex-shrink into nameless slivers.
  assert.match(layer62, /#library-list > \* \{ flex: none; \}/);
  // Preview cards: small preview beside wrapping name/description.
  assert.match(layer62,
    /\.lib51-card:has\(> \.lib51-preview\)[^}]*grid-template-columns: 104px minmax\(0, 1fr\);/);
  assert.match(layer62, /white-space: normal; overflow-wrap: break-word;/);
  // Two-level navigation and its scroll ownership fix stay intact.
  assert.match(css,
    /#library-panel\.lib-open59 #library-tabs \{ display: none; \}/);
  assert.ok(main.includes('library54?.deactivate60()'));
  assert.ok(main.includes('library54?.activate60()'));
  // A newly opened non-media section starts at its first items; media
  // keeps its saved scroll position.
  assert.ok(main.includes("if (tab !== 'media') ui.libraryList.scrollTop = 0;"));
});

test('6.2 trial small-screen library panel cannot collapse to 2px', () => {
  assert.match(trialBuild,
    /#library-panel, #inspector-panel \{\s+flex: none !important; width: auto !important;\s+height: 54vh; max-height: 54vh;/);
  // Touch targets stay comfortable in the compact chrome.
  assert.match(layer62, /@media \(pointer: coarse\)/);
  assert.match(layer62, /min-width: 36px; height: 36px;/);
});
