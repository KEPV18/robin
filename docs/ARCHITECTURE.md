# Robin — كيف يعمل الكود (خريطة المشروع)

> كُتب في 2026-12-18 من قراءة الكود الحالي في `~/.local/opt/robin-agent`، بما فيه التعديلات غير المحفوظة في git.

---

## 1. الصورة الكبيرة

Robin تطبيق سطح مكتب لمساعد صوتي (Electron). كل شيء يعمل على اللابتوب، ما عدا النماذج نفسها (Claude / Codex / OpenCode عبر أدوات الـ CLI الخاصة بها).

```
systemd (app-robin@autostart.service, Restart=on-failure)
  └─ ~/.local/bin/robin               ← المُشغِّل: يفتح السيرفر إن لم يكن يعمل ثم يفتح النافذة
       ├─ node server.mjs              ← سيرفر محلي 127.0.0.1:17170  (الواجهة + طابور المهام + SSE)
       │    └─ Hermes v1.0.4 "gateway run"  ← المحرّك (العقل)  127.0.0.1:8643
       │         ├─ plugins/model-providers/{claude-cli,codex-cli,opencode-cli,instinct}
       │         └─ plugins/robin_workspace  ← أداة Robin الوحيدة للسطح المكتب + hooks
       └─ Electron (desktop/electron/main.cjs)
            ├─ النافذة: يحمّل http://127.0.0.1:17170/  (public/*)
            ├─ voice.sh → voice.py     ← الميكروفون، Whisper، بصمة الصوت، الكلام (Kokoro)
            ├─ desktop.sock (UNIX)     ← المحرّك يطلب منه أفعال السطح المكتب
            ├─ WhatsApp / Gmail / YouTube Music / المواقع ← WebContentsView داخل النافذة
            └─ phone/remote.cjs        ← واجهة الآيفون، TLS على 17443
```

| من → إلى | القناة |
|---|---|
| الواجهة → السيرفر | HTTP: `POST /api/jobs`، ثم SSE `GET /api/jobs/:id/stream` |
| السيرفر → المحرّك | HTTP بمفتاح `gateway.key`: `/v1/runs`، `/v1/runs/:id/events`، `/approval`، `/stop` |
| المحرّك → Electron | `robin_workspace` يكتب سطر JSON في `desktop.sock`، و`main.cjs` يرد بسطر JSON |
| Electron ↔ الواجهة | `preload.cjs` (`window.robinDesktop`) و IPC محمي (يقبل فقط من الصفحة الرئيسية) |
| Electron ↔ voice.py | stdin/stdout، سطر JSON لكل رسالة |

---

## 2. رحلة طلب واحد (من الصوت إلى الرد)

1. **السمع** — `voice.py` يقرأ الميكروفون (PipeWire)، يقطّع الكلام (`Segment`، `SpeechGate`)، يحوّله نصاً بـ faster‑whisper `turbo` (على كرت RTX وهو على الكهرباء، على E‑cores وهو على البطارية — `hearing_model.py`)، يصحح الأسماء من `dictionary.json`، ويتحقق من صوت المالك (`voiceprint.py`). ثم يطبع `{"state":"command","text":...}`.
2. **main.cjs** يستقبل السطر. أوامر محلية تُنفَّذ فوراً بدون نموذج: «اقفلي المايك» (`MIC_OFF`)، «اسكتي» (`QUIET`)، أوامر التنقّل بين التبويبات (`navigation()` في workspace.cjs). الباقي يُرسل للواجهة كـ `command`.
3. **bridge.js** (في الواجهة) يقرر:
   - أوامر الموسيقى، «ابعته» للمسودة المعروضة، أسئلة عن الفريق → تُعالج محلياً.
   - مهمة قصيرة (رسالة/واتساب) → Robin نفسه (`ownHands` في assistant.js).
   - مهمة عمل → مساعد باسم (Nova, Atlas, Echo…) في محادثة خاصة به (`assistant.isWork`، `public/team.js`).
   - رد على سؤال سأله مساعد → يرجع لنفس المساعد.
