# قبول الجهاز — تطبيق المزوّد على هاتف Android الخاص بك

هذه هي قائمة Phase 4 التي بقيت مفتوحة (KL-41). الهدف: أن تختبر أنت التطبيق على هاتف حقيقي، لا أن
يثبت حاسوب الاختبارات أنه يعمل. كل خطوة تقول ما تفعله، وما هو النجاح، وأين تسجّل الدليل. لا تسجّل
PASS من الذاكرة: اكتب ما رأيته.

- **تاريخ**: 2026-12-08
- **التطبيق**: `apps/mobile-provider` — Expo SDK 52، `expo-location` 18.0.10،
  `expo-task-manager` 12.0.6، React Native 0.76.9.
- **الهدف**: الهاتف يتصل بـ API على حاسوبك عبر الشبكة المحلية. لا خدمة عامة، لا خادم بلاطات عام.

## المسار السريع بأمر واحد (2026-12-18) — المحاكي أولاً، ثم الهاتف

### أولاً: المحاكي (Windows)

مرة واحدة: `.env` في جذر المستودع، وAVD بصورة **Google APIs x86_64**، وAPK تطوير `dz.roadhelp.provider`.
إن لم يكن الـ APK مثبتاً يطبع `emulator:start` أمر جلب آخر بناء EAS
(`eas-cli build:list --platform android --profile development --limit 1 --json` ثم `artifacts.buildUrl`)،
أو مرّر `--apk <file>`. شغّل في PowerShell من جذر المستودع:

```powershell
pnpm stack:rebuild
pnpm emulator:start -Avd roadhelp_google --lat 36.19 --lng 5.41
pnpm device:scenario --lat 36.19 --lng 5.41 --auto-select
```

- **`stack:rebuild`**: يبني shared وdispatch وapi وworker وweb-customer وweb-admin، يشغّل الترحيلات
  من `.env` الجذري (بلا تصدير يدوي لـ `DATABASE_URL`)، يعيد إنشاء api وworker وweb-customer
  وweb-admin بـ `--project-directory` ومسار مطلق لـ `--env-file`، ينتظر healthy و`/v1/health/ready`،
  يطبع `PROPOSAL_TTL_SECONDS=60` و`OFFER_TIMEOUT_SECONDS=60` من الحاويتين api وworker، ثم يطبع كل
  حاوية مع وقت إنشائها ووسم STALE إن كانت أقدم من آخر commit يخص ما تخدمه. الحاويات الأربع تخدم
  `dist/` من المضيف عبر bind mounts، لذا لا يحتاج الأمر Docker image build.
- **`emulator:start`**: يجد Android SDK، يسرد AVDs ويشغّل الأول (أو `-Avd <name>`)، يعيد استخدام
  محاكٍ يعمل، ينتظر `sys.boot_completed=1`، يثبّت الـ APK عند تمرير `--apk`، يشغّل
  `pnpm device:prepare -Emulator -NoStart` ثم Metro في الخلفية على `127.0.0.1:8082`، يضبط الموقع
  بـ `adb emu geo fix <lng> <lat>`، ويفتح تطبيق التطوير.
- **في التطبيق**: اقبل العرض المرجعي أو أرسل عرض سعر. بعد ~3 ثوانٍ (أو `--delay-seconds`) يختار
  زبون السيناريو أرخص عرض نشط عبر API الزبون الحقيقي (`--auto-select`، تطوير فقط ويُرفض في الإنتاج).
  بدونه افتح PWA على `http://localhost:5173` وسجّل الدخول بـ `+213555000001` (الرمز:
  `pnpm device:otp +213555000001`).

بعد قبول المهمة، لذراع الوجهة بدون يدين:

```powershell
pnpm emulator:drive --speed 30
```

يتحرك إلى نقطة الالتقاط، يبقى 12 ثانية ليصل التطبيق تلقائياً (`EN_ROUTE -> ARRIVED`)، ينتظر
`LOADING` (اضغط زر التحميل؛ أو `--no-wait-loading`)، ثم يمشي على مسار OSRM الحقيقي من الالتقاط إلى
الوجهة بسرعة `--speed` ويرسل `adb emu geo fix` كل ثانية. للتحريك اليدوي وللاختبار البطيء بدون تعديل
قاعدة البيانات:

```powershell
pnpm emulator:move --lat 36.1905 --lng 5.4105
pnpm device:scenario --lat 36.19 --lng 5.41 --slow --slow-seconds 600 --slow-minutes 15
```

`--slow` تطوير فقط: يمدد مؤقتات هذا الطلب فقط (العرض والعروض النشطة) أثناء عمل السكربت؛ قيم `.env`
والحاويات تبقى 60 ثانية.

### ثانياً: الهاتف الحقيقي (نفس شبكة Wi-Fi)

```powershell
pnpm stack:rebuild
pnpm device:prepare
pnpm device:scenario --lat <lat> --lng <lng> --auto-select
```

