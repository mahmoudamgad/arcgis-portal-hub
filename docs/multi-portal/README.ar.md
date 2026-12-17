# تشغيل سيرفر ArcGIS Web MCP

دليل `arcgis-web-mcp` 0.10.0: السيرفر ده إيه، اتبنى إزاي، الأدوات الـ31، طرق الدخول التلاتة، كل متغير إعداد،
التشغيل المحلي وعلى Cloudflare، الشغل على أكتر من بورتال، وإيه اللي السيرفر بيضمنه وإيه اللي بيرفضه.

كل اللي تحت اتأكد من الكود على tag `v0.10.0` (`npm run type-check`، و`npm test`: 510 تست في 57 ملف، و
`npm run build:local` بيطلع نفس `dist/local.mjs` المرفوع).

## السيرفر ده إيه

سيرفر MCP لـArcGIS Online وArcGIS Enterprise. الكلاينت بياخد 31 أداة بتقرا وتكتب وتنشر وتبني تطبيقات بحساب
المستخدم نفسه: كل نداء بيمشي بتوكن المستخدم وصلاحياته، والسيرفر مابيشوفش الباسورد في وضع `token` ولا `oauth`.

- الأدوات: 31
- طرق الدخول: `token` و`password` و`oauth`
- النقل: stdio محليًا، أو Streamable HTTP على Node عادي، أو HTTP على Cloudflare Worker
- المطلوب: Node 22 أو أحدث

## المعمارية

1. **طبقة الأدوات** (`src/tools`): فولدر لكل أداة. `index.ts` بيعلن الاسم والسكيما ودرجة الخطورة، و`handler.ts`
   بينفّذ. المشترك في `src/tools/shared`: `context.ts` (نداءات ArcGIS وميزانية الطلبات لكل نداء)، و`hosts.ts`
   (الـallowlist)، و`safety.ts` (الـconfirm والـaudit)، و`mcp.ts` (غلاف `{ok, data}`)، و`items.ts` و`jobs.ts`
   و`lookup.ts` و`metadata.ts` و`renderer.ts`.
2. **طبقة الدخول**: محليًا `src/local/auth.ts` فيها الطرق التلاتة وكاش توكن OAuth في `~/.arcgis-web-mcp`. على
   الـWorker، `src/auth` مع `@cloudflare/workers-oauth-provider` بتخلي الـWorker OAuth server للكلاينت وOAuth client
   لـArcGIS، وتوكنات ArcGIS بتتخزن مشفرة في props الـgrant.
3. **طبقة النقل**: `serveStdio` في `dist/local.mjs` للسيرفر المحلي، أو Streamable HTTP على Node عادي لما
   `MCP_HTTP_TOKEN` يتظبط (`src/local/http.ts`)، أو HTTP على الـWorker عند `/mcp` مع `/authorize`
   و`/callback`، بحد 120 طلب في الدقيقة لكل مستخدم.

## طرق الدخول

| الوضع | محتاج إيه | امتى تستخدمه | التجديد | بيتخزن فين |
| --- | --- | --- | --- | --- |
| `token` | `ARCGIS_TOKEN` من `{portal}/sharing/rest/generateToken` أو من Profile ← Security ← Generate Token | دايمًا لو تقدر: الوحيد اللي بيعدي SSO وMFA | مفيش. لما ينتهي تحط توكن جديد | مش بيتخزن |
| `password` | `ARCGIS_USERNAME` و`ARCGIS_PASSWORD` | بوابة مابتطلعش توكن. مايعديش SSO ولا MFA | السيرفر بيجدد قبل الانتهاء، ومرة كمان على `498` | في ملف الإعداد اللي بتديه للكلاينت: `chmod 600` وبره git |
| `oauth` | `ARCGIS_CLIENT_ID`، واختياري `ARCGIS_CLIENT_SECRET` و`ARCGIS_OAUTH_PORT` | عندك تطبيق OAuth مسجل. أنضف حل لتعدد البورتالات | بيجدد بـrefresh token | كاش لكل بوابة في `~/.arcgis-web-mcp` |

