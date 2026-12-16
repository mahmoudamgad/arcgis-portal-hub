# ArcGIS Web MCP — تشغيل محلي على جهازك (stdio)

سيرفر MCP بيدّي Claude Code أو VS Code أو أي MCP client أدوات ArcGIS: بحث، استعلام وتعديل الطبقات، نشر خدمات، إنشاء خرائط وDashboards وExperience Builder وStoryMaps، مجموعات، و`portal_rest` لأي طلب REST (31 أداة و4 prompts).

**المسار الأساسي في النسخة دي: تشغيل محلي على نفس الجهاز اللي شايف البوابة، من غير Cloudflare ولا Worker.** ده مناسب لو البوابة داخلية أو خلف VPN.

مقارنة تفصيلية بأدوات MCP تانية للـArcGIS، ومعاها القايمة الموحّدة المقترحة: [docs/arcgis-tools-comparison.md](docs/arcgis-tools-comparison.md).

---

## 1) إيه اللي اتضاف/اتغيّر

| التغيير | التفاصيل |
|---|---|
| **مدخل محلي (جديد)** | `src/local.ts` + `src/local/auth.ts` + `src/local/env.ts`: نفس الأدوات على stdio بدون Cloudflare، مع تسجيل دخول للبورتال وتجديد تلقائي للتوكن |
| **أمر بناء** | `npm run build:local` بيعمل `dist/local.mjs` (ملف واحد، Node 22، من غير تثبيت حزم إضافية) |
| **مصادقة محلية** | `AUTH_MODE=password` (افتراضي، `generateToken`)، أو `token` (توكن جاهز)، أو `oauth` (authorization code + PKCE بمتصفح وكول باك على localhost) |
| **تجديد التوكن** | قبل كل طلب لو التوكن قرب ينتهي، ومع أي رد بكود `498` بيعيد الدخول ويعيد المحاولة مرة واحدة |
| **مسارات Cloudflare** | لسه موجودة، بس بقت الخيار التاني (لو البوابة متاحة من الإنترنت) |
| `ARCGIS_PORTAL_URL` | متغيّر بيئة في الحالتين، مش ثابت في الكود |
| بيانات شخصية | اتشالت من الكود والصفحات و`.mcp.json` (الاسم، الإيميل، واتساب، البورتفوليو، الصورة) |
| KV namespace | الـ`id` اللي كان متسجل اتشال، فأول نشر على Cloudflare بيعمل namespace في حسابك |
| نموذج التواصل | بقى اختياري (Resend مش مطلوب) |

> الترخيص: **MIT** — شوف ملف [LICENSE](LICENSE). ArcGIS وArcGIS Online وArcGIS Enterprise علامات تجارية لـEsri، والمشروع ده مش تابع لها ولا معتمد منها.

---

## 2) المتطلبات

- **Node.js 22 أو أحدث** (النسخة اللي اتجرّب عليها: 22.24). على Node أقدم من كده السيرفر **بيرفض يشتغل** وبيطبع رسالة واضحة على stderr وبيرجع بكود خطأ، بدل ما يفضل معلّق من غير ما يقول حاجة.
- **حساب ArcGIS** على البورتال، بصلاحية تنشر محتوى (Publisher أو أعلى) لو هتستخدم أدوات الكتابة.
- الجهاز لازم يكون **شايف البورتال** (نفس الشبكة أو VPN). مفيش أي حاجة على الإنترنت مطلوبة.

---

## 3) التشغيل المحلي خطوة بخطوة

### 3.1 التثبيت والبناء

```bash
cd arcgis-web-mcp-portal
npm ci
npm run build:local      # ينتج dist/local.mjs
```

### 3.2 الإعداد

```bash
cp .dev.vars.example .dev.vars
```

عدّل `.dev.vars` (السيرفر المحلي بيقرا `.dev.vars` و`.env` من مجلد المشروع، ومتغيرات البيئة بتغلب الملف):

```env
ARCGIS_PORTAL_URL=https://gis.example.com/portal

# الخيار الافتراضي: يوزر وباسورد
AUTH_MODE=password
ARCGIS_USERNAME=your_username
ARCGIS_PASSWORD=your_password
```