`device:prepare` يفحص نفس قاعدة الحداثة (api وworker وweb-customer وweb-admin)، يعرض API والبلاطات
على الشبكة المحلية، يكتب `.env.local`، يطبع حالة جدار الحماية للمنافذ 4000/8082/8083/8081 ويعرض QR.
امسح QR من داخل تطبيق RoadHelp المثبّت (ليس Expo Go)، وسجّل الدخول بـ `+213555000101`
(`pnpm device:otp +213555000101`). عند الانتهاء: `pnpm device:cleanup` ثم أوقف Metro.

### جدول الأعطال (مختصر)

| العَرَض                                                  | السبب المرجّح                                                                | الحل                                                                                                                                       |
| -------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `env file ...\compose\.env not found`                    | `--env-file .env` النسبي يُحسب من مجلد `compose/`                            | استعمل `pnpm stack:rebuild` (يمرّر `--project-directory` ومسار env مطلق)، أو أضف `--project-directory "$PWD"`.                             |
| `DATABASE_URL is not set` من PowerShell                  | الصدفة لم تحمّل `.env`                                                       | `pnpm db:migrate` صار يحمّل `.env` الجذري دون تجاوز المتغيرات الموجودة.                                                                    |
| `device:prepare`/`device:scenario` تقول إن الحاوية قديمة | الحاوية أُنشئت قبل آخر commit يخص ما تخدمه                                   | `pnpm stack:rebuild`؛ و`node scripts/device/staleness.mjs --all` يطبع الجدول.                                                              |
| واجهة web-customer أو web-admin قديمة                    | صورة/حزمة قديمة بقيت مكانها                                                  | `pnpm stack:rebuild`؛ الحاويات الأربع تقرأ `dist/` من المضيف.                                                                              |
| فشل بناء Docker بـ `ETIMEDOUT` إلى npm                   | شبكة بناء Docker لا تصل إلى السجل                                            | لا تمرّر `--build`؛ `stack:rebuild` يكفي (bind mounts).                                                                                    |
| عامل الإرسال يكرر `current transaction is aborted`       | worker يشغّل dist قديماً                                                     | `pnpm stack:rebuild` ثم تحقق من سجل `expired ... proposal(s) and ... offer(s)`.                                                            |
| `No offer for the provider after 30s`                    | المزوّد يحمل مهمة مقبولة سابقاً، أو worker متوقف، أو الإحداثيات خارج المنطقة | أنهِ/ألغِ المهمة السابقة، `pnpm stack:rebuild`، تحقق من lat 35.39–36.88 / lng 3.73–6.36، ثم `pnpm device:cleanup`.                         |
| `Auto-select timed out`                                  | لم يجب المزوّد قبل انتهاء 60 ثانية                                           | أجب بسرعة أو استعمل `--slow --slow-minutes 15`.                                                                                            |
| `Android SDK not found`                                  | SDK ليس في `ANDROID_HOME`/`%LOCALAPPDATA%\Android\Sdk`                       | ثبّت Android Studio أو عيّن `ANDROID_HOME`.                                                                                                |
| `No Android Virtual Devices exist`                       | لا يوجد AVD                                                                  | أنشئ AVD بصورة Google APIs x86_64 (مثل `roadhelp_google`).                                                                                 |
| المحاكي لا يكمل الإقلاع                                  | WHPX/المحاكاة المعتمدة على العتاد معطلة                                      | `emulator\emulator.exe -accel-check` ثم فعّل المحاكاة في Windows/BIOS.                                                                     |
| `development APK is not installed`                       | الـ APK غير مثبت أو لم تمرّر `--apk`                                         | اجلب آخر بناء EAS ومرّر `--apk`، أو `pnpm device:build` ثم `--apk apps/mobile-provider/android/app/build/outputs/apk/debug/app-debug.apk`. |
| Metro لا يجيب خلال 180 ثانية                             | المنفذ 8082 مشغول أو خطأ crawl                                               | راجع `%TEMP%\roadhelp-metro.out.log` و`.err.log`؛ أوقف العملية الأخرى على 8082؛ `pnpm device:doctor`.                                      |
| `emulator:drive` يقول لا وجهة للطلب                      | الخدمة ليست سحباً إلى وجهة                                                   | استعمل المزوّد `+213555000101` (TOW_TO_DESTINATION) أو `--request <uuid>` لطلب سحب.                                                        |
| `emulator:drive` يتوقف قبل الحركة                        | الطلب لم يصل `LOADING` بعد                                                   | اضغط زر التحميل خلال 180 ثانية أو `--no-wait-loading`.                                                                                     |
| OSRM غير متاح                                            | حاوية/رسم OSRM ناقص                                                          | شغّل خدمة osrm بـ profile maps و`pnpm maps:osrm` إن لزم.                                                                                   |
| لا يظهر رمز OTP للزبون                                   | الحد 3 لكل رقم في 15 دقيقة                                                   | `pnpm device:otp +213555000001`؛ السيناريو نفسه لا يستهلك OTP.                                                                             |
| الهاتف لا يصل إلى API/Metro                              | جدار الحماية أو شبكة Public أو تغيّر IP                                      | نفّذ أمر `New-NetFirewallRule` من `device:prepare` كمسؤول؛ اجعل الشبكة Private؛ أعد `device:prepare`.                                      |

## 0. الخلاصة أولاً: الطريق المختار، ولماذا

