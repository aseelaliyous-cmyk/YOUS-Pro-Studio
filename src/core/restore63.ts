/**
 * Restore-63: features present in 4.4.5 that were absent/partial in the
 * rebuilt engine, re-implemented on the new engine (no old code copied).
 * Pure module: catalogs, deterministic SFX synthesis, geometry/layout
 * evaluation, caption distribution, HEVC/proxy planning and pixel filters.
 * Preview and export share these evaluations through scene.ts/compositor.
 */
const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));
const clamp01 = (v: number): number => clamp(v, 0, 1);
const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hex = (v: unknown, fallback: string): string =>
  typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback;
const num = (v: unknown, fallback: number, lo: number, hi: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
const str = (v: unknown, fallback: string, max = 300): string =>
  typeof v === 'string' ? v.slice(0, max) : fallback;

// --------------------------------------------------------------------- SFX
/** 40 synthesized SFX. 4.4.5 shipped no audio files (verified: 0 audio
 *  files in the 293-file original); its SFX were WebAudio-synthesized.
 *  These are new deterministic syntheses with the same feature names. */
export interface SfxEntry63 {
  id: string; nameAr: string; category: string; durationSec: number;
  keywords: string[];
}
const sfx = (id: string, nameAr: string, category: string, durationSec: number,
  keywords: string[]): SfxEntry63 => ({ id, nameAr, category, durationSec, keywords });
export const SFX_CATALOG63: readonly SfxEntry63[] = [
  sfx('whoosh', 'سحب سريع Whoosh', 'حركة', 0.55, ['انتقال', 'نص', 'شكل']),
  sfx('swipe', 'مرور ناعم Swipe', 'حركة', 0.4, ['انتقال', 'هادئ']),
  sfx('pop', 'ظهور Pop', 'ظهور', 0.18, ['عنصر', 'ملصق']),
  sfx('click', 'نقرة Click', 'واجهة', 0.08, ['زر', 'عنوان']),
  sfx('hit', 'ضربة Hit', 'ضربة', 0.45, ['ظهور قوي', 'انتقال حاد']),
  sfx('sparkle', 'لمعة Sparkle', 'لمعة', 0.7, ['إيموجي', 'لامع']),
  sfx('glitch', 'تشويش Glitch', 'تشويش', 0.35, ['رقمي', 'خطأ']),
  sfx('bassDrop', 'هبوط جهير Bass Drop', 'ضربة', 0.9, ['جهير', 'قوي']),
  sfx('riser', 'تصاعد Riser', 'تصاعد', 1.2, ['تشويق', 'قبل ظهور']),
  sfx('reverse', 'سحب عكسي Reverse', 'حركة', 0.6, ['عكسي', 'انتقال']),
  sfx('bell', 'جرس Bell', 'رنين', 1.1, ['تنبيه', 'جرس']),
  sfx('chime', 'رنين Chime', 'رنين', 0.9, ['رنين', 'هادئ']),
  sfx('laser', 'ليزر Laser', 'خيال', 0.35, ['ليزر', 'خيال علمي']),
  sfx('zap', 'صعقة Zap', 'خيال', 0.25, ['كهرباء', 'صعقة']),
  sfx('thump', 'دقة Thump', 'ضربة', 0.3, ['دقة', 'قلب']),
  sfx('boom', 'انفجار Boom', 'ضربة', 1.1, ['انفجار', 'قوي']),
  sfx('camera', 'كاميرا Camera', 'واقعي', 0.22, ['صورة', 'غالق']),
  sfx('ding', 'دينغ Ding', 'رنين', 0.6, ['تنبيه', 'صح']),
  sfx('softBlip', 'نقرة ناعمة Soft Blip', 'واجهة', 0.14, ['واجهة', 'هادئ']),
  sfx('coin', 'عملة Coin', 'مكافأة', 0.45, ['نقاط', 'مكافأة']),
  sfx('magic', 'سحر Magic', 'لمعة', 0.9, ['سحر', 'صور']),
  sfx('heartbeat', 'نبض Heartbeat', 'نبض', 1.2, ['قلب', 'نبض', 'تنبيه']),
  sfx('tick', 'تكتكة Tick', 'عدّ', 0.5, ['مؤقت', 'عد تنازلي']),
  sfx('waterDrop', 'قطرة ماء Water Drop', 'طبيعة', 0.4, ['ماء', 'هادئ']),
  sfx('wind', 'هواء Wind', 'طبيعة', 1.0, ['هواء', 'انتقال خفيف']),
  sfx('radio', 'راديو Radio', 'تشويش', 0.6, ['بث', 'قديم']),
  sfx('whooshSoft', 'سحب خفيف Whoosh Soft', 'حركة', 0.45, ['انتقال', 'ناعم']),
  sfx('whooshDeep', 'سحب عميق Whoosh Deep', 'حركة', 0.7, ['انتقال', 'عميق']),
  sfx('popDouble', 'ظهور مزدوج Pop Double', 'ظهور', 0.35, ['عنصران', 'ملصق']),
  sfx('success', 'نجاح Success', 'مكافأة', 0.7, ['صح', 'إنجاز']),
  sfx('error', 'خطأ Error', 'تنبيه', 0.4, ['خطأ', 'رفض']),
  sfx('notify', 'إشعار Notify', 'تنبيه', 0.5, ['إشعار', 'رسالة']),
  sfx('drumRoll', 'قرع طبول Drum Roll', 'تصاعد', 1.2, ['تشويق', 'إعلان']),
  sfx('cymbal', 'صنج Cymbal', 'ضربة', 1.0, ['احتفال', 'ختام']),
  sfx('typeKey', 'مفتاح كتابة Type Key', 'واقعي', 0.09, ['كتابة', 'لوحة مفاتيح']),
  sfx('pageTurn', 'قلب صفحة Page Turn', 'واقعي', 0.4, ['صفحة', 'كتاب']),
  sfx('doorbell', 'جرس باب Doorbell', 'واقعي', 0.9, ['باب', 'زيارة']),
  sfx('alarm', 'منبّه Alarm', 'تنبيه', 1.0, ['منبه', 'وقت']),
  sfx('swooshUp', 'صعود هوائي Swoosh Up', 'تصاعد', 0.65, ['صعود', 'عنوان']),
  sfx('impactSoft', 'ارتطام ناعم Impact Soft', 'ضربة', 0.35, ['هبوط', 'ناعم']),
];
export const sfxById63 = (id: string): SfxEntry63 | undefined =>
  SFX_CATALOG63.find((e) => e.id === id);

/** Deterministic mono PCM synthesis for one SFX id (preview + export). */
export function synthSfxPcm63(id: string, sampleRate = 48000): Float32Array {
  const entry = sfxById63(id);
  const dur = entry?.durationSec ?? 0.3;
  const n = Math.max(1, Math.round(dur * sampleRate));
  const out = new Float32Array(n);
  let seed = 2166136261;
  for (const ch of id) { seed ^= ch.charCodeAt(0); seed = Math.imul(seed, 16777619); }
  const rand = (): number => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return ((seed >>> 0) / 4294967296) * 2 - 1;
  };
  let lp = 0;
  const tone = (t: number, f0: number, f1: number, type: 'sin' | 'tri' = 'sin'): number => {
    const f = f0 + (f1 - f0) * (t / dur);
    const ph = 2 * Math.PI * (f0 * t + 0.5 * (f1 - f0) * t * t / dur);
    void f;
    return type === 'sin' ? Math.sin(ph)
      : (2 / Math.PI) * Math.asin(Math.sin(ph));
  };
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const p = t / dur;
    const env = Math.min(1, t / 0.008) * Math.pow(1 - p, 1.4);
    const noise = rand();
    lp += 0.12 * (noise - lp);
    let v = 0;
    switch (id) {
      case 'whoosh': case 'swipe': case 'wind': case 'whooshSoft': case 'whooshDeep': {
        const sweep = Math.sin(Math.PI * p);
        lp += (0.02 + 0.3 * sweep) * (noise - lp);
        v = lp * sweep * (id === 'whooshDeep' ? 2.2 : 1.6);
        break;
      }
      case 'reverse': v = lp * p * p * 2; break;
      case 'swooshUp': v = lp * p * 1.8 + tone(t, 300, 1400) * 0.12 * p; break;
      case 'pop': v = tone(t, 620, 180) * Math.exp(-t * 28); break;
      case 'popDouble':
        v = tone(t, 620, 180) * Math.exp(-t * 28)
          + (t > 0.16 ? tone(t - 0.16, 760, 220) * Math.exp(-(t - 0.16) * 28) : 0);
        break;
      case 'click': case 'typeKey': v = noise * Math.exp(-t * 160) * 0.7; break;
      case 'softBlip': v = tone(t, 880, 880) * Math.exp(-t * 30) * 0.5; break;
      case 'hit': case 'thump': case 'impactSoft':
        v = tone(t, 150, 45) * Math.exp(-t * 9) + noise * Math.exp(-t * 60) * 0.35; break;
      case 'boom': case 'bassDrop':
        v = tone(t, id === 'boom' ? 110 : 220, 32) * Math.exp(-t * 3.2)
          + lp * Math.exp(-t * 4) * 1.4; break;
      case 'sparkle': case 'magic': {
        const notes = [1568, 2093, 2637, 3136];
        v = notes.reduce((s, f, k) => s + (t > k * 0.09
          ? Math.sin(2 * Math.PI * f * (t - k * 0.09))
            * Math.exp(-(t - k * 0.09) * 9) * 0.22 : 0), 0);
        break;
      }
      case 'glitch': case 'radio':
        v = (Math.floor(t * 47) % 3 === 0 ? noise * 0.5
          : Math.sign(Math.sin(2 * Math.PI * (300 + 900 * p) * t)) * 0.18) * env;
        break;
      case 'riser': v = tone(t, 180, 1600) * p * p * 0.55 + lp * p * 0.7; break;
      case 'bell': case 'ding': case 'doorbell': {
        const f = id === 'doorbell' ? 659 : 1319;
        v = (Math.sin(2 * Math.PI * f * t) + 0.5 * Math.sin(2 * Math.PI * f * 2.76 * t))
          * Math.exp(-t * 3.5) * 0.55;
        if (id === 'doorbell' && t > 0.45) {
          v += Math.sin(2 * Math.PI * 523 * (t - 0.45)) * Math.exp(-(t - 0.45) * 3.5) * 0.5;
        }
        break;
      }
      case 'chime': case 'coin': case 'success': case 'notify': {
        const notes = id === 'coin' ? [988, 1319] : id === 'success'
          ? [523, 659, 784, 1047] : [784, 1047];
        v = notes.reduce((s, f, k) => s + (t > k * 0.11
          ? Math.sin(2 * Math.PI * f * (t - k * 0.11))
            * Math.exp(-(t - k * 0.11) * 6) * 0.32 : 0), 0);
        break;
      }
      case 'laser': v = tone(t, 1800, 240, 'tri') * env * 0.5; break;
      case 'zap': v = tone(t, 2400, 300) * Math.exp(-t * 14) * 0.5 + noise * Math.exp(-t * 30) * 0.25; break;
      case 'camera':
        v = noise * (Math.exp(-t * 220) + (t > 0.09 ? Math.exp(-(t - 0.09) * 220) : 0)) * 0.8;
        break;
      case 'heartbeat': {
        const beat = (at: number): number => t > at
          ? tone(t - at, 68, 42) * Math.exp(-(t - at) * 16) : 0;
        v = beat(0) + beat(0.22) * 0.8 + beat(0.85) + beat(1.05) * 0.8;
        break;
      }
      case 'tick': {
        const k = Math.floor(t / 0.125);
        const lt = t - k * 0.125;
        v = Math.sin(2 * Math.PI * 1900 * lt) * Math.exp(-lt * 90) * 0.45;
        break;
      }
      case 'waterDrop': v = tone(t, 900, 320) * Math.exp(-t * 11) * 0.6; break;
      case 'error': v = tone(t, 220, 196, 'tri') * env * 0.5; break;
      case 'alarm': v = Math.sin(2 * Math.PI * 880 * t)
        * (Math.floor(t * 4) % 2 === 0 ? 0.4 : 0) * env; break;
      case 'drumRoll': {
        const rate = 8 + p * 26;
        const lt = (t * rate) % 1 / rate;
        v = noise * Math.exp(-lt * 130) * (0.25 + 0.6 * p);
        break;
      }
      case 'cymbal': v = noise * Math.exp(-t * 3.4) * 0.45; break;
      case 'pageTurn': v = lp * Math.sin(Math.PI * p) * 2.4; break;
      default: v = tone(t, 660, 440) * env * 0.5;
    }
    out[i] = clamp(v, -0.95, 0.95);
  }
  return out;
}