- `ARCGIS_PORTAL_URL` من غير `/sharing/rest` ومن غير `/` في الآخر. أمثلة: `https://www.arcgis.com` أو `https://gis.example.com/portal`.
- `ARCGIS_REFERER` (اختياري): الـreferer اللي بيتبعت مع `generateToken`، الافتراضي `http://localhost:3000`. بعض البوابات بتتحقق منه، فخليه رابط منطقي.
- `ARCGIS_TOKEN_EXPIRATION` (اختياري): مدة التوكن بالدقايق، الافتراضي 120.

### 3.3 طرق الدخول التلاتة

**(أ) `AUTH_MODE=password` (الافتراضي والأسهل)**

السيرفر بينادي:

```
POST {portal}/sharing/rest/generateToken
  username, password, client=referer, referer=<ARCGIS_REFERER>, expiration=<دقايق>, f=json
```

ويستخدم التوكن في كل الطلبات، ويجدده قبل انتهائه بدقيقتين (أو فورًا لو البورتال رد `498`). مفيش متصفح ومفيش OAuth app.

مسار `generateToken` مش متركّب من رابط البورتال: السيرفر بيقرا `GET {portal}/sharing/rest/info` وبيستخدم `authInfo.tokenServicesUrl` اللي البورتال نفسه بيعلنه، لأن البورتال الفيدرالي ممكن يكون token service بتاعه على هوست الـowning system مش على هوست البورتال. لو `/info` مش رادّ، بيرجع للمسار التقليدي `{portal}/sharing/rest/generateToken`. ولو الهوست مختلف، السيرفر بيطبع سطر على stderr يقول إن اليوزر/الباسورد رايحين هناك، وده اللي البورتال نفسه بيوجّه له.

**(ب) `AUTH_MODE=token`**

```env
AUTH_MODE=token
ARCGIS_TOKEN=...
```

توكن جاهز من البورتال. مفيد لو عندك توكن من تطبيق تاني، بس **مش بيتجدد**: لما ينتهي، السيرفر بيرجع خطأ واضح يقولك هات توكن جديد.

**(ج) `AUTH_MODE=oauth`**

```env
AUTH_MODE=oauth
ARCGIS_CLIENT_ID=...
# ARCGIS_CLIENT_SECRET=...        اختياري لو التطبيق Confidential
ARCGIS_OAUTH_PORT=8765            اختياري
```

- لازم تعمل تطبيق OAuth في البورتال وتحط **Redirect URI**: `http://localhost:8765/callback`.
- أول تشغيل بيفتح المتصفح على صفحة دخول ArcGIS (ولو مقدرش، بيطبع الرابط على stderr)، ويستقبل الكود على localhost.
- التوكنات بتتخزن في `~/.arcgis-web-mcp/tokens-<hash>.json` بصلاحية 600، وبتتجدد بالـrefresh token بعد كده بدون متصفح.

**حدود مسار اليوزر/باسورد** (لازم تعرفها قبل ما تختاره):

- **مش هيشتغل** لو الحساب بيدخل عن طريق **SSO / Enterprise logins** (SAML، LDAP، OpenID Connect) أو عليه **2FA**، لأن `generateToken` بيرفض الحسابات دي.
- **مش هيشتغل** لو الأدمن قافل **token generation** للـOrganization.
- الباسورد بيتقرا من ملف الإعداد على جهازك، فخلي صلاحيات الملف مقفولة (`chmod 600 .dev.vars`) وما ترفعوش على git (`.gitignore` شايله).

**(د) أنهي وضع تختار؟ - `AUTH_MODE=token` هو المستند**

**الافتراضي المستند في النسخة دي هو `AUTH_MODE=token`**، لسببين: هو الوحيد اللي بيعدّي SSO/MFA/قفل توليد التوكنات، وهو الوحيد اللي مش بيحتاج تحط باسورد في أي ملف.

إزاي تجيب التوكن:

```bash
# من البورتال نفسه (نفس النداء اللي السيرفر بيعمله في وضع الباسورد)
curl -s "https://gis.example.com/portal/sharing/rest/generateToken"   -d "username=YOUR_USER&password=YOUR_PASSWORD&client=referer&referer=http://localhost:3000&expiration=120&f=json"
# الرد فيه "token": "..."
```

أو من صفحة التوكن في البورتال (Profile → Security → Generate Token)، وتحطه في `ARCGIS_TOKEN`.

