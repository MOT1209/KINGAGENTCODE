# AGENT.md — تعليمات الوكيل لمشروع KingAgent

## ⚠️ أولاً — قواعد إلزامية قبل أي عمل

1. **راجع المشروع أولاً.** قبل أي تعديل أو اقتراح، اقرأ هذا الملف، ثم `README.md`، ثم `docs/ARCHITECTURE.md` و`docs/IMPLEMENTATION_ROADMAP.md` (الحالة الحالية والخطوة التالية). شغّل `git status` و`git log --oneline -5` لتعرف حالة الشجرة، وافتح الملفات التي ستعدّلها وما يستدعيها قبل أن تغيّرها. لا تفترض شيئاً لم تتحقق منه في الكود.
2. **تكلّم مع المستخدم بالعربية دائماً.** كل الردود والشروحات والأسئلة والتقارير الموجّهة للمستخدم تكون بالعربية، مهما كانت لغة الطلب أو لغة الكود. أسماء الملفات والأوامر والكود تبقى كما هي، والتعليقات داخل الكود ورسائل الـ commit والوثائق التقنية في `docs/` تبقى بالإنجليزية كما هو متّبع في المشروع، إلا إذا طلب المستخدم غير ذلك.

---

## نظرة عامة

**KingAgent** تطبيق سطح مكتب (Electron + React + TypeScript) لويندوز 11، يفتح مستودعاً محلياً، ويخطط للتعديل بوكيل ذكاء اصطناعي، وينفّذه بموافقة المستخدم على كل تعديل وأمر، ثم يشغّل الاختبارات ويكتب تقريراً. يضم مساحة هندسة عكسية تعمل بـ **REA** (وحدة فرعية في `rea/`، رخصة MIT).

- **الرخصة:** KingAgent نفسه برمجية مملوكة لـ Alking.ai (جميع الحقوق محفوظة) — انظر `LICENSE`. لا تُضِف كوداً منسوخاً من مصادر رخصتها غير متوافقة، وحدّث `docs/THIRD_PARTY_LICENSES.md` عند إضافة أي اعتمادية. المكوّنات الخارجية مثل REA تحتفظ برخصها.

- المستودع: <https://github.com/MOT1209/KINGAGENTCODE> — الفرع الرئيسي `main`.
- التطبيق: `apps/kingagent` (electron-vite، React 19، TypeScript 6، vitest، Electron 45).
- الإصدار الحالي: انظر `apps/kingagent/package.json`.

## بنية المشروع

| المسار | المحتوى |
|---|---|
| `apps/kingagent/src/main/` | العملية الرئيسية: `index.ts` (الإقلاع)، `ipc.ts` (قنوات IPC والتحقق من المدخلات)، `settings.ts` (الإعدادات وتشفير المفاتيح بـ DPAPI)، `sessions.ts`، `approvals.ts`، `terminal.ts`، `git.ts` (حالة، فروع، push، رابط طلب الدمج)، `attachments.ts` (مدخلات صندوق الرسائل: `/` `@` `$` `#` والصور)، `mcp/`، `files/` (قراءة PDF وOffice في worker)، `orchestrator/` (تعدد الوكلاء)، `remote/` (التحكم من الهاتف) |
| `apps/kingagent/src/main/agent/` | حلقة الوكيل (`manager.ts`)، الأدوات (`tools.ts`)، موجّه النظام |
| `apps/kingagent/src/main/agent/providers/` | مزوّدو النماذج: `anthropic`، `openaiCompatible`، `openaiResponses`، `freellmapi`، `opencode` (Zen/Go)، `claudeCli`، `acp` |
| `apps/kingagent/src/main/modelDiscovery.ts` | اكتشاف النماذج، ذاكرة الكتالوج، اختبارات الاتصال/النموذج/الأدوات |
| `apps/kingagent/src/shared/` | أنواع وثوابت مشتركة: `types.ts`، `providerCatalog.ts`، `modelCatalog.ts`، `opencode.ts`، `freellmapi.ts` |
| `apps/kingagent/src/preload/` | جسر `window.king` الآمن للواجهة |
| `apps/kingagent/src/renderer/src/` | واجهة React (منها `composer.tsx` و`modelPicker.tsx` و`remoteSettings.tsx`) |
| `apps/kingagent/src/renderer/remote/` + `remote.html` | صفحة الهاتف التي يقدّمها خادم التحكم عن بُعد |
| `apps/kingagent/tests/` | اختبارات vitest (`*.live.test.ts` اختيارية وتحتاج متغيرات بيئة) |
| `docs/` | الوثائق وتقارير البوابات |
| `rea/` | وحدة REA الفرعية — **لا تعدّلها ولا تحذفها** |

## الأوامر (من داخل `apps/kingagent`)

```powershell
npm ci                      # تثبيت الاعتماديات
npm run dev                 # تشغيل التطبيق للتطوير
npm run typecheck           # فحص الأنواع
npm run lint                # ESLint (لا يُستخدم Prettier في المشروع)
npm test                    # كل الاختبارات (الحيّة تُتخطّى تلقائياً)
npm run build               # بناء الإنتاج
$env:KINGAGENT_REA_TEST="1"; npx vitest run tests/rea.runtime.test.ts   # اختبار REA الحقيقي
npm run dist:win            # بناء المثبّت (فقط عند الطلب؛ يستخدم electron-builder.config.cjs)
```

