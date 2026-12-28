// YOUS-PRO Studio 6.0.1: five-tab Inspector (الخصائص).
//
// The Inspector used to be one long scroll: main.ts fields grouped by
// propertiesGroups59, then clipFeatureSection, Features51 (with the
// Inspector54 slider sections embedded), Features52 and the keyframe
// diamonds. This module reorganizes those EXISTING controls — moved,
// never recreated or dropped — into five horizontal tabs:
//
//   basic      أساسي    name/timing, position/size/rotation, align/lock/show
//   appearance المظهر   opacity/blend, stroke/shadow/fill/gradient,
//                       crop/mask, visual effects
//   motion     الحركة   animation/transition, anchor, keyframes/easing,
//                       motion presets, copy/paste motion
//   color      الألوان  grade sliders + tonal ranges; wheels/curves/LUT/
//                       chroma/scopes stay in the color workspace, which
//                       this tab opens (documented choice: the drawer is
//                       wider than the inspector and already hosts them)
//   advanced   متقدم    speed/reverse/freeze, clip audio, compositing /
//                       layer order, type-specific options, technical
//
// Classification is by the control's own label (Arabic UI strings, plus
// the English bulk-edit labels), with the enclosing section heading as
// context. Units may pin themselves with data-tab60/data-group60.
// Every unit lands somewhere: the fallback is advanced/type options,
// so a future control can never silently vanish from the panel.
import type {
  AnimatableProp, Clip, ClipAnimation, ClipKeyframes, ClipKind,
} from '../core/model.js';
import { iconElement55, type IconName55 } from './ui55-icons.js';
import { applicableMotionProps61 } from '../core/motion61.js';
import { el } from './panelContext.js';

export type InspectorTab60 =
  | 'basic' | 'appearance' | 'motion' | 'color' | 'advanced';

export const INSPECTOR_TABS_60: readonly {
  id: InspectorTab60; titleAr: string; titleEn: string; icon: IconName55;
}[] = [
  { id: 'basic', titleAr: 'أساسي', titleEn: 'Basic', icon: 'sliders' },
  { id: 'appearance', titleAr: 'المظهر', titleEn: 'Appearance', icon: 'eye' },
  { id: 'motion', titleAr: 'الحركة', titleEn: 'Motion', icon: 'activity' },
  { id: 'color', titleAr: 'الألوان', titleEn: 'Color', icon: 'palette' },
  { id: 'advanced', titleAr: 'متقدم', titleEn: 'Advanced', icon: 'layers' },
];

export function parseInspectorTab60(value: unknown): InspectorTab60 {
  return INSPECTOR_TABS_60.some((t) => t.id === value)
    ? value as InspectorTab60 : 'basic';
}

/** Collapsible groups inside each tab, in display order. */
export const INSPECTOR_GROUPS_60: Record<InspectorTab60,
  readonly { id: string; titleAr: string }[]> = {
  basic: [
    { id: 'identity', titleAr: 'الهوية والتوقيت' },
    { id: 'transform', titleAr: 'الموضع والحجم والدوران' },
    { id: 'align', titleAr: 'المحاذاة والقفل والإظهار' },
  ],
  appearance: [
    { id: 'blend', titleAr: 'الشفافية والدمج' },
    { id: 'style', titleAr: 'الحدود والظل والتعبئة والتدرج' },
    { id: 'crop-mask', titleAr: 'القص والقناع' },
    { id: 'effects', titleAr: 'المؤثرات البصرية' },
  ],
  motion: [
    { id: 'animation', titleAr: 'الحركة والانتقال' },
    { id: 'keyframes', titleAr: 'الكي فريم والتخفيف' },
    { id: 'motion-blur', titleAr: 'التمويه الحركي' },
    { id: 'presets', titleAr: 'قوالب الحركة والكاميرا' },
  ],
  color: [
    { id: 'grade', titleAr: 'تصحيح اللون' },
    { id: 'color-tools', titleAr: 'العجلات والمنحنيات وLUT والكروما' },
  ],
  advanced: [
    { id: 'speed', titleAr: 'السرعة والزمن' },
    { id: 'audio', titleAr: 'صوت العنصر' },
    { id: 'compositing', titleAr: 'التركيب وترتيب الطبقات' },
    { id: 'kind', titleAr: 'خيارات حسب النوع' },
    { id: 'technical', titleAr: 'تقني وعمليات' },
  ],
};

export interface InspectorPlacement60 { tab: InspectorTab60; group: string; }

const place = (tab: InspectorTab60, group: string): InspectorPlacement60 =>
  ({ tab, group });

/**
 * Where one existing control belongs, from its label + section heading.
 * Pure and unit-tested: the distribution map in the release report is
 * generated from these rules, not maintained by hand.
 */
