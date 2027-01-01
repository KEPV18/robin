# Robin — كيف يعمل الكود (خريطة المشروع)

> كُتب في 2026-12-18 من قراءة الكود الحالي في `~/.local/opt/robin-agent`، بما فيه التعديلات غير المحفوظة في git.

---

## 1. الصورة الكبيرة

Robin تطبيق سطح مكتب لمساعد صوتي (Electron). كل شيء يعمل على اللابتوب، ما عدا النماذج نفسها (Claude / Codex / OpenCode عبر أدوات الـ CLI الخاصة بها).

```
systemd (app-robin@autostart.service, Restart=on-failure)
  └─ ~/.local/bin/robin-agent         ← المُشغِّل: يفتح السيرفر إن لم يكن يعمل ثم يفتح النافذة
       ├─ node server.mjs              ← سيرفر محلي 127.0.0.1:17170  (الواجهة + طابور المهام + SSE)
       │    └─ Robin Agent "gateway run"  ← المحرّك (العقل)  127.0.0.1:8643
       │         ├─ plugins/model-providers/{claude-cli,codex-cli,opencode-cli,instinct}
       │         └─ plugins/robin_workspace  ← أداة Robin الوحيدة للسطح المكتب + hooks
       └─ Electron (desktop/electron/main.cjs)
            ├─ النافذة: يحمّل http://127.0.0.1:17170/  (public/*)
            ├─ voice.sh → voice.py     ← الميكروفون، Whisper، بصمة الصوت، الكلام (Kokoro)
            ├─ desktop.sock (UNIX)     ← المحرّك يطلب منه أفعال السطح المكتب
            ├─ WhatsApp / Gmail / YouTube Music / المواقع ← WebContentsView داخل النافذة
            ├─ Dive (dive.cjs)         ← فوق كل الشاشات المختارة: overlay شفاف + شريط تحكم
            └─ phone/remote.cjs        ← واجهة الآيفون، TLS على 17443
```

| من → إلى | القناة |
|---|---|
| الواجهة → السيرفر | HTTP: `POST /api/jobs`، ثم SSE `GET /api/jobs/:id/stream` |
| السيرفر → المحرّك | HTTP بمفتاح `gateway.key`: `/v1/runs`، `/v1/runs/:id/events`، `/approval`، `/stop` |
| المحرّك → Electron | `robin_workspace` يكتب سطر JSON في `desktop.sock`، و`main.cjs` يرد بسطر JSON |
| Electron ↔ الواجهة | `preload.cjs` (`window.robinDesktop`) و IPC محمي (يقبل فقط من الصفحة الرئيسية) |
| Electron ↔ Dive | `dive-preload.cjs` (`window.robinDive`)؛ صفحة `dive.html?mode=overlay` لكل شاشة مختارة و`mode=bar` للشريط، والروابط تمر على `DiveSession` |
| Electron ↔ voice.py | stdin/stdout، سطر JSON لكل رسالة |

---

## 2. رحلة طلب واحد (من الصوت إلى الرد)

1. **السمع** — `voice.py` يقرأ الميكروفون (PipeWire)، يقطّع الكلام (`Segment`، `SpeechGate`)، يحوّله نصاً بـ faster‑whisper `turbo` (على كرت RTX وهو على الكهرباء، على E‑cores وهو على البطارية — `hearing_model.py`)، يصحح الأسماء من `dictionary.json`، ويتحقق من صوت المالك (`voiceprint.py`). ثم يطبع `{"state":"command","text":...}`.
2. **main.cjs** يستقبل السطر. أوامر محلية تُنفَّذ فوراً بدون نموذج: «اقفلي المايك» (`MIC_OFF`)، «اسكتي» (`QUIET`)، أوامر التنقّل بين التبويبات (`navigation()` في workspace.cjs). الباقي يُرسل للواجهة كـ `command`.
3. **bridge.js** (في الواجهة) يقرر:
   - أوامر الموسيقى، «ابعته» للمسودة المعروضة، أسئلة عن الفريق → تُعالج محلياً.
   - مهمة قصيرة (رسالة/واتساب) → Robin نفسه (`ownHands` في assistant.js).
   - غير ذلك → `sortWords` يسأل **POST /api/route** (`lib/topics.mjs`): هل الكلام يكمّل موضوعاً مفتوحاً، أم مهمة جديدة، أم دردشة؟ نموذج سريع بلا أدوات يرد برقم الموضوع أو `NEW عنوان` أو `CHAT`، والرسالة التي فيها مهمتان تُقسّم. لو لم يرد في الوقت → قواعد الكلمات (`followsUp`, `isWork`).
   - كل موضوع له محادثة وذاكرة خاصة به ونافذة على اللوحة (`startBeside`, `tellTopic`, `public/team.js`)، وRobin يتكلم عنها كلها بنفسه. لو الموضوع مشغول، الكلام الجديد ينتظر ثم يكمل في نفس المحادثة.
   - لو انتهت المهمة وخطوات من خطتها ما زالت مفتوحة ولم يسأل سؤالاً → يكمل وحده (مرتين كحد أقصى).
   - المواضيع محفوظة في `topics.json`، فتكمل بعد إعادة التشغيل أو بعد أيام (`loadTopics`).