> **تحذير صريح:** وضع الباسورد (`AUTH_MODE=password`) بيكتب السر **plain text** جوه ملف العميل (`~/.claude.json` أو `.mcp.json`) لو حطيت `ARCGIS_PASSWORD` هناك، لأن العميل بيحفظ إعدادات السيرفر كـJSON عادي من غير تشفير. لو استخدمت وضع الباسورد، سيبه في `.dev.vars` بس (مش في ملف العميل) وخلي صلاحياته `600`، وما ترفعش أي ملف فيه سر على git. وضع `token` بيحل ده لأن اللي بيتحفظ هو توكن قصير المدة تقدر تلغيه من البورتال.

### 3.4 التسجيل في العميل

**Claude Code:**

```bash
claude mcp add arcgis -- node /absolute/path/arcgis-web-mcp-portal/dist/local.mjs
```

**VS Code** — الملف `.vscode/mcp.json` في المشروع جاهز:

```json
{
  "servers": {
    "arcgis": {
      "type": "stdio",
      "command": "node",
      "args": ["${workspaceFolder}/dist/local.mjs"]
    }
  }
}
```

لو عايز تحدد الإعدادات من ملف العميل بدل `.dev.vars`:

```json
{
  "servers": {
    "arcgis": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/arcgis-web-mcp-portal/dist/local.mjs"],
      "env": {
        "ARCGIS_PORTAL_URL": "https://gis.example.com/portal",
        "AUTH_MODE": "password",
        "ARCGIS_USERNAME": "your_username",
        "ARCGIS_PASSWORD": "your_password"
      }
    }
  }
}
```

**Claude Desktop / Cursor / Windsurf:**

```json
{
  "mcpServers": {
    "arcgis": {
      "command": "node",
      "args": ["/absolute/path/arcgis-web-mcp-portal/dist/local.mjs"]
    }
  }
}
```

> الإعدادات في ملف العميل بتظهر في ملف نصي عادي. لو مش عايز الباسورد هناك، سيبه في `.dev.vars` جوه مجلد المشروع.

### 3.5 التأكد إنه شغال

1. من داخل العميل: نادي `portal_whoami`. لازم ترجع اسم المستخدم والـrole والـOrganization.
2. من غير عميل، اختبار كامل على بورتال وهمي (مش محتاج أي حساب):

   ```bash
   node scripts/local-smoke.mjs
   ```

   بيعمل بورتال mock، ويشغّل `dist/local.mjs`، ويتكلم معاه MCP، ويتأكد من: handshake، 31 أداة، `portal_whoami`، `portal_search`، و`generateToken` بالـreferer الصح.

3. لو الدخول فشل، السبب بيظهر في log العميل (stderr) وفي رد أول أداة بتستخدم البورتال.

---

## 4) التشغيل بـ npx (من غير clone ولا build)

مش محتاج تنزّل الريبو ولا تبنيه. `npx` بيجيب الحزمة من GitHub ويشغّل الباينري المبني `dist/local.mjs` على طول:

```bash
npx -y github:mahmoudamgad/arcgis-portal-hub
```

`npx` بياخد من فرع `main`. لو عايز تجرّب فرع تاني، زوّد `#اسم-الفرع` في الآخر:

```bash
npx -y github:mahmoudamgad/arcgis-portal-hub#feat/npx
```

### 4.1 الإعداد مع npx

`npx` بيشتغل من غير مجلد مشروع، فمفيش `.dev.vars` جنبه. الإعدادات بتيجي من متغيرات البيئة:

```bash
ARCGIS_PORTAL_URL=https://gis.example.com/portal \
AUTH_MODE=password \
ARCGIS_USERNAME=your_username \
ARCGIS_PASSWORD=your_password \
npx -y github:mahmoudamgad/arcgis-portal-hub
```

أو من ملف العميل:

```json
{
  "mcpServers": {
    "arcgis": {
      "command": "npx",
      "args": ["-y", "github:mahmoudamgad/arcgis-portal-hub"],
      "env": {
        "ARCGIS_PORTAL_URL": "https://gis.example.com/portal",
        "AUTH_MODE": "password",
        "ARCGIS_USERNAME": "your_username",
        "ARCGIS_PASSWORD": "your_password"
      }
    }
  }
}
```