الـredirect URI بتاع تطبيق الـOAuth لازم يبقى `http://localhost:<ARCGIS_OAUTH_PORT>/callback`، والافتراضي 8765.

## الإعداد

الإعداد كله من متغيرات البيئة. السيرفر بيقرا `.dev.vars` و`.env` من جذر الحزمة ومن فولدر التشغيل، وأي قيمة موجودة
في البيئة بتغلب الملف. مفيش config file ومفيش flag غير `--version`.

| المتغير | بيعمل إيه |
| --- | --- |
| `ARCGIS_PORTAL_URL` | البوابة، من غير `/sharing/rest` ومن غير سلاش في الآخر: `https://host.example.com/portal`. لـArcGIS Online: `https://www.arcgis.com` |
| `AUTH_MODE` | `token` أو `password` أو `oauth` |
| `ARCGIS_TOKEN` | توكن جاهز، لوضع `token` |
| `ARCGIS_USERNAME`، `ARCGIS_PASSWORD` | لوضع `password` |
| `ARCGIS_CLIENT_ID`، `ARCGIS_CLIENT_SECRET` | لوضع `oauth` |
| `ARCGIS_OAUTH_PORT` | بورت الاستقبال المحلي، 8765 افتراضيًا |
| `ARCGIS_REFERER` | الـreferer اللي بيتبعت مع طلبات التوكن، لو البوابة بتطلبه |
| `ARCGIS_TOKEN_EXPIRATION` | دقايق عمر التوكن المولَّد، 120 افتراضيًا |
| `ARCGIS_EXTRA_HOSTS` | hosts زيادة مسموحلها بالتوكن، مفصولة بفاصلة |
| `MAX_SUBREQUESTS` | أقصى طلبات لـArcGIS في النداء الواحد، 50 افتراضيًا |
| `STRUCTURED_CONTENT` | `true` بيرجع `structuredContent` كمان؛ سيبها off لو الكلاينت مش محتاجها |
| `ARCGIS_ALLOW_HTTP` | `1` بيفتح allowlist صريحة لـhosts الـhttp للتجارب: البوابة والـhosts اللي بتسميها، ومفيش حاجة تانية. أي host تاني بيفضل مرفوض |
| `MCP_HTTP_HOST`، `MCP_HTTP_PORT` | عنوان وبورت سيرفر الـHTTP على Node عادي، 127.0.0.1:8787 افتراضيًا. أي واحد فيهم أو `MCP_HTTP_TOKEN` بيخلي الأدوات تتقدم على HTTP بدل stdio |
| `MCP_HTTP_TOKEN` | التوكن اللي كل طلب على `/mcp` لازم يبعته. لازم لتشغيل وضع HTTP أصلًا |
| `MCP_HTTP_ALLOWED_HOSTS` | هيدرات الـHost اللي السيرفر بيقبلها، للاسم اللي بيبعته بروكسي أو tunnel أو load balancer |
| `MCP_HTTP_MAX_BODY_BYTES` | أقصى حجم body مقبول، 4 ميجا افتراضيًا |
| `MCP_READ_ONLY` | `1` بيرفض أي نداء ممكن يغيّر داتا قبل ما يتبعت أي حاجة |
| `MCP_TOOLS` | allowlist بأسماء الأدوات مفصولة بفاصلة؛ الباقي مش بيتعرض ومش بيتنادى |
| `MCP_AUDIT_FILE` | يضيف سطر JSON لكل نداء ولكل كتابة في الملف ده |
| `MCP_AUDIT_MAX_BYTES`، `MCP_AUDIT_MAX_FILES` | إمتى ملف الـaudit بيتلف (10 ميجا) وكام ملف بيتحفظ (5) |

على الـWorker بس: `COOKIE_ENCRYPTION_KEY` (بتشفّر توكن KV)، و`MCP_ACCESS_KEY` (لوضع `password` على الـWorker)،
و`RESEND_API_KEY` و`CONTACT_TO` و`CONTACT_FROM` لفورم التواصل.