/** 16-bit mono WAV bytes for an SFX (export temp file / trial preview). */
export function sfxWavBytes63(id: string, sampleRate = 48000): Uint8Array {
  const pcm = synthSfxPcm63(id, sampleRate);
  const bytes = new Uint8Array(44 + pcm.length * 2);
  const dv = new DataView(bytes.buffer);
  const tag = (off: number, s: string): void => {
    for (let i = 0; i < 4; i++) dv.setUint8(off + i, s.charCodeAt(i));
  };
  tag(0, 'RIFF'); dv.setUint32(4, 36 + pcm.length * 2, true); tag(8, 'WAVE');
  tag(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true); dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true); dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true); tag(36, 'data');
  dv.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) {
    dv.setInt16(44 + i * 2, Math.round(clamp(pcm[i]!, -1, 1) * 32767), true);
  }
  return bytes;
}

// ------------------------------------------------------------ clip payload
export type Motion63Kind = 'ticker' | 'gauge' | 'ecg' | 'highlight'
  | 'map-arrow' | 'map-pin' | 'map-radar';
export interface Motion63Style {
  kind: Motion63Kind; title: string; text: string; value: number;
  color: string; secondaryColor: string; backgroundColor: string;
  backgroundOpacity: number; textColor: string; fontSize: number;
  width: number; height: number; speed: number; angleDeg: number;
}
export const MOTION63_CATALOG: readonly {
  kind: Motion63Kind; nameAr: string; description: string; keywords: string[];
}[] = [
  { kind: 'ticker', nameAr: 'شريط أخبار متحرك', description: 'نص ينساب باستمرار كشريط الأخبار', keywords: ['أخبار', 'شريط', 'عاجل'] },
  { kind: 'gauge', nameAr: 'مقياس دائري', description: 'عدّاد نصف دائري بقيمة ونسبة', keywords: ['مقياس', 'عدّاد', 'نسبة'] },
  { kind: 'ecg', nameAr: 'نبض قلب ECG', description: 'خط نبض قلب متحرك', keywords: ['قلب', 'نبض', 'طبي'] },
  { kind: 'highlight', nameAr: 'إطار تمييز', description: 'إطار نابض يبرز منطقة في الصورة', keywords: ['تمييز', 'إطار', 'تركيز'] },
  { kind: 'map-arrow', nameAr: 'سهم خريطة', description: 'سهم اتجاه متحرك للخرائط', keywords: ['خريطة', 'سهم', 'اتجاه'] },
  { kind: 'map-pin', nameAr: 'دبوس موقع', description: 'دبوس موقع يقفز فوق نقطة', keywords: ['خريطة', 'موقع', 'دبوس'] },
  { kind: 'map-radar', nameAr: 'رادار خريطة', description: 'مسح رادار دائري مع نقاط', keywords: ['خريطة', 'رادار', 'مسح'] },
];
export function defaultMotion63(kind: Motion63Kind): Motion63Style {
  const base: Motion63Style = {
    kind, title: 'عنوان', text: 'نص متحرك — عدّلني من الخصائص', value: 72,
    color: '#ef4444', secondaryColor: '#f59e0b', backgroundColor: '#0f172a',
    backgroundOpacity: 0.92, textColor: '#ffffff', fontSize: 44,
    width: 1400, height: 150, speed: 1, angleDeg: 0,
  };
  if (kind === 'gauge') return { ...base, title: 'الأداء', width: 620, height: 520, color: '#2563eb' };
  if (kind === 'ecg') return { ...base, title: 'نبض القلب', width: 1100, height: 360, color: '#22c55e', value: 72 };
  if (kind === 'highlight') return { ...base, width: 640, height: 420, backgroundOpacity: 0, color: '#f59e0b' };
  if (kind.startsWith('map-')) return { ...base, width: 520, height: 520, backgroundOpacity: 0, color: '#ef4444' };
  return base;
}

