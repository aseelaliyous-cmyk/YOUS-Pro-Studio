/**
 * Studio Promo rasters: light blueprint background, white tile grid,
 * generated placeholder plane and circle outro. Original drawing code
 * in the reference's style; same canvas path for preview and export.
 */
import type { SceneLayer } from '../core/scene.js';
import { studioRand } from '../core/studioPromo.js';

const mk = (w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] => {
  const c = document.createElement('canvas');
  c.width = Math.max(2, Math.round(w));
  c.height = Math.max(2, Math.round(h));
  return [c, c.getContext('2d')!];
};
const rgba = (hexColor: string, a: number): string => {
  const n = parseInt(hexColor.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

function blueprint(
  layer: SceneLayer, w: number, h: number, scale: number,
): HTMLCanvasElement {
  const st = layer.studio!;
  const promo = st.promo;
  const [canvas, ctx] = mk(w, h);
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, promo.bgColor);
  grad.addColorStop(0.55, promo.bgColor);
  grad.addColorStop(1, promo.bgColor2);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  // Soft vignette light like the reference's bright studio wash.
  const glow = ctx.createRadialGradient(
    w * 0.52, h * 0.4, h * 0.1, w * 0.52, h * 0.45, h * 0.95);
  glow.addColorStop(0, 'rgba(255,255,255,0.55)');
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);
  const drift = st.blueprintProgress;
  const ink = promo.inkColor;
  ctx.strokeStyle = rgba(ink, 0.16);
  ctx.lineWidth = Math.max(1, scale);
  // Faint schematic grid, drifting slowly.
  const step = h * 0.11;
  const off = (drift * step * 2) % step;
  ctx.beginPath();
  for (let x = -off; x < w; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
  for (let y = -off * 0.6; y < h; y += step) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
  ctx.stroke();
  // Large construction circles.
  ctx.strokeStyle = rgba(ink, 0.28);
  for (const [cx, cy, r] of [
    [0.52, 0.46, 0.42], [0.52, 0.46, 0.30], [0.88, 0.18, 0.16],
  ] as const) {
    ctx.beginPath();
    ctx.arc(w * cx, h * cy, h * r, 0, Math.PI * 2);
    ctx.stroke();
  }
  // Crosshairs + dimension lines with numbers (deterministic per slide).
  ctx.fillStyle = rgba(ink, 0.75);
  ctx.strokeStyle = rgba(ink, 0.55);
  ctx.font = `700 ${Math.max(9, h * 0.02)}px Tajawal, "Segoe UI", sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < 7; i++) {
    const seed = st.index * 97 + i * 13 + 7;
    const x = w * (0.04 + studioRand(seed) * 0.9);
    const y = h * (0.06 + studioRand(seed + 1) * 0.86);
    const len = h * (0.05 + studioRand(seed + 2) * 0.1);
    ctx.beginPath();
    ctx.moveTo(x - len / 2, y); ctx.lineTo(x + len / 2, y);
    ctx.moveTo(x, y - len / 3); ctx.lineTo(x, y + len / 3);
    ctx.stroke();
    const num = Math.floor(80 + studioRand(seed + 3) * 9800);
    ctx.fillText(String(num), x + len / 2 + 4 * scale, y);
  }
  // Mini bar charts at the sides, animated heights.
  for (const sideX of [0.055, 0.925]) {
    const baseY = h * 0.34;
    const bw = w * 0.006;
    for (let i = 0; i < 9; i++) {
      const bh = h * (0.02 + 0.075
        * Math.abs(Math.sin(drift * 9 + i * 1.7 + sideX * 20)));
      ctx.fillStyle = rgba(ink, 0.8);
      ctx.fillRect(w * sideX + i * bw * 1.9, baseY - bh, bw, bh);
    }
  }
  // Small schematic text columns (abstract lines, no copied text).
  ctx.fillStyle = rgba(ink, 0.4);
  for (const [tx, ty] of [[0.045, 0.52], [0.885, 0.5], [0.045, 0.14]] as const) {
    for (let i = 0; i < 8; i++) {
      const lw = w * (0.035 + studioRand(st.index * 31 + i + tx * 100) * 0.04);
      ctx.fillRect(w * tx, h * ty + i * h * 0.016, lw, Math.max(1, h * 0.004));
    }
  }
  // Slide counter, bottom corner.
  ctx.fillStyle = rgba(ink, 0.65);
  ctx.font = `800 ${Math.max(10, h * 0.024)}px Tajawal, "Segoe UI", sans-serif`;
  ctx.textAlign = 'right';
  ctx.fillText(
    `${String(st.index + 1).padStart(2, '0')} / ${String(promo.slides.length).padStart(2, '0')}`,
    w * 0.965, h * 0.94);
  return canvas;
}

function grid(
  layer: SceneLayer, w: number, h: number, scale: number,
): HTMLCanvasElement {
  const promo = layer.studio!.promo;
  const [canvas, ctx] = mk(w, h);
  ctx.strokeStyle = 'rgba(255,255,255,0.92)';
  ctx.lineWidth = Math.max(1.5, 2.2 * scale);
  ctx.beginPath();
  for (let i = 1; i < promo.gridCols; i++) {
    ctx.moveTo((w / promo.gridCols) * i, 0);
    ctx.lineTo((w / promo.gridCols) * i, h);
  }
  for (let i = 1; i < promo.gridRows; i++) {
    ctx.moveTo(0, (h / promo.gridRows) * i);
    ctx.lineTo(w, (h / promo.gridRows) * i);
  }
  ctx.stroke();
  ctx.lineWidth = Math.max(2, 3 * scale);
  ctx.strokeRect(ctx.lineWidth / 2, ctx.lineWidth / 2,
    w - ctx.lineWidth, h - ctx.lineWidth);
  return canvas;
}

const PLACEHOLDER_HUES = [205, 190, 220, 175, 235, 160, 200, 185, 215, 170, 225, 195];

function placeholder(
  layer: SceneLayer, w: number, h: number, scale: number,
): HTMLCanvasElement {
  const st = layer.studio!;
  const [canvas, ctx] = mk(w, h);
  const hue = PLACEHOLDER_HUES[st.index % PLACEHOLDER_HUES.length]!;
  const p = st.slideProgress;
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, `hsl(${hue} 55% ${34 + p * 8}%)`);
  grad.addColorStop(0.55, `hsl(${hue + 18} 60% 52%)`);
  grad.addColorStop(1, `hsl(${hue - 14} 65% 26%)`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  // Original abstract skyline silhouettes drifting with the slide.
  const drift = p * w * 0.06;
  for (const [depth, light] of [[0.55, 0.35], [0.75, 0.22], [1, 0.12]] as const) {
    ctx.fillStyle = `hsla(${hue} 45% ${light * 100}% / 0.85)`;
    let x = -drift * depth - w * 0.05;
    let i = 0;
    while (x < w) {
      const bw = w * (0.05 + studioRand(st.index * 57 + i * 7 + depth * 10) * 0.09);
      const bh = h * depth
        * (0.3 + studioRand(st.index * 71 + i * 11 + depth * 10) * 0.55);
      ctx.fillRect(x, h - bh, bw, bh);
      // Lit windows.
      ctx.fillStyle = 'rgba(255,240,200,0.5)';
      for (let wy = h - bh + h * 0.03; wy < h - h * 0.03; wy += h * 0.055) {
        for (let wx = x + bw * 0.15; wx < x + bw * 0.85; wx += bw * 0.28) {
          if (studioRand(Math.floor(wx + wy * 3 + i)) > 0.45) {
            ctx.fillRect(wx, wy, Math.max(1.5, bw * 0.1), Math.max(1.5, h * 0.018));
          }
        }
      }
      ctx.fillStyle = `hsla(${hue} 45% ${light * 100}% / 0.85)`;
      x += bw + w * 0.012;
      i++;
    }
  }
  // Sun glow.
  const sun = ctx.createRadialGradient(
    w * (0.72 - p * 0.1), h * 0.26, 2, w * 0.72, h * 0.26, h * 0.55);
  sun.addColorStop(0, 'rgba(255,250,225,0.85)');
  sun.addColorStop(1, 'rgba(255,250,225,0)');
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, w, h);
  void scale;
  return canvas;
}

function outro(
  layer: SceneLayer, w: number, h: number, scale: number,
): HTMLCanvasElement {
  const st = layer.studio!;
  const promo = st.promo;
  const [canvas, ctx] = mk(w, h);
  const p = Math.min(1, st.outroProgress * 1.6);
  const cx = w / 2; const cy = h * 0.46;
  const r = h * 0.21 * (0.85 + 0.15 * p);
  ctx.strokeStyle = rgba(promo.inkColor, 0.35);
  ctx.lineWidth = Math.max(1, scale);
  ctx.beginPath();
  ctx.arc(cx, cy, h * 0.34, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = rgba(promo.inkColor, 0.8);
  ctx.lineWidth = Math.max(1.5, 2 * scale);
  ctx.beginPath();
  ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * p);
  ctx.stroke();
  ctx.fillStyle = rgba(promo.inkColor, 0.92);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const arabic = /[\u0600-\u06FF]/.test(promo.outroTitle);
  ctx.font = `800 ${Math.max(14, h * 0.052)}px ${arabic ? 'Cairo' : 'Tajawal'}, "Segoe UI", sans-serif`;
  ctx.fillText(promo.outroTitle, cx, cy - h * 0.01, r * 1.8);
  if (promo.outroSubtitle.trim()) {
    ctx.fillStyle = rgba(promo.accentColor, 0.95);
    ctx.font = `700 ${Math.max(10, h * 0.026)}px Tajawal, "Segoe UI", sans-serif`;
    ctx.fillText(promo.outroSubtitle, cx, cy + h * 0.27, w * 0.8);
  }
  return canvas;
}

export function studioRaster(layer: SceneLayer, scale: number): HTMLCanvasElement {
  const st = layer.studio!;
  const boxW = layer.box?.width ?? 1920;
  const boxH = layer.box?.height ?? 1080;
  const w = Math.max(2, Math.round(boxW * scale));
  const h = Math.max(2, Math.round(boxH * scale));
  switch (st.part) {
    case 'blueprint': return blueprint(layer, w, h, scale);
    case 'grid': return grid(layer, w, h, scale);
    case 'placeholder': return placeholder(layer, w, h, scale);
    case 'outro': return outro(layer, w, h, scale);
  }
}
