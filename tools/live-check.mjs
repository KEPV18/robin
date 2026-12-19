import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const base = `http://127.0.0.1:${process.env.ROBIN_PORT || 17170}`;
const sessionId = randomUUID();
const marker = `robin-${randomUUID()}`;

async function request(route, options) {
  const result = await fetch(base + route, { signal: AbortSignal.timeout(90000), ...options });
  if (!result.ok) throw new Error(`Robin Agent returned HTTP ${result.status} for ${route}.`);
  return result;
}

async function turn(prompt) {
  const response = await request('/api/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt, sessionId, check: true }),
  });
  const { job } = await response.json();
  const output = await (await request(`/api/jobs/${job.id}/stream`)).text();
  const events = output.trim().split('\n\n').map((frame) => {
    const type = frame.match(/^event: (.+)$/m)?.[1];
    const data = frame.match(/^data: (.+)$/m)?.[1];
    return [type, data ? JSON.parse(data) : {}];
  });
  const failure = events.find(([type]) => type === 'error');
  assert.equal(failure, undefined, failure?.[1]?.message);
  assert.ok(events.some(([type, data]) => type === 'done' && !data.aborted), 'Expected a confirmed run completion');
  return events.findLast(([type]) => type === 'answer')?.[1].text || '';
}

try {
  await request('/');
  const health = await (await request('/api/health')).json();
  assert.ok(!health.mock, 'Start Robin Agent in its normal mode before the live check.');
  const gateway = await (await request('/api/agent')).json();
  assert.ok(gateway.up, gateway.error);
  const first = await turn(`Reply with your assistant name and this exact test marker: ${marker}. Do not use tools.`);
  assert.match(first, /robin/i);
  assert.ok(first.includes(marker), 'The first response omitted the test marker');
  const second = await turn('Repeat only the exact test marker from my previous message. Do not use tools.');
  assert.ok(second.includes(marker), 'The second response did not recover the previous message');
  console.log(`Robin Agent live check passed with ${health.model}.`);
} catch (error) {
  process.exitCode = 1;
  const code = error.cause?.code;
  console.error(`Robin Agent live check failed: ${error.message}${code ? ` (${code})` : ''}`);
}
