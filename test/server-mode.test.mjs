// Robin on a server: the pairing link, the check of its certificate, and who may reach it. The screenless run itself is skipped without Electron.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url), root = path.resolve(import.meta.dirname, '..');
const { parse, same } = require('../desktop/viewer/link.cjs'), { Pairing, near } = require('../desktop/electron/phone/remote.cjs');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('the link that Robin shows is understood, and only its own certificate is taken', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'robin-link-')), a = new Pairing(dir), saved = a.create(), link = parse(a.link(saved));
  assert.ok(link.hosts.length && link.key === saved.token && link.port === 17443);
  assert.equal(same(saved.cert, link.print), true);
  assert.equal(same(new Pairing(fs.mkdtempSync(path.join(os.tmpdir(), 'robin-link-'))).create().cert, link.print), false);
  assert.equal(same('no certificate', link.print), false);
});
test('broken or strange links are refused', () => {
  const ok = 'robin://pair?h=10.0.0.2&p=17443&k=' + 'k'.repeat(43) + '&f=' + 'f'.repeat(43); assert.ok(parse(ok));
  for (const bad of ['', null, 'https://example.com', ok.replace('robin:', 'https:'), ok.replace('p=17443', 'p=99999'), ok.replace('10.0.0.2', 'a b/c@d'), ok.replace(/k=k+/, 'k=short'), ok.replace(/f=f+/, 'f=x')]) assert.equal(parse(bad), null, String(bad));
});
test('only the home network and Tailscale may reach it, never the open internet', () => {
  for (const ip of ['127.0.0.1', '192.168.0.2', '10.0.0.2', '100.90.1.1', '::ffff:10.0.0.2', 'fd00::1']) assert.ok(near(ip), ip);
  for (const ip of ['8.8.8.8', '100.20.1.1', '172.40.0.1', '2001:db8::1', '', null]) assert.ok(!near(ip), String(ip));
});

const electron = (() => { try { return execFileSync('bash', ['-c', 'command -v electron43'], { encoding: 'utf8' }).trim(); } catch { return ''; } })();
test('Robin runs without any screen, and a paired computer can look in', { skip: !electron && 'Electron 43 is not installed', timeout: 60000 }, async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'robin-server-')), port = 20000 + Math.floor(Math.random() * 9000), phone = port + 10000;
  const env = { ...process.env, ROBIN_DATA: data, ROBIN_AGENT_HOME: path.join(data, 'agent'), ROBIN_PORT: String(port), ROBIN_AGENT_PORT: String(port + 1), ROBIN_PHONE_PORT: String(phone), ROBIN_NO_NVIDIA_WATCH: '1' };
  fs.mkdirSync(env.ROBIN_AGENT_HOME); delete env.DISPLAY; delete env.WAYLAND_DISPLAY;
  const run = spawn('bash', [path.join(root, 'tools/server.sh'), 'server'], { env, stdio: 'ignore' });
  t.after(async () => { run.kill(); await new Promise((r) => run.exitCode !== null ? r() : run.once('exit', r)); await wait(500); fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const shown = execFileSync('bash', [path.join(root, 'tools/server.sh'), 'pair'], { env, encoding: 'utf8' }), link = parse(/'(robin:[^']+)'/.exec(shown)[1]);
  const ask = (path_, key = link.key) => new Promise((r) => { const q = https.get({ host: '127.0.0.1', port: phone, path: path_, rejectUnauthorized: false, headers: { authorization: 'Bearer ' + key } }, (s) => { let d = ''; s.on('data', (b) => { d += b; if (path_ === '/live' && d.includes('"state":{"')) q.destroy(); }); s.on('close', () => r([s.statusCode, d])); }); q.on('error', () => r([0, ''])); });
  let hello = [0]; for (let i = 0; i < 80 && hello[0] !== 200; i++) { await wait(300); hello = await ask('/hello'); }
  assert.equal(hello[0], 200); assert.equal((await ask('/hello', 'x'.repeat(43)))[0], 401);
  const live = await Promise.race([ask('/live'), wait(15000).then(() => [0, 'nothing'])]); assert.match(live[1], /"parts":\{/); assert.match(live[1], /card-system|System/);
});