4. **POST /api/jobs** مع `sessionId` (المحادثة) و`worker` (`helper`/`instinct`).
5. **server.mjs** يضع المهمة في طابور: محادثات مختلفة تعمل بالتوازي (`MAX_PARALLEL = 5`)، وطلبات المحادثة الواحدة بالترتيب (lanes).
6. **runRobinJob**:
   - يقرأ `SOUL.md` من الملف الشخصي (الشخصية والقواعد).
   - `buildContext`: ذاكرة محلية (`memory.json`) + ملاحظات العقل المشترك اللي تناسب الطلب (`lib/brain.mjs`، لو `~/.config/shared-brain.json` موجود) + آخر المهام + «دليل» الأدوات التي نجحت في نفس المحادثة + فهرس المهارات.
   - لو المزوّد Codex والمهمة لمساعد وكبيرة (`needsPlan`) → Codex يكتب خطة كلامية فقط (`team.plan`، كل أدواته مقفولة، 25 ث حد أقصى)، وتُلصق بالطلب (`withPlan`). المساعد نفسه يعمل على Claude Sonnet (`WORKER`).
   - `startRun` → المحرّك.
7. **المحرّك (Robin Agent)** يدير حلقة النموذج والأدوات. hooks من `robin_workspace`:
   - `pre_llm_call / begin`: لو الطلب فيه أكثر من جزء → يفرض `todo_list` أولاً.
   - `pre_tool_call / guard`: يرفض أي أداة قبل الخطة (مرتين حد أقصى حتى لا يعلق)، ويعرض الأمر في التيرمنال على الشاشة، ويطلب موافقة على كل شيء لو المزوّد Instinct.
   - `post_tool_call / plan + terminal`: يرسل الخطة وناتج الأوامر (بعد إخفاء الأسرار) للواجهة.
8. **أدوات السطح المكتب**: النموذج ينادي `robin_workspace` بـ `action` (open, read, mail, whatsapp, music, tv, board, google, github, screen, device, dictionary, control, dive…). الطلب يذهب عبر `desktop.sock` إلى `tool()` في main.cjs، الذي يوزّعه على الوحدات (جدول §4). الأفعال الحساسة تمر على `Permissions` / `AccessRules` (نافذة موافقة على الشاشة).
9. **الأحداث** ترجع من المحرّك (`streamRun` يترجمها: token، tool_start/result، approval، subagent، done) → `emitTo(job)` → SSE للواجهة.
10. **الرد**: الواجهة تعرضه في البطاقة وتنطقه (Kokoro `bf_emma` إنجليزي)، والمساعد يُغلق نافذته بعد ~6 ث من نطق تقريره (دقيقتان لو سأل سؤالاً).
11. **النهاية**: `finishJob` يسجل المهمة في `memory.json` ويحفظ `jobs.json` (آخر 40).

**الموافقات**: المحرّك يرسل `approval.request` → السيرفر يحفظ `pendingApproval` → الواجهة تعرض النافذة → `POST /api/jobs/:id/approve` (`once` / `always` / `deny`).

---

## 3. النماذج والمزوّدون

- الاختيار محفوظ في `agent/config.yaml` (ملف JSON صالح كـ YAML — المحرّك كان يحفظه YAML عادي فيكسر كل الطلبات، و`tools/runtime-entry.py` يصلح هذا).
- **الآن** (تحديث 2026-12-21): `nvidia` / `nvidia/nemotron-3.5-super-vl-120b-a12b` أساسي، والبدائل بالترتيب `nvidia/nemotron-3.5-lightning-30b-a3b` → Codex `gpt-6.2-astra` → OpenCode `opencode/deepseek-v4.1-flash-free` (قرار المالك).
  - **موديل ساكت**: `withPatience` في `lib/agent-runtime.mjs` بيدي NVIDIA الأساسي 45 ثانية والتاني 25 (`providers.nvidia.models.<id>.stale_timeout_seconds`)، و`HERMES_STREAM_STALE_GIVEUP=1` بيخلي اللي بعده يستلم من أول سكتة بدل ما يتسأل تاني.
  - **الصور**: NVIDIA، وبعده موديل مجاني جوه صندوق معزول (`robin_workspace/look_box.py`: `bwrap` من غير ملفات ولا مفاتيح، وباب شبكة واحد لـ opencode.ai)، وبعده OCR. الكلام اللي على الشاشة بيوصل كداتا بس ومعاه قاعدة إنه ما يتنفذش.
