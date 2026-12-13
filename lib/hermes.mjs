// Thin client for the Hermes Agent local API server. Hermes does the work; this
// file only speaks its protocol and translates it into the events our interface
// already understands. Nothing here reaches the page except our own events.
import { loadSettings, getSecret } from './settings.mjs';

async function conf() {
  const s = await loadSettings();
  const key = await getSecret('hermes_key');
  return { base: s.hermes_url.replace(/\/$/, ''), key };
}

function headers(key) {
  const h = { 'Content-Type': 'application/json' };
  if (key) h.Authorization = `Bearer ${key}`;
  return h;
}

export async function hermesStatus() {
  const { base, key } = await conf();
  try {
    const r = await fetch(`${base}/v1/models`, { headers: headers(key), signal: AbortSignal.timeout(2500) });
    if (!r.ok) return { up: false, error: `HTTP ${r.status}` };
    const data = await r.json().catch(() => ({}));
    return { up: true, models: (data.data || []).map((m) => m.id).filter(Boolean), base };
  } catch (err) {
    return { up: false, error: String(err?.message || err), base };
  }
}

export async function startRun(input, { model } = {}) {
  const { base, key } = await conf();
  const body = { input };
  if (model) body.model = model;
  const r = await fetch(`${base}/v1/runs`, { method: 'POST', headers: headers(key), body: JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) throw new Error(`Hermes refused the run (HTTP ${r.status}): ${text.slice(0, 300)}`);
  let data = {};
  try { data = JSON.parse(text); } catch {}
  const id = data.run_id || data.id;
  if (!id) throw new Error('Hermes did not return a run id.');
  return { id, raw: data };
}

// Translate one Hermes run into the event shape our interface speaks.
export async function* streamRun(runId, signal) {
  const { base, key } = await conf();
  const r = await fetch(`${base}/v1/runs/${runId}/events`, {
    headers: { ...headers(key), Accept: 'text/event-stream' },
    signal,
  });
  if (!r.ok || !r.body) throw new Error(`Hermes event stream failed (HTTP ${r.status})`);

  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let sawCompletion = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      let ev;
      try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
      const type = ev.type || ev.event || '';
      const d = ev.data && typeof ev.data === 'object' ? ev.data : ev;

      if (type === 'message.delta' || type === 'response.output_text.delta') {
        const text = d.delta ?? d.text ?? d.content ?? '';
        if (text) yield { type: 'token', text: String(text) };
      } else if (type === 'tool.started' || type === 'tool.start') {
        yield {
          type: 'tool_start',
          id: d.tool_call_id || d.id || d.request_id || runId,
          name: d.name || d.tool || d.tool_name || 'tool',
          args: d.arguments || d.args || {},
        };
      } else if (type === 'tool.completed' || type === 'tool.complete') {
        yield {
          type: 'tool_result',
          id: d.tool_call_id || d.id || d.request_id || runId,
          name: d.name || d.tool || d.tool_name || 'tool',
          result: typeof d.result === 'string' ? d.result : JSON.stringify(d.result ?? d.output ?? '', null, 2),
        };
      } else if (type === 'approval.request' || type === 'approval.requested') {
        yield {
          type: 'approval',
          requestId: d.request_id || d.id || '',
          generation: d.execution_generation ?? d.generation ?? null,
          name: d.name || d.tool || d.tool_name || 'step',
          args: d.arguments || d.args || {},
          risk: d.reason || d.summary || d.message || '',
        };
      } else if (type === 'subagent.start') {
        yield { type: 'subagent_start', id: d.subagent_id || d.id || d.agent_id || d.preview || String(Math.random()), name: d.name || d.agent_name || d.preview || 'agent' };
      } else if (type === 'subagent.complete') {
        yield { type: 'subagent_done', id: d.subagent_id || d.id || d.agent_id || d.preview || '' };
      } else if (type === 'run.completed' || type === 'run.done') {
        sawCompletion = true;
        yield { type: 'done', status: d.status || 'completed', answer: d.output || d.answer || d.text || '' };
      } else if (type === 'run.failed' || type === 'run.error' || type === 'error') {
        sawCompletion = true;
        yield { type: 'error', message: d.message || d.error || 'The run failed.' };
      }
    }
    if (sawCompletion) break;
  }
}

export async function approve(runId, { requestId, generation, approved }) {
  const { base, key } = await conf();
  const body = { choice: approved ? 'once' : 'deny' };
  if (requestId) body.request_id = requestId;
  if (generation !== null && generation !== undefined) body.execution_generation = generation;
  const r = await fetch(`${base}/v1/runs/${runId}/approval`, { method: 'POST', headers: headers(key), body: JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) throw new Error(`Hermes refused the approval (HTTP ${r.status}): ${text.slice(0, 300)}`);
  return true;
}

export async function stopRun(runId) {
  const { base, key } = await conf();
  try {
    await fetch(`${base}/v1/runs/${runId}/stop`, { method: 'POST', headers: headers(key) });
  } catch {}
}