**الطريق: development build (APK) من EAS + Metro على شبكتك. ليس Expo Go.**

الأدلة، لا التخمين:

1. **Expo Go في Play Store يتبع أحدث SDK.** صفحة <https://expo.dev/go> تعرض الآن **SDK 58
   (latest)** فقط، ولا تعرض SDK 52. تطبيقك على SDK 52، لذلك Expo Go الحالي لا يفتحه.
2. **حتى لو وجدت APK قديماً لـ Expo Go من SDK 52، لن يفيد في اختبار الموقع في الخلفية.** توثيق
   Expo الرسمي لـ `TaskManager` يقول حرفياً:
   > "With Expo Go, `TaskManager` is not available on Android, and does not support background
   > execution on iOS."
   > وتوثيق `expo-location` يقول:
   > "Foreground and background services are not available in Expo Go for Android. Instead, we
   > recommend using a development build to avoid limitations."
   > المصدر: <https://docs.expo.dev/versions/latest/sdk/task-manager/> و
   > <https://docs.expo.dev/versions/latest/sdk/location/>.
3. **التطبيق نفسه يحتاج `TaskManager`.** `watchPositionAsync` لا يسلّم موقعاً والتطبيق في الخلفية.
   لذلك أُضيف `src/tracking/background.ts` يستعمل `TaskManager.defineTask` +
   `startLocationUpdatesAsync` مع foreground service، ولا يعمل هذا في Expo Go على Android.
4. **لماذا لا نرقّي التطبيق إلى SDK 58؟** الترقية تعني قفزة SDK وReact Native وكل تبعيات Expo،
   وتبقى مشكلة الخلفية قائمة لأن Expo Go لا يشغّل background services على Android. الترقية مخاطرة
   كبيرة بلا مكسب لهذا الاختبار، فلم تُنفّذ. هذا قرار واعٍ لا سهو.

**النتيجة العملية**: تثبّت APK واحداً (development build) على الهاتف. ليس Expo Go.

### بناء APK مرة واحدة

```bash
pnpm device:build
```

- **يشغّل `pnpm device:doctor` أولاً ويتوقف إن فشل**، قبل أن يستهلك أي بناء سحابي. الفحص:
  `expo-doctor`، مطابقة إصدارات SDK (`expo install --check`)، `expo prebuild` في مجلد مؤقت، ثم
  **نفس أمر autolinking الذي يشغّله Gradle من `android/`**؛ يفشل إذا لم يعد الاستيراد
  `expo.modules.ExpoModulesPackage` أو لم توجد الفئة.
- يحتاج حساب Expo مجاني. أول مرة يسألك `eas` عن تسجيل الدخول ثم عن إنشاء مشروع EAS؛ وافق.
- البناء السحابي مجاني في الخطة المجانية (طابور أطول؛ 15 بناء Android في الخطة المجانية).
  الملف الناتج **APK** لأن `apps/mobile-provider/eas.json` يضع `developmentClient: true`
  و`distribution: "internal"` و`android.buildType: "apk"`.
- عند انتهاء البناء، افتح الرابط/QR الذي يطبعه EAS على الهاتف وثبّت التطبيق. اسمه
  «RoadHelp DZ — مزوّد الخدمة»، وليس Expo Go.
- HTTP مسموح فقط في هذا البناء التجريبي: `app.config.js` يضيف `usesCleartextTraffic` عندما
  يضع بروفايل `development` المتغير `ROADHELP_DEV_CLEARTEXT=1`. بروفايل الإنتاج لا يضعه.
- **موافقة build scripts في pnpm ليست مشكلة أول تشغيل.** الأمر يستعمل
  `pnpm dlx --ignore-scripts`، فلا يطلب منك الموافقة على سكربتات EAS CLI. إن ظهر تحذير عن
  `dtrace-provider` في ذاكرة dlx المؤقتة فهو تبعية اختيارية غير لازمة؛ تجاهله. تثبيت المستودع
  نفسه لا يحتوي سكربتات بناء غير موافق عليها (`pnpm install` يمر).

## 1. الطريق الأقصر (أمران بعد تثبيت الـ APK)

افتح **PowerShell** في جذر المشروع.

```bash
pnpm device:prepare
```

- يفحص Docker والحاويات، يفتح API على الشبكة المحلية عبر
  `compose/docker-compose.lan.yml` (ملف override؛ `compose/docker-compose.yml` لا يُعدّل)،
  يكتشف IPv4 لحاسوبك، يكتب `apps/mobile-provider/.env.local`، ويطبع أمر جدار الحماية ثم يشغّل
  Metro ويعرض QR.
- إذا طبع أمر جدار الحماية، شغّله مرة واحدة في PowerShell **كمسؤول** (Run as administrator):

```powershell
New-NetFirewallRule -DisplayName "RoadHelp device test (API 4000, Metro 8082)" -Direction Inbound -Protocol TCP -LocalPort 4000,8082 -Action Allow -Profile Private
```

- امسح QR من داخل تطبيق RoadHelp المثبّت (أو من الكاميرا؛ الرابط `exp+roadhelp-provider://...`
  يفتح التطبيق). لا تمسحه بـ Expo Go.