export function classifyInspectorUnit60(
  label: string, heading = '',
): InspectorPlacement60 {
  const text = `${heading} ${label}`.trim();
  const has = (re: RegExp): boolean => re.test(text);
  const labelHas = (re: RegExp): boolean => re.test(label);

  // --- section-level units (details summaries / whole sections) ---
  if (has(/مؤثرات المقطع|فلاتر النص|تمويه\/حدة/)) return place('appearance', 'effects');
  if (has(/قناع حر ومنظور|ربط طبقات/)) return place('advanced', 'compositing');
  if (has(/منحنى السرعة والعكس/)) return place('advanced', 'speed');
  if (has(/صوت المقطع: طبقة|مؤثرات صوت/)) return place('advanced', 'audio');
  if (has(/قوالب حركة وكاميرا/)) return place('motion', 'presets');
  if (has(/بيانات عنصر الموشن|معاملات المؤثر البصري|نقاط المسار/)) {
    return place('advanced', 'kind');
  }
  if (has(/محاذاة وتوزيع|Align & distribute/)) return place('basic', 'align');
  if (has(/نقل جماعي|Group move/)) return place('advanced', 'compositing');
  if (has(/قص جماعي|Bulk trim/)) return place('basic', 'identity');
  if (has(/عمليات على المحدد|Selection operations/)) {
    return place('advanced', 'technical');
  }
  if (has(/مساحة اللون|فتح مساحة اللون/)) return place('color', 'color-tools');
  if (has(/مساحة الحركة/)) return place('motion', 'keyframes');
  if (has(/مساحة الكابشن/)) return place('advanced', 'kind');
  if (has(/فتح المركّب|المصدر:/)) return place('advanced', 'technical');

  // Keyframe diamond rows are labelled «الخاصية (عدد)» with no other
  // text; they belong to Motion whatever the animated property is.
  if (/^(الموضع|المقياس|الدوران|الشفافية|ارتكاز X|ارتكاز Y|التعريض|السطوع|التباين|التشبع|كسب الصوت|توازن الصوت|حجم الخط|لون النص|عرض الشكل|ارتفاع الشكل|لون الخلفية|موضع القناع X|موضع القناع Y|عرض القناع|ارتفاع القناع|تنعيم حواف القناع) \(\d+\)$/.test(label.trim())) {
    return place('motion', 'keyframes');
  }

  // --- motion: animation presets, transitions, fades, keyframes ---
  if (labelHas(/حركة الدخول|حركة الخروج|مدة الدخول|مدة الخروج|تخفيف الدخول|تخفيف الخروج|انتقال|اتجاه الانتقال|تلاشي الدخول|تلاشي الخروج/)) {
    return place('motion', 'animation');
  }
  if (labelHas(/كي فريم|ارتكاز/)) return place('motion', 'keyframes');
  if (labelHas(/التمويه الحركي|زاوية الغالق|عينات زمنية/)) {
    return place('motion', 'motion-blur');
  }

  // --- color grade (adjustment-clip fields + tonal + chroma) ---
  if (labelHas(/^(السطوع|التباين|التشبع|التعريض|الحرارة|الصبغة|حيوية اللون|إزاحة الصبغة|تعتيم الحواف)|الإضاءات|الظلال|البياض|السواد|الكروما|إعادة ضبط اللون|تصفير اللون/)) {
    return place('color', 'grade');
  }
  if (labelHas(/Brightness|Contrast|Saturation/)) return place('color', 'grade');

  // --- appearance: opacity/blend, layer style, text style visuals ---
  if (labelHas(/الشفافية|وضع الدمج|Opacity/)) return place('appearance', 'blend');
  if (labelHas(/خيارات الدمج|لون النص|لون الحد|سماكة الحد|لون الظل|تمويه الظل|لون الخلفية|شفافية الخلفية|الحشوة|استدارة الزوايا|نوع الخلفية|اللون الأول|اللون الثاني|زاوية التدرج|أشرطة سينمائية|حركة الخلفية|فرشاة|تضبيب/)) {
    return place('appearance', 'style');
  }
  if (labelHas(/قناع|القص|قص |عرض القص|ارتفاع القص/)) {
    return place('appearance', 'crop-mask');
  }
  if (labelHas(/تمويه|حدة|توهج|حبيبات|انحراف لوني|بكسلة|مؤثر سينمائي|إزالة المؤثر/)) {
    return place('appearance', 'effects');
  }

  // --- advanced: speed/freeze, audio ---
  if (labelHas(/السرعة|تجميد|Speed/)) return place('advanced', 'speed');
  if (labelHas(/الكسب|التوازن|^الصوت$|كتم صوت|مستوى الصوت|Gain/)) {
    return place('advanced', 'audio');
  }

  // --- basic: identity/timing, transform, enable ---
  if (labelHas(/^الاسم$|البداية|دخول المصدر|خروج المصدر|مدة العنصر|نهاية العنصر|المقطع مفعّل|تفعيل المقطع/)) {
    return place('basic', 'identity');
  }
  if (labelHas(/^(X|Y) \(بكسل\)|الموضع X|الموضع Y|المقياس|إطالة|الدوران|عرض الشكل|ارتفاع الشكل|عرض الصندوق|ارتفاع الصندوق|العرض الفعلي|الارتفاع الفعلي|Scale/)) {
    return place('basic', 'transform');
  }
  if (labelHas(/محاذاة|توسيط|توزيع|قفل المسار|إخفاء المسار|إظهار العنصر/)) {
    return place('basic', 'align');
  }

  // --- everything else is type-specific (text/shape/motion/caption/
  // vector/particles options, bulk copy, notes): advanced/kind, so no
  // existing control is ever dropped by the reorganization.
  return place('advanced', 'kind');
}