## الأدوات الـ31

### الهوية والبوابة

- `portal_whoami` — مين داخل: اليوزر والدور ونوع الحساب والمنظمة، ArcGIS Online ولا Enterprise.
- `portal_profile` — البوابة بتشغّل إيه: إصدار Enterprise، بناء Dashboards، سكيما الشارتس اللي بتقبلها، إصدار
  Experience Builder، وإيه اللي مقروء وإيه اللي متقدَّر.

### الدوران والقراءة

- `portal_search` — items بالنص أو النوع أو المالك أو التاجز، الأحدث الأول.
- `portal_item` — item واحد بالـid: get وdata وupdate وmove وprotect وunprotect وdelete وdependencies وexport
  (csv وgeojson وshapefile وfgdb وexcel وgeopackage وkml) وjob_status وsuggest_metadata.
- `portal_audit` — مراجعة قراءة بس: مستويات المشاركة، طبقات عامة أي حد يعدّلها، items مش مستخدمة، كريدتات.
- `portal_health` — التقرير اللي المدير بيرفعه لفوق: items عامة ماكانش لازم تبقى عامة، وطبقات قابلة للتعديل من أي حد متأكد منها من capabilities الخدمة نفسها، وitems قديمة أو مكسورة أو بتصرف كريدتات أو مكررة أو صاحبها مشي، بتقييم لكل محور وملخص.
- `portal_impact` — إيه اللي هيكسر لو ده اتغيّر: كل item بيشاور على الـitem أو الطبقة أو الحقل ده، مع مسار الـJSON أو سجل الاعتماد اللي بيثبت كل رابط، ودرجة خطورة (will_break وwill_degrade وinformational)، وملخص مقروء.
- `portal_folders` — فولدرات المحتوى: اعرض، اعمل، امسح.

### إنشاء المحتوى وتعديله

- `portal_item_create` — item من أي نوع من JSON، مع ملفاته في نفس النداء.
- `portal_item_data_update` — استبدال JSON الـitem (داشبورد، Web Map، ExB، Web Scene).
- `portal_item_resources` — اعرض واقرا واكتب وامسح ملفات الـitem؛ هنا ExB بيحتفظ بـ`config/config.json`.
- `portal_item_clone` — انسخ item كقالب: الـdata والـtypeKeywords وملفات النص والـJSON.
- `portal_share` — شارك مع المنظمة أو جروبات أو الكل، مع المشاركة قبل وبعد لكل item.
- `portal_groups` — جروبات: دوّر، اقرا، اعمل، عدّل، امسح.

### الداتا والطبقات

- `portal_publish` — داتا لطبقة مستضافة: نص CSV بإحداثيات أو عناوين، GeoJSON، لينك ملف عام، item مرفوع؛ استبدال
  خدمة؛ تغيير حقوق القراءة والكتابة.
- `portal_layer_read` — السكيما، الصفوف أو GeoJSON، العدّ، الإحصاءات، القيم المختلفة، المدى، المرفقات، السجلات
  المرتبطة؛ ومابيغيّرش حاجة.
- `portal_layer` — الحقول والحقوق والستايل والليبلز والمرفقات والـviews؛ إضافة وتحديث وحذف وحساب features؛ وكتابة
  Arcade في البوب أب والليبل ونماذج Field Maps.
- `portal_change` — غيّر حقل واحد في طبقة مستضافة (alias أو visible أو editable أو delete) بتقرير التأثير الأول: أي مرجع هيكسر بيوقف النداء إلا لو force=true. تعريف الحقل بيتحفظ على service item قبل التغيير، وaction=undo بيرجّعه؛ والحذف بيمسح الحقل وكل قيمه، والـundo بيعيد الحقل فاضي بس.

### الخرايط والتطبيقات

- `portal_map` — ابني وعدّل web maps من طبقاتك، ببوب أب وستايل وفلتر وباس ماب.
- `portal_app` — Instant Apps وDashboards وExperience Builder وStoryMaps وSurvey123 وField Maps.
- `portal_solutions` — ArcGIS Solutions للقراءة بس: الكتالوج، وهيعمل إيه لو نزّلته، والمنتشر في منظمتك.
- `portal_survey123` — استبيانات في الويب ديزاينر أو كملف XLSForm لـSurvey123 Connect، مع اللينكات.

