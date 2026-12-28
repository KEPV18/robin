import { once } from 'node:events';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Duplex, Readable } from 'node:stream';
import { test } from 'node:test';

const dataDir = await mkdtemp(path.join(os.tmpdir(), 'robin-test-'));
const profile = path.join(dataDir, 'agent');
const configFile = path.join(profile, 'config.yaml');
await mkdir(profile);
await writeFile(path.join(profile, 'gateway.key'), 'test-only-gateway-key', { mode: 0o600 });
process.env.ROBIN_DATA = dataDir;
process.env.ROBIN_AGENT_HOME = profile;
const { handleRequest } = await import('../server.mjs');

function app(requestHandler) {
  return async (url, { body, method = body ? 'POST' : 'GET', headers = {} } = {}) => {
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
      url, method, headers: { host: '127.0.0.1:7070', ...headers },
    });
    const socket = new Duplex({ read() {}, write(_chunk, _encoding, callback) { callback(); } });
    const res = new http.ServerResponse({});
    res.assignSocket(socket);
    const chunks = [];
    const write = res.write.bind(res);
    res.write = (chunk, ...rest) => { chunks.push(String(chunk)); return write(chunk, ...rest); };
    const end = res.end.bind(res);
    res.end = (chunk, ...rest) => {
      if (chunk) chunks.push(String(chunk));
      return end(chunk, ...rest);
    };
    const done = once(res, 'finish');
    await requestHandler(req, res);
    return {
      response: res,
      async result() {
        await done;
        socket.destroy();
        return { status: res.statusCode, text: chunks.join('') };
      },
    };
  };
}

function events(text) {
  return text.trim().split('\n\n').filter(Boolean).map((frame) => {
    const [, event, data] = frame.split('\n');
    return { type: event.slice(7), ...JSON.parse(data.slice(6)) };
  });
}

const request = app(handleRequest);
const json = async (...args) => {
  const { status, text } = await (await request(...args)).result();
  return { status, value: JSON.parse(text) };
};
const journalFile = path.join(dataDir, 'jobs.json');
const selectedModels = [];
const runRequests = [];
const decisions = [];
const stops = [];
const streams = new Map();
const receivedConversation = new Map();
const originalFetch = globalThis.fetch;