/** Inspector54 slider sections -> tab/group (by data-section id). */
export function inspector54SectionPlacement60(
  sectionId: string,
): InspectorPlacement60 {
  switch (sectionId) {
    case 'transform': return place('basic', 'transform');
    case 'opacity': return place('appearance', 'blend');
    case 'crop': case 'mask': return place('appearance', 'crop-mask');
    case 'effects': return place('appearance', 'effects');
    case 'color': return place('color', 'grade');
    case 'audio': return place('advanced', 'audio');
    case 'speed': return place('advanced', 'speed');
    case 'keyframes': return place('motion', 'keyframes');
    default: return place('advanced', 'kind');
  }
}

// ---------------------------------------------------------- copy/paste motion
export interface MotionClipboard60 {
  keyframes: ClipKeyframes;
  animation?: ClipAnimation;
}

/** Keyframe props that mean something on a clip kind (paste filter).
 *  Delegates to the core list so paste and custom motion presets
 *  filter identically (6.1 fx props included). */
export function applicableMotionProps60(kind: ClipKind): AnimatableProp[] {
  return applicableMotionProps61(kind);
}

const clone60 = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value)) as T;

/** Snapshot a clip's motion (keyframes + in/out animation preset). */
export function copyMotion60(clip: Clip): MotionClipboard60 {
  return {
    keyframes: clone60(clip.keyframes ?? {}),
    ...(clip.animation ? { animation: clone60(clip.animation) } : {}),
  };
}

/**
 * Motion to apply to a target clip: keyframes filtered to props that
 * apply to its kind (a text font-size track pasted on media would be
 * dead data), frames clamped inside the target duration.
 */
export function pasteMotion60(
  kind: ClipKind, data: MotionClipboard60, durationFrames: number,
): MotionClipboard60 {
  const allowed = new Set(applicableMotionProps60(kind));
  const keyframes: ClipKeyframes = {};
  for (const [prop, track] of Object.entries(data.keyframes)) {
    if (!allowed.has(prop as AnimatableProp) || !track?.length) continue;
    const clamped = track
      .map((kf) => ({
        ...clone60(kf),
        frame: Math.max(0, Math.min(Math.max(0, durationFrames - 1),
          Math.round(kf.frame))),
      }))
      .sort((a, b) => a.frame - b.frame)
      .filter((kf, i, arr) => i === 0 || kf.frame !== arr[i - 1]!.frame);
    if (clamped.length) keyframes[prop as AnimatableProp] = clamped;
  }
  return {
    keyframes,
    ...(data.animation && kind !== 'caption' && kind !== 'adjustment'
      ? { animation: clone60(data.animation) } : {}),
  };
}

// ---------------------------------------------------------- 6.1 inspector polish
// Tooltips, label/number scrubbing, per-group reset and persisted
// group open state. Everything here enhances the EXISTING controls
// after distribution: scrubbing and reset dispatch the same input /
// click events the controls already handle, so every change goes
// through their original undoable patch path. No decorative UI.

/** Explanation per property label (Arabic; the English display layer
 *  translates these titles through EN57 like every other title). */