**Claude Code:**

```bash
# macOS / Linux
claude mcp add -s user arcgis \
  --env ARCGIS_PORTAL_URL=https://gis.example.com/portal \
  --env AUTH_MODE=token \
  --env ARCGIS_TOKEN=your_token \
  -- npx -y github:mahmoudamgad/arcgis-portal-hub
```

```bat
:: Windows (cmd) - لازم cmd /c قبل npx
claude mcp add -s user arcgis ^
  --env ARCGIS_PORTAL_URL=https://gis.example.com/portal ^
  --env AUTH_MODE=token ^
  --env ARCGIS_TOKEN=your_token ^
  -- cmd /c npx -y github:mahmoudamgad/arcgis-portal-hub
```

- `-s user`: يسجّل السيرفر على مستوى المستخدم (متاح في كل المشاريع). من غيرها Claude Code بيسجله في المشروع الحالي بس، ولو شغّلت من مجلد تاني مش هتلاقيه.
- على Windows لازم `cmd /c` قبل `npx`، لأن `npx` بيطلع `.cmd` وClaude Code بينفّذ الأمر مباشرة.

### 4.2 ملاحظات

- بيحتاج **Node.js 22 أو أحدث**.
- أول تشغيل بينزّل الحزمة (حوالي 2MB) وبيخزّنها في كاش `npx`، فالمرات اللي بعدها أسرع.
- اسم الباينري `arcgis-portal-hub`. لو ثبّتت الحزمة: `npx arcgis-portal-hub` أو `node_modules/.bin/arcgis-portal-hub`.
- الحزمة منشورة على npm باسم `arcgis-web-mcp`: `npx -y arcgis-web-mcp@0.10.0` بيشغّل نفس الملف من غير clone ومن غير build. ثبّت النسخة بالرقم بدل `latest`، والباينري `arcgis-portal-hub` لسه شغال زي ما هو.
- جهاز من غير إنترنت خالص، أو تشغيل في Docker: [docs/offline/README.md](docs/offline/README.md).
- مفيش build على جهازك: `dist/local.mjs` متتبَّع في الريبو وجاهز.
- `npm pack` بيضمّن `dist/local.mjs` والـREADMEs و`.dev.vars.example` بس (قايمة `files` في `package.json`)، فالحزمة صغيرة.
- لو شغّلت الباينري من جوه مجلد فيه `.dev.vars` أو `.env`، السيرفر بيقراهم زي العادي.

### 4.3 أول تشغيل ومهلة العميل

أول `npx` بيـclone الريبو ويبني الحزمة: في القياس هنا أخد **~85 ثانية**. Claude Code بيستنى افتراضيًا **30 ثانية** على تشغيل سيرفر MCP، فممكن يعتبر السيرفر فشل في أول مرة وهو شغال عادي.

الحل (واحد من الاتنين):

1. **سخّن الكاش مرة لوحدك** قبل ما تضيفه للعميل:
   ```bash
   npx -y github:mahmoudamgad/arcgis-portal-hub --version   # أو شغّله وقفله بـ Ctrl+C
   ```
   بعد كده التشغيل من الكاش بيبقى في حدود ثانية.
2. **زوّد المهلة** لو العميل بيسمح: `MCP_TIMEOUT=120000` (بالميلي ثانية) في بيئة Claude Code، أو في إعداد العميل لو فيه خيار timeout.

ولو لسه بيبطّل: شغّل `npx` من التيرمنال الأول، وبعد ما يتأكد إنه بيعمل handshake، ضيفه للعميل.

---

## 5) المسار التاني: Cloudflare Worker (لو البوابة متاحة من الإنترنت)

Cloudflare Worker مش بيوصل شبكة داخلية أو VPN، فالمسار ده للبوابات المنشورة على الإنترنت بس.

```bash
npm ci
npx wrangler login
# عدّل wrangler.jsonc: ARCGIS_PORTAL_URL لبورتالك، و AUTH_MODE (oauth أو password)
npx wrangler secret put ARCGIS_CLIENT_ID        # لو AUTH_MODE=oauth
npx wrangler secret put COOKIE_ENCRYPTION_KEY   # لو AUTH_MODE=oauth
npx wrangler secret put ARCGIS_USERNAME         # لو AUTH_MODE=password
npx wrangler secret put ARCGIS_PASSWORD         # لو AUTH_MODE=password
npx wrangler secret put MCP_ACCESS_KEY          # لو AUTH_MODE=password
npx wrangler deploy
```

