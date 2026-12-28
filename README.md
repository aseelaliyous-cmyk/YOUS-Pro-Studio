# YOUS-PRO Studio 6.2.0 — GPU & Windows Reliability

استوديو مونتاج فيديو Electron عربي أولاً (RTL) مع واجهة إنجليزية،
أُعيد بناؤه من الصفر انطلاقاً من 4.4.5 كمرجع ميزات دون توافق مع
مشاريعها أو إعداداتها. الإصدار 6.2.0 فوق 6.1.0 (المدمج من PR #3)
يركّز على الدقة والسرعة والاستقرار لا على مؤثرات جديدة: مكتبة LUT
مربوطة بـIPC آمن (معرّفات معتمة فقط، بلا مسارات للواجهة)، تحويل
مساحات ألوان فعلي Rec.709/sRGB/Gamma 2.2 في المعاينة والتصدير قبل
وسوم BT.709، قياس فروق Canvas2D/WebGL2 بكسل-ببكسل (برمجي SwiftShader
هنا، لا GPU) وإصلاح أكبر أسبابها (LUT ثلاثي لم يكن يُطبَّق على WebGL2،
حجم طبقة الشيدر بلا قناع، إلغاء المؤثرات عند وجود درجة على Canvas2D)،
درجة CPU مُجمّعة أسرع بنحو 8 مرات عند 1080p، وتخطيط نوافذ صغيرة/DPI
محاكاة. دون حذف أي وظيفة ودون تغيير مخطط المشروع (يبقى v8، فمشاريع
6.1.0 تفتح كما هي). تقرير الإصدار في `RELEASE-6.2-REPORT.md`، وتقرير
6.1 في `RELEASE-6.1-REPORT.md` وتقارير مراحله في
`docs/COLOR-6.1-PHASE-A.md` و`docs/EFFECTS-6.1-PHASE-B.md` و
`docs/MOTION-6.1-PHASE-C.md`، وتقارير 6.0.1 في
`RELEASE-6.0.1-INSPECTOR-LIBRARY-REPORT.md` و
`RELEASE-6.0.1-PHASE1-REPORT.md` و`RELEASE-6.0.1-PHASE2-REPORT.md`،
وتقرير 6.0 في `RELEASE-6.0-REPORT.md`
ومعمارية المحرك في `docs/ENGINE-6.0-ARCHITECTURE.md` وقياساته في
`docs/BENCHMARK-6.0.md`، وتقرير 5.9 في `RELEASE-5.9-REPORT.md` وتقارير سابقيه في
`RELEASE-5.8-REPORT.md` و`RELEASE-5.7.1-REPORT.md`،
وتقرير 5.7 في `RELEASE-5.7-REPORT.md`، ودليل المستخدم في
`docs/USER-GUIDE.md`، ومصفوفة حفظ الميزات في
`docs/FEATURE-PRESERVATION-MATRIX.md`.

## ما فيه

- محرك مستند بإطارات صحيحة وFPS كسري، أوامر قص كاملة
  (Ripple/Roll/Slip/Slide/Blade ومغناطيسي) وتراجع/إعادة، وحفظ
  `.youspro` ذري مع نسخ احتياطية واسترداد.
- تركيب متعدد الطبقات WebGL2 مع بديل Canvas2D بنفس تقييم المشهد
  للمعاينة والتصدير واللقطة، نسخ خفيفة للمعاينة (بروكسي)، وتصدير متدفق عبر FFmpeg
  (MP4/MOV/WebM/GIF وصوت WAV/MP3، حتى 4K) مع تحقق ffprobe.
- نص عربي بخطوط Cairo وTajawal وAmiri مضمّنة (OFL)، وأشكال
  `Word_Shapes_2` الـ137 التي أرفقها صاحب المشروع (لا أشكال من
  4.4.5)، و120 قالباً و44 انتقالاً ومكتبة 473 عنصراً بمعاينات
  مولّدة من بيانات العنصر نفسه.
- لون احترافي (عجلات ومنحنيات وLUT ‏.cube ومقاييس حية وكروما كي)،
  وصوت (خلاط وEQ وضاغط وجهارة BS.1770 وخفض موسيقى وكشف صمت
  وتسجيل تعليق)، وحركة (كي فريم وكاميرا وتتبع وتثبيت)، وكابشن
  SRT/VTT، وتفريغ صوتي محلي Whisper (النموذج تنزيل اختياري صريح،
  بلا سحابة).
- واجهة 5.7: هوية محايدة بلا تدرجات، معاينة كبيرة، شريط تايملاين
  سطر واحد مع قائمة «أدوات»، لوحات جانبية ترسو بجانب المعاينة،
  مصغرات فيديو وموجة صوت في التايملاين وارتفاع مسارات S/M/L،
  مساحتا Simple وAdvanced، وطبقة ترجمة إنجليزية للعرض.
- أمان Electron: عزل سياق وsandbox وCSP صارمة وبروتوكول `app://`
  وIPC بقائمة سماح وتحقق من المدخلات؛ لا مسارات ملفات حرة من
  الواجهة.

## التشغيل

المتطلبات للتطوير: Node.js ≥ 20. حزمة التطبيق تحمل FFmpeg/ffprobe
مضمّنين؛ في التطوير يُجلبان مرة واحدة بسكربت مثبّت البصمة
`node scripts/fetch-ffmpeg.mjs` إلى `vendor/` خارج حزمة المصدر،
وإلا يُستخدم PATH كاحتياط معلن في التشخيصات.

```bash
npm install     # يثبّت Electron وTypeScript (devDependencies فقط)
npm start       # بناء + تشغيل التطبيق
npm test        # بناء + اختبارات وحدة/تكامل (Node test المدمج)
npm run typecheck
npm run smoke   # فحص ذاتي Electron (يحتاج بيئة عرض أو xvfb)
node scripts/fetch-ffmpeg.mjs   # جلب FFmpeg المثبّت ببصمته إلى vendor/
npm run build:trial             # نسخة تجربة HTML بملف واحد
```

على Linux بلا شاشة: `xvfb-run -a npm run smoke`.
اختبار ذهبي كامل (مشهد معروف + تصدير + مقارنة بكسلات):

```bash
npm run build
YOUS_GOLDEN_DIR=/tmp/yous-golden xvfb-run -a npx electron . --smoke-test --no-sandbox
```

سكربتات تشغيل جاهزة في الحزمة: `run-linux.sh` و`run-windows.bat`
و`run-macos.command`، وشرح البناء والتغليف في `docs/BUILD-SIGN-UPDATE.md`.

لبناء مثبت Windows x64 من جهاز Windows مجهز بـVisual Studio 2022
وCMake وPython وGit:

```powershell
npm run build:win:release
```

يشغّل هذا `scripts/build-windows.ps1`: تثبيت مقفل، typecheck،
اختبارات، محرك أصلي وWhisper وFFmpeg، تغليف NSIS بمتطلبات إلزامية،
ثم `scripts/verify-windows-package.mjs`. بديل GitHub Actions في
`.github/workflows/windows-build.yml`.

## نسخة تجربة متصفح بملف واحد

افتح `trial/YOUS-PRO-Studio-6.2.0-Trial-index.html` مباشرة في متصفح حديث
(بما فيه Android) دون تثبيت أو خادم. الملف واحد يحمل الواجهة
والأشكال الـ137 والخطوط مضمّنة ويفتح على مشروع عينة. يعمل فيه
التحرير والتايملاين والمعاينة واللوحات واستيراد وسائط من الجهاز
وحفظ/فتح مشروع JSON وتصدير WebM تجريبي بزمن حقيقي. لا يعمل فيه
FFmpeg/MP4 ولا البروكسي ولا التتبع/التثبيت ولا قياس الجهارة الكامل
ولا Whisper؛ تلك في نسخة Electron، وأزرارها معطّلة في التجربة مع
السبب. الوسائط المستوردة مرتبطة بجلسة المتصفح.

## حدود صريحة

- بناء Windows نجح عبر CI على GitHub في 6.0.1 (مثبت NSIS غير موقّع)
  لكنه لم يُشغَّل بعد على جهاز Windows حقيقي من صاحب المشروع؛
  بناء 6.2 يأتي من workflow بعد دمج PR. الحزم غير موقّعة ولا خادم
  تحديث بعد، والتغليف والتوقيع موثقان في `docs/BUILD-SIGN-UPDATE.md`.
- Electron شُغّل واختُبر فعلياً على Linux/Xvfb، وWebGL2 قيس برمجياً
  (SwiftShader) لا على GPU حقيقي؛ Windows وmacOS وDPI الحقيقي
  والشاشات المتعددة لم تُختبر تشغيلياً في بيئة البناء — محاكاة
  تكبير فقط، وتجربة جهاز صاحب المشروع هي الإثبات.
- حدود 6.2 الصريحة وأرقام الفروق/الأداء المقاسة في
  `RELEASE-6.2-REPORT.md`.
- الترجمة الإنجليزية طبقة عرض فوق النصوص العربية؛ نص نماذج القوالب
  وأسماء المسارات والمقاطع بيانات مشروع تبقى كما هي.
- التفاصيل الكاملة في `docs/KNOWN-ISSUES-5.7.md`.

## البنية

```
src/core/      نموذج المستند والتحقق والترحيل وأوامر التايملاين
               وتقييم المشهد واللون والصوت والحركة والكابشن
src/shared/    عقد IPC بين الواجهة والعملية الرئيسية
src/main/      Electron main/preload، سجل الأصول، حاوية .youspro،
               مهام FFmpeg (نسخ خفيفة وتصدير وتحليل) وWhisper
src/renderer/  واجهة عربية RTL/إنجليزية، مركّب WebGL2/Canvas2D،
               مكتبات ومعاينة ومفتش ولوحات لون/صوت/حركة/كابشن
assets/        أشكال Word_Shapes_2 المرفقة (137 PNG) + خطوط OFL
tests/         اختبارات Node المدمجة + اختبار ذهبي Electron/Xvfb
```