export const INSPECTOR_TOOLTIPS61: readonly (readonly [RegExp, string])[] = [
  [/الموضع X|X \(بكسل\)/, 'إزاحة العنصر أفقياً عن مركز الإطار بالبكسل'],
  [/الموضع Y|Y \(بكسل\)/, 'إزاحة العنصر عمودياً عن مركز الإطار بالبكسل'],
  [/المقياس|إطالة/, 'حجم العنصر نسبة إلى حجمه الأصلي'],
  [/الدوران/, 'زاوية دوران العنصر بالدرجات'],
  [/ارتكاز/, 'نقطة ارتكاز الدوران والتكبير داخل العنصر'],
  [/العرض الفعلي|الارتفاع الفعلي|عرض الصندوق|ارتفاع الصندوق|عرض الشكل|ارتفاع الشكل/, 'الحجم الظاهر للعنصر في الإطار بالبكسل'],
  [/الشفافية/, 'عتامة العنصر؛ الصفر مخفي تماماً والواحد معتم تماماً'],
  [/وضع المزج|وضع الدمج/, 'طريقة مزج ألوان العنصر مع ما تحته'],
  [/استدارة.*زوايا/, 'تقويس زوايا العنصر كنسبة من حجمه'],
  [/التعريض/, 'سطوع عام بمقياس وقفات التصوير'],
  [/السطوع/, 'إزاحة سطوع بسيطة لكل القنوات'],
  [/التباين/, 'الفرق بين المناطق الفاتحة والداكنة'],
  [/حيوية اللون/, 'تشبع ذكي يحمي الألوان المشبعة أصلاً من الاحتراق'],
  [/التشبع/, 'قوة الألوان؛ الصفر أبيض وأسود'],
  [/الحرارة/, 'ميل اللون بين الأزرق البارد والبرتقالي الدافئ'],
  [/إزاحة الصبغة/, 'تدوير كل الألوان على عجلة الألوان'],
  [/الصبغة/, 'ميل اللون بين الأخضر والأرجواني'],
  [/تعتيم الحواف/, 'تعتيم تدريجي عند حواف الإطار'],
  [/الإضاءات/, 'سطوع المناطق الفاتحة وحدها'],
  [/الظلال/, 'سطوع المناطق الداكنة وحدها'],
  [/البياض/, 'نقطة الأبيض؛ أقصى المناطق إضاءة'],
  [/السواد/, 'نقطة الأسود؛ أشد المناطق عتمة'],
  [/الكروما|تشابه الكروما/, 'إزالة لون خلفية موحد كالأخضر أو الأزرق'],
  [/قص|القناع|ريشة/, 'تحديد منطقة ظهور العنصر وتنعيم حافتها'],
  [/تمويه اتجاهي/, 'تمويه باتجاه وزاوية محددين كحركة الكاميرا'],
  [/التمويه الحركي|زاوية الغالق|عينات زمنية/, 'تمويه زمني حقيقي يتناسب مع سرعة حركة العنصر'],
  [/تمويه|تضبيب/, 'تنعيم تفاصيل العنصر بنصف قطر بالبكسل'],
  [/حدة/, 'إبراز الحواف والتفاصيل الدقيقة'],
  [/توهج/, 'هالة ضوئية حول المناطق المضيئة'],
  [/حبيبات|ضجيج/, 'حبيبات فيلمية أو ضجيج رقمي فوق الصورة'],
  [/انحراف لوني/, 'انفصال قنوات اللون عند الحواف كعدسة قديمة'],
  [/بكسلة/, 'تجميع البكسلات في مربعات كبيرة'],
  [/تشوه العدسة|عدسة/, 'تقويس الصورة كعدسة عين السمكة أو عكسه'],
  [/تشويه|موجة|دوامة/, 'إزاحة موجية أو دوامية لبكسلات العنصر'],
  [/ظل/, 'ظل العنصر: لونه وإزاحته وتمويهه وانتشاره'],
  [/حد|تدرج/, 'إطار حول العنصر أو تدرج لوني فوقه'],
  [/السرعة/, 'سرعة تشغيل العنصر؛ الواحد هي السرعة الطبيعية'],
  [/تلاشي/, 'ظهور أو اختفاء تدريجي بالشفافية عند الطرفين'],
  [/تجميد/, 'تثبيت إطار واحد طوال مدة العنصر'],
  [/كسب الصوت|الكسب/, 'مستوى صوت العنصر بالديسيبل'],
  [/التوازن/, 'توزيع الصوت بين اليمين واليسار'],
  [/^الاسم$/, 'اسم العنصر كما يظهر في التايملاين'],
  [/البداية|دخول المصدر|خروج المصدر/, 'موضع العنصر ومقطع مصدره بالإطارات'],
  [/مدة العنصر|نهاية العنصر/, 'طول العنصر على التايملاين بالإطارات'],
  [/حركة الدخول|حركة الخروج|مدة الدخول|مدة الخروج|تخفيف/, 'حركة ظهور العنصر واختفائه وتخفيف سرعتها'],
  [/انتقال/, 'الانتقال البصري عند طرفي العنصر'],
  [/حجم الخط/, 'حجم نص العنصر بالبكسل'],
  [/لون/, 'لون هذا الجزء من العنصر'],
  [/كي فريم/, 'نقطة تحريك محفوظة عند إطار محدد'],
  [/قفل المسار/, 'منع تعديل عناصر هذا المسار بأي طريقة'],
  [/إخفاء المسار|إظهار العنصر/, 'إخفاء العنصر من المعاينة والتصدير دون حذفه'],
];

