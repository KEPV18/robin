import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'robin-brain-'));
const vault = path.join(home, 'my vault/Brain');
process.env.XDG_CONFIG_HOME = path.join(home, '.config');
const brain = await import('../lib/brain.mjs');
const config = (more = {}) => { fs.mkdirSync(process.env.XDG_CONFIG_HOME, { recursive: true }); fs.mkdirSync(vault, { recursive: true }); fs.writeFileSync(path.join(process.env.XDG_CONFIG_HOME, 'shared-brain.json'), JSON.stringify({ folder: vault, old: path.join(home, 'old'), ...more })); };
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

test('without its settings the brain is off and nothing fails', async () => {
  assert.equal(await brain.brain(), null);
  assert.deepEqual(await brain.search('anything'), []);
  await assert.rejects(brain.save({ title: 'x', text: 'y' }), /not set up/);
});

test('what one program keeps, another finds, also when Arabic is written another way', async () => {
  config({ kinds: { me: 'أنا' } });
  await brain.save({ kind: 'me', title: 'القهوة', text: 'بيحب القهوة من غير سكر.', by: 'Robin' });
  await brain.save({ kind: 'projects', title: 'Garden', text: 'The garden page lives in ~/garden.', by: 'Claude' });
  const [hit] = await brain.search('عايز قهوه');
  assert.equal(hit.note, 'أنا/القهوة');
  assert.equal((await brain.search('where is the garden page?'))[0].note, 'Projects/Garden');
  assert.deepEqual(await brain.search('garden', { skip: ['Projects'] }), []);
});

test('a second save adds to the note and never replaces it; the same words are not kept twice', async () => {
  assert.equal((await brain.save({ kind: 'projects', title: 'Garden', text: 'It is live now.', by: 'Robin' })).added, true);
  assert.equal((await brain.save({ kind: 'projects', title: 'Garden', text: 'It is live now.', by: 'Robin' })).known, true);
  const { text } = await brain.read('Garden');
  assert.match(text, /lives in ~\/garden/); assert.match(text, /· Robin\nIt is live now\./);
});

test('a correction keeps the old text outside the vault', async () => {
  await brain.fix({ note: 'Garden', before: 'It is live now.', after: 'It costs $& a year.' });
  assert.match((await brain.read('Garden')).text, /It costs \$& a year\./);
  const kept = fs.readdirSync(path.join(home, 'old'));
  assert.match(fs.readFileSync(path.join(home, 'old', kept[0]), 'utf8'), /It is live now\./);
  await assert.rejects(brain.fix({ note: 'Garden', before: 'not there', after: 'x' }), /exactly once/);
});

test('passwords and keys are refused, and no title leaves the folder', async () => {
  for (const text of ['password: hunter22', 'الباسورد هو abcd1234', 'ghp_' + 'a'.repeat(30), 'token = abcdefgh']) await assert.rejects(brain.save({ title: 'x', text }), /password or a key/);
  const { note } = await brain.save({ title: '../../../out', text: 'stays inside' });
  assert.ok(fs.realpathSync(path.join(vault, `${note}.md`)).startsWith(fs.realpathSync(vault)));
  await assert.rejects(brain.read('../../secret'), /no note/);
  await assert.rejects(brain.save({ title: 'x', text: 'y', kind: 'constructor' }), /Unknown kind/);
});

test('any program can use it as an MCP server', async () => {
  const child = spawn(process.execPath, [path.join(root, 'tools/brain.mjs'), 'mcp', '--by', 'Other'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const ask = [['initialize', {}], ['tools/list', {}], ['tools/call', { name: 'brain_save', arguments: { kind: 'lessons', title: 'Rain', text: 'Take a coat.' } }], ['tools/call', { name: 'brain_search', arguments: { query: 'coat' } }], ['tools/call', { name: 'nothing' }]];
  child.stdin.end(ask.map(([method, params], id) => JSON.stringify({ jsonrpc: '2.0', id, method, params })).join('\n') + '\n');
  let out = ''; for await (const c of child.stdout) out += c;
  const got = Object.fromEntries(out.trim().split('\n').map((l) => { const m = JSON.parse(l); return [m.id, m]; }));
  assert.equal(got[0].result.serverInfo.name, 'shared-brain'); assert.equal(got[1].result.tools.length, 5);
  assert.match(got[2].result.content[0].text, /Rain/); assert.match(got[4].error.message, /Unknown tool/);
  assert.match((await brain.read('Rain')).text, /by: Other/);
});

test('setup moves the memory into the vault, keeps the old folder, and Robin gets the action', async () => {
  const h = path.join(home, 'h'), agent = path.join(h, '.local/share/robin/agent'), folder = path.join(h, 'vault/Brain');
  fs.mkdirSync(path.join(agent, 'memories'), { recursive: true }); fs.writeFileSync(path.join(agent, 'memories/USER.md'), 'likes tea\n');
  const env = { PATH: process.env.PATH, HOME: h };
  for (let i = 0; i < 2; i++) { const r = spawnSync('bash', [path.join(root, 'tools/setup-brain.sh'), folder], { env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); }
  assert.equal(fs.readFileSync(path.join(folder, 'Robin/USER.md'), 'utf8'), 'likes tea\n');
  assert.ok(fs.lstatSync(path.join(agent, 'memories')).isSymbolicLink());
  assert.equal(fs.readdirSync(agent).filter((n) => n.startsWith('memories.before')).length, 1);
  const code = `const {addons}=require(${JSON.stringify(path.join(root, 'desktop/electron/addons.cjs'))});const a=addons({data:${JSON.stringify(path.join(h, '.local/share/robin'))}});
    a.run({action:'brain',method:'save',target:'Tea',params:'{"kind":"me","text":"Green tea in the evening."}'}).then(()=>a.run({action:'brain',method:'search',target:'tea evening'})).then(r=>console.log(JSON.stringify(r)))`;
  const got = JSON.parse(execFileSync(process.execPath, ['-e', code], { env, encoding: 'utf8' }));
  assert.equal(got.notes[0].note, 'Me/Tea');
  assert.ok(createRequire(import.meta.url)('../desktop/addons/brain/addon.json').actions.includes('brain'));
});
