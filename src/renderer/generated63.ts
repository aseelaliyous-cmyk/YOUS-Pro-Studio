/** Restore-63 rasters: specialized motion elements, new VFX, free
 *  transition layers. Same canvas path for preview and export. */
import type { SceneLayer } from '../core/scene.js';
import {
  transitionLayerState63, VFX63_CATALOG,
} from '../core/restore63.js';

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

export function motion63Raster(
  layer: Extract<SceneLayer, { kind: 'motion' }>, scale: number,
): HTMLCanvasElement {
  const m = layer.restore63!.motion63!;
  const w = m.width * scale;
  const h = m.height * scale;
  const [canvas, ctx] = mk(w, h);
  const p = layer.progress ?? 0;
  const t = p * 10 * m.speed;
  ctx.direction = 'rtl';
  if (m.backgroundOpacity > 0) {
    ctx.fillStyle = rgba(m.backgroundColor, m.backgroundOpacity);
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, Math.min(24 * scale, h / 2));
    ctx.fill();
  }
  const font = (size: number, weight = 700): string =>
    `${weight} ${size * scale}px Cairo, "Segoe UI", sans-serif`;
  switch (m.kind) {
    case 'ticker': {
      ctx.fillStyle = m.color;
      const badgeW = Math.min(w * 0.22, 240 * scale);
      ctx.beginPath();
      ctx.roundRect(w - badgeW, 0, badgeW, h, 12 * scale);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = font(m.fontSize * 0.8);
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(m.title, w - badgeW / 2, h / 2, badgeW * 0.92);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, w - badgeW, h);
      ctx.clip();
      ctx.font = font(m.fontSize * 0.72, 500);
      ctx.fillStyle = m.textColor;
      ctx.textAlign = 'left';
      const textW = Math.max(ctx.measureText(m.text).width, 10);
      const span = (w - badgeW) + textW;
      const x = (w - badgeW) - ((t * 90 * scale) % span);
      ctx.fillText(m.text, x, h / 2);
      ctx.fillText(m.text, x + span, h / 2);
      ctx.restore();
      break;
    }
    case 'gauge': {
      const cx = w / 2; const cy = h * 0.62;
      const r = Math.min(w, h) * 0.38;
      const frac = Math.max(0, Math.min(1, m.value / 100));
      const animated = frac * Math.min(1, p * 1.6);
      ctx.lineWidth = r * 0.22;
      ctx.lineCap = 'round';
      ctx.strokeStyle = rgba(m.textColor, 0.18);
      ctx.beginPath();
      ctx.arc(cx, cy, r, Math.PI * 0.85, Math.PI * 2.15);
      ctx.stroke();
      ctx.strokeStyle = m.color;
      ctx.beginPath();
      ctx.arc(cx, cy, r, Math.PI * 0.85,
        Math.PI * 0.85 + animated * Math.PI * 1.3);
      ctx.stroke();
      const ang = Math.PI * 0.85 + animated * Math.PI * 1.3;
      ctx.strokeStyle = m.secondaryColor;
      ctx.lineWidth = Math.max(3, r * 0.05);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(ang) * r * 0.82, cy + Math.sin(ang) * r * 0.82);
      ctx.stroke();
      ctx.fillStyle = m.textColor;
      ctx.font = font(m.fontSize * 1.5, 800);
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(`${Math.round(m.value * Math.min(1, p * 1.6))}٪`, cx, cy + r * 0.42);
      ctx.font = font(m.fontSize * 0.8, 500);
      ctx.fillText(m.title, cx, h * 0.14);
      break;
    }
    case 'ecg': {
      ctx.strokeStyle = rgba(m.textColor, 0.14);
      ctx.lineWidth = 1;
      for (let gx = 0; gx < w; gx += 40 * scale) {
        ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke();
      }
      for (let gy = 0; gy < h; gy += 40 * scale) {
        ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke();
      }
      const bpm = Math.max(30, Math.min(180, m.value || 72));
      const beat = (x: number): number => {
        const ph = ((x * bpm / 60 - t) % 1 + 1) % 1;
        if (ph < 0.1) return Math.sin(ph / 0.1 * Math.PI) * 0.08;
        if (ph < 0.16) return -0.14 * ((ph - 0.1) / 0.06);
        if (ph < 0.22) return -0.14 + 1.14 * ((ph - 0.16) / 0.06);
        if (ph < 0.3) return 1 - 1.25 * ((ph - 0.22) / 0.08);
        if (ph < 0.42) return -0.25 + 0.25 * ((ph - 0.3) / 0.12);
        if (ph < 0.62) return Math.sin((ph - 0.42) / 0.2 * Math.PI) * 0.16;
        return 0;
      };
      ctx.strokeStyle = m.color;
      ctx.lineWidth = Math.max(2, 4 * scale);
      ctx.lineJoin = 'round';
      ctx.shadowColor = m.color;
      ctx.shadowBlur = 12 * scale;
      ctx.beginPath();
      const steps = Math.max(60, Math.floor(w / 3));
      for (let i = 0; i <= steps; i++) {
        const x = (i / steps) * w;
        const y = h * 0.58 - beat(i / steps * 4) * h * 0.42;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = m.textColor;
      ctx.font = font(m.fontSize * 0.8);
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(`${m.title} · ${Math.round(bpm)}`, w - 18 * scale, 30 * scale);
      break;
    }
    case 'highlight': {
      const pulse = 0.72 + 0.28 * Math.sin(t * Math.PI * 2);
      const inset = (10 + 6 * Math.sin(t * Math.PI * 2)) * scale;
      ctx.strokeStyle = rgba(m.color, pulse);
      ctx.lineWidth = Math.max(3, 6 * scale);
      ctx.shadowColor = m.color;
      ctx.shadowBlur = 16 * scale * pulse;
      const corner = Math.min(w, h) * 0.16;
      const x0 = inset; const y0 = inset;
      const x1 = w - inset; const y1 = h - inset;
      for (const [cx, cy, sx, sy] of [
        [x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1],
      ] as const) {
        ctx.beginPath();
        ctx.moveTo(cx + sx * corner, cy);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx, cy + sy * corner);
        ctx.stroke();
      }
      if (m.title) {
        ctx.shadowBlur = 0;
        ctx.fillStyle = m.color;
        ctx.font = font(m.fontSize * 0.7);
        ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        ctx.fillText(m.title, w / 2, y0 - 6 * scale);
      }
      break;
    }
    case 'map-arrow': {
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.rotate((m.angleDeg + Math.sin(t * Math.PI) * 6) * Math.PI / 180);
      const bob = Math.sin(t * Math.PI * 2) * 10 * scale;
      ctx.translate(bob, 0);
      ctx.fillStyle = m.color;
      ctx.shadowColor = m.color;
      ctx.shadowBlur = 14 * scale;
      const s = Math.min(w, h);
      ctx.beginPath();
      ctx.moveTo(-s * 0.34, -s * 0.13);
      ctx.lineTo(s * 0.08, -s * 0.13);
      ctx.lineTo(s * 0.08, -s * 0.3);
      ctx.lineTo(s * 0.38, 0);
      ctx.lineTo(s * 0.08, s * 0.3);
      ctx.lineTo(s * 0.08, s * 0.13);
      ctx.lineTo(-s * 0.34, s * 0.13);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      break;
    }
    case 'map-pin': {
      const cx = w / 2;
      const bounce = Math.abs(Math.sin(t * Math.PI * 1.4)) * h * 0.09;
      const tipY = h * 0.86;
      ctx.fillStyle = rgba('#000000', 0.3);
      ctx.beginPath();
      ctx.ellipse(cx, tipY + 8 * scale, w * 0.14 * (1 - bounce / h),
        h * 0.03, 0, 0, Math.PI * 2);
      ctx.fill();
      const cy = h * 0.38 - bounce;
      const r = Math.min(w, h) * 0.24;
      ctx.fillStyle = m.color;
      ctx.shadowColor = m.color;
      ctx.shadowBlur = 14 * scale;
      ctx.beginPath();
      ctx.arc(cx, cy, r, Math.PI * 0.15, Math.PI * 0.85, true);
      ctx.lineTo(cx, tipY - bounce);
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.46, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = m.color;
      ctx.font = font(m.fontSize * 0.62, 800);
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(m.title.slice(0, 2), cx, cy);
      break;
    }
    case 'map-radar': {
      const cx = w / 2; const cy = h / 2;
      const r = Math.min(w, h) * 0.46;
      ctx.strokeStyle = rgba(m.color, 0.55);
      ctx.lineWidth = Math.max(1.5, 2 * scale);
      for (const f of [0.33, 0.66, 1]) {
        ctx.beginPath(); ctx.arc(cx, cy, r * f, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(cx - r, cy); ctx.lineTo(cx + r, cy);
      ctx.moveTo(cx, cy - r); ctx.lineTo(cx, cy + r);
      ctx.stroke();
      const sweep = t * Math.PI * 0.9;
      const grad = ctx.createConicGradient?.(sweep, cx, cy);
      if (grad) {
        grad.addColorStop(0, rgba(m.color, 0.55));
        grad.addColorStop(0.18, rgba(m.color, 0));
        grad.addColorStop(1, rgba(m.color, 0));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = m.color;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(sweep) * r, cy + Math.sin(sweep) * r);
      ctx.stroke();
      const blips: [number, number][] = [[0.4, 0.7], [2.2, 0.45], [4.1, 0.8], [5.3, 0.3]];
      for (const [ang, dist] of blips) {
        let d = (sweep - ang) % (Math.PI * 2);
        if (d < 0) d += Math.PI * 2;
        const a = Math.max(0.15, 1 - d / (Math.PI * 2));
        ctx.fillStyle = rgba(m.secondaryColor, a);
        ctx.beginPath();
        ctx.arc(cx + Math.cos(ang) * r * dist, cy + Math.sin(ang) * r * dist,
          Math.max(3, 6 * scale), 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
  }
  return canvas;
}

export function vfx63Raster(
  layer: Extract<SceneLayer, { kind: 'vfx' }>, scale: number,
): HTMLCanvasElement {
  const kind = layer.restore63!.vfx63!;
  const entry = VFX63_CATALOG.find((v) => v.kind === kind)!;
  const box = layer.box ?? { width: 1920, height: 1080 };
  const w = box.width * scale;
  const h = box.height * scale;
  const [canvas, ctx] = mk(w, h);
  const p = layer.progress ?? 0;
  let seed = 1234567 + kind.length * 999;
  const rand = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const count = kind === 'smoke' ? 26 : kind === 'starburst' ? 42 : 90;
  for (let i = 0; i < count; i++) {
    const rx = rand(); const ry = rand(); const rs = rand(); const rp = rand();
    const phase = (p * (0.6 + rp * 0.7) + rp) % 1;
    ctx.save();
    if (kind === 'sparks' || kind === 'embers') {
      const x = rx * w + Math.sin(phase * 9 + i) * 14 * scale;
      const y = h - phase * h * (kind === 'sparks' ? 0.75 : 0.95);
      ctx.fillStyle = rgba(entry.color, (1 - phase) * 0.95);
      ctx.shadowColor = entry.color;
      ctx.shadowBlur = 8 * scale;
      ctx.beginPath();
      ctx.arc(x, y, (1.5 + rs * 3.5) * scale, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'bubbles') {
      const x = rx * w + Math.sin(phase * 7 + i * 2) * 18 * scale;
      const y = h - phase * h;
      const r = (5 + rs * 17) * scale;
      ctx.strokeStyle = rgba(entry.color, 0.75 * (1 - phase * 0.5));
      ctx.lineWidth = Math.max(1, 1.6 * scale);
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = rgba('#ffffff', 0.5);
      ctx.beginPath();
      ctx.arc(x - r * 0.35, y - r * 0.35, r * 0.18, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'petals') {
      const x = ((rx + phase * 0.16) % 1) * w;
      const y = phase * h;
      ctx.translate(x, y);
      ctx.rotate(phase * Math.PI * 4 + i);
      ctx.fillStyle = rgba(entry.color, 0.9);
      const s = (7 + rs * 9) * scale;
      ctx.beginPath();
      ctx.ellipse(0, 0, s, s * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'starburst') {
      const ang = rx * Math.PI * 2;
      const dist = phase * Math.min(w, h) * 0.48;
      const x = w / 2 + Math.cos(ang) * dist;
      const y = h / 2 + Math.sin(ang) * dist;
      const s = (4 + rs * 8) * scale * (1 - phase * 0.6);
      ctx.translate(x, y);
      ctx.rotate(ang + phase * 3);
      ctx.fillStyle = rgba(entry.color, 1 - phase);
      ctx.beginPath();
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        const rr = k % 2 === 0 ? s : s * 0.4;
        const px = Math.cos(a) * rr; const py = Math.sin(a) * rr;
        if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath(); ctx.fill();
    } else {
      const x = ((rx + p * 0.05 * (0.5 + rp)) % 1.2 - 0.1) * w;
      const y = h * (0.35 + ry * 0.6);
      const r = (70 + rs * 150) * scale;
      const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, rgba(entry.color, 0.16));
      grad.addColorStop(1, rgba(entry.color, 0));
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }
  return canvas;
}

export function transitionLayer63Raster(
  layer: SceneLayer, scale: number,
): HTMLCanvasElement {
  const tl = layer.restore63!.transitionLayer!;
  const box = layer.box ?? { width: 1920, height: 1080 };
  const w = box.width * scale;
  const h = box.height * scale;
  const [canvas, ctx] = mk(w, h);
  const st = transitionLayerState63(tl, layer.progress ?? 0);
  const color = tl.type === 'fade-black' ? '#000000'
    : tl.type === 'fade-white' || tl.type === 'flash' ? '#ffffff' : tl.color;
  ctx.fillStyle = rgba(color, Math.max(0, Math.min(1, st.opacity)));
  if (tl.type === 'wipe') {
    const frac = st.clipFrac;
    if (tl.direction === 'right') ctx.fillRect(w * (1 - frac), 0, w * frac, h);
    else if (tl.direction === 'up') ctx.fillRect(0, h * (1 - frac), w, h * frac);
    else if (tl.direction === 'down') ctx.fillRect(0, 0, w, h * frac);
    else ctx.fillRect(0, 0, w * frac, h);
  } else if (tl.type === 'glitch-cut') {
    let seed = Math.floor((layer.progress ?? 0) * 24) * 7919 + 13;
    for (let y = 0; y < h; y += Math.max(4, h / 36)) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const off = (seed / 0x7fffffff - 0.5) * w * 0.06 * st.opacity;
      ctx.fillRect(off, y, w, Math.max(2, h / 72));
    }
  } else {
    ctx.fillRect(0, 0, w, h);
  }
  return canvas;
}