/** Tooltip explanation for one property label, or null. Pure. */
export function inspectorTooltip61(label: string): string | null {
  const text = label.trim();
  if (!text) return null;
  for (const [pattern, tip] of INSPECTOR_TOOLTIPS61) {
    if (pattern.test(text)) return tip;
  }
  return null;
}

export const SCRUB_HINT61 =
  'اسحب التسمية يميناً ويساراً للتغيير التدريجي أو اكتب الرقم مباشرة';
export const SCRUB_MODIFIER_HINT61 = '⇧ أسرع ×10 و⌥ أدق ×0.1 أثناء السحب';
export const RESET_HINT61 = 'نقرة مزدوجة على التسمية للإعادة إلى الافتراضي';

/**
 * Scrub math (pure): one pixel of drag = one step; Shift = ×10,
 * Alt = ×0.1. Result is rounded to the step's precision and clamped
 * to [min, max] when finite, so scrubbing can never leave the
 * control's own range.
 */
export function scrubValue61(
  start: number, dxPx: number, step: number,
  min: number, max: number, coarse = false, fine = false,
): number {
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1;
  const factor = coarse ? 10 : fine ? 0.1 : 1;
  let value = start + dxPx * safeStep * factor;
  const decimals = Math.min(6,
    Math.max(0, Math.ceil(-Math.log10(safeStep * factor))));
  const scale = 10 ** decimals;
  value = Math.round(value * scale) / scale;
  if (Number.isFinite(min)) value = Math.max(min, value);
  if (Number.isFinite(max)) value = Math.min(max, value);
  return value;
}

/** Known "tab:group" ids, for validating persisted group state. */
export function inspectorGroupIds61(): string[] {
  return INSPECTOR_TABS_60.flatMap((tab) =>
    INSPECTOR_GROUPS_60[tab.id].map((g) => `${tab.id}:${g.id}`));
}

/**
 * Persisted open groups -> Set, or null when nothing was ever saved
 * (caller then uses the first-group-open default). Unknown ids are
 * dropped, never trusted.
 */
export function parseInspectorGroups61(raw: unknown): Set<string> | null {
  if (!Array.isArray(raw)) return null;
  const known = new Set(inspectorGroupIds61());
  return new Set(raw.filter(
    (x): x is string => typeof x === 'string' && known.has(x)));
}

/**
 * Next persisted list after a toggle: ids for groups not currently
 * rendered (other clip kinds) are preserved from `stored`; rendered
 * groups reflect `openIds` exactly. Pure.
 */
export function mergeInspectorGroups61(
  stored: readonly string[], currentIds: readonly string[],
  openIds: readonly string[],
): string[] {
  const current = new Set(currentIds);
  const known = new Set(inspectorGroupIds61());
  const out: string[] = [];
  for (const id of [...stored.filter((id) => !current.has(id)), ...openIds]) {
    if (known.has(id) && !out.includes(id)) out.push(id);
  }
  return out.slice(0, 32);
}

// ---------------------------------------------------------- DOM distribution
interface Unit60 { node: HTMLElement; placement: InspectorPlacement60; }

function unitLabel60(node: HTMLElement): string {
  const label = node.querySelector('label')?.textContent?.trim();
  if (label) return label;
  const summary = node.querySelector('summary')?.textContent?.trim();
  if (summary) return summary;
  const aria = node.getAttribute('aria-label')?.trim();
  if (aria) return aria;
  const button = node.querySelector('button')?.textContent?.trim();
  if (button) return button;
  return (node.textContent ?? '').trim().slice(0, 80);
}