export type PhotoShow63Style = 'carousel' | 'fan' | 'orbit' | 'wall' | 'film' | 'spotlight';
export const PHOTO_SHOW63_CATALOG: readonly {
  style: PhotoShow63Style; nameAr: string; description: string;
}[] = [
  { style: 'carousel', nameAr: 'كاروسيل صور', description: 'صور تنساب أفقياً بعمق' },
  { style: 'fan', nameAr: 'مروحة صور', description: 'صور مروحية حول محور سفلي' },
  { style: 'orbit', nameAr: 'مدار صور', description: 'صور تدور في مدار إهليجي' },
  { style: 'wall', nameAr: 'جدار صور', description: 'شبكة صور تتبدل بإيقاع' },
  { style: 'film', nameAr: 'شريط فيلم', description: 'شريط فيلم بثقوب يتحرك' },
  { style: 'spotlight', nameAr: 'سبوتلايت صور', description: 'صورة بارزة مضيئة والباقي خافت' },
];
export interface PhotoShow63 {
  style: PhotoShow63Style; assetIds: string[]; speed: number;
  backgroundColor: string;
}
/** Per-photo transform (fractions of frame) for a photo-show at progress. */
export function photoShowLayout63(
  style: PhotoShow63Style, count: number, progress: number, speed = 1,
): { x: number; y: number; scale: number; rotationDeg: number; opacity: number; z: number }[] {
  const n = Math.max(1, Math.min(24, count));
  const phase = ((progress * speed * n) % n + n) % n;
  const out = [];
  for (let i = 0; i < n; i++) {
    let d = i - phase;
    if (d > n / 2) d -= n;
    if (d < -n / 2) d += n;
    const ad = Math.abs(d);
    switch (style) {
      case 'carousel':
        out.push({ x: d * 0.34, y: 0, scale: Math.max(0.35, 1 - ad * 0.22),
          rotationDeg: d * -7, opacity: clamp01(1.15 - ad * 0.35), z: 100 - ad * 10 });
        break;
      case 'fan': {
        const a = (i - (n - 1) / 2) * 13 + Math.sin(progress * Math.PI * 2 * speed) * 3;
        out.push({ x: Math.sin(a * Math.PI / 180) * 0.34,
          y: (1 - Math.cos(a * Math.PI / 180)) * 0.22 - 0.02, scale: 0.72,
          rotationDeg: a, opacity: 1, z: i });
        break;
      }
      case 'orbit': {
        const a = (i / n) * Math.PI * 2 + progress * Math.PI * 2 * speed;
        const depth = (Math.sin(a) + 1) / 2;
        out.push({ x: Math.cos(a) * 0.36, y: Math.sin(a) * 0.2,
          scale: 0.45 + depth * 0.55, rotationDeg: Math.cos(a) * 5,
          opacity: 0.45 + depth * 0.55, z: depth * 100 });
        break;
      }
      case 'wall': {
        const cols = Math.ceil(Math.sqrt(n * 1.6));
        const rows = Math.ceil(n / cols);
        const cx = i % cols; const cy = Math.floor(i / cols);
        const pulse = 0.92 + 0.08 * Math.sin(progress * Math.PI * 4 * speed + i);
        out.push({ x: (cx - (cols - 1) / 2) / cols * 0.92,
          y: (cy - (rows - 1) / 2) / rows * 0.86,
          scale: Math.min(0.92 / cols, 0.86 / rows) * 1.9 * pulse,
          rotationDeg: 0, opacity: 1, z: i });
        break;
      }
      case 'film':
        out.push({ x: d * 0.3, y: 0, scale: 0.62, rotationDeg: 0,
          opacity: clamp01(1.2 - ad * 0.3), z: 50 - ad });
        break;
      case 'spotlight':
        out.push({ x: d * 0.42, y: 0, scale: ad < 0.5 ? 1.05 : 0.55,
          rotationDeg: 0, opacity: ad < 0.5 ? 1 : 0.28, z: 100 - ad * 10 });
        break;
    }
  }
  return out;
}