### الأماكن والهندسة

- `portal_geocode` — عنوان لإحداثيات، وإحداثيات لعنوان، بجيوكودر منظمتك.
- `portal_geometry` — إسقاط، buffer، مساحات وأطوال، والمسافة بين شكلين.

### السيرفرات والـgeoprocessing

- `portal_server` — خدمات ArcGIS Server: اعرض، اوصف، الحالة، شغّل، وقّف، امسح. وضع federated بيمشي بتوكن البوابة،
  وstandalone بياخد `server_token`.
- `portal_geoprocessing` — خدمات GP، مهامها، وتشغيل مهمة كـjob تتابعه.

### الإدارة وأي REST

- `portal_users` — الأعضاء: اعرض، دوّر، افحص، غيّر الدور أو بيانات الحساب، عطّل.
- `portal_roles` — الأدوار المخصصة وحقوقها: اعرض، هات، كتالوج، اعمل، عدّل، امسح.
- `portal_rest` — أي طلب ArcGIS REST بتسجيل دخولك. الـGET بيقرا على الـREST العام، بس مش في كل حتة: مسارات الأدمن بتغيّر الحالة بالـGET كمان (start وstop وdelete وrefresh)، فالـGET على مسار أدمن محتاج `confirm` إلا لو العملية في قائمة القراءة، والـPOST محتاج `confirm` إلا لو العملية قراءة زي query وsearch وgenerateRenderer. وتشغيل مهمة geoprocessing بـsubmitJob أو execute بيتحسب كتابة برضه: الـGET اللي بيبعت شغل محتاج `confirm` زي أي كتابة، وبيتسجل في الـaudit، والرد بيقول إن job اتبعت. و`portal_geoprocessing` action=submit بيعمل نفس الحاجة بمساعدة أكتر. تحذير لو السيرفر شغال ورا proxy بيعيد كتابة المسار: البوابة بتعرف إن الطلب بيبعت شغل من وجود segment اسمه `GPServer` في المسار، فلو الـproxy شاله (`.../rest/services/Clip/submitJob`) الطلب هيبان GET عادي ومش هيعدي على البوابة. متحطش proxy بيعيد كتابة المسار قدام السيرفر ده.
- `portal_batch` — لحد 10 نداءات في طلب واحد، وكل نداء بيستخدم نتيجة اللي قبله. جوّه عملية واحدة.
- `portal_recipe` — سلسلة مسماة من نداءات الأدوات فيها {{placeholders}}: احفظ، اعرض، راجع، ونفّذ واحدة ببارامترات. كل خطوة بتتقيّد كأنها نداء لوحده، والخطوة اللي محتاجة تأكيد بتوقف التشغيل لحد ما توافق.

## التشغيل المحلي

```bash
git clone https://github.com/mahmoudamgad/arcgis-portal-hub
cd arcgis-portal-hub
npm ci
cp .dev.vars.example .dev.vars     # ARCGIS_PORTAL_URL و AUTH_MODE
npm run build:local                # -> dist/local.mjs
node dist/local.mjs                # سيرفر stdio: اللوج على stderr وMCP على stdout
```

`dist/local.mjs` مرفوع في الريبو، فـ`npx -y github:mahmoudamgad/arcgis-portal-hub` بيشتغل من غير build. والحزمة
كمان على npm: `npx -y arcgis-web-mcp@0.10.0` بيشغّل نفس الملف. وزوّد
`#v0.10.0` لو عايز تثبّت إصدار. المسار المحلي هو الأساسي، وهو الوحيد اللي بيشتغل مع بوابة على VPN أو إنترانت.

## التشغيل على Cloudflare Worker