- سلسلة البدائل عند انتهاء الحد (`CHAIN` في `lib/agent-runtime.mjs`): NVIDIA Super VL → NVIDIA Lightning → Codex → OpenCode deepseek free. **Claude برا Robin** بقرار المالك (2026-12-18): خطته للتطوير. المساعدين بيشتغلوا على النموذج المختار (`WORKER = null`)، وتحذيرات حد Claude مش بتتقال.
- Codex لو رصيده خلص (`credits`) مش بيتسأل تاني 3 ساعات؛ أي حد تاني 10 دقايق. اختياره باليد من لوحة النماذج بيلغي الحظر.
- كل مزوّد = plugin بايثون يلف أداة CLI حقيقية، ويُبقي عملية النموذج مفتوحة ويرسل الجديد فقط (لا يعيد إرسال المحادثة كلها):
  - `claude-cli/client.py` — `claude -p` بدون أدوات Claude Code؛ النموذج «يطلب» أدوات Robin بصيغة `<tool_call>`. يكتشف الردود المشوهة والتكرار (`garbled`، `LOOP`)، ويعيد المحاولة بعد 45 ث صمت.
  - `codex-cli/client.py` — Codex (و`base.py` = نسخة عميل OpenCode).
  - `opencode-cli/client.py` — OpenCode؛ يلتقط أول `tools.<name>({...})` من sandbox الـ `execute` ويوقف العملية.
  - `instinct/` — بوت تيليجرام، نص فقط.
- **الحدود**: كل عميل يكتب `agent/limits/<provider>.json`؛ `lib/limits.mjs` يجمعها لشريط الحدود (`/api/limits`)، و`desktop/electron/limits.cjs` ينبّه قبل النفاد.
- `tools/runtime-entry.py` = نقطة دخول المحرّك: يقتل المحرّك لو مات السيرفر، يخفي الأسرار واسم المحرّك الأصلي من السجلات، يمنع تأجيل `robin_workspace` خلف tool search، يفك قفل `unknown_execution` بعد إعادة التشغيل.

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
| `lib/router.mjs` | شغل الكود يروح لـ Codex طول ما خطته فيها مكان، والباقي على الموديل المعتاد. قاعدة كلمات مش موديل. اختيار المالك بإيده مابيتغيرش |
| `lib/learning.mjs`، `untaught()` في `habits.mjs` | إمتى Robin يسأل عن طريقة المالك، وإمتى يكتب مهارة في `<agent>/skills/learned` (تكرار ٣ مرات أو تصليح). التعليمة بتتحط جنب الطلب نفسه، لأن الموديل الصغير مابياخدش باله منها فوق |
| `lib/phone.mjs` | إشعار ورنة على الموبايل بـ KDE Connect |
| `lib/send-request.mjs` | هل المالك نفسه طلب الإرسال؟ (يسمح بالإرسال بدون سؤال ثانٍ) |
| `lib/memory.mjs` | `memory.json`: حقائق + سجل المهام |
| `lib/brain.mjs`، `tools/brain.mjs`، `desktop/addons/brain` | العقل المشترك: ملاحظات Obsidian يقراها ويكتب فيها Robin وأي برنامج تاني (MCP أو التيرمنال)؛ `tools/setup-brain.sh` بيركّبه |
| `lib/skills.mjs` | مهارات Markdown |
| `lib/voice.mjs` | Whisper/Kokoro لنسخة المتصفح القديمة |
| `lib/metrics.mjs` | حساسات الجهاز (CPU/GPU/حرارة) |
| `SOUL.md` | الشخصية. **النسخة المستخدمة فعلاً هي `~/.local/share/robin/agent/SOUL.md`** وفيها أقسام خاصة؛ لا تُرفع للـ repo |