ثم، في نافذة PowerShell ثانية:

```bash
pnpm device:otp +213555000101
```

يطبع رمزاً جديداً من سجل API. أدخله في التطبيق. إن لم يظهر رمز، اضغط «أرسل الرمز» في التطبيق ثم
أعد الأمر.

## 2. الفحص الكامل، خطوة بخطوة

قبل البدء: إن لم تكن البيانات موجودة، شغّل `pnpm seed` مرة. المزوّد الافتراضي في هذا الدليل هو
`+213555000101` (شاحنة سحب). السيناريو يختار نوع الطلب من قدرات المزوّد الحقيقية.

| #   | افعل                                                                                                                      | النجاح المتوقع                                                                                                           | سجّل |
| --- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---- |
| 1   | `pnpm device:prepare`، ثم امسح QR من التطبيق المثبّت                                                                      | التطبيق يفتح على شاشة الدخول؛ لا رسالة «project is incompatible with this version of Expo Go»                            |      |
| 2   | `pnpm device:otp +213555000101` ثم أدخل الرمز                                                                             | تظهر التبويبات الخمسة، والترويسة تقول «مزوّد الخدمة»                                                                     |      |
| 3   | أغلق التطبيق من قائمة التطبيقات وافتحه                                                                                    | ما زلت مسجّلاً (الرموز في Keystore)                                                                                      |      |
| 4   | فعّل «متصل» في تبويب الحالة                                                                                               | الترويسة «متصل»؛ وفي قاعدة البيانات `is_online = true`                                                                   |      |
| 5   | `pnpm device:scenario --lat <lat> --lng <lng>` بإحداثياتك (داخل سطيف/برج بوعريريج)                                        | يطبع Request وOffer؛ يظهر عرض في تبويب العروض بعد ثوان                                                                   |      |
| 6   | اقبل العرض                                                                                                                | يفتح تبويب الخدمة، والطلب ينتقل إلى «في الطريق»                                                                          |      |
| 7   | اضغط «افتح الملاحة»                                                                                                       | Google Maps (أو تطبيق الخرائط) يفتح على الإحداثيات، بدوران تلقائي، بلا طلب تأكيد                                         |      |
| 8   | قدّم الخدمة: «نطلعت للطريق» → «وصلت» → «حمّلت العربية» → «كملت»                                                           | كل ضغطة تنقل حالة قانونية واحدة؛ شاشة الزبون تتبع                                                                        |      |
| 9   | في خدمة سحب، اسمح بالموقع «While using the app» أولاً، ثم «Allow all the time» عند طلب الخلفية، واسمح بالإشعارات إن سُئلت | يظهر إشعار دائم «تتبّع موقعك في الخدمة»؛ دون إذن الخلفية يظهر تحذير «تتبّع الموقع موقوف» ولا تدّعي المنصة أن التتبع يعمل |      |
| 10  | والعرض مقبول، أطفئ الشاشة أو ضع الهاتف في جيبك 5 دقائق                                                                    | `last_position_at` يتحدّث كل ~5 ثوانٍ (الدقة 5 أرقام عشرية)                                                              |      |
| 11  | أوقف الاتصال (تبويب الحالة)                                                                                               | يتوقف التتبع ويختفي إشعار الخدمة؛ لا تحديثات جديدة                                                                       |      |
| 12  | جرّب رفض عرض، ثم دع عرضاً ينتهي بلا ضغط، ثم ارفع وثيقة                                                                    | الرفض يحرّر المزوّد؛ المنتهي يعطّل زر القبول؛ رفع الوثيقة يقول صراحة إن التخزين غير متاح أو يكمل حسب `DOCUMENT_STORAGE`  |      |
| 13  | `pnpm device:cleanup`                                                                                                     | يعيد API إلى `127.0.0.1` فقط، يحذف `.env.local`، يعيد تغطية المزوّد وحالة الاتصال، ويطبع أمر حذف قاعدة الجدار            |      |

**عن السيناريو (2026-12-10):** `device:scenario` لم يعد يطلب رمز OTP جديداً للزبون التجريبي. يفتح
جلسة برمز refresh مصكوك **داخل حاوية `api`** (`apps/api/src/dev/mint-session.ts`، يرفض
`NODE_ENV=production`، وليس مسار HTTP)، ويحفظ الرمز في `apps/mobile-provider/.device-session.json`
المستثنى من git، ثم يدوّره عبر `/auth/refresh` الحقيقي في كل تشغيل. السبب: حدّ OTP
(3 مرات / 15 دقيقة) سلوك صحيح ولا يُخفَّض، والتشغيل الثاني كان يقرأ الرمز السابق المستهلك فيرد
`400 The code is invalid or has expired`. دخولك أنت إلى التطبيق ما زال بالـ OTP العادي.

كما يضع السيناريو نقطة الالتقاط على **~3 كم مسافة طريق** من المزوّد (قياس OSRM المحلي)، لا على
نفس الإحداثيات؛ غيّرها بـ`--offset-km 5` مثلاً. لذلك بطاقة العرض تقول «3,0 km» و ETA حقيقياً.

### دليل الخطوة 10 (الموقع في الخلفية)