4. **POST /api/jobs** مع `sessionId` (المحادثة) و`worker` (`helper`/`instinct`).
5. **server.mjs** يضع المهمة في طابور: محادثات مختلفة تعمل بالتوازي (`MAX_PARALLEL = 5`)، وطلبات المحادثة الواحدة بالترتيب (lanes).
6. **runRobinJob**:
   - يقرأ `SOUL.md` من الملف الشخصي (الشخصية والقواعد).
   - `buildContext`: ذاكرة محلية (`memory.json`) + آخر المهام + «دليل» الأدوات التي نجحت في نفس المحادثة + فهرس المهارات.
   - لو المزوّد Codex والمهمة لمساعد وكبيرة (`needsPlan`) → Codex يكتب خطة كلامية فقط (`team.plan`، كل أدواته مقفولة، 25 ث حد أقصى)، وتُلصق بالطلب (`withPlan`). المساعد نفسه يعمل على Claude Sonnet (`WORKER`).
   - `startRun` → المحرّك.
7. **المحرّك (Hermes)** يدير حلقة النموذج والأدوات. hooks من `robin_workspace`:
   - `pre_llm_call / begin`: لو الطلب فيه أكثر من جزء → يفرض `todo_list` أولاً.
   - `pre_tool_call / guard`: يرفض أي أداة قبل الخطة (مرتين حد أقصى حتى لا يعلق)، ويعرض الأمر في التيرمنال على الشاشة، ويطلب موافقة على كل شيء لو المزوّد Instinct.
   - `post_tool_call / plan + terminal`: يرسل الخطة وناتج الأوامر (بعد إخفاء الأسرار) للواجهة.
8. **أدوات السطح المكتب**: النموذج ينادي `robin_workspace` بـ `action` (open, read, mail, whatsapp, music, tv, annotation, board, google, github, screen, device, dictionary…). الطلب يذهب عبر `desktop.sock` إلى `tool()` في main.cjs، الذي يوزّعه على الوحدات (جدول §4). الأفعال الحساسة تمر على `Permissions` / `AccessRules` (نافذة موافقة على الشاشة).
9. **الأحداث** ترجع من المحرّك (`streamRun` يترجمها: token، tool_start/result، approval، subagent، done) → `emitTo(job)` → SSE للواجهة.
10. **الرد**: الواجهة تعرضه في البطاقة وتنطقه (Kokoro `bf_emma` إنجليزي)، والمساعد يُغلق نافذته بعد ~6 ث من نطق تقريره (دقيقتان لو سأل سؤالاً).
11. **النهاية**: `finishJob` يسجل المهمة في `memory.json` ويحفظ `jobs.json` (آخر 40).

**الموافقات**: المحرّك يرسل `approval.request` → السيرفر يحفظ `pendingApproval` → الواجهة تعرض النافذة → `POST /api/jobs/:id/approve` (`once` / `always` / `deny`).

---

## 3. النماذج والمزوّدون

- الاختيار محفوظ في `agent/config.yaml` (ملف JSON صالح كـ YAML — المحرّك كان يحفظه YAML عادي فيكسر كل الطلبات، و`tools/runtime-entry.py` يصلح هذا).
- **الآن**: `opencode-cli` / `opencode/deepseek-v4.1-flash-free` (اختيار المالك).
- سلسلة البدائل عند انتهاء الحد (`CHAIN` في `lib/agent-runtime.mjs`): Codex `gpt-6.2-astra` → Claude `claude-sonnet-5-5` → OpenCode deepseek free.
- كل مزوّد = plugin بايثون يلف أداة CLI حقيقية، ويُبقي عملية النموذج مفتوحة ويرسل الجديد فقط (لا يعيد إرسال المحادثة كلها):
  - `claude-cli/client.py` — `claude -p` بدون أدوات Claude Code؛ النموذج «يطلب» أدوات Robin بصيغة `<tool_call>`. يكتشف الردود المشوهة والتكرار (`garbled`، `LOOP`)، ويعيد المحاولة بعد 45 ث صمت.
  - `codex-cli/client.py` — Codex (و`base.py` = نسخة عميل OpenCode).
  - `opencode-cli/client.py` — OpenCode؛ يلتقط أول `tools.<name>({...})` من sandbox الـ `execute` ويوقف العملية.
  - `instinct/` — بوت تيليجرام، نص فقط.
- **الحدود**: كل عميل يكتب `agent/limits/<provider>.json`؛ `lib/limits.mjs` يجمعها لشريط الحدود (`/api/limits`)، و`desktop/electron/limits.cjs` ينبّه قبل النفاد.
- `tools/runtime-entry.py` = نقطة دخول المحرّك: يقتل المحرّك لو مات السيرفر، يخفي الأسرار وكلمة "hermes" من السجلات، يمنع تأجيل `robin_workspace` خلف tool search، يفك قفل `unknown_execution` بعد إعادة التشغيل.

---

## 4. خريطة الملفات