### `desktop/electron/` (العملية الرئيسية والخدمات)
| الملف | الدور |
|---|---|
| `main.cjs` | قلب التطبيق: النافذة، التبويبات، الصوت، الهاتف، socket الأدوات، كل IPC |
| `preload.cjs` | الجسر الآمن `window.robinDesktop` للواجهة (منه `dive()` وأحداث Dive) |
| `dive.cjs` / `dive-preload.cjs` | وضع Dive: `DiveSession`، اختيار الشاشات بصور مصغّرة، overlay شفاف لكل شاشة وشريط تحكم دايم فوق، تقييد الأفعال بالشاشات المختارة، تأكيدات الخطر، Pause/Resume/Stop، وربط Pilot |
| `pilot.cjs` / `desktop_ax.py` | Pilot: بارسر الأوامر وسلامة الحماية و`PilotRunner` (جولات، drafts، إيقاف)؛ مساعد AT-SPI + KWin لقراءة عناصر النوافذ والتركيز وعمل minimal marks بالصور |
| `control.py` / `screens.py` | تحكم ماوس/كيبورد مؤقت عبر uinput على تخطيط KWin المنطقي؛ تصوير كل الشاشات بدقة أصلية لصور المعاينة والاختيار |
| `workspace.cjs` | تقسيم الشاشة، الصلاحيات (`Permissions`, `AccessRules`)، روابط Sheets/Gmail، لوحات الحالة |
| `voice.sh` / `voice.py` | بيئة بايثون 3.13 + خط الصوت كاملاً (سمع، تقطيع، صدى، كلام، مقاطعة) |
| `hearing_model.py`, `hear.py` | مكان تشغيل Whisper؛ تفريغ رسائل واتساب الصوتية |
| `voiceprint.py`, `dictionary.py/.cjs` | بصمة صوت المالك؛ قاموس الأسماء |
| `voice_ar.py` | الصوت العربي (مثبت لكنه مقفول) |
| `whatsapp.cjs`, `whatsapp-inbox.cjs`, `whatsapp-names.cjs` | واتساب ويب: قراءة/إرسال، التنبيهات ومعرفة ما رُد عليه، حفظ الأسماء من شيت ببطء |
| `mail.cjs`, `accounts.py`, `google_easy.py`, `google_people.py`, `excel.py` | Gmail panel وحسابات Google/GitHub وأوامر Sheets المبسطة |
| `music.cjs` | YouTube Music في صفحة مخفية + الكلمات المتزامنة |
| `wechat.py`, `tv.cjs` | WeChat عبر accessibility، تلفزيون Sharp عبر ADB |
| `schedule.cjs`، `jobs.py`، `public/schedule.js` | شاشة «Automatic tasks»: رسايل متكررة + مهام المحرّك + شغل Robin الثابت. الإيقاف لفترة في `<data>/schedule.json`. الإضافات الخاصة بتسجل شغلها بـ `host.auto()` |
| `repeat.cjs` | رسائل WeChat بتتبعت لوحدها كل كام يوم بنص ثابت من غير موديل: الشات والنص والميعاد في `<data>/repeat-messages.json`. بتستنى لو في مكالمة، ولو مش أكيد إنها اتبعتت مش بتتبعت تاني |
| `addons.cjs` | الإضافات الخاصة بصاحب الجهاز: كل فولدر في `<data>/addons` فيه `addon.json` (الأفعال والنصوص اللي بتشرحها للموديل) و`index.cjs`. الكود بتاعها مش في الريبو ده، وRobin شغال عادي من غيرها |
| `canvas.cjs`, `activity.cjs`, `history.py` | البطاقات، تقارير المهام المجدولة، سجل المحادثات |
| `heat.cjs`, `limits.cjs`, `external-screen.cjs`, `gaze.py`, `github.cjs` | تنبيه الحرارة، تنبيه الحدود، الفتح على الشاشة الخارجية، تتبع الماوس، دخول GitHub |
| `../viewer/`، `tools/server.sh` | Robin من غير شاشة (Electron بـ `--ozone-platform=headless`) وشباك المتابعة على اللابتوب: بيستخدم نفس واجهة `phone/` ونفس كود الربط |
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
| `neural-orb.js` | «سحابة الذرات»: الكرة الحية بـ WebGL2 (مأخوذة من neural orb بتاع OpenUltron، Apache-2.0) بألوان Robin الفضي، 12 حالة (sleep/idle/wake/listen/easy/normal/hard/tool/speak/success/alert/error). التفكير بيسخن مع طول المهمة، الأداة = حلقتين، أخضر عند النجاح، كهرماني عند السؤال/الخطأ. 34 ألف حبة، 30 إطار/ث كحد أقصى، 15 وهو هادي، 8 وهو نايم، وبتقف خالص لما النافذة تتقفل. الإعدادات ← «Robin's look» بيرجّع الكرة الكلاسيك (`robin.board.look`) |
| `music.js` | بطاقة الموسيقى والموجات |
| `canvas.js`, `sky.js`, `quota.js`, `coach.js`, `effects.js`, `intro.js` | البطاقات، لوحات الحالة، رسائل الحد، مدرب الإنجليزي، المؤثرات، الافتتاحية |
| `dive.html` / `dive.css` / `dive.js` | صفحة Dive: overlay متجاهل للماوس (رفق/كلام/تظليل)، cursor وstatus pill بتاع Pilot، شريط تحكم بالصوت فقط (بدون حقل كتابة): نص مسموع، Caption، بطاقات صلاحيات وموافقات، Pause/Stop |

### روبن على الشاشة — وضع واحد