```bash
docker exec roadhelp-postgres psql -U roadhelp -d roadhelp -c \
  "SELECT p.last_position_at,
          round(ST_Y(p.last_position::geometry)::numeric, 5) AS lat,
          round(ST_X(p.last_position::geometry)::numeric, 5) AS lng
     FROM providers p JOIN users u ON u.id = p.user_id
    WHERE u.phone_e164 = '+213555000101';"
```

PASS: الطابع الزمني يتغيّر وأنت في الخلفية. FAIL: يتوقف عند إطفاء الشاشة. سجّل طراز الهاتف وإصدار
Android وما رأيته بالضبط.

## 3. تسجيل النتيجة

| #   | الخطوة                           | PASS / FAIL / BLOCKED | الدليل (لقطة، سطر سجل، صف SQL) |
| --- | -------------------------------- | --------------------- | ------------------------------ |
| 1   | فتح التطبيق من QR                |                       |                                |
| 2   | الدخول برمز OTP                  |                       |                                |
| 3   | البقاء مسجّلاً بعد إغلاق التطبيق |                       |                                |
| 4   | متصل/غير متصل                    |                       |                                |
| 5   | وصول العرض                       |                       |                                |
| 6   | قبول العرض                       |                       |                                |
| 7   | تسليم الملاحة                    |                       |                                |
| 8   | حالات الخدمة بما فيها LOADING    |                       |                                |
| 9   | أذونات الموقع والخلفية والإشعار  |                       |                                |
| 10  | تحديث الموقع والشاشة مطفأة       |                       |                                |
| 11  | التوقف عند قطع الاتصال           |                       |                                |
| 12  | رفض/انتهاء عرض، رفع وثيقة        |                       |                                |
| 13  | `pnpm device:cleanup`            |                       |                                |

عندما يمتلئ الجدول بالأدلة، أغلق KL-41 في `docs/KNOWN-LIMITS.md` واذكر طراز الهاتف وإصدار Android.

## 4. الأعطال المتوقعة

| العَرَض                                                                 | السبب المرجّح                                                                                                       | الحل                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| الهاتف لا يفتح API                                                      | جدار الحماية، أو شبكة «Public»، أو IP تغيّر                                                                         | شغّل أمر `New-NetFirewallRule` أعلاه كمسؤول؛ اجعل شبكة Wi-Fi «Private»؛ أعد `pnpm device:prepare` ليكتب IP الجديد                                                                                                                                                              |
| QR لا يفتح التطبيق                                                      | ممسوح بـ Expo Go، أو APK غير مثبّت                                                                                  | امسح من داخل تطبيق RoadHelp المثبّت؛ ثبّت APK من رابط EAS                                                                                                                                                                                                                      |
| شاشة حمراء أول تشغيل: `Cannot read property 'displayName' of undefined` | `index.js` كان يستورد `App` كـ default بينما `App.tsx` يصدّره باسمه، فيصل `undefined` إلى `registerRootComponent`   | **إصلاح JavaScript فقط، بلا بناء جديد**: في تطبيق التطوير هزّ الهاتف واختر Reload، أو اضغط `r` في نافذة Metro، أو أعد فتح التطبيق. المتوقع بعد الإعادة: شاشة «الدخول» و«رقم الهاتف».                                                                                           |
| Metro لا يبدأ أو «port in use»                                          | 8081 محجوز لخادم البلاطات في هذا المخزون                                                                            | السكربت يستعمل 8082 عمداً؛ أوقف أي Metro قديم على 8082 ثم أعد `pnpm device:prepare`                                                                                                                                                                                            |
| «Project is incompatible with this version of Expo Go»                  | فتحت المشروع في Expo Go                                                                                             | هذا متوقع: المشروع SDK 52 وExpo Go الحالي SDK 58. استعمل development build                                                                                                                                                                                                     |
| «Unable to resolve module expo-task-manager» أو بناء قديم               | الـ APK بُني قبل إضافة المكتبة                                                                                      | أعد `pnpm device:build` وثبّت الـ APK الجديد                                                                                                                                                                                                                                   |
| `cannot find symbol … expo.core.ExpoModulesPackage`                     | autolinking قرأ إعداد Expo من pnpm symlink وفشل، فارتجع namespace في build.gradle                                   | لا تحذف `apps/mobile-provider/react-native.config.js` (يعطي الاستيراد الصحيح). شغّل `pnpm device:doctor`؛ يجب أن يطبع PASS قبل البناء. أعد `pnpm device:build`                                                                                                                 |
| رمز OTP لا يظهر                                                         | لم تُطلب رسالة، أو `OTP_DELIVERER` ليس `console`، أو السجل قديم                                                     | اضغط «أرسل الرمز» في التطبيق ثم `pnpm device:otp <phone>`؛ تحقق `docker exec roadhelp-api printenv OTP_DELIVERER`                                                                                                                                                              |
| إذن الموقع لا يعرض «Allow all the time»                                 | Android 11+ يطلب الخلفية في شاشة إعدادات منفصلة                                                                     | من التطبيق اسمح بالموقع ثم اختر «While using the app»؛ عند طلب الخلفية اختر «Allow all the time»؛ إن لم يظهر، افتح إعدادات التطبيق → Location → Allow all the time                                                                                                             |
| الإشعار الدائم لا يظهر                                                  | إذن الإشعارات مرفوض (Android 13+)                                                                                   | اسمح بالإشعارات من إعدادات التطبيق؛ الخدمة قد تعمل دون إشعار ظاهر لكن التتبع في الخلفية مقيّد                                                                                                                                                                                  |
| السيناريو يقول «outside the launch region»                              | إحداثيات خارج سطيف/برج بوعريريج                                                                                     | استعمل إحداثيات داخل الصندوق: lat 35.39–36.88، lng 3.73–6.36                                                                                                                                                                                                                   |
| السيناريو لا يجد مزوّداً                                                | لم تشغّل `pnpm seed`، أو الهاتف/الحاسوب على شبكتين مختلفتين                                                         | `pnpm seed` ثم أعد؛ تحقق أن الهاتف والحاسوب على نفس Wi-Fi                                                                                                                                                                                                                      |
| «No offer … worker healthy?»                                            | عامل الإرسال متوقف أو الحاوية أُعيد تشغيلها بلا worker                                                              | `docker ps --filter name=roadhelp-worker`؛ ثم `pnpm device:prepare` (يشغّل worker إن لزم)                                                                                                                                                                                      |
| `EACCES: permission denied, lstat …\node_modules\…\.bin\…`              | مترو بلا watchman يمشي على `node_modules` ويستدعي `lstat`؛ ويندوز رفض أحد shims الـ `.bin` أثناء/بعد `pnpm install` | `metro.config.js` يتجاهل `.bin` و`.cache` (تحقّق: `pnpm --filter @roadhelp/mobile-provider exec vitest run src/metro-ignore.test.ts`). شغّل `pnpm device:doctor` ليطبع المسار غير المقروء بالضبط؛ إن كان خارج `.bin` فأغلق البرنامج/الفحص الذي يحجزه أو `pnpm install --force` |