- أول نشر بيعمل KV namespace جديد (`OAUTH_KV`) في حسابك، لأن الـ`id` اتشال من `wrangler.jsonc`.
- في وضع `oauth` لازم تسجّل Redirect URI في تطبيق ArcGIS: `https://<worker>/callback`.
- في وضع `password` الـWorker بيستخدم حساب واحد ثابت، وصفحة الموافقة بتطلب `MCP_ACCESS_KEY` بدل تسجيل الدخول.
- الربط: `claude mcp add --transport http arcgis https://<worker>/mcp`.

حدود وضع `password` على Cloudflare هي نفسها المذكورة فوق (SSO/2FA وtoken generation)، وكمان كل الـclients بيشغلوا بنفس الحساب.

---

## 6) اللي محتاج حساباتك

| الحاجة | مين يعملها | ملاحظات |
|---|---|---|
| `ARCGIS_PORTAL_URL` + يوزر/باسورد | أنت | للوضع المحلي، في `.dev.vars` |
| تطبيق OAuth + Redirect URI | أنت أو أدمن البوابة | لو اخترت `AUTH_MODE=oauth` (محلي: `http://localhost:8765/callback`) |
| السماح بـtoken generation | أدمن البوابة | مطلوب لوضع password |
| صلاحيات النشر على البورتال | أدمن البوابة | Publisher أو أعلى لأدوات النشر والتعديل |
| حساب Cloudflare + `wrangler login` | أنت | للمسار التاني بس |

---

## 7) مشاكل شائعة

| اللي بيظهر | السبب والحل |
|---|---|
| `Unable to generate token` | يوزر/باسورد غلط، أو الحساب على SSO/2FA، أو token generation مقفول، أو الـreferer مرفوض |
| الرد `"auth": "sso"` (أو رسالة عن صفحة دخول بدل JSON) | البوابة ورا Identity Provider: الرد HTML صفحة login مش JSON. استخدم `AUTH_MODE=token` أو `oauth` |
| الرد `"auth": "mfa"` | الحساب عنده تحقق بخطوتين و`generateToken` بيرفضه. استخدم `AUTH_MODE=token` |
| الرد `"auth": "token_disabled"` | الأدمن قافل توليد التوكنات للـOrganization. توكن من مصدر تاني أو OAuth app |
| الخطأ بقى فيه URL وstatus وcontent-type وأول 500 حرف من الرد | ده مقصود: بيوريك بالظبط أي هوست وأي رد رفض الطلب (من غير أي توكن) |
| السيرفر بيهنج ومفيش أي مخرجات | غالبًا Node أقدم من 22. `node -v`، وحدّث Node |
| `claude mcp add` بيسجّل السيرفر في مشروع واحد بس | زوّد `-s user` |
| على Windows الأمر بيفشل من غير رسالة | زوّد `cmd /c` قبل `npx` |

**عن تصنيف المصادقة (`auth`):** كل أداة — و`portal_rest` زيها — بتوقّع الطلب بتوكن الجلسة اللي السيرفر عمله بنفسه، مش بتوكن بتبعته إنت، فمش ممكن تحاكي `498`/`403` من ناحية المتصل. الحقل `auth` بيظهر لما البورتال نفسه يرد بالحالة دي (SSO / MFA / token generation مقفول)، والتصنيف متغطّي باختبارات `test/arcgis-errors.test.ts` و`test/scrub.test.ts`.
| `code 498` متكرر | التوكن بينتهي بسرعة أو الحساب بيبطله. قلّل `ARCGIS_TOKEN_EXPIRATION` أو استخدم `AUTH_MODE=oauth` |
| `missing_credentials` | `ARCGIS_USERNAME`/`ARCGIS_PASSWORD` مش موجودين في البيئة ولا في `.dev.vars` |
| السيرفر بيقف فورًا | شوف stderr: غالبًا `AUTH_MODE` غلط أو `ARCGIS_PORTAL_URL` مش قابل للوصول |
| الأدوات بترجع `subrequest_limit` | النداء الواحد بيتخطى 50 طلب لـArcGIS (`MAX_SUBREQUESTS`)، قسّم الشغل |
| الشهادة مش موثوقة (سيرفر داخلي) | ضيف الـCA: `NODE_EXTRA_CA_CERTS=/path/ca.pem node dist/local.mjs` |
| الـWorker مش بيوصل البوابة | متوقع: البوابة داخلية. استخدم التشغيل المحلي |

