// Deterministic responses for the explicit Robin Agent demo.
function lastUser(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') return String(messages[i].content || '');
  }
  return '';
}

function toolResults(messages) {
  return messages.filter((m) => m.role === 'tool');
}

export async function* demoChat(messages) {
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
    'This is the Robin Agent demo.',
    'ده الوضع التجريبي لروبن.',
  );
  yield* emit(text);
  return;
}