// ---------------------------------------------------------- text animation
/** 26 additional text animations: 22 existing + 26 = 48 (4.4.5 level). */
export type TextAnim63Id =
  | 'flip3d-x' | 'flip3d-y' | 'cube-in' | 'door-open' | 'swing3d'
  | 'word-colors' | 'word-pop' | 'word-drop' | 'word-spin'
  | 'char-wave' | 'char-bounce' | 'char-fade' | 'char-zoom' | 'char-rotate'
  | 'loop-float' | 'loop-pulse' | 'loop-breathe' | 'loop-sway' | 'loop-glow'
  | 'neon-flicker' | 'glitch-text' | 'outline-draw' | 'gradient-sweep'
  | 'mask-reveal' | 'split-halves' | 'stagger-up';
export const TEXT_ANIM63_CATALOG: readonly {
  id: TextAnim63Id; nameAr: string; category: string; loop: boolean;
}[] = [
  { id: 'flip3d-x', nameAr: 'قلب ثلاثي أفقي', category: 'ثلاثية الأبعاد', loop: false },
  { id: 'flip3d-y', nameAr: 'قلب ثلاثي عمودي', category: 'ثلاثية الأبعاد', loop: false },
  { id: 'cube-in', nameAr: 'مكعب دوّار', category: 'ثلاثية الأبعاد', loop: false },
  { id: 'door-open', nameAr: 'باب يفتح', category: 'ثلاثية الأبعاد', loop: false },
  { id: 'swing3d', nameAr: 'تأرجح ثلاثي', category: 'ثلاثية الأبعاد', loop: false },
  { id: 'word-colors', nameAr: 'كلمات ملونة', category: 'كلمات', loop: false },
  { id: 'word-pop', nameAr: 'كلمات منبثقة', category: 'كلمات', loop: false },
  { id: 'word-drop', nameAr: 'كلمات ساقطة', category: 'كلمات', loop: false },
  { id: 'word-spin', nameAr: 'كلمات دوّارة', category: 'كلمات', loop: false },
  { id: 'char-wave', nameAr: 'حروف متموجة', category: 'حروف', loop: false },
  { id: 'char-bounce', nameAr: 'حروف نطّاطة', category: 'حروف', loop: false },
  { id: 'char-fade', nameAr: 'حروف متلاشية', category: 'حروف', loop: false },
  { id: 'char-zoom', nameAr: 'حروف مكبّرة', category: 'حروف', loop: false },
  { id: 'char-rotate', nameAr: 'حروف دوّارة', category: 'حروف', loop: false },
  { id: 'loop-float', nameAr: 'تعويم مستمر', category: 'مستمرة', loop: true },
  { id: 'loop-pulse', nameAr: 'نبض مستمر', category: 'مستمرة', loop: true },
  { id: 'loop-breathe', nameAr: 'تنفس مستمر', category: 'مستمرة', loop: true },
  { id: 'loop-sway', nameAr: 'تمايل مستمر', category: 'مستمرة', loop: true },
  { id: 'loop-glow', nameAr: 'توهج مستمر', category: 'مستمرة', loop: true },
  { id: 'neon-flicker', nameAr: 'وميض نيون', category: 'مؤثرات', loop: false },
  { id: 'glitch-text', nameAr: 'تشويش نصي', category: 'مؤثرات', loop: false },
  { id: 'outline-draw', nameAr: 'رسم حدود', category: 'مؤثرات', loop: false },
  { id: 'gradient-sweep', nameAr: 'مسح تدرّجي', category: 'مؤثرات', loop: false },
  { id: 'mask-reveal', nameAr: 'كشف بقناع', category: 'كشف', loop: false },
  { id: 'split-halves', nameAr: 'نصفان متقابلان', category: 'كشف', loop: false },
  { id: 'stagger-up', nameAr: 'صعود متدرج', category: 'كلمات', loop: false },
];
export interface TextAnim63State {
  opacity: number; dxFrac: number; dyFrac: number; scale: number;
  scaleX: number; scaleY: number; rotationDeg: number; skewXDeg: number;
  blurPx: number; glow: number; charReveal: number | null;
  wordReveal: number | null; colorCycle: boolean; clipFrac: number | null;
}
const easeOut = (t: number): number => 1 - Math.pow(1 - clamp01(t), 3);
/** Evaluate a 63 text animation. `localSec` drives continuous loops. */
export function evaluateTextAnim63(
  id: TextAnim63Id, progress: number, localSec: number,
): TextAnim63State {
  const p = clamp01(progress);
  const e = easeOut(p);
  const s: TextAnim63State = {
    opacity: 1, dxFrac: 0, dyFrac: 0, scale: 1, scaleX: 1, scaleY: 1,
    rotationDeg: 0, skewXDeg: 0, blurPx: 0, glow: 0,
    charReveal: null, wordReveal: null, colorCycle: false, clipFrac: null,
  };
  const w = Math.sin(localSec * Math.PI * 2);
  switch (id) {
    case 'flip3d-x': s.scaleY = Math.max(0.02, Math.abs(Math.cos((1 - e) * Math.PI / 2))); s.opacity = e; break;
    case 'flip3d-y': s.scaleX = Math.max(0.02, Math.abs(Math.cos((1 - e) * Math.PI / 2))); s.opacity = e; break;
    case 'cube-in': s.scaleX = 0.25 + 0.75 * e; s.skewXDeg = (1 - e) * -18; s.dxFrac = (1 - e) * 0.12; s.opacity = e; break;
    case 'door-open': s.scaleX = 0.08 + 0.92 * e; s.dxFrac = (1 - e) * -0.2; s.opacity = Math.min(1, e * 1.6); break;
    case 'swing3d': s.rotationDeg = Math.sin(p * Math.PI * 3) * (1 - p) * 14; s.scaleX = 1 - Math.abs(Math.sin(p * Math.PI * 3)) * (1 - p) * 0.25; break;
    case 'word-colors': s.wordReveal = p; s.colorCycle = true; break;
    case 'word-pop': case 'word-drop': case 'word-spin': case 'stagger-up':
      s.wordReveal = p; break;
    case 'char-wave': case 'char-bounce': case 'char-fade':
    case 'char-zoom': case 'char-rotate':
      s.charReveal = p; break;
    case 'loop-float': s.dyFrac = w * 0.018; break;
    case 'loop-pulse': s.scale = 1 + w * 0.045; break;
    case 'loop-breathe': s.scale = 1 + (w * 0.5 + 0.5) * 0.03; s.opacity = 0.92 + (w * 0.5 + 0.5) * 0.08; break;
    case 'loop-sway': s.rotationDeg = w * 2.4; s.dxFrac = Math.cos(localSec * Math.PI * 2) * 0.006; break;
    case 'loop-glow': s.glow = 0.45 + (w * 0.5 + 0.5) * 0.55; break;
    case 'neon-flicker':
      s.opacity = p < 0.7 ? (Math.sin(p * 90) > 0.2 ? 1 : 0.25) : 1;
      s.glow = 0.8; break;
    case 'glitch-text':
      s.dxFrac = p < 0.8 ? Math.sin(p * 140) * (1 - p) * 0.02 : 0;
      s.skewXDeg = p < 0.8 ? Math.sin(p * 90) * (1 - p) * 8 : 0; break;
    case 'outline-draw': s.clipFrac = p; s.opacity = 0.25 + 0.75 * p; break;
    case 'gradient-sweep': s.clipFrac = p; s.glow = (1 - p) * 0.6; break;
    case 'mask-reveal': s.clipFrac = e; break;
    case 'split-halves': s.scaleY = 0.15 + 0.85 * e; s.opacity = e; break;
  }
  return s;
}
export const WORD_COLORS63 = ['#f59e0b', '#38bdf8', '#34d399', '#f472b6', '#a78bfa', '#f87171'];