## 5. ما لم يُتحقق منه في هذه البيئة

- **الهاتف نفسه**: لا هاتف ولا محاكي هنا. كل ما سبق أعلاه مُختبَر على الحاسوب (السكربتات، الـ API،
  الإرسال، قاعدة البيانات)، إلا الخطوات التي تحتاج إصبعك: الأذونات، إشعار الخدمة، الشاشة المطفأة،
  الملاحة، ورفع وثيقة حقيقي.
- **بناء EAS والـ Gradle**: أول بناء سحابي حقيقي فشل في
  `:app:compileDebugJavaWithJavac` عند استيراد `expo.core.ExpoModulesPackage`. السبب أُعيد إنتاجه
  محلياً: من `android/`، تحميل `react-native.config.js` الخاص بـ Expo عبر pnpm symlink يفشل،
  فيسقط autolinking إلى namespace في `build.gradle` (وهو `expo.core`) بدل الفئة الحقيقية
  `expo.modules.ExpoModulesPackage`. أُضيف `apps/mobile-provider/react-native.config.js`،
  و`pnpm device:doctor` يثبت الآن أن الاستيراد صحيح والفئة موجودة. **لكن الترجمة الفعلية
  و`assembleDebug` لم تُشغّل هنا** (لا Android SDK/JDK 17)، والتحقق النهائي هو بناء EAS التالي.
- **Push**: غير مبني أصلاً (Phase 6)؛ لا توجد خطوة PASS له.
- **MinIO**: غير متاح (KL-43)، فرفع الوثيقة قد يقول «التخزين غير متاح»؛ سجّل الذي حدث.

## 6. تنظيف

```bash
pnpm device:cleanup
```

ثم أوقف Metro بـ Ctrl+C، واحذف قاعدة الجدار إن كنت أضفتها (الأمر يطبعه cleanup).

## 7. وضع المحاكي (Android Emulator) — ما يحتاجه هذا الحاسوب

**المحاكي شُغِّل فعلاً في 2026-12-18** على AVD `roadhelp_google` (Android 15، Google APIs x86_64)
مع WHPX، عبر `pnpm emulator:start` ثم `emulator:move` ثم `emulator:drive`. الفحص القديم
(`android_preflight`, 2026-12-10) كان يقول `Android SDK root: not found` لأن SDK لم يكن مثبتاً
حينها؛ الآن SDK في `%LOCALAPPDATA%\Android\Sdk` والـ AVDs: `medium_phone` و`roadhelp_google`.
الأوامر في أعلى هذا الملف هي المسار المعتمد؛ ما يلي تفاصيل الإعداد.

### ماذا يحتاج Windows

- **Android SDK**: `cmdline-tools` (يعطي `sdkmanager`/`avdmanager`)، `platform-tools` (يعطي `adb`)،
  وحزمة `emulator`. المسار الافتراضي `%LOCALAPPDATA%\Android\Sdk`.
- **صورة نظام x86_64**: `system-images;android-35;google_apis;x86_64` — صورة `default` بلا خدمات
  Google Play تفشل معها `expo-location` بـ `SERVICE_INVALID` (تجربة 2026-12-13)؛ استعمل Google APIs.