function collectUnits60(nodes: readonly HTMLElement[]): Unit60[] {
  const units: Unit60[] = [];
  const push = (node: HTMLElement, heading = ''): void => {
    const pinnedTab = node.dataset.tab60 as InspectorTab60 | undefined;
    if (pinnedTab && INSPECTOR_TABS_60.some((t) => t.id === pinnedTab)) {
      units.push({
        node,
        placement: place(pinnedTab, node.dataset.group60 ?? 'kind'),
      });
      return;
    }
    units.push({
      node, placement: classifyInspectorUnit60(unitLabel60(node), heading),
    });
  };
  const walk = (node: HTMLElement, heading: string): void => {
    if (node.dataset.tab60) { push(node, heading); return; }
    // 5.9 property groups: distribute their fields individually.
    if (node.classList.contains('grp59')) {
      const body = node.querySelector<HTMLElement>('.grp59-body');
      for (const child of [...(body?.children ?? [])] as HTMLElement[]) {
        push(child, heading);
      }
      return;
    }
    // Inspector54 embedded slider sections.
    if (node.classList.contains('ui54-inspector')) {
      for (const child of [...node.children] as HTMLElement[]) {
        if (child.tagName === 'H3') continue; // duplicate panel title
        if (child.classList.contains('ui55-insp-head')) {
          units.push({ node: child, placement: place('basic', 'align') });
        } else if (child.dataset.section) {
          units.push({
            node: child,
            placement: inspector54SectionPlacement60(child.dataset.section),
          });
        } else push(child, heading);
      }
      return;
    }
    const isSection = node.classList.contains('feature-section')
      || node.classList.contains('inspector52')
      || node.classList.contains('bulk59');
    if (isSection) {
      let currentHeading = heading;
      for (const child of [...node.children] as HTMLElement[]) {
        if (child.tagName === 'H3' || child.tagName === 'H4') {
          currentHeading = child.textContent?.trim() ?? currentHeading;
          continue;
        }
        if (child.classList.contains('field-grid')) {
          for (const field of [...child.children] as HTMLElement[]) {
            push(field, currentHeading);
          }
        } else if (child.classList.contains('ui54-inspector')) {
          walk(child, currentHeading);
        } else {
          push(child, currentHeading);
        }
      }
      return;
    }
    if (node.classList.contains('field-grid')) {
      for (const field of [...node.children] as HTMLElement[]) {
        push(field, heading);
      }
      return;
    }
    push(node, heading);
  };
  for (const node of nodes) walk(node, '');
  return units;
}

export interface InspectorTabsHost60 {
  activeTab: InspectorTab60;
  onTabChange(tab: InspectorTab60): void;
  /** 6.1: persisted open groups ("tab:group"); null/undefined = the
   *  first-group-open default. */
  groupState?: string[] | null;
  /** 6.1: called with the full next persisted list on any toggle. */
  onGroupsChange?(open: string[]): void;
}

/** Drag-scrub one numeric control from its label/readout/number. The
 *  paired range (when present) is scrubbed so its own input handler
 *  updates number, readout and reset state; otherwise the number
 *  input itself receives input events and one change at the end —
 *  exactly the events typing produces, so undo coalescing matches. */