// ------------------------------------------------------------- transitions
export interface TransitionOut63 {
  type: string; durationFrames: number; direction: string;
}
export const TRANSITION_LAYER_TYPES63: readonly { id: string; nameAr: string }[] = [
  { id: 'flash', nameAr: 'وميض' }, { id: 'fade-black', nameAr: 'تلاشٍ لأسود' },
  { id: 'fade-white', nameAr: 'تلاشٍ لأبيض' }, { id: 'wipe', nameAr: 'مسح' },
  { id: 'blur-dissolve', nameAr: 'ذوبان ضبابي' },
  { id: 'zoom-blur', nameAr: 'زوم ضبابي' }, { id: 'glitch-cut', nameAr: 'تشويش' },
  { id: 'dip-color', nameAr: 'غمس لوني' },
];
export interface TransitionLayer63 {
  type: string; color: string; direction: string;
}
/** Free transition layer overlay state at clip progress 0..1. */
export function transitionLayerState63(
  layer: TransitionLayer63, progress: number,
): { opacity: number; clipFrac: number; blurPx: number; scale: number } {
  const p = clamp01(progress);
  const bell = Math.sin(p * Math.PI);
  switch (layer.type) {
    case 'flash': return { opacity: bell, clipFrac: 1, blurPx: 0, scale: 1 };
    case 'fade-black': case 'fade-white': case 'dip-color':
      return { opacity: bell, clipFrac: 1, blurPx: 0, scale: 1 };
    case 'wipe': return { opacity: 1, clipFrac: p, blurPx: 0, scale: 1 };
    case 'blur-dissolve': return { opacity: bell * 0.55, clipFrac: 1, blurPx: bell * 26, scale: 1 + bell * 0.04 };
    case 'zoom-blur': return { opacity: bell * 0.6, clipFrac: 1, blurPx: bell * 18, scale: 1 + bell * 0.16 };
    case 'glitch-cut': return { opacity: bell * 0.75, clipFrac: 1, blurPx: bell * 3, scale: 1 };
    default: return { opacity: bell, clipFrac: 1, blurPx: 0, scale: 1 };
  }
}