```bash
npx wrangler secret put ARCGIS_CLIENT_ID       # تطبيق OAuth في البوابة، redirect: <worker>/callback
npx wrangler secret put COOKIE_ENCRYPTION_KEY  # openssl rand -hex 32
npx wrangler deploy
# وضع password على الـWorker كمان:
npx wrangler secret put ARCGIS_USERNAME
npx wrangler secret put ARCGIS_PASSWORD
npx wrangler secret put MCP_ACCESS_KEY
```

غيّر اسم الـWorker وامسح KV namespace id الموجود قبل أول نشر في حسابك. البوابة بتتحط في `ARCGIS_PORTAL_URL` جوه
`wrangler.jsonc`.

## التقديم على HTTP بدل stdio

لو ظبطت `MCP_HTTP_TOKEN`، أو `MCP_HTTP_HOST` و`MCP_HTTP_PORT`، نفس السيرفر بيقوم من stdio ويشتغل Streamable HTTP
على Node عادي: من غير Cloudflare ومن غير بروكسي ومن غير build تاني.

```bash
ARCGIS_PORTAL_URL=https://gis.example.com/portal \
AUTH_MODE=token ARCGIS_TOKEN=<token> \
MCP_HTTP_TOKEN=<نص عشوائي طويل> \
MCP_HTTP_HOST=0.0.0.0 MCP_HTTP_PORT=8787 \
node dist/local.mjs
```

- `/mcp` محتاج `Authorization: Bearer <MCP_HTTP_TOKEN>`. من غيره الرد 401 من غير أي تفصيل عن السبب.
- `/health` بيرد من غير توكن: الحالة والإصدار وهل النشر read-only وكام أداة معروضة، فـprobe بتاع الكونتينر يقدر
  يستخدمه.
- من غير حالة بالتصميم: كل طلب بياخد سيرفر وtransport لوحده، فمفيش عميلين يتشاركوا جلسة، وإعادة التشغيل مابتسيبش
  حالة نص مفتوحة.
- `MCP_HTTP_ALLOWED_HOSTS` هي هيدرات الـHost المقبولة، وهي اللي بتمنع طلب DNS rebinding. الافتراضي عنوان الـbind،
  فلو `MCP_HTTP_HOST=0.0.0.0` ضيف الاسم اللي البروكسي أو الـtunnel بيبعته.
- `MCP_HTTP_MAX_BODY_BYTES` بيحدد أقصى body، 4 ميجا افتراضيًا. الأكبر بيرجع 413 ومابيتخزنش في الذاكرة.
- كل طلب بيسجّل الدخول أو بيجدد قبل ما الأداة تشتغل، فسيرفر قام قبل ما البوابة تبقى متاحة بيرجع لوحده.

## وضع القراءة بس، وallowlist للأدوات

مفتاحين بيظبطهم المشغّل مش الموديل:

- `MCP_READ_ONLY=1` (وكمان `true` و`yes` و`on`) بيرفض أي نداء ممكن يغيّر داتا قبل ما يتبعت أي حاجة. الشغل
  بالـaction مش بالأداة: الأداة اللي بتقرا وبتكتب بتفضل معروضة بأكشنات القراءة بس، فالقراءة تفضل كاملة والكتابة
  مستحيلة. ومن الـ31 أداة، الستة اللي بتكتب بس بتتشال خالص — `portal_item_create` و`portal_item_data_update`
  و`portal_item_clone` و`portal_share` و`portal_publish` و`portal_layer` — فالنسخة read-only بتعرض 25 أداة، وده
  اللي `/health` بيرجّعه في `tools`.
- `MCP_TOOLS=portal_search,portal_item,...` بيعرض الأدوات اللي بتسميها بس. الباقي مش بيتعرض ومش بيتنادى.

الاتنين مطبّقين في تلات حتت بالتصميم: القايمة اللي الكلاينت بيشوفها، والغلاف اللي كل نداء بيعدي منه، والأداتين
اللي ممكن توصل لكتابة من غير ما يبقوا كتابة (`portal_rest` بـPOST أو GET بيبعت شغل، و`portal_batch` وهو بينادي أداة تانية). أداة
مخفية لكن ممكن تتنادى مش مخفية. والاتنين شغالين على الـWorker كمان.