function attachScrub61(
  handle: HTMLElement, target: HTMLInputElement, root: HTMLElement,
): void {
  handle.classList.add('insp61-scrub');
  handle.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    const startX = ev.clientX;
    const startValue = Number(target.value);
    if (!Number.isFinite(startValue)) return;
    const step = Number.parseFloat(target.step) || 1;
    const min = target.min === '' ? Number.NaN : Number(target.min);
    const max = target.max === '' ? Number.NaN : Number(target.max);
    let active = false;
    const move = (mv: PointerEvent): void => {
      const dx = mv.clientX - startX;
      if (!active && Math.abs(dx) < 4) return;
      if (!active) {
        active = true;
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        document.body.classList.add('insp61-scrubbing');
      }
      mv.preventDefault();
      const value = scrubValue61(
        startValue, dx, step, min, max, mv.shiftKey, mv.altKey);
      if (String(value) !== target.value) {
        target.value = String(value);
        target.dispatchEvent(new Event('input', { bubbles: true }));
      }
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('insp61-scrubbing');
      if (active) {
        target.dispatchEvent(new Event('change', { bubbles: true }));
        // A scrub must not end as a double-click reset on the label.
        root.dataset.scrubbed61 = String(Date.now());
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
}

/**
 * 6.1 enhancement pass over the built tabs: explanation tooltips on
 * every labelled field, scrub handles on labels/readouts/numbers,
 * and a per-group reset button (shown only where resettable
 * properties exist, disabled while they all sit on their defaults).
 * Group reset clicks each property reset, so each property returns
 * through its own undoable patch.
 */
function enhanceInspector61(root: HTMLElement): void {
  root.addEventListener('dblclick', (ev) => {
    const at = Number(root.dataset.scrubbed61 ?? 0);
    if (at && Date.now() - at < 400) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  }, true);

  const rows = root.querySelectorAll<HTMLElement>(
    '.field, .slider-row, .fx54-row, .mask-slider-row');
  for (const row of rows) {
    const labelEl = row.querySelector<HTMLElement>(
      'label, .insp61-scrub-label, .ui55-slider-label, span');
    const label = row.dataset.label61
      ?? labelEl?.textContent?.trim() ?? '';
    const range = row.querySelector<HTMLInputElement>('input[type="range"]');
    const num = row.querySelector<HTMLInputElement>('input[type="number"]');
    const control = row.querySelector<HTMLElement>(
      'input, select, textarea, button');
    const tip = inspectorTooltip61(label);
    const parts: string[] = [];
    if (tip) parts.push(tip);
    if (range || num) parts.push(SCRUB_HINT61, SCRUB_MODIFIER_HINT61);
    if (row.querySelector('.insp61-reset')) parts.push(RESET_HINT61);
    if (parts.length) {
      const title = parts.join(' — ');
      for (const el of [labelEl, num, control]) {
        if (!el) continue;
        if (!el.title) el.title = title;
        else if (tip && !el.title.includes(tip)) {
          el.title = `${tip} — ${el.title}`;
        }
      }
    }
    const target = range ?? num;
    if (target) {
      if (labelEl && !labelEl.querySelector('input')) {
        attachScrub61(labelEl, target, root);
      }
      const readout = row.querySelector<HTMLElement>('.val, .mask-value');
      if (readout) attachScrub61(readout, target, root);
      if (num) attachScrub61(num, target, root);
    }
  }

  for (const details of root.querySelectorAll<HTMLDetailsElement>(
    'details.insp60-group')) {
    const resets = [...details.querySelectorAll<HTMLButtonElement>(
      '.insp61-reset')];
    if (!resets.length) continue;
    const summary = details.querySelector('summary');
    if (!summary) continue;
    const btn = el('button', 'insp61-group-reset', '⟲');
    btn.type = 'button';
    btn.setAttribute('aria-label', 'إعادة ضبط المجموعة');
    const refresh = (): void => {
      const anyModified = [...details.querySelectorAll<HTMLButtonElement>(
        '.insp61-reset')].some((b) => !b.disabled);
      btn.disabled = !anyModified;
      btn.title = anyModified
        ? 'إعادة خصائص هذه المجموعة إلى الافتراضي (قابل للتراجع)'
        : 'خصائص المجموعة على قيمها الافتراضية';
    };
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      for (const reset of [...details.querySelectorAll<HTMLButtonElement>(
        '.insp61-reset')]) {
        if (!reset.disabled) reset.click();
      }
      refresh();
    });
    details.addEventListener('input', refresh);
    details.addEventListener('change', refresh);
    summary.append(btn);
    refresh();
  }
}

/**
 * Build the five-tab shell and move `nodes` (existing inspector
 * controls, already wired) into collapsible groups inside the tabs.
 * The active tab's panel is the only visible one; tab buttons carry
 * SVG icons + titles and full tablist keyboard support.
 */
