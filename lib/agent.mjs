import { setTimeout as delay } from 'node:timers/promises';
import { AGENT_URL, agentKey, agentStreamText, agentText } from './agent-runtime.mjs';

async function request(route, { body, signal, accept } = {}) {
  const key = await agentKey();
  if (!key) throw new Error('Run the Robin Agent installer to configure the local gateway.');
  return fetch(`${AGENT_URL}/v1/${route}`, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...(accept && { Accept: accept }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
}

async function check(response, action) {
  if (response.ok) return;
  const payload = await response.json().catch(() => null);
  const detail = payload?.error?.message;
  const error=new Error(`Robin Agent ${action} (HTTP ${response.status})${detail ? ': ' + agentText(detail).slice(0, 300) : ''}`);
  if(response.status===429){
    const retry=response.headers.get('retry-after');
    error.retryAt=retry!==null?(/^\d+(?:\.\d+)?$/.test(retry)?Date.now()+1000*Number(retry):Date.parse(retry)):undefined;
    error.retryAt ||= Number(payload?.error?.resets_at)*1000 || undefined;
  }
  throw error;
}

export async function agentStatus() {
  try {
    const response = await request('models', { signal: AbortSignal.timeout(2000) });
    await check(response, 'gateway unavailable');
    await response.json();
    return { up: true };
  } catch (err) {
    return { up: false, error: agentText(err.message) };
  }
}

export async function startRun(input, { sessionId, instructions, signal, worker } = {}) {
  const body = { input, session_id: sessionId, instructions, ...(worker && { provider: worker.provider, model: worker.model }) };
  let response = await request('runs', { body, signal });
  // Right after a restart the engine is up but still settling. It says so, and nothing has started yet.
  for (let i = 0; i < 15 && response.status === 503 && /draining/i.test(await response.clone().text()); i++) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    signal?.throwIfAborted();
    response = await request('runs', { body, signal });
  }
  await check(response, 'could not start the request');
  const { run_id: id } = await response.json();
  if (!id) throw new Error('Robin Agent did not return a run ID.');
  return id;
}

// Only recover the state of the same accepted run. Reposting the prompt could duplicate an action.
export async function* streamRun(runId, signal) {
  try {
    yield* eventsOf(runId, signal);
  } catch (error) {
    if (!error.streamLost || signal?.aborted) throw error;
    for (const ms of [0, 300, 800]) {
      if (ms) await delay(ms, undefined, { signal });
      try {
        const limit = AbortSignal.timeout(3000);
        const response = await request('runs/' + encodeURIComponent(runId), {
          signal: signal ? AbortSignal.any([signal, limit]) : limit,
        });
        if ([401, 403, 404, 410].includes(response.status)) break;
        if (!response.ok) continue;
        const result = await response.json();
        if (result.run_id !== runId) break;
        if (result.status === 'completed' && typeof result.output === 'string') {
          yield { type: 'notice', text: 'Recovered the result of this run from the local gateway.' };
          yield { type: 'done', answer: result.output, runtime: result.runtime, recovered: true };
          return;
        }
        if (result.status === 'cancelled') { yield { type: 'done', aborted: true }; return; }
        if (result.status !== 'running') break;
      } catch { signal?.throwIfAborted(); }
    }
    throw error;
  }
}

const lost = () => Object.assign(new Error('Robin Agent disconnected before completing the request.'), {streamLost:true});
async function* readEvents(response) {
  try { yield* response.body.pipeThrough(new TextDecoderStream()); }
  catch { throw lost(); }
}
async function* eventsOf(runId, signal) {
  const response = await request(`runs/${encodeURIComponent(runId)}/events`, { signal, accept: 'text/event-stream' })
    .catch(() => { throw lost(); });
  if ([502, 503, 504].includes(response.status)) throw lost();
  await check(response, 'could not open the event stream');
  const tools = new Map();
  const visibleToken = agentStreamText();
  let sequence = 0;
  let buffer = '';

  for await (const chunk of readEvents(response)) {
    buffer += chunk;
    let boundary;
    while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
      const frame = buffer.slice(0, boundary.index);
      buffer = buffer.slice(boundary.index + boundary[0].length);
      const data = frame.split(/\r?\n/).filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart()).join('\n');
      if (!data) continue;
      const event = JSON.parse(data);
      const kind = event.event || event.type;
      switch (kind) {
        case 'message.delta': {
          const text = visibleToken(event.delta || '');
          if (text) yield { type: 'token', text };
          break;
        }
        case 'message.interim':
          if (event.text && !event.already_streamed) yield { type: 'notice', text: agentText(event.text) };
          break;
        case 'tool.started': {
          const name = event.tool || 'tool';
          const id = event.tool_call_id || `${runId}-${++sequence}`;
          const active = tools.get(name) || [];
          active.push(id);
          tools.set(name, active);
          yield { type: 'tool_start', id, name, args: event.preview ? { preview: agentText(event.preview) } : {} };
          break;
        }
        case 'tool.failed':
        case 'tool.completed': {
          const name = event.tool || 'tool';
          const active=tools.get(name)||[];
          const id = event.tool_call_id || active[0];
          if(active.includes(id))active.splice(active.indexOf(id),1);
          yield { type: 'tool_result', id, name, result: agentText(event.preview || ''), error: kind==='tool.failed'||Boolean(event.error||event.is_error),
            ...(Number.isFinite(event.duration)?{durationMs:Math.round(event.duration*1000)}:{}),
            ...(Number.isInteger(event.exit_code)?{exitCode:event.exit_code}:{}) };
          break;
        }
        case 'approval.request':
          yield {
            type: 'approval',
            canRemember: Array.isArray(event.choices) && event.choices.includes('always') &&
              !event.smart_denied && event.allow_session!==false && event.allow_permanent!==false,
            // Engines from v1 on name it prompt_id.
            requestId: event.request_id || event.prompt_id,
            generation: event.execution_generation,
            name: event.tool || 'terminal',
            args: event.command ? { command: agentText(event.command) } : {},
            risk: agentText(event.description || event.reason || 'Robin Agent is waiting for your decision.'),
          };
          break;
        case 'subagent.start':
        case 'subagent.complete':
          yield {
            type: kind === 'subagent.start' ? 'subagent_start' : 'subagent_done',
            id: event.subagent_id || event.child_session_id || (event.delegation_id && event.delegation_id + ':' + (event.task_index ?? '')),
            ...(event.status && {status: event.status}),
            name: event.name || 'agent',
          };
          break;
        case 'run.completed': {
          const text = visibleToken('', true);
          if (text) yield { type: 'token', text };
          yield { type: 'done', answer: event.output, runtime: event.runtime };
          return;
        }
        case 'run.cancelled':
          yield { type: 'done', aborted: true };
          return;
        case 'run.failed':
        case 'run.interrupted':
          {const limit=/max_iterations_reached\((\d+)\/(\d+)\)/.exec([event.turn_exit_reason,event.error?.message,event.error].join(' '));
          if(limit)throw new Error('Robin used '+limit[1]+' of '+limit[2]+' model calls for this task. The task is incomplete. Review the completed steps before continuing.');
          const error=new Error(agentText(event.error?.message || event.error || event.turn_exit_reason || 'Robin Agent did not complete the request.'));
          error.retryAt=Number(event.error?.resets_at)*1000||undefined;
          throw error;}
      }
    }
  }
  throw lost();
}

export async function approve(runId, { requestId, generation, approved, always=false }) {
  const response = await request(`runs/${encodeURIComponent(runId)}/approval`, {
    body: { choice: approved ? (always ? 'always' : 'once') : 'deny', request_id: requestId, execution_generation: generation },
    signal: AbortSignal.timeout(5000),
  });
  await check(response, 'could not record the decision');
}

export async function stopRun(runId) {
  const response = await request(`runs/${encodeURIComponent(runId)}/stop`, {
    body: {}, signal: AbortSignal.timeout(5000),
  });
  await check(response, 'could not stop the request');
}