### الجذر و `lib/` (السيرفر — Node بدون مكتبات خارجية)
| الملف | الدور |
|---|---|
| `server.mjs` | HTTP server، الطابور، المهام، SSE، الموافقات، wake word، الملفات الثابتة |
| `lib/agent-runtime.mjs` | تشغيل/إيقاف المحرّك، قائمة المزوّدين (`PROVIDERS`)، حفظ الاختيار، إخفاء الأسرار (`agentText`) |
| `lib/agent.mjs` | عميل HTTP للمحرّك وترجمة أحداثه |
| `lib/team.mjs` | الأدوار: `WORKER`، خطة Codex، `askInstinct` |
| `lib/limits.mjs` | قراءة حدود الخطط |
| `lib/send-request.mjs` | هل المالك نفسه طلب الإرسال؟ (يسمح بالإرسال بدون سؤال ثانٍ) |
| `lib/memory.mjs` | `memory.json`: حقائق + سجل المهام |
| `lib/skills.mjs` | مهارات Markdown |
| `lib/voice.mjs` | Whisper/Kokoro لنسخة المتصفح القديمة |
| `lib/metrics.mjs` | حساسات الجهاز (CPU/GPU/حرارة) |
| `SOUL.md` | الشخصية. **النسخة المستخدمة فعلاً هي `~/.local/share/robin/agent/SOUL.md`** وفيها أقسام خاصة؛ لا تُرفع للـ repo |

### `desktop/electron/` (العملية الرئيسية والخدمات)
| الملف | الدور |
|---|---|
| `main.cjs` | قلب التطبيق: النافذة، التبويبات، الصوت، الهاتف، socket الأدوات، كل IPC |
| `preload.cjs` | الجسر الآمن `window.robinDesktop` للواجهة |
| `workspace.cjs` | تقسيم الشاشة، الصلاحيات (`Permissions`, `AccessRules`)، روابط Sheets/Gmail، لوحات الحالة |
| `voice.sh` / `voice.py` | بيئة بايثون 3.13 + خط الصوت كاملاً (سمع، تقطيع، صدى، كلام، مقاطعة) |
| `hearing_model.py`, `hear.py` | مكان تشغيل Whisper؛ تفريغ رسائل واتساب الصوتية |
| `voiceprint.py`, `dictionary.py/.cjs` | بصمة صوت المالك؛ قاموس الأسماء |
| `voice_ar.py` | الصوت العربي (مثبت لكنه مقفول) |
| `whatsapp.cjs`, `whatsapp-inbox.cjs`, `whatsapp-names.cjs` | واتساب ويب: قراءة/إرسال، التنبيهات ومعرفة ما رُد عليه، حفظ الأسماء من شيت ببطء |
| `mail.cjs`, `accounts.py`, `google_easy.py`, `google_people.py`, `excel.py` | Gmail panel وحسابات Google/GitHub وأوامر Sheets المبسطة |
| `music.cjs` | YouTube Music في صفحة مخفية + الكلمات المتزامنة |
| `wechat.py`, `tv.cjs`, `annotation.cjs` | WeChat عبر accessibility، تلفزيون Sharp عبر ADB، منصة X Annotation عبر API فقط |
| `canvas.cjs`, `activity.cjs`, `history.py` | البطاقات، تقارير المهام المجدولة، سجل المحادثات |
| `heat.cjs`, `limits.cjs`, `external-screen.cjs`, `gaze.py`, `github.cjs` | تنبيه الحرارة، تنبيه الحدود، الفتح على الشاشة الخارجية، تتبع الماوس، دخول GitHub |
| `phone/` | واجهة الآيفون (remote.cjs سيرفر TLS، phone.html/js/css، mirror.js، audio.cjs) |

### `desktop/` الباقي
| | |
|---|---|
| `robin_workspace/__init__.py` | أداة المحرّك + hooks (يُنسخ إلى `agent/plugins/robin_workspace`) |
| `providers/*` | المزوّدون (يُنسخون إلى `agent/plugins/model-providers`) |
| `install-desktop.sh` | يثبت المُشغّل والأيقونة وملف .desktop |

### `public/` (الواجهة)
ترتيب التحميل في `index.html`: `intro → effects → coach → assistant → canvas → quota → sky → companion → music → team → bridge`.