## سجل الـaudit

لو `MCP_AUDIT_FILE` متظبط، السيرفر بيضيف سطر JSON لكل نداء أداة ولكل كتابة في الملف ده: مين، وأنهي أداة وأكشن،
ونجح ولا لأ، وكام استغرق، وكام طلب لـArcGIS عمل. من غير توكنز ومن غير وسائط النداء.

الملف بيتلف. `MCP_AUDIT_MAX_BYTES` (10 ميجا افتراضيًا) هو الحجم اللي بيلف عنده، و`MCP_AUDIT_MAX_FILES` (5) هو عدد
الملفات اللي بتتحفظ والأقدم بيتشال؛ والسطر الأكبر من الحد بيتكتب كامل برضه. ولو الملف ماقدرش يتكتب، السطر بيوصل
للـconsole والسبب بيتقال مرة واحدة: سجل الـaudit مابيتشالش أبدًا، ومابيسمحش إنه يفشّل النداء اللي بيوصفه.

## أكتر من بورتال في نفس الوقت

العملية بتتقفل على بوابة واحدة طول عمرها: `configFromEnv()` بتتنادى مرة واحدة في `src/local.ts`، و`TokenManager`
واحدة وprops واحدة، و`TrustedHosts` بتتبني من `props.portal` (فأي host تاني بيرجع `host_not_allowed`)، ومفيش أداة
من الـ31 فيها باراميتر portal أو profile. فالتعدد بيبقى عمليات: عملية لكل بوابة، كل واحدة باسم وبيئة وكريدنشالز
لوحدها، وصفر كود جديد.

```bash
claude mcp add portal-staging \
  --env ARCGIS_PORTAL_URL=https://gis-staging.example.com/portal \
  --env AUTH_MODE=token \
  --env ARCGIS_TOKEN=<توكن الستيج> \
  -- npx -y github:mahmoudamgad/arcgis-portal-hub#v0.10.0

claude mcp add portal-prod \
  --env ARCGIS_PORTAL_URL=https://gis.example.com/portal \
  --env AUTH_MODE=oauth \
  --env ARCGIS_CLIENT_ID=<client id بتاع تطبيق البرودكشن> \
  --env ARCGIS_OAUTH_PORT=8766 \
  -- npx -y github:mahmoudamgad/arcgis-portal-hub#v0.10.0
```

أو في `.mcp.json` بتاع المشروع؛ شوف [`mcp.json.example`](mcp.json.example). الكلاينت بيعرض أدوات كل سيرفر باسم
مركّب، زي `mcp__portal-staging__portal_item`. والتبديل بيبقى بذكر اسم السيرفر في الطلب، و`portal_whoami` أسرع
تأكيد إنك على البوابة الصح. و`/mcp` في Claude Code بيعرض السيرفرات وحالتها ويعمل reconnect بعد أي تغيير في الإعداد.

**خد بالك من ملفات البيئة في فولدر التشغيل.** السيرفر بيقرا `.dev.vars` و`.env` من فولدر التشغيل. لو سيرفر
البرودكشن ناقصه متغير، ممكن ياخده من ملف الستيج اللي في نفس الفولدر. حط كل المتغيرات اللي كل سيرفر محتاجها،
ومتشغّلوش من فولدر فيه ملف بورتال تاني.

نقل item من الستيج للبرودكشن: اقراه بـ`portal_item` `action=data`، وبعدها `portal_item_create` على البرودكشن بنفس
النوع والـdata (ولتطبيق Experience Builder ابعت `resources=[{name: "config/config.json", text: <الملف>}]`). للطبقات:
export بـGeoJSON أو CSV من الستيج، وبعدها `portal_publish` `action=from_file` بحد 5 ميجا نص؛ الأكبر بيطلع كـitem
الأول وبينشر بـ`item_id`. مفيش clone بين بوابتين، و`portal_batch` بينفّذ جوّه عملية واحدة بس. وصحّح أي layer URL في
الـJSON قبل ما تنشر.

