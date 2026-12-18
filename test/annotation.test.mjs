import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { annotation } = createRequire(import.meta.url)('../desktop/electron/annotation.cjs');
const ID = '11111111-2222-4333-8444-555555555555';
function setup({ refuse, allow = true } = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-')), calls = [], asked = [];
  fs.writeFileSync(path.join(data, 's.json'), JSON.stringify({ token: 'SECRET' }));
  fs.writeFileSync(path.join(data, 'annotation.json'), JSON.stringify({ session: path.join(data, 's.json') }));
  const job = { id: ID, status: { code: 1, message: 'open' }, annotator: { email: 'a@x.com' }, frameTotal: 21 };
  const a = annotation({ data, home: data, ask: async (i) => { asked.push(i); return allow; }, request: async (url, o) => {
    calls.push([o.method, url, o.body]);
    if (o.method === 'PATCH') { if (refuse) return { status: 200, json: async () => ({ code: 2000, message: 'Not enough permissions' }) }; job.annotator = { email: JSON.parse(o.body).annotator }; }
    return { status: 200, json: async () => ({ code: 0, data: structuredClone(job) }) };
  } });
  return { a, calls, asked };
}
const client = { destroyed: false };
test('a task is read through the API and the session never comes back', async () => {
  const { a } = setup();
  const r = await a.run({ method: 'job', target: 'task ' + ID }, client);
  assert.equal(r.jobs[0].annotator, 'a@x.com');
  assert.ok(!JSON.stringify(r).includes('SECRET'));
});
test('other sites and other paths are refused', async () => {
  const { a, calls } = setup();
  for (const target of ['https://evil.example/api/v2/job', '/login', '//evil.example/api/v2/x', '/api/../admin']) assert.ok((await a.run({ method: 'get', target }, client)).error, target);
  assert.equal(calls.length, 0);
});
test('a change needs approval and is read back', async () => {
  const no = setup({ allow: false });
  assert.ok((await no.a.run({ method: 'assign', target: ID, params: '{"annotator":"b@x.com"}' }, client)).error);
  assert.ok(!no.calls.some((c) => c[0] === 'PATCH'));
  const yes = setup();
  const r = await yes.a.run({ method: 'assign', target: ID, params: '{"annotator":"b@x.com"}' }, client);
  assert.ok(r.confirmed && yes.asked.length === 1);
  assert.ok((await yes.a.run({ method: 'assign', target: ID, params: { annotator: 'b@x.com' } }, client)).alreadyAssigned);
  assert.match((await setup({ refuse: true }).a.run({ method: 'assign', target: ID, params: { annotator: 'b@x.com' } }, client)).error, /Not enough permissions/);
});
test('the website itself is recognised', () => {
  const { a } = setup();
  assert.ok(a.isPage('https://anno.tensor.center/job/1') && !a.isPage('https://example.com'));
});