const frame = (event) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\r\n\r\n`);
const models = () => new Response(JSON.stringify({ data: [{ id: 'robin-agent' }] }));

globalThis.fetch = async (url, options) => {
  const target = new URL(url);
  assert.equal(target.hostname, '127.0.0.1');
  assert.equal(options.headers.Authorization, 'Bearer test-only-gateway-key');
  if (target.pathname === '/v1/models') return models();
  if (target.pathname === '/v1/runs') {
    const sent = JSON.parse(options.body);
    const config = JSON.parse(await readFile(configFile, 'utf8'));
    const id = `run_${runRequests.length + 1}`;
    selectedModels.push(config.model);
    runRequests.push(sent);
    const history = receivedConversation.get(sent.session_id) || [];
    receivedConversation.set(sent.session_id, [...history, sent.input]);
    streams.set(id, { prompt: sent.input, history, runtime: { provider: config.model.provider, model: config.model.default } });
    return Response.json({ run_id: id });
  }

  const [, , , id, action] = target.pathname.split('/');
  const state = streams.get(id);
  assert.ok(state);
  const done = (output) => {
    const runtime = state.prompt === 'unexpected provider' ? { provider: 'other', model: 'other' } : state.runtime;
    state.controller.enqueue(frame({ event: 'run.completed', output, runtime }));
    state.controller.close();
  };
  if (action === 'events') {
    return new Response(new ReadableStream({
      start(controller) {
        state.controller = controller;
        if (state.prompt === 'read a fixture') {
          controller.enqueue(frame({ event: 'tool.started', tool: 'read_file', preview: 'fixture.txt' }));
          controller.enqueue(frame({ event: 'tool.completed', tool: 'read_file', preview: 'fixture contents' }));
          controller.enqueue(frame({ event: 'subagent.start', subagent_id: 'helper' }));
          controller.enqueue(frame({ event: 'subagent.complete', subagent_id: 'helper' }));
          const token = frame({ event: 'message.delta', delta: 'Robin ✓' });
          controller.enqueue(token.slice(0, -9));
          controller.enqueue(token.slice(-9));
          done('Robin ✓');
        } else if (['exit failure','failed helper','unverified','missing result','read recovery'].includes(state.prompt)) {
          const send = event => controller.enqueue(frame(event));
          if (state.prompt === 'failed helper') {
            send({event:'subagent.start',subagent_id:'analyst'});
            send({event:'subagent.complete',subagent_id:'analyst',status:'failed'});
          } else if (state.prompt === 'read recovery') {
            for (const error of [true,false]) {
              send({event:'tool.started', tool:'read_file', preview:'fixture.txt'});
              send({event:'tool.completed', tool:'read_file', error});
            }
          } else {
            send({event:'tool.started',tool:'terminal',preview:'fixture'});
            if (state.prompt === 'exit failure') send({event:'tool.completed',tool:'terminal',exit_code:5});
            if (state.prompt === 'unverified') send({event:'tool.completed',tool:'terminal',preview:'{"verified":false}'});
          }
          done('Everything worked.');
        } else if (state.prompt === 'recover same run') {
          controller.close();
        } else if (['needs approval','remember approval','cancel me'].includes(state.prompt)) {
          controller.enqueue(frame({
            event: 'approval.request', request_id: 'decision-1', execution_generation: 7,
            choices:state.prompt==='remember approval'?['once','always','deny']:['once','deny'],
            command: 'echo fixture', description: 'Fixture approval',
          }));
        } else if (state.prompt === 'v1 approval') {
          controller.enqueue(frame({ event: 'approval.request', prompt_id: 'decision-2', execution_generation: 8,
            choices: ['once', 'deny'], command: 'echo fixture' }));
        } else if (state.prompt === 'unnamed runtime') {
          controller.enqueue(frame({ event: 'run.completed', output: 'ok', runtime: { provider: '', model: '' } }));
          controller.close();
        } else if (state.prompt === 'disconnect') {
          controller.enqueue(frame({ event: 'message.delta', delta: 'partial answer' }));
          controller.close();
        } else if (state.prompt === 'provider error') {
          controller.enqueue(frame({ event: 'run.failed', error: 'Provider denied the key.' }));
          controller.close();
        } else {
          done(`Previous: ${state.history.at(-1)}`);
        }
      },
    }));
  }
  if (!action && state.prompt === 'recover same run') {
    assert.equal(options.method, 'GET');
    if (!state.queried) { state.queried=true; return new Response('',{status:503}); }
    return Response.json({status:'completed',run_id:id,output:'Saved once',runtime:state.runtime});
  }
  if (action === 'approval') {
    decisions.push(JSON.parse(options.body));
    done('Decision recorded.');
    return Response.json({ ok: true });
  }
  if (action === 'stop') {
    stops.push(id);
    state.controller.enqueue(frame({ event: 'run.cancelled' }));
    state.controller.close();
    return Response.json({ ok: true });
  }
  throw new Error(`Unexpected endpoint: ${target.pathname}`);
};

const pause = () => new Promise((resolve) => setTimeout(resolve, 10));
async function until(check) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check()) return;
    await pause();
  }
  assert.fail('Timed out waiting for application state');
}

async function job(prompt) {
  const result = await json('/api/jobs', { body: { prompt, sessionId: 'same-conversation' } });
  assert.equal(result.status, 200);
  return result.value.job.id;
}

async function finished(id) {
  const response = await (await request(`/api/jobs/${id}/stream`)).result();
  assert.equal(response.status, 200);
  await until(async () => JSON.parse(await readFile(journalFile, 'utf8')).find((item) => item.id === id)?.ended);
  return events(response.text);
}

test('Robin HTTP handlers and upstream run protocol', async (t) => {
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await rm(dataDir, { recursive: true, force: true });
  });

  await t.test('routes tools and subagents and keeps one conversation across a provider change', async () => {
    let changed = await json('/api/settings', { body: { provider: 'ollama', model: 'llama-local' } });
    assert.equal(changed.status, 200);
    const first = await finished(await job('read a fixture'));
    assert.deepEqual(first.map((event) => event.type),
      ['context', 'tool_start', 'tool_result', 'subagent_start', 'subagent_done', 'token', 'answer', 'done', 'job_end']);
    assert.equal(first[1].id, first[2].id);
    assert.equal(first[2].result, 'fixture contents');
    assert.equal(first.find((event) => event.type === 'token').text, 'Robin ✓');

    changed = await json('/api/settings', { body: { provider: 'anthropic', model: 'claude-test', api_key: 'private-test-key' } });
    assert.equal(changed.status, 200);
    assert.equal(changed.value.has_key, true);
    assert.doesNotMatch(JSON.stringify(changed.value), /private-test-key/);
    const store = path.join(profile, 'providers.json');
    if (process.platform === 'win32') {
      assert.doesNotMatch(await readFile(store, 'utf8'), /private-test-key/);
      assert.doesNotMatch(await readFile(path.join(profile, 'gateway.key'), 'utf8'), /test-only-gateway-key/);
    } else assert.equal((await stat(store)).mode & 0o777, 0o600);
    const second = await finished(await job('repeat last request'));
    assert.equal(second.find((event) => event.type === 'answer').text, 'Previous: read a fixture');
    assert.equal(runRequests[0].session_id, runRequests[1].session_id);
    assert.match(runRequests[1].instructions, /You are ROBIN/);
    assert.match(runRequests[1].instructions, /Recent completed jobs in this conversation/);
    assert.match(runRequests[1].instructions, /read_file✓/);
    assert.deepEqual(selectedModels.map((route) => [route.provider, route.default]), [
      ['custom', 'llama-local'], ['anthropic', 'claude-test'],
    ]);
    assert.deepEqual(JSON.parse(await readFile(configFile, 'utf8')).fallback_providers ?? [], []);
  });

  await t.test('requires the active approval and forwards its request ID and generation', async () => {
    const id = await job('needs approval');
    await until(async () => (await json(`/api/jobs/${id}`)).value.job.status === 'waiting');
    const changes = await json('/api/settings', { body: { provider: 'ollama', model: 'while-busy' } });
    assert.equal(changes.status, 409);
    assert.equal((await json(`/api/jobs/${id}/approve`, { body: { id: 'wrong', approved: true } })).status, 409);
    assert.equal((await json(`/api/jobs/${id}/approve`,{body:{id:'decision-1',approved:true,always:true}})).status,409);
    const decision = await json(`/api/jobs/${id}/approve`, { body: { id: 'decision-1', approved: false } });
    assert.equal(decision.value.resolved, true);
    assert.deepEqual(decisions, [{ choice: 'deny', request_id: 'decision-1', execution_generation: 7 }]);
    const finishedEvents = await finished(id);
    assert.equal(finishedEvents.find((event) => event.type === 'approval_required').args.command, 'echo fixture');
    assert.equal(finishedEvents.at(-1).status, 'done');
    assert.equal(finishedEvents.find(event => event.type === 'done').receipt.state, 'declined');
  });

  await t.test('accepts the v1 engine: prompt_id approvals and a runtime without names', async () => {
    const id = await job('v1 approval');
    await until(async () => (await json(`/api/jobs/${id}`)).value.job.status === 'waiting');
    await json(`/api/jobs/${id}/approve`, { body: { id: 'decision-2', approved: false } });
    assert.deepEqual(decisions.at(-1), { choice: 'deny', request_id: 'decision-2', execution_generation: 8 });
    assert.equal((await finished(id)).at(-1).status, 'done');
    assert.equal((await finished(await job('unnamed runtime'))).at(-1).status, 'done');
  });

  await t.test('tool evidence and helper failures override optimistic summaries',async()=>{
    for (const prompt of ['exit failure','failed helper','unverified','missing result']) {
      const trace = await finished(await job(prompt));
      assert.equal(trace.at(-1).status,'failed');
      assert.equal(trace.find(e => e.type === 'error').receipt.state,'incomplete');
      assert.ok(!trace.some(e => e.type === 'done' || e.type === 'answer'));
    }
    const recovered=await finished(await job('read recovery'));
    assert.equal(recovered.find(e=>e.type==='done').receipt.recovered,1);
    assert.equal(recovered.at(-1).status,'done');
    const n=runRequests.length;
    const same=await finished(await job('recover same run'));
    assert.equal(same.find(e=>e.type==='done').receipt.reconnected,true);
    assert.equal(same.find(e=>e.type==='answer').text,'Saved once');
    assert.equal(runRequests.length,n+1);
  });

  await t.test('permanent approval is sent only when offered by the engine',async()=>{
    const id=await job('remember approval');
    await until(async () => (await json(`/api/jobs/${id}`)).value.job.status === 'waiting');
    const response=await json(`/api/jobs/${id}/approve`,{body:{id:'decision-1',approved:true,always:true}});
    assert.equal(response.value.resolved,true);
    assert.deepEqual(decisions.at(-1),{choice:'always',request_id:'decision-1',execution_generation:7});
    assert.equal((await finished(id)).find(event=>event.type==='approval_required').canRemember,true);
  });

  await t.test('cancels the upstream run and never records an interrupted stream as successful', async () => {
    const id = await job('cancel me');
    await until(async () => (await json(`/api/jobs/${id}`)).value.job.status === 'waiting');
    assert.equal((await json(`/api/jobs/${id}/stop`, { method: 'POST' })).status, 200);
    assert.ok(stops.length === 1);
    assert.equal((await finished(id)).at(-1).status, 'stopped');
    for (const prompt of ['disconnect', 'provider error', 'unexpected provider']) {
      const failed = await finished(await job(prompt));
      assert.equal(failed.at(-1).status, 'failed');
      assert.ok(failed.some((event) => event.type === 'error'));
      assert.ok(!failed.some((event) => event.type === 'done'));
    }
  });

  await t.test('uses persistent profile memory and skills and recovers unfinished jobs without replay', async () => {
    await mkdir(path.join(profile, 'memories'));
    await writeFile(path.join(profile, 'memories', 'USER.md'), 'Fixture preference');
    await json('/api/skills', { body: { name: 'Inspect fixture', use_when: 'Inspecting a fixture', steps: 'Read fixture.txt' } });
    const persisted = JSON.parse(await readFile(journalFile, 'utf8'));
    persisted.push({ id: 'interrupted', title: 'Interrupted job', status: 'running', answer: '', steps: [], createdAt: Date.now() });
    await writeFile(journalFile, JSON.stringify(persisted));

    const before = runRequests.length;
    const { handleRequest: afterRestart } = await import('../server.mjs?restart');
    const recovered = app(afterRestart);
    const failed = await (await recovered('/api/jobs/interrupted/stream')).result();
    assert.equal(events(failed.text).at(-1).status, 'failed');
    assert.equal(runRequests.length, before);
    const memory = JSON.parse((await (await recovered('/api/memory')).result()).text);
    assert.equal(memory.facts[0].text, 'Fixture preference');
    assert.ok(memory.jobs.length > 0);
    const skills = JSON.parse((await (await recovered('/api/skills')).result()).text);
    assert.deepEqual(skills.skills, [{ name: 'custom/inspect-fixture' }]);
  });

  await t.test('keeps provider changes blocked while queued work is waiting', async () => {
    const first = await job('needs approval');
    await until(async () => (await json(`/api/jobs/${first}`)).value.job.status === 'waiting');
    const queued = await job('queued behind approval');
    assert.equal((await json('/api/settings', { body: { provider: 'ollama', model: 'blocked-while-queued' } })).status, 409);
    await json(`/api/jobs/${first}/approve`, { body: { id: 'decision-1', approved: false } });
    assert.equal((await finished(first)).at(-1).status, 'done');
    const later = await finished(queued);
    assert.equal(later.at(-1).status, 'done');
    assert.ok(later.some((event) => event.type === 'answer'));
  });

  await t.test('rejects a cross-origin write', async () => {
    const refused = await json('/api/settings', { headers: { origin: 'https://untrusted.example' }, body: { provider: 'ollama' } });
    assert.equal(refused.status, 403);
  });
});