// ------------------------------------------------------------------- VFX63
export type Vfx63Kind = 'sparks' | 'bubbles' | 'petals' | 'embers' | 'starburst' | 'smoke';
export const VFX63_CATALOG: readonly {
  kind: Vfx63Kind; nameAr: string; description: string; color: string;
}[] = [
  { kind: 'sparks', nameAr: 'شرر متطاير', description: 'شرر ناري ينطلق ويخبو', color: '#fbbf24' },
  { kind: 'bubbles', nameAr: 'فقاعات', description: 'فقاعات تصعد متمايلة', color: '#7dd3fc' },
  { kind: 'petals', nameAr: 'بتلات ورد', description: 'بتلات تتساقط دوّارة', color: '#f9a8d4' },
  { kind: 'embers', nameAr: 'جمر صاعد', description: 'جمرات دافئة تصعد ببطء', color: '#fb923c' },
  { kind: 'starburst', nameAr: 'انفجار نجوم', description: 'نجوم تنفجر من المركز', color: '#fde68a' },
  { kind: 'smoke', nameAr: 'دخان ناعم', description: 'ضباب دخاني ينساب', color: '#cbd5e1' },
];

// --------------------------------------------------------------- geo/social
export const GEO_SHAPES63: readonly { id: string; nameAr: string; sides: number }[] = [
  { id: 'circle', nameAr: 'دائرة', sides: 48 },
  { id: 'square', nameAr: 'مربع', sides: 4 },
  { id: 'triangle', nameAr: 'مثلث', sides: 3 },
  { id: 'pentagon', nameAr: 'خماسي', sides: 5 },
  { id: 'hexagon', nameAr: 'سداسي', sides: 6 },
  { id: 'octagon', nameAr: 'ثماني', sides: 8 },
  { id: 'diamond', nameAr: 'معيّن', sides: 4 },
  { id: 'star5', nameAr: 'نجمة خماسية', sides: 10 },
  { id: 'arrow', nameAr: 'سهم', sides: 7 },
  { id: 'heart', nameAr: 'قلب', sides: 40 },
];
/** Polygon points (0..1 box) for a recolorable geometric shape. */
export function geoShapePoints63(id: string): { x: number; y: number }[] {
  if (id === 'arrow') {
    return [
      { x: 0.08, y: 0.38 }, { x: 0.55, y: 0.38 }, { x: 0.55, y: 0.18 },
      { x: 0.92, y: 0.5 }, { x: 0.55, y: 0.82 }, { x: 0.55, y: 0.62 },
      { x: 0.08, y: 0.62 },
    ];
  }
  if (id === 'heart') {
    const pts = [];
    for (let i = 0; i < 40; i++) {
      const t = (i / 40) * Math.PI * 2;
      const x = 16 * Math.sin(t) ** 3;
      const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
      pts.push({ x: 0.5 + x / 36, y: 0.52 - y / 36 });
    }
    return pts;
  }
  const entry = GEO_SHAPES63.find((g) => g.id === id);
  const sides = entry?.sides ?? 4;
  const pts = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2 - Math.PI / 2
      + (id === 'square' ? Math.PI / 4 : 0);
    const r = id === 'star5' && i % 2 === 1 ? 0.19 : 0.46;
    pts.push({ x: 0.5 + Math.cos(a) * r, y: 0.5 + Math.sin(a) * r });
  }
  return pts;
}
/** Extra generic social glyphs (no protected platform logos). */
export const SOCIAL63: readonly {
  id: string; nameAr: string; glyph: string; color: string; ctaAr: string;
}[] = [
  { id: 'camera', nameAr: 'كاميرا', glyph: '📷', color: '#7c3aed', ctaAr: 'صوّر معنا' },
  { id: 'mic', nameAr: 'ميكروفون', glyph: '🎙', color: '#dc2626', ctaAr: 'استمع الآن' },
  { id: 'chat', nameAr: 'محادثة', glyph: '💬', color: '#059669', ctaAr: 'راسلنا' },
  { id: 'gift', nameAr: 'هدية', glyph: '🎁', color: '#db2777', ctaAr: 'هديتك بانتظارك' },
  { id: 'star', nameAr: 'نجمة تقييم', glyph: '★', color: '#f59e0b', ctaAr: 'قيّمنا' },
  { id: 'pin', nameAr: 'دبوس موقع', glyph: '📍', color: '#ea580c', ctaAr: 'موقعنا' },
  { id: 'phone', nameAr: 'هاتف', glyph: '📞', color: '#0284c7', ctaAr: 'اتصل بنا' },
  { id: 'calendar', nameAr: 'تقويم', glyph: '📅', color: '#4f46e5', ctaAr: 'احجز موعدك' },
];