- **JDK 17** (إعدادات المكوّن الافتراضية `ANDROID_PLUGIN_JDK_MAJOR=17`). الموجود هنا JDK 25؛
  Android Gradle Plugin في SDK 52 يفضّل 17.
- **Gradle** (أو `gradlew` داخل مشروع أُنشئ مسبقاً؛ التطبيق لا يملك `android/` في المستودع).
- **AVD** واحد على الأقل (مثال `medium_phone`).
- **تسريع العتاد**: `emulator -accel-check` يجب أن ينجح. على Windows: تمكين CPU virtualization في
  BIOS/UEFI ثم **Windows Hypervisor Platform (WHPX)**، أو إنهاء تركيب برنامج Android Emulator من
  Device Manager في Android Studio.
- **USB لهاتف حقيقي**: نفس `adb` يقود هاتفاً حقيقياً (USB debugging) — أداة `android-emulator` تقبل
  `serial` لأي هدف جاهز، هاتفاً أو محاكياً. وضع `-Emulator` لا يمنع الهاتف؛ إنه يغيّر عنوان الـ API
  فقط.

### الحد الأدنى للتثبيت (PowerShell، بموافقتك على التراخيص)

```powershell
winget install --id EclipseAdoptium.Temurin.17.JDK --exact --source winget --accept-source-agreements --accept-package-agreements
winget install --id Google.AndroidStudio --exact --source winget --accept-source-agreements

$sdk = "$env:LOCALAPPDATA\Android\Sdk"
& "$sdk\cmdline-tools\latest\bin\sdkmanager.bat" --sdk_root="$sdk" --licenses
& "$sdk\cmdline-tools\latest\bin\sdkmanager.bat" --sdk_root="$sdk" --install `
  "platform-tools" "emulator" "platforms;android-35" "build-tools;35.0.0" `
  "system-images;android-35;default;x86_64"
& "$sdk\cmdline-tools\latest\bin\avdmanager.bat" create avd --name medium_phone `
  --package "system-images;android-35;default;x86_64" --device medium_phone
& "$sdk\emulator\emulator.exe" -accel-check
```

`--licenses` يتوقف ليسألك قبول تراخيص Google؛ لا تُقبل نيابةً عنك. الحجم الكلي عدة GB (الصورة وحدها
بين ~1 و2 GB) — لم يُنزَّل شيء هنا.

### عنوان الـ API في المحاكي

المحاكي يصل إلى **loopback الحاسوب** عبر `10.0.2.2`، لا عبر عنوان Wi-Fi. لذلك:

```bash
pnpm device:prepare -Emulator
```

- يكتب `apps/mobile-provider/.env.local` بالقيمتين
  `EXPO_PUBLIC_API_URL=http://10.0.2.2:4000/v1` و`EXPO_PUBLIC_TILES_URL=http://10.0.2.2:8083/region`.
- لا يطبّق `docker-compose.lan.yml` ولا يطلب قاعدة جدار: الحاويتان `api` و`tiles-xyz` منشورتان على
  `127.0.0.1` أصلاً، و`10.0.2.2` يصل إليهما.
- يشغّل Metro بـ `--localhost --port 8082` ثم `adb reverse tcp:8082 tcp:8082`، فيفتح التطبيق
  `exp://127.0.0.1:8082` من داخل المحاكي (`10.0.2.2:8082` يعمل أيضاً بلا `adb reverse`).

### ABI: هل APK التطوير يضم x86_64؟

**نعم.** الدليل: `expo prebuild` في نسخة مؤقتة (2026-12-10) كتب في `android/gradle.properties`:

```
reactNativeArchitectures=armeabi-v7a,arm64-v8a,x86,x86_64
```

ولا يوجد `buildArchs` في `app.config.js` ولا في `eas.json`، فبروفايل `development`
(`developmentClient`, `distribution: internal`, `buildType: apk`) ينتج APK عالمياً يضم x86_64.
لو أُضيف لاحقاً تقييد في `expo-build-properties`، يجب أن يضم `x86_64` وإلا لن يُثبَّت على المحاكي.

## 8. واجهة إعادة التصميم (الخريطة، العرض، الخدمة، الحساب) — على البناء الجديد

**هذا القسم يحتاج بناء EAS جديداً.** أُضيفت وحدات أصلية (MapLibre، الاهتزاز، الصوت، إبقاء الشاشة
مضاءة، المناطق الآمنة، حالة الشبكة، SVG، أيقونات متجهة)، والبناء القديم لا يحويها. لا تختبر هذا
القسم على البناء السابق: سيفشل عند أول `import` أصلي.

قبل الفحص: `pnpm device:prepare` (أو `-Emulator`) يكتب عنوان البلاطات والخطوط في `.env.local`؛
الخريطة تقرأ `EXPO_PUBLIC_TILES_URL` و`EXPO_PUBLIC_GLYPHS_URL`. بدونهما تظهر بطاقة
«الخريطة تحتاج بلاطات محلية» بدل خريطة فارغة — وهذا نجاح للسلوك، لا فشل.