---

## 8) بروفايل البورتال: من أين تأتي أرقام النسخ

كل أداة تبني تطبيق (Dashboard أو Experience Builder) بتقرا **بروفايل البورتال** مرة واحدة في النداء، ومش بتستخدم أي رقم نسخة ثابت في الكود:

| اللي بيتقرا | من فين | لو مش متاح |
|---|---|---|
| نسخة البورتال | `currentVersion` من `/sharing/rest/portals/self` | — |
| بناء Dashboards | صفحة `<portal>/apps/dashboards/` → ملف `assets/nickel-<build>.js` → `buildVersion` | جدول التوافق حسب نسخة البورتال |
| نسخة Experience Builder | `<portal>/apps/experiencebuilder/`، وبعده `config.json`، `manifest.json`، `info/manifest.json`، `experience/config.json`، واسم سكربت فيه نسخة | جدول التوافق حسب نسخة البورتال |
| schema الـchart | مشتق من بناء الداشبورد: 4.x → `25.0.0`، 5.x → `25.1.0` | — |

جدول التوافق (Enterprise → Dashboards + ExB) موجود في `src/tools/portal_app/profile.ts`: 10.9.1 → 4.20/1.5، 11.5 → 4.32/1.17، 12.0 → 5.0/1.18، 12.1 → 5.0/1.20، 12.2 → 5.1/1.21، وصفوف بينها. الاقتران Enterprise→ExB هو اقتران Esri المنشور، وبناء الداشبورد هو اللي البورتال نفسه بيعلنه.

كل رد من `portal_app` (داشبورد أو experience) بقى فيه بلوك:

```json
"portal_profile": {
  "version": "11.5", "urlKey": "gis_staging", "host": "gis.example.com",
  "dashboards": {"version": "4.32.0", "estimated": false, "source": "https://.../assets/nickel-4.32.0.js"},
  "exb": {"version": "1.17.0", "estimated": false, "source": "compatibility table for 11.5"},
  "chart": {"version": "25.0.0", "estimated": false},
  "source": ["portals/self", "..."]
}
```

`estimated: true` معناها إن الرقم مش مقروء من البورتال لكن مشتق من نسخته (أو إن النسخة نفسها مش معروفة)، وبيظهر معاها `note` بالسبب. افتح التطبيق مرة في الـbuilder لو عايز تتأكد إنه قبل العنصر.

---

## 9) الأدوات: 31 أداة، وكل واحدة بتغطي إيه من قايمة الـ31

الجدول ده فيه الـ31 أداة اللي السيرفر بيعرضها دلوقتي:

| الأداة | بتعمل إيه |
|---|---|
| `portal_whoami` | مين المتصل ودوره ومؤسسته وصلاحياته |
| `portal_search` | بحث في المحتوى بنص أو نوع أو مالك أو وسوم |
| `portal_item` | action: get / data / update / move / protect / unprotect / delete / dependencies / export / job_status / suggest_metadata |
| **`portal_item_create`** (جديد) | إنشاء item بأي نوع من JSON، مع كتابة resources في نفس النداء |
| **`portal_item_data_update`** (جديد) | كتابة JSON العنصر كامل (`/update` مع `text`) |
| **`portal_item_resources`** (جديد) | list / get / add / delete لملفات العنصر (منها `config/config.json` للـExB) |
| **`portal_item_clone`** (جديد) | نسخ item مع data وtypeKeywords وresources النصية |
| `portal_share` | مشاركة مع المؤسسة أو مجموعات أو العامة |
| `portal_folders` | عرض وإنشاء وحذف المجلدات |
| `portal_layer_read` | قراءة طبقة أو جدول وتغيير لا شيء: describe / query / count / stats / distinct / extent / attachments / related |
| `portal_layer` | تعديل الطبقة: add_field / delete_field / capabilities / renderer / labels / create_view / edit / calculate / truncate / append / المرفقات / Arcade — كل كتابة بتعرض preview قبل وبعد وبتتسجل في audit |
| `portal_publish` | نشر طبقة hosted: `action=from_file` (CSV/GeoJSON/عنصر مرفوع) أو `from_url` (ملف عام) أو `overwrite` (إعادة نشر فوق خدمة بنفس الاسم) أو `set_capabilities` (صلاحيات القراءة/الكتابة على الطبقة) |
| `portal_map` | إنشاء وتعديل web maps |
| `portal_app` | بناء Dashboard وExB وInstant Apps وStoryMaps وSurvey123 وField Maps وQuickCapture وHub |
| `portal_geoprocessing` | geoprocessing: services / describe / task / submit (بيأكد الأول ويرجّع job id) / status والنتيجة |
| `portal_geocode` | جيوكود وعكسي |
| `portal_geometry` | حسابات هندسية محلية بدون credits |
| `portal_groups` | إدارة المجموعات والأعضاء |
| `portal_audit` | تدقيق قراءة فقط: مشاركة عامة وطبقات قابلة للتعديل وcredits |
| `portal_solutions` | كتالوج ArcGIS Solutions |
| `portal_profile` | البورتال نفسه: نسخة Enterprise (rest/info)، بناء الـDashboards، وتوافق ExB |
| `portal_server` | خدمات ArcGIS Server وإدارتها: services / describe / status / start / stop / delete |
| `portal_survey123` | Survey123: create / publish / xlsform / info |
| `portal_rest` | أي طلب REST بتوكن المستخدم (الباب الخلفي) |
| **`portal_users`** (جديد) | list / search / get / update (دور، اسم، إيميل، تعطيل) / roles |
| **`portal_roles`** (جديد) | list / get / privileges / create / update / delete لأدوار مخصصة وصلاحياتها |
| `portal_batch` | حتى 10 نداءات في طلب واحد |
| **`portal_impact`** (جديد) | إيه اللي هيتكسر لو العنصر أو الطبقة أو الحقل اتغيّر: كل عنصر بيعتمد عليه، والدليل، وخطورة (will_break / will_degrade / informational) |
| **`portal_change`** (جديد) | تغيير حقل في طبقة hosted (alias / visible / editable / delete) بعد تقرير الأثر، ومعاه طريق رجوع |
| **`portal_health`** (جديد) | تقرير صحة البورتال: محتوى عام مش المفروض، طبقات قابلة للتعديل للعامة، قديم/مكسور/بيستهلك credits/مكرر، وعناصر صاحبها مشي — بنتيجة لكل محور |
| **`portal_recipe`** (جديد) | وصفة محفوظة: سلسلة نداءات بـplaceholders، تشوفها وتشغّلها بمعاملات؛ كل خطوة بتتأكد زي لو اتنادت لوحدها |

**تغطية قايمة الـ31:** كل اسم في القايمة النهائية بيتغطى إما بأداة مستقلة أو بـ action:

| اسم في القايمة | بيتغطى بـ |
|---|---|
| portal_whoami، portal_search، portal_share، portal_folders، portal_layer_read، portal_layer، portal_publish، portal_map، portal_app، portal_geocode، portal_geometry، portal_groups، portal_audit، portal_rest، portal_batch | الأدوات بنفس الاسم |
| portal_item_get / data_get / update / delete / move / thumbnail | `portal_item` بـ`action` (get, data, update, delete, move, thumbnail) |
| portal_item_create / data_update / resources / clone | **أدوات مستقلة جديدة** |
| portal_layer_describe | `portal_layer_read` بـ`action=describe` |
| portal_app_guide | `portal_app` بـ`action=templates` (دليل الأنواع والقوالب) |
| portal_dependencies | `portal_item` بـ`action=dependencies` (اللي بيستخدم العنصر واللي العنصر بيستخدمه) |
| portal_users | **أداة مستقلة جديدة** (list/search/get/update/roles) |
| portal_gp | `portal_geoprocessing` (services / describe / task / submit / status) |
| portal_item_thumbnail | `portal_item` بـ`action` مش بيغطي الصورة نفسها؛ لو محتاجها استخدم `portal_rest` |