// ------------------------------------------------------------------ filters
export type Filter63Id = 'sepia' | 'negative' | 'recolor' | 'blur-fill';
export function applyFilter63Pixel(
  rgb: readonly [number, number, number], filter: Filter63Id,
  amount = 1, hueShiftDeg = 120,
): [number, number, number] {
  const [r, g, b] = rgb;
  const a = clamp01(amount);
  let out: [number, number, number];
  if (filter === 'sepia') {
    out = [
      clamp(0.393 * r + 0.769 * g + 0.189 * b, 0, 255),
      clamp(0.349 * r + 0.686 * g + 0.168 * b, 0, 255),
      clamp(0.272 * r + 0.534 * g + 0.131 * b, 0, 255),
    ];
  } else if (filter === 'negative') {
    out = [255 - r, 255 - g, 255 - b];
  } else if (filter === 'recolor') {
    const rad = hueShiftDeg * Math.PI / 180;
    const cos = Math.cos(rad); const sin = Math.sin(rad);
    const m = [
      [0.213 + cos * 0.787 - sin * 0.213, 0.715 - cos * 0.715 - sin * 0.715, 0.072 - cos * 0.072 + sin * 0.928],
      [0.213 - cos * 0.213 + sin * 0.143, 0.715 + cos * 0.285 + sin * 0.140, 0.072 - cos * 0.072 - sin * 0.283],
      [0.213 - cos * 0.213 - sin * 0.787, 0.715 - cos * 0.715 + sin * 0.715, 0.072 + cos * 0.928 + sin * 0.072],
    ];
    out = m.map((row) => clamp(row[0]! * r + row[1]! * g + row[2]! * b, 0, 255)) as [number, number, number];
  } else {
    out = [r, g, b];
  }
  return [
    r + (out[0] - r) * a, g + (out[1] - g) * a, b + (out[2] - b) * a,
  ];
}

// ------------------------------------------------------------------ captions
export interface CaptionLineStyle63 {
  color?: string; backgroundColor?: string; fontFamily?: string;
  fontSizeScale?: number; anim?: TextAnim63Id | 'fade' | 'rise' | 'pop' | 'none';
}
/** Distribute pasted lines as cues from `startMs`, duration by length. */
export function distributeCaptionLines63(
  text: string, startMs: number, idPrefix = 'cue63',
): { id: string; startMs: number; endMs: number; text: string }[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 500);
  const cues = [];
  let at = Math.max(0, Math.round(startMs));
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.slice(0, 500);
    const dur = clamp(1200 + line.length * 55, 1400, 6000);
    cues.push({ id: `${idPrefix}-${i + 1}-${at}`, startMs: at, endMs: at + dur, text: line });
    at += dur + 120;
  }
  return cues;
}

// ---------------------------------------------------------------- HEVC/proxy
export interface DecodeRisk63 {
  risky: boolean; reasonAr: string; autoProxy: boolean;
}
/** Codecs browsers/Electron often cannot decode in <video> (HEVC etc.). */
export function decodeRisk63(probe: {
  videoCodec?: string; width?: number; height?: number; fps?: { num: number; den: number };
}): DecodeRisk63 {
  const codec = (probe.videoCodec ?? '').toLowerCase();
  if (['hevc', 'h265', 'h.265'].includes(codec)) {
    return { risky: true, autoProxy: true,
      reasonAr: 'فيديو HEVC/H.265 قد لا يُفك في المعاينة — ستُصنع نسخة خفيفة تلقائياً والتصدير من الأصل' };
  }
  if (['av1'].includes(codec) && (probe.width ?? 0) >= 3840) {
    return { risky: true, autoProxy: true,
      reasonAr: 'فيديو AV1 بدقة 4K ثقيل على المعاينة — ستُصنع نسخة خفيفة تلقائياً' };
  }
  if ((probe.width ?? 0) >= 3840 || (probe.height ?? 0) >= 2160) {
    return { risky: true, autoProxy: true,
      reasonAr: 'فيديو 4K ثقيل على المعاينة — ستُصنع نسخة خفيفة تلقائياً والتصدير من الأصل' };
  }
  return { risky: false, autoProxy: false, reasonAr: '' };
}

