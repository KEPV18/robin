// Thin Ollama client + an offline demo model so the UI and the agent loop can be
// exercised without Ollama installed. No dependencies: global fetch only.

const BASE = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');

export async function ollamaStatus() {
  try {
    const r = await fetch(`${BASE}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!r.ok) return { up: false, error: `HTTP ${r.status}` };
    const data = await r.json();
    const models = (data.models || []).map((m) => m.name);
    return { up: true, models };
  } catch (err) {
    return { up: false, error: String(err?.message || err) };
  }
}

export async function listModels(mock = false) {
  if (mock) return ['demo:offline'];
  const st = await ollamaStatus();
  return st.up ? st.models : [];
}

/**
 * Stream one assistant turn.
 * Yields { type: 'token', text } and, at most once at the end, { type: 'tool_calls', calls }.
 */
export async function* streamChat({ model, messages, tools, signal, mock }) {
  if (mock) {
    yield* demoChat(messages);
    return;
  }

  const build = (withTools) => ({
    model,
    messages: messages.map((m) => {
      const out = { role: m.role, content: m.content ?? '' };
      if (m.tool_calls) out.tool_calls = m.tool_calls;
      if (m.tool_name) out.tool_name = m.tool_name;
      return out;
    }),
    ...(withTools && tools && tools.length ? { tools } : {}),
    stream: true,
    // A small local model can forget to stop; this keeps one turn bounded.
    options: { temperature: 0.4, num_predict: Number(process.env.ROBIN_MAX_TOKENS || 700) },
  });

  const post = (withTools) => fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(build(withTools)),
    signal,
  });

  let res = await post(true);

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    // Some local models are chat-only. She still answers, just without tools.
    if (tools && tools.length && /does not support tools/i.test(text)) {
      yield {
        type: 'notice',
        text: `${model} does not support tool calls, so this answer comes from the model alone. Pick a tool-capable model for anything that touches the machine.`,
      };
      res = await post(false);
      if (!res.ok) {
        const second = await res.text().catch(() => '');
        throw new Error(`Ollama رجّع ${res.status}. ${second.slice(0, 300)}`);
      }
    } else {
      throw new Error(`Ollama رجّع ${res.status}. ${text.slice(0, 300)}`);
    }
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const calls = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      let obj;
      try { obj = JSON.parse(line); } catch { continue; }
      if (obj.error) throw new Error(String(obj.error));
      const msg = obj.message || {};
      if (msg.content) yield { type: 'token', text: msg.content };
      if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          const fn = tc.function || {};
          let args = fn.arguments ?? {};
          if (typeof args === 'string') {
            try { args = JSON.parse(args); } catch { args = {}; }
          }
          calls.push({ id: tc.id, name: fn.name, arguments: args });
        }
      }
    }
  }
  if (calls.length) yield { type: 'tool_calls', calls };
}

/* ------------------------------------------------------------------ */
/* Offline demo model: deterministic, enough to show the whole loop.   */
/* ------------------------------------------------------------------ */

function lastUser(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') return String(messages[i].content || '');
  }
  return '';
}

function toolResults(messages) {
  return messages.filter((m) => m.role === 'tool');
}

async function* demoChat(messages) {
  const user = lastUser(messages);
  const results = toolResults(messages);
  const arabic = /[\u0600-\u06FF]/.test(user);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const emit = async function* (text, chunk = 4) {
    const words = text.split(/(\s+)/);
    for (let i = 0; i < words.length; i += chunk) {
      yield { type: 'token', text: words.slice(i, i + chunk).join('') };
      await sleep(18);
    }
  };

  const L = (en, ar) => (arabic ? ar : en);

  if (results.length === 0) {
    const head = user.slice(0, 60);   // the verb is at the start; a filename may contain "notes"
    const wantsRead = /read|اقرا|اقرأ/i.test(head);
    const wantsFile = !wantsRead && /اكتب|ملف|مذكرة|نوت|احفظ|write|save|note|file/i.test(user);
    const wantsState = /حالة|جهاز|رام|ديسك|معالج|بطارية|كارت|machine|system|cpu|ram|disk/i.test(user) || !wantsFile;
    const calls = [];
    if (wantsState) calls.push({ id: 'demo-state', name: 'system_state', arguments: {} });
    if (wantsRead) calls.push({ id: 'demo-read', name: 'read_file', arguments: { path: 'robin-notes.md', max_bytes: 800 } });
    if (wantsFile) {
      const pathMatch = user.match(/([\w./-]+\.(?:md|txt|json|log|py|js))/);
      const bodyMatch = user.match(/[:：]\s*([\s\S]+)$/);
      calls.push({
        id: 'demo-write',
        name: 'write_file',
        arguments: {
          path: pathMatch ? pathMatch[1] : 'robin-notes.md',
          content: `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} — ${(bodyMatch ? bodyMatch[1] : user).trim()}\n`,
          append: true,
        },
      });
    }
    yield* emit(L('One moment, checking the machine.', 'ثانية، هبص على الجهاز الأول.'));
    if (wantsRead) await sleep(2200);   // demo pacing: real models take longer than a mock
    yield { type: 'tool_calls', calls };
    return;
  }

  const state = results.find((r) => r.tool_name === 'system_state');
  const wrote = results.find((r) => r.tool_name === 'write_file');
  let text = L(
    "I run locally on this machine. Nothing leaves it.\n\n",
    'أهلاً. أنا ROBIN، شغالة محلي على جهازك ومفيش حاجة بتطلع لبره.\n\n',
  );
  if (state) {
    const first = String(state.content).split('\n').slice(0, 4).join('\n');
    text += L(`Quick read of the machine:\n${first}\n\n`, `دي قراية سريعة للجهاز:\n${first}\n\n`);
  }
  if (wrote) {
    const declined = /مرفوض|فشل|blocked|failed|declined/i.test(String(wrote.content));
    text += declined
      ? L('The note was not written — you declined. Nothing changed.\n', 'الملف مااتكتبش لأنك رفضت. مفيش حاجة اتغيرت.\n')
      : L('The note is saved.\n', 'المذكرة اتحفظت.\n');
  }
  text += L(
    'Ask me to open an app, read a file, or take a screenshot.',
    'جرّب تقولي افتح تطبيق أو اقرالي ملف أو صوّر الشاشة.',
  );
  yield* emit(text);
  return;
}