export function buildInspectorTabs60(
  nodes: readonly HTMLElement[], host: InspectorTabsHost60,
): HTMLElement {
  const units = collectUnits60(nodes);
  const root = el('div', 'insp60');
  const tablist = el('div', 'insp60-tabs');
  tablist.setAttribute('role', 'tablist');
  tablist.setAttribute('aria-label', 'الخصائص');
  const panels = el('div', 'insp60-panels');
  const buttons = new Map<InspectorTab60, HTMLButtonElement>();
  const panelEls = new Map<InspectorTab60, HTMLElement>();
  // 6.1: group open state persisted in Preferences via the host.
  const openGroups61 = parseInspectorGroups61(host.groupState);
  let built61 = false;
  const persistGroups61 = (): void => {
    // Initial open assignments queue toggle events too; only real
    // user toggles after the build may write Preferences.
    if (!built61 || !host.onGroupsChange) return;
    const rendered = [...root.querySelectorAll<HTMLDetailsElement>(
      'details.insp60-group')];
    const currentIds = rendered.map(
      (d) => `${d.dataset.tab60}:${d.dataset.group60}`);
    const openIds = rendered.filter((d) => d.open).map(
      (d) => `${d.dataset.tab60}:${d.dataset.group60}`);
    host.onGroupsChange(mergeInspectorGroups61(
      host.groupState ?? [], currentIds, openIds));
  };

  const activate = (tab: InspectorTab60, focus = false): void => {
    for (const def of INSPECTOR_TABS_60) {
      const on = def.id === tab;
      const btn = buttons.get(def.id)!;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', String(on));
      btn.tabIndex = on ? 0 : -1;
      panelEls.get(def.id)!.hidden = !on;
      if (on && focus) btn.focus();
    }
  };

  for (const def of INSPECTOR_TABS_60) {
    const btn = el('button', 'insp60-tab');
    btn.type = 'button';
    btn.dataset.tab60 = def.id;
    btn.setAttribute('role', 'tab');
    btn.id = `insp60-tab-${def.id}`;
    btn.setAttribute('aria-controls', `insp60-panel-${def.id}`);
    // 6.1: Alt+1..5 switch tabs (command registry, remappable).
    const shortcut = INSPECTOR_TABS_60.indexOf(def) + 1;
    btn.title = `${def.titleAr} ${def.titleEn} — Alt+${shortcut}`;
    btn.append(iconElement55(def.icon, 16),
      el('span', 'insp60-tab-label', def.titleAr));
    btn.addEventListener('click', () => {
      activate(def.id);
      host.onTabChange(def.id);
    });
    btn.addEventListener('keydown', (ev) => {
      const ids = INSPECTOR_TABS_60.map((t) => t.id);
      const at = ids.indexOf(def.id);
      const rtl = document.documentElement.dir === 'rtl';
      let next: InspectorTab60 | null = null;
      if (ev.key === 'Home') next = ids[0]!;
      else if (ev.key === 'End') next = ids[ids.length - 1]!;
      else if (ev.key === 'ArrowRight') {
        next = ids[(at + (rtl ? -1 : 1) + ids.length) % ids.length]!;
      } else if (ev.key === 'ArrowLeft') {
        next = ids[(at + (rtl ? 1 : -1) + ids.length) % ids.length]!;
      }
      if (next) {
        ev.preventDefault();
        activate(next, true);
        host.onTabChange(next);
      }
    });
    buttons.set(def.id, btn);
    tablist.append(btn);

    const panel = el('section', 'insp60-panel');
    panel.id = `insp60-panel-${def.id}`;
    panel.dataset.panel60 = def.id;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', btn.id);
    panelEls.set(def.id, panel);
    panels.append(panel);
  }

  for (const def of INSPECTOR_TABS_60) {
    const panel = panelEls.get(def.id)!;
    const tabUnits = units.filter((u) => u.placement.tab === def.id);
    if (tabUnits.length === 0) {
      panel.append(el('p', 'hint insp60-empty',
        'لا خصائص من هذا النوع لهذا العنصر.'));
      continue;
    }
    const groupDefs = [...INSPECTOR_GROUPS_60[def.id]];
    for (const u of tabUnits) {
      if (!groupDefs.some((g) => g.id === u.placement.group)) {
        groupDefs.push({ id: u.placement.group, titleAr: 'خيارات إضافية' });
      }
    }
    let first = true;
    for (const group of groupDefs) {
      const groupUnits = tabUnits.filter((u) => u.placement.group === group.id);
      if (groupUnits.length === 0) continue;
      const details = el('details', 'grp59 insp60-group');
      details.dataset.group60 = group.id;
      details.dataset.tab60 = def.id;
      // 6.1: persisted open state wins; before the first save the
      // first group of each tab starts open (pre-6.1 behaviour).
      if (openGroups61) {
        details.open = openGroups61.has(`${def.id}:${group.id}`);
      } else if (first) details.open = true;
      first = false;
      details.addEventListener('toggle', () => persistGroups61());
      const summary = el('summary', 'grp59-head');
      summary.append(
        el('span', 'grp59-title', group.titleAr),
        el('span', 'grp59-sum', `${groupUnits.length}`),
      );
      const body = el('div', 'insp60-group-body');
      body.append(...groupUnits.map((u) => u.node));
      details.append(summary, body);
      panel.append(details);
    }
  }

  // 6.1: open/close every group of the visible tab at once; the
  // result persists like any single toggle.
  const groupTools = el('div', 'insp61-group-tools');
  const setAllGroups61 = (open: boolean): void => {
    for (const panel of panelEls.values()) {
      if (panel.hidden) continue;
      for (const d of panel.querySelectorAll<HTMLDetailsElement>(
        'details.insp60-group')) d.open = open;
    }
    persistGroups61();
  };
  const expandBtn = el('button', 'insp61-groups-btn', 'فتح كل المجموعات');
  expandBtn.type = 'button';
  expandBtn.title = 'فتح كل مجموعات هذا التبويب';
  expandBtn.addEventListener('click', () => setAllGroups61(true));
  const collapseBtn = el('button', 'insp61-groups-btn', 'طي كل المجموعات');
  collapseBtn.type = 'button';
  collapseBtn.title = 'طي كل مجموعات هذا التبويب';
  collapseBtn.addEventListener('click', () => setAllGroups61(false));
  groupTools.append(expandBtn, collapseBtn);

  root.append(tablist, groupTools, panels);
  activate(parseInspectorTab60(host.activeTab));
  enhanceInspector61(root);
  built61 = true;
  return root;
}