| #   | افعل                                                | النجاح المتوقع                                                                            | سجّل |
| --- | --------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---- |
| 1   | افتح التطبيق بعد تسجيل الدخول                       | ثلاث تبويبات فقط: الرئيسية، الأرباح، الحساب                                               |      |
| 2   | تبويب الرئيسية                                      | خريطة حقيقية (طرق، ماء، أسماء أماكن عربية)، بطاقة «راك في الخدمة؟» وزر كبير متصل/غير متصل |      |
| 3   | فعّل «متصل»                                         | الزر يتحول إلى الأخضر، الترويسة «متصل»، والعروض تبدأ بالوصول                              |      |
| 4   | `pnpm device:scenario --lat <lat> --lng <lng>`      | بطاقة عرض تنزلق من الأسفل: حلقة عدّاد، مسافة (مثلاً 3,0 km)، ETA، الثمن الثابت، قبول/رفض  |      |
| 5   | لاحظ لحظة وصول العرض                                | اهتزاز قصير + صوت نغمتين، ثم البطاقة                                                      |      |
| 6   | اقبل العرض                                          | شاشة الخدمة: خريطة، شريط تقدّم بأربع خطوات، زر واحد كبير، وأزرار عيّط/الملاحة/نطلق        |      |
| 7   | اضغط «عيّط»                                         | يفتح تطبيق الهاتف على رقم الزبون (يقرأه التطبيق من API عند الضغط فقط)                     |      |
| 8   | اضغط «الملاحة»                                      | Google Maps أو متصفح يفتح الاتجاهات إلى نقطة الالتقاط                                     |      |
| 9   | تقدّم بالزر الكبير: في الطريق → وصلت → حمّلت → كملت | كل ضغطة تنقل حالة قانونية واحدة، وشريط التقدم يتحرك، والشاشة تبقى مضاءة أثناء الخدمة      |      |
| 10  | بعد «كملت»                                          | تعود الرئيسية، والخدمة اختفت، والتبويب «الأرباح» يعرض المبلغ بعد التحديث                  |      |
| 11  | تبويب الحساب                                        | لافتة التحقق (ناقص/مقبول)، قائمة الوثائق بحالاتها، زر التحميل، «وين تستنى»، وخروج         |      |
| 12  | «وين تستنى»                                         | شاشة فرعية مع «رجوع»، قائمة خلايا الطلب الإجمالي، وزر «امشي لغادي»                        |      |
| 13  | أغلق الشبكة (Wi-Fi/بيانات)                          | شريط «ما كاينش نت» أعلى الخريطة، والعروض الأخيرة تبقى، والكتابة تُحاوَل                   |      |

**ما لا يمكن رؤيته في الاختبارات الآلية:** الخريطة الفعلية والخطوط، الاهتزاز، الصوت، إبقاء الشاشة
مضاءة، وقياس التمرير على شاشة 360×640. هذه الصفوف هي مكان تسجيلها.

## 9. جولة 2026-12-11: قبول العرض، الخريطة، الوحدة، والتحكم

هذه هي الأعراض التي ظهرت على الهاتف الحقيقي وما يجب أن تراه بعد تحديث JavaScript:

| #   | افعل                            | النجاح المتوقع                                                                                |
| --- | ------------------------------- | --------------------------------------------------------------------------------------------- |
| 1   | اقبل عرضاً بضغطة واحدة          | شاشة الخدمة تظهر **فوراً** (لا تختفي البطاقة وتنتظر)، والزر يعرض «جاري القبول…» أثناء الإرسال |
| 2   | اقبل نفس العرض ضغطة ثانية سريعة | لا رسالة «خداه ميكانيكي آخر»؛ نفس الخدمة تبقى (الخادم يعيد نفس النتيجة، والتطبيق يقرأ الخدمة) |
| 3   | أوقف الشبكة ثم اقبل عرضاً       | البطاقة تبقى مفتوحة ورسالة «ما كاينش نت» تحتها؛ لا اختفاء صامت                                |
| 4   | لاحظ الخريطة عند وصول العرض     | دبوس نقطة الالتقاط وموقعك معاً في نفس الإطار، لا نقطة واحدة في الوسط                          |
| 5   | شاشة الخدمة                     | زر واحد كبير لكل حالة، شريط تقدم، عيّط (يفتح الهاتف)، الملاحة، ونص يقول إن الخط واصل مباشر    |
| 6   | الأرباح                         | «2 184 دج» (لا «2.184,3 DZD»)؛ الفرنسية «2 184 DA»                                            |
| 7   | الترويسة والرئيسية              | نقطة حالة فقط في الترويسة؛ زر واحد: «اتصل» أو «أوقف الاتصال» — لا ثلاث كلمات «متصل»           |
| 8   | تبويب الحساب                    | أيقونة فوق النص، ثلاثة تبويبات متساوية، والفراغ السفلي محفوظ                                  |
| 9   | الحساب ← «تشخيص (تطوير)»        | آخر 30 نداء (METHOD path → status/code/ms) وزر فحص الاتصال: API، البلاطات، الخطوط             |
| 10  | `pnpm device:prepare`           | يطبع لكل منفذ 4000/8082/8083/8081: مسموح (باسم القاعدة) أو MISSING، ثم أمراً واحداً لإضافتها  |