**الصلاحيات والأدوار والمجموعات والمشاركة:** `portal_users` و`portal_roles` جداد، و`portal_groups` (search/get/create/update/delete/add_users/invite_users/remove_users) و`portal_share` (private/org/everyone + add_groups/remove_groups) موجودين بالفعل، فالتغطية كاملة ما عدا: حماية المجموعة كخيار صريح (بتتعمل بـ`update`)، و`collaborations` (اتسابت بره لأنها بتزامن مساحات تعاون بين بورتالات وبتاخد صلاحيات أدمن).

**اللي اتشال من عاصم وليه:** webhooks، logs، licenses، org settings، portaladmin services/machines/data stores، offboard، bulk reassign، portal_inventory، find_stale_items، scan_broken_references، export/import group content. كلها أدمن بحت أو تدقيق قديم، ومالهاش علاقة ببناء داشبوردات أو ExB أو إدارة صلاحيات. اللي بيفضل ناقص: **collaborations**.

**مش متغطي في الاتنين (فجوة حقيقية):** remap تلقائي لمصادر `config.json` بعد نسخ ExB (زي `WebExperience.upload` في ArcGIS API for Python). الأداة بتنسخ الـconfig كما هو، فلازم تعدّل `itemId`s يدويًا أو بـ`portal_item_resources`.

---

## 10) التحقق اللي اتعمل

```
npm ci                         -> 343 packages
npm run type-check             -> نجح بدون أخطاء
npm test                       -> 509 passed (57 ملف)
npm run build:local            -> dist/local.mjs (2.0 MB, Node 22)
node scripts/local-smoke.mjs   -> ALL CHECKS PASSED (22 فحص)
   initialize handshake
   tools/list -> 31 أداة (منها portal_app وportal_impact/portal_change/portal_health/portal_recipe)
   portal_whoami -> local_user / org_publisher / Local Org
   portal_search -> نتيجة من البورتال
   portal_item_create -> item جديد + resource مرفوع multipart بالـJSON سليم
   portal_item_data_update -> كتابة JSON العنصر
   portal_item_resources -> list وget للـconfig/config.json
   portal_item_clone -> نسخ data وtypeKeywords وresources
   portal_users -> list + تعيين دور
   portal_roles -> list + قراءة صلاحيات دور
   portal_publish from_file -> طبقة من CSV
   generateToken -> username, password, client=referer, referer=http://localhost:3000
   كل الطلبات بعدها -> token من الكاش
npx wrangler deploy --dry-run  -> Total Upload 1455.98 KiB / gzip 403.24 KiB (مسارات Cloudflare)
```

اللي **محتاج تجربة عندك**: الدخول على البورتال الحقيقي (يوزر/باسورد أو OAuth) وأول نداء `portal_whoami`، لأن ده محتاج حسابك وشبكتك.

---

## 11) هيكل المشروع

```
arcgis-web-mcp-portal/
├── src/
│   ├── local.ts              # مدخل التشغيل المحلي (stdio)
│   ├── local/
│   │   ├── auth.ts           # password / token / oauth + تجديد التوكن عند 498
│   │   └── env.ts            # قراءة .dev.vars و .env
│   ├── index.ts              # مسار Cloudflare Worker (OAuth provider + /mcp)
│   ├── arcgis.ts             # OAuth مع ArcGIS + طلبات REST + حماية الهوستات
│   ├── auth/                 # صفحات الموافقة والـcallback ووضع password للـWorker
│   ├── tools/                # 31 أداة MCP
│   └── pages/                # صفحة التوثيق العامة
├── scripts/local-smoke.mjs   # اختبار محلي كامل على بورتال وهمي
├── test/                     # 507 اختبار vitest
├── .mcp.json                 # إعداد stdio للعميل
├── wrangler.jsonc            # إعداد الـWorker (للمسار التاني)
└── .dev.vars.example         # نموذج الإعداد المحلي
```

---

## 12) أوامر سريعة

```bash
npm ci                       # تثبيت
npm run build:local          # بناء dist/local.mjs
node dist/local.mjs          # تشغيل مباشر (بيقرا .dev.vars)
npm run local                # تشغيل من المصدر بـtsx
node scripts/local-smoke.mjs # اختبار كامل بدون حساب
npm run type-check           # فحص الأنواع
npm test                     # الاختبارات
```

---

**تطوير وصيانة:** محمود أمجد.