الاختبارات الحيّة اختيارية: `KINGAGENT_LIVE_OPENCODE=1` أو `KINGAGENT_LIVE_OPENCODE_KEY`، `KINGAGENT_LIVE_FREELLMAPI_URL`/`_KEY`، `KINGAGENT_LIVE_KIND`/`_MODEL`/`_KEY`/`_BASEURL`.

## قواعد العمل

- **لا تُعِد بناء التطبيق من الصفر**، ولا تستبدل REA أو تزيلها، ولا تكرّر تنفيذ مزوّد موجود بلا داعٍ.
- **لا commit ولا push ولا إصدار ولا تغيير رقم الإصدار** إلا بطلب صريح من المستخدم. إن كنت على `main` وطُلب commit فأنشئ فرعاً أولاً.
- لا تلمس التغييرات غير الملتزمة التي لم تصنعها أنت (مثل تعديلات قائمة في `.github/workflows/`) ولا تُدخلها في commits.
- حافظ على إعدادات المستخدم وجلساته المحفوظة؛ أي تغيير في شكل الإعدادات يحتاج ترحيلاً في `settings.ts` واختباراً.
- تجنّب إضافة اعتماديات جديدة إلا للضرورة.
- لا تكتب كتالوجات نماذج وهمية ولا نقاط نهاية API مخترعة؛ اعتمد على الوثائق الرسمية أو استجابات حقيقية. إن لم تكن هناك API موثّقة فأبلغ بالقيد بدل تنفيذ تكامل خيالي.

## الأمان (إلزامي)

- **المفاتيح لا تغادر العملية الرئيسية**: تُشفّر بـ DPAPI عبر `SettingsStore`، والواجهة ترى `hasSecret` فقط. لا تطبع مفتاحاً في سجل أو خطأ أو واجهة.
- **المفتاح يُرسل فقط إلى عنوان القاعدة المحفوظ** (`keyForDraft` / `freeLlmKeyFor`).
- **كل طلب يحمل مفتاحاً يستخدم `redirect: "manual"`** — `fetch` في Node يحتفظ بـ `x-api-key` و`api-key` عند إعادة التوجيه.
- تحقّق من كل بيانات خارجية قبل استخدامها (كتالوجات، ملفات الذاكرة المؤقتة، مدخلات IPC عبر `parseProviderDraft`).
- عناوين OpenCode مقيّدة بـ `https://opencode.ai` وبمسار الخدمة (`validateOpenCodeApiRoot`).
- لا تغيّر إعدادات أمان Electron (contextIsolation، sandbox…) دون سبب موثّق.
- **التحكم عن بُعد:** أي قناة IPC جديدة لا تصل للهاتف إلا إذا أُضيفت صراحةً إلى `REMOTE_METHODS` في `remote/rpc.ts` مع نطاق (scope) واختبار. لا تُضِف للهاتف الإعدادات أو المفاتيح أو الطرفية أو Git.

## قواعد النماذج والتسعير

- لا تصنّف نموذجاً «مجانياً» من اسمه أبداً. الفئات: Free، Free tier، Trial، Paid، Unknown — وكلها تحتاج دليلاً من المزوّد، والافتراضي Unknown.
- لا تختر نموذجاً تلقائياً لم يُتحقق منه، واحترم اختيار المستخدم الحالي.
- اختبارات النموذج والأدوات تُنفَّذ فقط بعد نقرة المستخدم، وبطلب واحد صغير.

## التحقق قبل إعلان الإنجاز

1. `npm run typecheck` بلا أخطاء.
2. `npm run lint` بلا أخطاء، و`npm test` بلا إخفاقات، مع ذكر الأعداد (نجح/تُخطّي/فشل).
3. `npm run build` ينجح عند تعديل كود التطبيق.
4. أضف أو حدّث اختبارات لكل سلوك جديد أو إصلاح.
5. **لا تدّعِ نجاحاً بلا تنفيذ فعلي**، ولا تقدّم الاختبارات الوهمية (mock) على أنها تحقق حيّ من API. ما لم يُختبر يُذكر صراحةً على أنه BLOCKED أو NOT TESTED مع السبب.
6. حدّث الوثائق المعنية في `docs/` (والقيود في `docs/KNOWN_LIMITATIONS.md`).

## مراجع مهمة

- `docs/ARCHITECTURE.md` — البنية والقرارات.
- `docs/MODEL_DISCOVERY.md` — اكتشاف النماذج والاختبارات الموحّدة.
- `docs/OPENCODE.md` — مزوّدا OpenCode Zen وGo.
- `docs/FREELLMAPI.md` — مزوّد FreeLLMAPI.
- `docs/SECURITY_REVIEW.md` و`docs/KNOWN_LIMITATIONS.md`.
- `docs/IMPLEMENTATION_ROADMAP.md` — المراحل المنجزة والخطوة التالية.
- `docs/REMOTE_CONTROL_PLAN.md` — التحكم من الهاتف والويب.
- `docs/MULTI_AGENT.md` و`docs/FILE_INTELLIGENCE.md`.