ملف بيئة لكل بوابة؛ شوف [`.env.example`](.env.example).

## الكريدنشالز وكاش التوكن

- في إعداد السيرفر: توكن قصير المدة بس. ولو الإعداد ده مرفوع على git، يبقى التوكن مكشوف.
- `.dev.vars` للباسورد: gitignore بيمنعه، و`chmod 600`، ومتحطهوش في `mcp.json`.
- `oauth` أنضف حل لتعدد البورتالات: مفيش سر في أي ملف إعداد.
- ممنوع: توكن أو باسورد في README أو شات أو صورة أو issue.
- حساب البرودكشن ياخد أضيق دور ممكن، وميستخدمهوش سيرفر الستيج.

كاش الـOAuth في `~/.arcgis-web-mcp/tokens-<أول 16 حرف من sha256 للبورتال>.json`، ملف `0600` في فولدر `0700`،
وملف لكل بورتال. بيتكتب في وضع `oauth` بس؛ `token` و`password` مابيسيبوش حاجة على القرص. اللي بيبطّله: تغيير
`ARCGIS_PORTAL_URL` بصيغة مختلفة، أو رفض البوابة للـrefresh token، أو تغيير الباسورد، أو إلغاء تطبيق الـOAuth، أو
مسح الملف. وسخّنه بـ`portal_whoami` واحد على كل سيرفر بعد فتح الكلاينت، وخلّي `ARCGIS_OAUTH_PORT` مختلف لكل سيرفر
(8765 و8766) عشان تسجيل الدخول التفاعلي مايتعارضش.

## ضمانات الأمان

- التوكن مابيروحش في الـURL أبدًا: POST بيبعته في الـbody، وGET في هيدر `X-Esri-Authorization`، لأن الـURLs بتتكتب
  في اللوجات.
- التحويلات مش بتتتبع: كل طلب بـ`redirect: "manual"`، ورد SSO بيتوقف ويتقال، فالتوكن مابيتسربش لصفحة دخول.
- تنقية الأسرار: رسائل الخطأ والمعاينات بتتشال منها التوكنز، وأي حقل اسمه زي سر بيبقى `***`، والـURL في الخطأ
  بيبان من غير query.
- allowlist للـhosts قبل أي إرسال: البوابة، والـowning system، والسيرفرات الفيدرالية اللي البوابة بتقولها، وكل
  `ARCGIS_EXTRA_HOSTS`. أي host تاني بيترفض بالاسم.
- الحذف والاستبدال والمشاركة العامة وصرف الكريدتات بتوقف على `confirm_required` ومعاينة.
- كل كتابة بتتسجل سطر JSON: مين، وإيه، والنتيجة. من غير توكنز ومن غير وسائط النداء.
- على الـWorker: توكن KV مشفر بـAES-GCM، وحد 120 طلب في الدقيقة لكل مستخدم.

## الحدود المعروفة

- بوابة واحدة لكل عملية. اتنين يعني عمليتين.
- مفيش clone بين بوابتين؛ `portal_item_clone` جوّه البوابة بس.
- توكن وضع `token` مابيتجددش من السيرفر.
- رفع الملفات الثنائية عبر `portal_rest` بـbase64؛ مفيش قراءة من الديسك.
- مفيش إعادة تحميل للإعدادات: تغيير env محتاج restart أو reconnect.
- داشبورد على بناء مش موجود في جدول سكيما الشارتس بيترفض بالاسم، بدل ما يكتب سكيما البوابة ماتقراهاش.
- ArcGIS Online وEnterprise مش نسخة من بعض؛ سيناريو بيشتغل على واحد ممكن يحتاج تغيير على التاني.

## الملفات في الفولدر

- [`README.md`](README.md) — الدليل بالإنجليزي.
- [`README.ar.md`](README.ar.md) — الدليل ده.
- [`.env.example`](.env.example) — ملف بيئة لبورتال واحد. انسخه مرة لكل بوابة.
- [`mcp.json.example`](mcp.json.example) — بورتالين مسجلين كسيرفرين.
