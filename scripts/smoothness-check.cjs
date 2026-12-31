// Smoothness verification in real Electron (Xvfb, software GL — NOT a
// real GPU/device): loads the single-file trial exactly as the user
// opens it (file://), then times the daily paths — startup, library
// open/search, command palette, add free text, select -> inspector,
// timeline clip drag with real pointer events, scrub, and playback
// frame cadence. Prints one SMOOTHNESS JSON line; console errors are
// counted and must be zero.
// Usage: xvfb-run electron scripts/smoothness-check.cjs <trial.html>
const { app, BrowserWindow } = require('electron');
app.disableHardwareAcceleration();

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const file = process.argv[process.argv.length - 1];
  const out = { file };
  const errors = [];
  const win = new BrowserWindow({
    width: 1600, height: 900, show: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) errors.push(message);
  });
  const t0 = Date.now();
  await win.loadFile(file);
  out.loadMs = Date.now() - t0;
  await wait(1500);
  const js = (code) => win.webContents.executeJavaScript(code);

  // Enter the editor (start screen -> workspace), skip tour if shown.
  out.enterMs = await js(`(async () => {
    const t = performance.now();
    document.getElementById('btn-start-enter')?.click();
    const skip = [...document.querySelectorAll('button')]
      .find((x) => x.textContent.includes('تخط'));
    if (skip) skip.click();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return Math.round(performance.now() - t);
  })()`);
  await wait(600);

  // Library: open a section, then type a search (per-keystroke cost).
  out.library = await js(`(async () => {
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    const tabs = [...document.querySelectorAll('.lib-tab')];
    const times = {};
    for (const tab of tabs.slice(0, 4)) {
      const t = performance.now();
      tab.click();
      await frame();
      times[tab.dataset.lib || tab.textContent.trim()] =
        Math.round((performance.now() - t) * 10) / 10;
      const back = document.querySelector('.lib-back59, [data-lib-back]');
      if (back) { back.click(); await frame(); }
    }
    // Reopen first section and search.
    if (tabs[0]) { tabs[0].click(); await frame(); }
    const search = document.getElementById('library-search');
    let searchMs = null;
    if (search) {
      const t = performance.now();
      for (const ch of 'نص') {
        search.value += ch;
        search.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await frame(); await frame();
      searchMs = Math.round((performance.now() - t) * 10) / 10;
      search.value = '';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      await frame();
    }
    return { tabOpenMs: times, searchMs,
      listChildren: document.getElementById('library-list')?.childElementCount ?? null };
  })()`);

  // Command palette: Ctrl+K open + type a query.
  out.palette = await js(`(async () => {
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    const t = performance.now();
    document.body.dispatchEvent(new KeyboardEvent('keydown',
      { code: 'KeyK', key: 'k', ctrlKey: true, bubbles: true }));
    await frame();
    const openMs = Math.round((performance.now() - t) * 10) / 10;
    const input = document.querySelector('.palette-input, [class*=palette] input');
    let typeMs = null; let results = null;
    if (input) {
      const t2 = performance.now();
      input.value = 'نص';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await frame();
      typeMs = Math.round((performance.now() - t2) * 10) / 10;
      results = document.querySelectorAll('[class*=palette] [role=option]').length;
      input.dispatchEvent(new KeyboardEvent('keydown',
        { code: 'Escape', key: 'Escape', bubbles: true }));
    }
    return { openMs, typeMs, results, inputFound: Boolean(input) };
  })()`);
  await wait(300);

  // Add free text via its prominent button/command, then select it:
  // inspector must show instantly.
  out.addText = await js(`(async () => {
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    const textTab = [...document.querySelectorAll('.lib-tab')]
      .find((b) => b.dataset.lib === 'text');
    if (textTab) { textTab.click(); await frame(); }
    const t = performance.now();
    const btn = document.getElementById('btn-free-text59')
      || [...document.querySelectorAll('button')]
        .find((b) => b.textContent.includes('إضافة نص حر'));
    if (btn) btn.click();
    else document.body.dispatchEvent(new KeyboardEvent('keydown',
      { code: 'KeyX', key: 'x', bubbles: true }));
    await frame(); await frame();
    const ms = Math.round((performance.now() - t) * 10) / 10;
    const inspector = document.getElementById('inspector-body');
    return { ms, viaButton: Boolean(btn),
      inspectorChildren: inspector?.childElementCount ?? null,
      status: document.getElementById('status')?.textContent ?? null };
  })()`);
  await wait(400);

  // Timeline drag: real pointer events on the clip, 30 moves; measure
  // total handler+render time and whether the clip actually moved
  // (status/inspector/dirty), plus scrub across the ruler.
  out.drag = await js(`(async () => {
    const canvas = document.getElementById('timeline-canvas')
      || document.querySelector('#timeline-panel canvas');
    if (!canvas) return { error: 'no timeline canvas' };
    const r = canvas.getBoundingClientRect();
    const fire = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, pointerId: 1, clientX: r.left + x, clientY: r.top + y,
      button: 0, buttons: type === 'pointerup' ? 0 : 1,
    }));
    // Clip sits near frame 0 on a video track: probe a few rows.
    let grabbed = false;
    for (const y of [60, 80, 100, 45, 120, 140]) {
      fire('pointerdown', 60, y);
      fire('pointermove', 90, y);
      const status = document.getElementById('status')?.textContent ?? '';
      if (/نقل|تحريك|قص|يتداخل/.test(status)) { grabbed = true; var gy = y; break; }
      fire('pointerup', 90, y);
    }
    if (!grabbed) return { grabbed: false,
      status: document.getElementById('status')?.textContent ?? null };
    const t = performance.now();
    for (let i = 0; i < 30; i++) {
      fire('pointermove', 90 + i * 40, gy);
    }
    const moveMs = performance.now() - t;
    fire("pointerup", 1290, gy);
    await new Promise((res) => requestAnimationFrame(res));
    return { grabbed: true, moves: 30,
      totalMoveMs: Math.round(moveMs * 10) / 10,
      perMoveMs: Math.round((moveMs / 30) * 100) / 100,
      status: document.getElementById('status')?.textContent ?? null };
  })()`);
  await wait(400);

  // Playback cadence for ~2s: rAF count + preview perf label.
  out.playback = await js(`(async () => {
    const play = document.getElementById('btn-play');
    if (!play) return { error: 'no play button' };
    play.click();
    let frames = 0;
    const t = performance.now();
    await new Promise((resolve) => {
      const tick = () => {
        frames++;
        if (performance.now() - t < 2000) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    const perf = document.getElementById('preview-perf')?.textContent ?? null;
    const backend = document.getElementById('preview-backend')?.textContent ?? null;
    play.click();
    return { rafIn2s: frames, perf, backend };
  })()`);

  out.consoleErrors = errors.slice(0, 5);
  out.consoleErrorCount = errors.length;
  console.log('SMOOTHNESS ' + JSON.stringify(out));
  app.exit(errors.length ? 2 : 0);
}).catch((e) => {
  console.log('SMOOTHNESS ' + JSON.stringify({ fatal: String(e && e.message || e) }));
  app.exit(1);
});