- **مفيش وضع Dive منفصل**: نافذة روبن نفسها شفافة وفوق البرامج (`free.cjs` + `public/free.js`). الصفحة بتبعت مستطيلات الحاجات الظاهرة و`win.setShape` بيسيب كل ضغطة براها للبرنامج اللي تحت. القايمة الفاضية بتخفي النافذة على X11، فـ «الكل» = مستطيل كبير.
- **Board view** بيرجّع اللوحة كاملة بخلفيتها، و**Free Robin** بيرجّعه حر. الاختيار والشاشة ومكان التيرمنال في `desktop-view.json`.
- **التيرمنال** نافذة لوحدها (`terminal.html` / `terminal.js` / `terminal-preload.cjs`) بتعرض نفس سطور `#logLines`.
- **التنقل**: «Go to screen 2» أو الشد بالماوس، من غير موديل (`screenCommand` ثم `move`).
- **الإيدين**: أول أمر على الشاشة بيفتح الجلسة لوحده ويسأل مرة عن الشاشات المسموحة. `DiveSession` بيرسم الـ cursor والعلامات بس، و`free.aside()` بيشيل روبن من السكة وهو بيضغط أو بيبص. بيسيب الشاشة بعد 3 دقايق سكون.
- **أداة النموذج `action:"dive"`**: `observe` (يخفي الـ overlays والشريط مؤقتاً، يصوّر الشاشات المختارة بس ويرجّعها كـ `_multimodal` مع لقطة الحالة)، `act` (move/click/drag/scroll/type/key بنفس عقد `control`)، `walk` و`say` و`annotate` و`clear` (رفيق ظاهر وفقاعات وتظليل)، `pause`/`resume`/`stop`. وكلها مرفوضة لو مش شغال أو متوقف مؤقتاً أو على شاشة مش مختارة.
- الموافقات (`workspace.cjs`): بتستنى 10 دقايق، وأوامر الشاشة 85 ثانية. السكوت مش رفض.
- **نطاق التحكم**: أي إحداثيات أو named screen لازم تقع على شاشة مختارة؛ النقر بدون إحداثيات بيستخدم مكان المؤشر الحقيقي ويتأكد إنه على شاشة مختارة؛ لو مفيش بيانات مؤشر مايسمحش. أثناء Dive تُرفض أدوات اللوحة المخفية والتبويبات والتحكم العادي عشان مايتلفّش عليها.
- **تأكيدات محلية لكل فعل خطر**: إرسال/حذف/دفع/تثبيت/تشغيل... أو مفاتيح خطرة (`super`، `alt+f4`، `ctrl+q`، `ctrl+alt+delete`...) أو سطر جديد في النص أو كتابة بعدها Enter/click قريبة → `permissions.ask` على شريط Dive بمفتاح `null` (مش محفوظ كـ always allow). موافقات المحرّك نفسها بتتحوّل لنفس الشريط.
- **الرجوع**: `stop()` يدمر الـ overlays والشريط، يفضّي الصلاحيات والمختارات والتخطيط، يلغي اختصار الكيبورد، ويظهر اللوحة الرئيسية تاني.
- **Pilot (تشغيل الكمبيوتر خطوة بخطوة)**: مستوحى من Pilot في [OpenUltron](https://github.com/codeWithNitish01/OpenUltron) ومبني على تصميم OpenJarvis، مع نسبة فكرة «أمر واحد في كل سطر» لـ Freefall. Robin بينفذه native في `pilot.cjs` + `desktop_ax.py` ويعرض cursor/status pill في `dive.js`. أوامر النموذج: `open`/`click`/`point`/`type`/`press`/`scroll`/`wait`/`say`/`done`، بتتstream من `/api/pilot` (SSE) لـ gateway، لغاية 8 جولات للطلب مع fast-path لـ «open X» البسيطة.
- **أمان Pilot**: كل window/point/control لازم يكون على شاشة مختارة، `click`/`press` الخطرة أو `Enter` اللي ممكن يبعت أو يعمل submit بتظهر كـ draft على الشريط (`yes` للتأكيد، `no` للإلغاء، أو أمر جديد يلغي القديم). ممنوع كتابة passwords/PINs/OTP/CVV/أرقام بطاقات أو الكتابة في password field، وممنوع `point` يبعت screenshot لو فيه password field ظاهر. بيقف فوراً مع Pause/Stop/Takeover، أو تحريك الماوس أكثر من 40px، أو Esc مرتين على الشريط، أو `Ctrl+Shift+Esc` العام، وبيقفل لوحده بعد 5 دقايق سكون.
- **نسبة العمل**: الفكرة ومشروع [DeskDive](https://github.com/lymvista/DeskDive) مفتوح المصدر (MIT OR Apache-2.0)، وPilot من Ultron/OpenUltron (Apache-2.0) ومبني على OpenJarvis مع نسبة لفكرة Freefall (MIT). التنفيذ هنا JavaScript/Electron أصلي ومفيش كود أو assets منسوخة. التفاصيل الكاملة في `NOTICE`.

### `tools/` و `test/`
- `tools/runtime-entry.py` (يُنسخ إلى `entry.py` في الإصدار)، `wakeword.py`، `tts_kokoro.py`، `install-runtime.py`.
- `tools/deploy-live.sh`: يقارن الكود بالنسخة الحية؛ `--apply` ينسخ (مع backup في `deploy-backups/`)، `--restart` يعمل restart بس لو مفيش طلبات شغالة ومفيش حفظ أسماء واتساب شغال.
- `tools/privacy-scan.sh` + `tools/install-hooks.sh`: فحص بيانات شخصية قبل كل push (pre-push hook).
- `test/*.test.mjs`: 84 اختبار Node، منهم `ui.test.mjs` اللي بيفتح الصفحة الحقيقية في Brave headless (عن طريق DevTools protocol، من غير مكتبات) ويتأكد إن مفيش أخطاء JavaScript. GitHub Actions (`.github/workflows/test.yml`) بيشغلهم مع كل push. اختبارات بايثون منفصلة (`fast-claude.py`، `desktop-voice.py`…).

---

### تطبيق الآيفون (`ios/`)
- `ios/Robin/App.swift`: الربط بكود QR (`robin://pair`)، وتدوير على عناوين اللابتوب (الشبكة المحلية وTailscale)، وWKWebView بيفتح `phone.html` من `phone/remote.cjs` على البورت 17443.
- `ios/Robin/Sound.swift`: الصوت والمايك.
- `ios/Robin/Intents.swift`: «Ask Robin» لزرار الأكشن وShortcuts (من غير جُمل Siri، بطلب صاحب المشروع). بيبعت `POST /ask` للابتوب (نفس المفتاح والشهادة)، و`remote.cjs` بيشغّل الطلب عن طريق `robin.ask()` في `main.cjs` ويستنى لحد 25 ثانية لحد ما `robinBridge.busy()` يبقى false، ويرجّع النص.
- الصور من اللابتوب للموبايل: `GET /frames` خط واحد مفتوح بحزم `[4 بايت طول][حزمة]`، والجودة بتتظبط من وقت ما الشبكة بتاخد الصورة. لو اللابتوب قديم (`404`) `phone.js` بيرجع لـ `/frame` صورة بصورة.
- `ios/project.yml`: مشروع XcodeGen. البناء في `.github/workflows/ios.yml` (يدوي، macOS).
- كان ريبو لوحده (`KEPV18/robin-iphone`) واتدمج هنا بتاريخه يوم 2026-12-18.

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
systemctl --user restart app-robin@autostart.service && robin-agent   # يبدأ مخفياً، robin-agent يفتح النافذة
ROBIN_DATA=$(mktemp -d) ROBIN_AGENT_HOME=$(mktemp -d) node --test test/*.test.mjs
tools/deploy-live.sh --apply --restart       # نقل كود المحرّك للنسخة الحية بأمان
python3 -I ~/.local/share/robin/audit/report.py  # مراجعة السجل من آخر نقطة
```

---

## 7. ما اتعمل في 2026-12-18

1. commit محلي `cc92b79` على فرع `checkpoint/2026-12-18` لكل الشغل اللي ماكانش متسجل (مفيش push).
2. نسخة `robin_workspace` الحية اتوحدت مع الكود (الأحدث، 12-18 04:10). النسخة القديمة: `~/.local/share/robin/backup-robin_workspace-20261218.py`.
3. اتشال وضع المحاكاة القديم: `ROBIN_MOCK`، `runDemo`، `SYSTEM_PROMPT`، `lib/tools.mjs`، `lib/safety.mjs`، `lib/demo.mjs`، ومسارات `/api/chat`، `/api/state`، `/api/browse`، `/api/models` (مفيش حاجة كانت بتستخدمها).
4. الـ README بالعربي والإنجليزي اتكتب من جديد على الوضع الحالي.

## 8. ما اتعمل في 2026-12-18 (الجزء التاني)

- Claude اتشال من سلسلة Robin؛ Codex → OpenCode.
- `mail` اتضافله `triage`: آخر N رسالة (لحد 20) بالمرسل والعنوان وأول السطور في call واحد. قبلها «شوف آخر 10 إيميلات» كان بياخد 12 call و336 ثانية لأنه بيفتح كل رسالة لوحدها.
- كود صوت المتصفح الميت في `bridge.js` اتشال (`synth`، `play`، `playAck`، لوحات `/api/voice`)؛ وضع المتصفح لسه بيقرا بصوت المتصفح نفسه.
- اختبار واجهة حقيقي، CI، فحص خصوصية قبل الـ push، وسكريبت نشر آمن.

## 9. باقي للمراحل الجاية

- تقسيم `bridge.js` و`main.cjs` و`voice.py`: اختبار الواجهة الحالي بيغطي وضع المتصفح بس؛ وضع سطح المكتب (`window.robinDesktop`) محتاج اختبار خاص قبل أي تقسيم.
- الرامات: Robin كله حوالي 3GB (الصوت 1.3، النافذة 1.1، المحرّك 0.4). مفيش موديل محمّل مرتين؛ الضغط الأساسي من Brave. أي تخفيض هيبطّأ السمع.
- لازم تتجرب بإيد المالك: رسالة واتساب جاية فعلاً، إعادة استخدام التيرمنال في مهمة حقيقية، أوامر الموسيقى بالصوت والأغنية عالية، «Hey Robin» من مايك اللابتوب، و`triage` على الإيميل الحقيقي.

## 10. ما اتعمل في 2026-12-19
- **ردود فورية من غير نموذج** (`public/assistant.js`): `statusIntent/statusReply` (الهارد والرامات والمعالج والبطارية والحرارة من `/api/metrics`)، و`limitsIntent/limitsReply` (من `/api/limits`، وبتفهم «حلود» = كلود)، و`siteIntent` (واتساب وجيميل ويوتيوب وجوجل وGitHub وCalendar وDrive وLinkedIn وFacebook). بتتنادى في `dispatchPrompt` بعد `instant` عن طريق `answerHere`، ومابتعملش job. اختبار: `test/local-answers.test.mjs`.
- **سكوت وهو مقفول**: `seen()` في `main.cjs` و`shown` في `bridge.js`.
- **اختبار جوه التطبيق نفسه** (`test/desktop-app.test.mjs`): بيشغّل `electron43 --ozone-platform=headless` ببيانات مؤقتة وبورتات تانية (`ROBIN_PHONE_PORT`)، ومن غير شاشة، ومن غير ما يلمس Robin الشغّال.
- **الكلام وهو بيفكر**: اتأجل. أغلفة OpenCode وCodex بتستلم الرد كله مرة واحدة (`completion_to_stream_chunks`)، فمفيش حاجة تتقال قبل الآخر من غير ما نغيّر الأغلفة نفسها.
- **تقسيم الملفات الكبيرة**: لسه. `bridge.js` كله closure واحدة بحالة مشتركة (`current` و`pending` و`sending`…)، فتقسيمه إعادة بناء كبيرة. شبكة الأمان (اختبار التطبيق) بقت موجودة، فممكن يتعمل خطوة خطوة.


## 11. ما اتعمل في 2026-12-19 (الجزء التاني)
- **كمّل بعد الـ restart** (`server.mjs`): الطلب اللي كان شغال أو مستني وRobin وقف، بيتعمل من جديد مرة واحدة بس (لو عمره أقل من ساعتين)، ومعاه الخطوات اللي اتنفذت وتعليمة إنه يتأكد منها قبل ما يعمل حاجة. الواجهة بترجع تتابعه (`resumedFrom`). اختبار: `test/resume.test.mjs`.
- **باك أب على درايف** (`desktop/electron/backup.py`، action `backup` في `accounts.py`): zip يومي في فولدر `Robin Backup` (معلّم بـ `appProperties robin=backup`)، وبيحتفظ بآخر 10 نسخ ومابيمسحش غير النسخ اللي هو عملها. الحالة في `backup-state.json`. الأمر الصوتي «make a backup» أو «اعمل باك اب» عن طريق `backupIntent`. **مابيدخلش فيه أبداً**: `auth.json` و`.env` و`providers.json` و`gateway.key` و`google_client_secret.json` و`phone.json` و`connections/`. اختبار: `test/backup.py`.
- **عادات بيتعلمها لوحده** (`lib/habits.mjs` → `learned.json`): أي طلب ناجح بيتسجّل بكلماته المهمة؛ لو اتكرر 3 مرات (تشابه Jaccard ≥ 0.6) بيبقى عادة، وكذلك أي شيت أو لينك أو إيميل اتستخدم 3 مرات. العادات القريبة من الطلب بتدخل الـ context في `buildContext`. لوحة الذاكرة فيها «LEARNED FROM YOU» وزرار Forget (`DELETE /api/memory/habit`). طلبات الفحص (`check: true` في `/api/jobs`) مابتعلّمش حاجة. أول تشغيل اتعلم من آخر 300 طلب في `memory.json`. اختبار: `test/habits.test.mjs`.
- **تثبيت سهل** (`install.sh`): بيجيب `uv` لو مش موجود، وبيبني المحرّك من الكود المفتوح (`tools/fetch-engine.sh`، NousResearch/hermes-agent على `v1.0.4`، مثبّت على commit `3158e07`) لو مفيش نسخة على الجهاز، وبيسطّب `opencode-ai` و`@openai/codex` في `~/.local`، وElectron 43 جوه `desktop/electron` لو مفيش `electron43`. الإعداد الافتراضي: OpenCode المجاني. أمر التشغيل بيضيف `~/.local/bin` و`~/.opencode/bin` و`~/.local/npm/bin` للـ PATH.
- **أول تشغيل** (`setupPanel` في `bridge.js`، و`/api/setup` و`/api/setup/codex` و`/api/setup/done`): 4 خطوات (المحرّك، النموذج، جوجل، الصوت). بتفتح لوحدها أول مرة الشباك يظهر لو `setup.json` مش موجود، وموجودة في الإعدادات. التثبيت اللي كان مستخدم قبل كده (فيه `memory.json`) بيتعلّم إنه خلص.

## 12. الخطة الجاية: نسخة ويندوز
مؤجلة بقرار المالك، بس دي الأجزاء اللي محتاجة تتغير:
- **التشغيل**: `install.ps1` بدل `install.sh`، واختصار في قايمة Start، والتشغيل مع الويندوز عن طريق Task Scheduler بدل systemd.
- **الصوت**: PipeWire وecho cancellation → WASAPI (مثلاً `sounddevice`)؛ وWhisper وKokoro شغالين على ويندوز زي ما هما.
- **المحرّك**: الـ engine بيشتغل على ويندوز (فيه `docker-compose.windows.yml`)، بس `desktop.sock` (Unix socket) لازم يبقى named pipe، و`run` يبقى `run.cmd`.
- **أدوات الجهاز**: التيرمنال (Konsole) → Windows Terminal، والإشعارات وkdotool والـ KWin scripts → بدائل ويندوز، والموسيقى والتلفزيون من غير تغيير تقريباً.
- **الاختبار**: CI على `windows-latest` بنفس اختبارات Node، والتجربة الحقيقية على جهاز ويندوز عند المالك.

## 13. NVIDIA في السلسلة (تحديث 2026-12-21)
- **2026-12-19**: السلسلة بقت Codex ← NVIDIA `nvidia/nemotron-3-ultra-550b-a55b` ← OpenCode (بقرار المالك). نفس طلب الأداة: 6 ثواني على Nemotron مقابل 100 على OpenCode؛ وطلب 23 ألف token في 4.6 ثانية.
- **2026-12-21**: موديل `nvidia/nemotron-3-ultra-550b-a55b` بقى مكسور من ناحية NVIDIA: كل طلب — حتى محادثة عادية بدون أدوات — بيرجع `HTTP 400: {"status":400,"title":"Bad Request","detail":"Function id '...': DEGRADED function cannot be invoked"}`. ده مش من أدوات Robin.
- السلسلة اتحدّثت لـ: `nvidia/nemotron-3.5-super-vl-120b-a12b` (أساسي) ← `nvidia/nemotron-3.5-lightning-30b-a3b` ← Codex ← OpenCode. الاتنين الجداد اتجربوا مباشر على NVIDIA NIM: Super VL نجح في الشات (~1.7 ث)، الـ streaming (~1.4 ث وأول token ~1.37 ث)، والـ tool calling (`get_weather(city="Cairo")` خلال ~1.37 ث) من غير rate limit؛ Lightning اتجرب قبل كده واستدعاء أداة كان حوالي 1.1 ث. Ultra 550B لسه DEGRADED (HTTP 400). `fallbackChain(provider, model)` بقى يتخطى الموديل المختار هو بس، فموديل NVIDIA التاني يبقى spare. Codex اتحط بعد NVIDIA لأن رصيده حاليًا خلص (credits-exhausted) فوجوده قبلهم كان هيأخّر الـ fallback.
- `lib/limits.mjs` (`nvidiaRefusal`) بقى يتعرف برضه على رفض HTTP 400 `DEGRADED function cannot be invoked` ويعلّم في ملاحظات NVIDIA إن الموديل اتحوّل، واختبارات `test/limits.test.mjs` مغطّية ده.
- مفتاح NVIDIA محفوظ في `agent/providers.json` (`nvidia`)، و`startGateway` بقى يدي المحرّك مفاتيح كل النماذج اللي في `CHAIN`، مش الأساسي بس.
- موديلات NVIDIA التانية (GLM 5.3 Flash: حوالي 60 ثانية؛ Kimi K3.1 وMiniMax M3.1: ماردوش في دقيقتين) مش مناسبة.
- **Gemini**: مفتاح المالك اشتغل لطلبين وبعدين رجّع 402 «prepayment credits are depleted» على كل الموديلات، والردود كانت بطيئة (39 و84 ثانية). مشروع جوجل ده مربوط بفوترة مسبقة الدفع، فمش داخل السلسلة.
- **Runcomputer**: حتى الموديلات المكتوب عليها Free بتطلب رصيد (402). مش داخلة.