| الملف | الدور |
|---|---|
| `bridge.js` (143KB) | المخ في الواجهة: يربط الصوت بالمهام، الكلام، الموافقات، الفريق، الإعدادات، الإشعارات |
| `companion.js/.css` | تصميم المالك: الكرة، البطاقات، شريط الأوامر |
| `assistant.js` | تصنيف الطلب: عمل لمساعد أم يد Robin نفسه |
| `team.js` | المساعدون الصغار ونوافذ التيرمنال |
| `music.js` | بطاقة الموسيقى والموجات |
| `canvas.js`, `sky.js`, `quota.js`, `coach.js`, `effects.js`, `intro.js` | البطاقات، لوحات الحالة، رسائل الحد، مدرب الإنجليزي، المؤثرات، الافتتاحية |

### `tools/` و `test/`
- `tools/runtime-entry.py` (يُنسخ إلى `entry.py` في الإصدار)، `wakeword.py`، `tts_kokoro.py`، `install-runtime.py`.
- `test/*.test.mjs`: 81 اختبار Node (كلها ناجحة في 2026-12-18). اختبارات بايثون منفصلة (`fast-claude.py`، `desktop-voice.py`…).

---

## 5. البيانات والحالة (`~/.local/share/robin`)

| المسار | المحتوى |
|---|---|
| `agent/` | ملف المحرّك: `config.yaml`، `SOUL.md`، `plugins/`، `gateway.key`، `providers.json` (مفاتيح)، `limits/`، `desktop.sock`، `runtime.path` |
| `jobs.json`, `memory.json`, `settings.json` | المهام، الذاكرة، اختيار الصوت |
| `dictionary.json`, `voiceprint.json`, `voice-check.log` | القاموس، البصمة، درجات رفض الصوت |
| `whatsapp-names.json` | تقدم حفظ الأسماء (يكمل بعد إعادة التشغيل) |
| `phone.json` | مفتاح ربط الآيفون (سر) |
| `audit-state.json`, `audit/report.py` | نقطة بداية مراجعة السجل |
| `robin.log` | سجل السيرفر والمحرّك |
| `models/`, `voice-313/`, `voice-ar/` | نماذج السمع/الكلام وبيئة بايثون |
| `backup-before-*` | نسخ احتياطية قبل كل تعديل كبير |

---

## 6. التشغيل والفحص

```bash
curl -s http://127.0.0.1:17170/api/jobs        # لازم تكون فاضية قبل أي restart
systemctl --user restart app-robin@autostart.service && robin   # يبدأ مخفياً، robin يفتح النافذة
ROBIN_DATA=$(mktemp -d) ROBIN_AGENT_HOME=$(mktemp -d) node --test test/*.test.mjs
python3 -I ~/.local/share/robin/audit/report.py  # مراجعة السجل من آخر نقطة
```

---

## 7. ما اتعمل في 2026-12-18

1. commit محلي `cc92b79` على فرع `checkpoint/2026-12-18` لكل الشغل اللي ماكانش متسجل (مفيش push).
2. نسخة `robin_workspace` الحية اتوحدت مع الكود (الأحدث، 12-18 04:10). النسخة القديمة: `~/.local/share/robin/backup-robin_workspace-20261218.py`.
3. اتشال وضع المحاكاة القديم: `ROBIN_MOCK`، `runDemo`، `SYSTEM_PROMPT`، `lib/tools.mjs`، `lib/safety.mjs`، `lib/demo.mjs`، ومسارات `/api/chat`، `/api/state`، `/api/browse`، `/api/models` (مفيش حاجة كانت بتستخدمها).
4. الـ README بالعربي والإنجليزي اتكتب من جديد على الوضع الحالي.

## 8. باقي للمراحل الجاية

- `bridge.js` لسه فيه كود وضع المتصفح القديم (`synth`، `playAck`، لوحة الصوت) اللي بينادي `/api/tts` و`/api/ack` و`/api/voice`، والمسارات دي اتشالت من السيرفر من 12-14. مش بيشتغل في تطبيق سطح المكتب، بس ممكن يتشال.
- `bridge.js` (2843 سطر)، `main.cjs` (71KB)، `voice.py` (1462 سطر) كبار؛ تقسيمهم محتاج حذر لأن مفيش اختبارات واجهة.
- رقم التليفون اللي شكله حقيقي في `test/google-people.py` اتغير لرقم وهمي، بس لسه موجود في commit `cc92b79`؛ قبل أي push للريبو العام لازم يتشال من التاريخ ده.
- `codex-cli/base.py` في الملف الحي نسخة عادية وفي الكود رابط — مقصود (المحرّك بينسخ كل مجلد مزوّد لوحده).