// ------------------------------------------------------------- restore bag
export interface Restore63Clip {
  sfxId?: string;
  /** Anchor: follow another clip's start (element/transition start). */
  sfxAnchorClipId?: string;
  transitionOut?: TransitionOut63;
  transitionLayer?: TransitionLayer63;
  motion63?: Motion63Style;
  photoShow?: PhotoShow63;
  textAnim63?: TextAnim63Id;
  vfx63?: Vfx63Kind;
  groupId?: string;
  flipX?: boolean;
  flipY?: boolean;
  filter63?: Filter63Id;
  filterAmount?: number;
  hueShiftDeg?: number;
  blurFill?: boolean;
}
export function normalizeRestore63(v: unknown): Restore63Clip | undefined {
  if (!isRec(v)) return undefined;
  const out: Restore63Clip = {};
  if (typeof v.sfxId === 'string' && sfxById63(v.sfxId)) out.sfxId = v.sfxId;
  if (typeof v.sfxAnchorClipId === 'string') out.sfxAnchorClipId = v.sfxAnchorClipId.slice(0, 128);
  if (isRec(v.transitionOut)) {
    out.transitionOut = {
      type: str(v.transitionOut.type, 'cross-dissolve', 40),
      durationFrames: Math.round(num(v.transitionOut.durationFrames, 15, 1, 600)),
      direction: str(v.transitionOut.direction, 'left', 10),
    };
  }
  if (isRec(v.transitionLayer)) {
    out.transitionLayer = {
      type: str(v.transitionLayer.type, 'flash', 40),
      color: hex(v.transitionLayer.color, '#ffffff'),
      direction: str(v.transitionLayer.direction, 'left', 10),
    };
  }
  if (isRec(v.motion63)) {
    const kind = MOTION63_CATALOG.some((m) => m.kind === (v.motion63 as Record<string, unknown>).kind)
      ? (v.motion63 as Record<string, unknown>).kind as Motion63Kind : 'ticker';
    const d = defaultMotion63(kind);
    const m = v.motion63;
    out.motion63 = {
      kind, title: str(m.title, d.title, 200), text: str(m.text, d.text, 600),
      value: num(m.value, d.value, -100000, 100000),
      color: hex(m.color, d.color), secondaryColor: hex(m.secondaryColor, d.secondaryColor),
      backgroundColor: hex(m.backgroundColor, d.backgroundColor),
      backgroundOpacity: num(m.backgroundOpacity, d.backgroundOpacity, 0, 1),
      textColor: hex(m.textColor, d.textColor),
      fontSize: num(m.fontSize, d.fontSize, 10, 240),
      width: num(m.width, d.width, 80, 4000), height: num(m.height, d.height, 40, 3000),
      speed: num(m.speed, d.speed, 0.05, 8), angleDeg: num(m.angleDeg, d.angleDeg, -360, 360),
    };
  }
  if (isRec(v.photoShow)) {
    const style = PHOTO_SHOW63_CATALOG.some((p) => p.style === (v.photoShow as Record<string, unknown>).style)
      ? (v.photoShow as Record<string, unknown>).style as PhotoShow63Style : 'carousel';
    const ids = Array.isArray(v.photoShow.assetIds)
      ? v.photoShow.assetIds.filter((x): x is string => typeof x === 'string').slice(0, 24)
      : [];
    out.photoShow = {
      style, assetIds: ids,
      speed: num(v.photoShow.speed, 1, 0.05, 8),
      backgroundColor: hex(v.photoShow.backgroundColor, '#0f172a'),
    };
  }
  if (typeof v.textAnim63 === 'string'
    && TEXT_ANIM63_CATALOG.some((a) => a.id === v.textAnim63)) {
    out.textAnim63 = v.textAnim63 as TextAnim63Id;
  }
  if (typeof v.vfx63 === 'string' && VFX63_CATALOG.some((a) => a.kind === v.vfx63)) {
    out.vfx63 = v.vfx63 as Vfx63Kind;
  }
  if (typeof v.groupId === 'string' && v.groupId) out.groupId = v.groupId.slice(0, 128);
  if (v.flipX === true) out.flipX = true;
  if (v.flipY === true) out.flipY = true;
  if (v.filter63 === 'sepia' || v.filter63 === 'negative'
    || v.filter63 === 'recolor' || v.filter63 === 'blur-fill') {
    out.filter63 = v.filter63;
  }
  if (typeof v.filterAmount === 'number') out.filterAmount = clamp01(v.filterAmount);
  if (typeof v.hueShiftDeg === 'number') out.hueShiftDeg = clamp(v.hueShiftDeg, -360, 360);
  if (v.blurFill === true) out.blurFill = true;
  return Object.keys(out).length ? out : undefined;
}
export function validateRestore63(v: unknown): string[] {
  if (v === undefined) return [];
  if (!isRec(v)) return ['restore63 must be an object'];
  const allowed = ['sfxId', 'sfxAnchorClipId', 'transitionOut', 'transitionLayer',
    'motion63', 'photoShow', 'textAnim63', 'vfx63', 'groupId', 'flipX', 'flipY',
    'filter63', 'filterAmount', 'hueShiftDeg', 'blurFill'];
  const errs: string[] = [];
  for (const k of Object.keys(v)) if (!allowed.includes(k)) errs.push(`restore63 unknown field: ${k}`);
  if (v.sfxId !== undefined && !sfxById63(String(v.sfxId))) errs.push('restore63.sfxId unknown');
  return errs;
}

// --------------------------------------------------------------- daily tools
/** Trim-edge-to-playhead plan (Q/W style): delta for trimClip. */
export function trimToPlayheadDelta63(
  clipStart: number, clipEnd: number, playhead: number, edge: 'start' | 'end',
): number | null {
  if (edge === 'start') {
    if (playhead <= clipStart || playhead >= clipEnd) return null;
    return playhead - clipStart;
  }
  if (playhead <= clipStart || playhead >= clipEnd) return null;
  return playhead - clipEnd;
}
/** Rotation correction from two tracked points (stabilization rotation). */
export function rotationFromPoints63(
  a0: { x: number; y: number }, b0: { x: number; y: number },
  a1: { x: number; y: number }, b1: { x: number; y: number },
): number {
  const ang = (a: { x: number; y: number }, b: { x: number; y: number }): number =>
    Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
  let d = ang(a1, b1) - ang(a0, b0);
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}
/** Bulk relink matching: missing asset name -> candidate by basename/hash. */
export function matchRelinkCandidates63(
  missing: readonly { id: string; name: string; contentHash?: string }[],
  candidates: readonly { name: string; contentHash?: string }[],
): Map<string, number> {
  const out = new Map<string, number>();
  const base = (n: string): string => n.split(/[\\/]/).pop()!.toLowerCase();
  missing.forEach((m) => {
    let idx = candidates.findIndex((c) => m.contentHash && c.contentHash
      && c.contentHash === m.contentHash);
    if (idx < 0) idx = candidates.findIndex((c) => base(c.name) === base(m.name));
    if (idx >= 0) out.set(m.id, idx);
  });
  return out;
}
export const HEIC_EXTS63 = ['heic', 'heif'];
export const isHeicName63 = (name: string): boolean =>
  HEIC_EXTS63.includes(name.split('.').pop()?.toLowerCase() ?? '');
