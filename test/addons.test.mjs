import test from 'node:test';
import { privateDirectory, makeWritable } from './private-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const { addons } = createRequire(import.meta.url)('../desktop/electron/addons.cjs');
const PLUGIN = fileURLToPath(new URL('../desktop/robin_workspace/__init__.py', import.meta.url));
function home() { return privateDirectory('robin-addons-'); }
function put(data, name, card, code) {
  const folder = path.join(data, 'addons', name); fs.mkdirSync(folder, { recursive: true, mode: 0o700 }); fs.chmodSync(folder, 0o700);
  fs.writeFileSync(path.join(folder, 'addon.json'), JSON.stringify(card)); if (code) fs.writeFileSync(path.join(folder, 'index.cjs'), code);
  return folder;
}
const GOOD = `module.exports={create:host=>({run:async(req,client)=>({got:req.target,data:host.data,client}),refuse:t=>/closed/.test(t)?'Not this one.':undefined,facts:()=>({count:3}),start:()=>host.began()})}`;

test('Robin works the same without any add-on', () => {
  const a = addons({ data: home() });
  assert.equal(a.run({ action: 'garden' }), null); assert.equal(a.refuse('https://x.com'), undefined); assert.deepEqual(a.facts(), {}); a.start();
});

test('an add-on gets what Robin hands over and answers its own actions only', async () => {
  const data = home(); let began = 0; put(data, 'garden', { actions: ['garden'] }, GOOD);
  const a = addons({ data, host: { data, began: () => began++ } });
  assert.deepEqual(await a.run({ action: 'garden', target: 'rose' }, 7), { got: 'rose', data, client: 7 });
  assert.equal(a.run({ action: 'mail' }), null); assert.equal(a.refuse('https://closed.test'), 'Not this one.'); assert.equal(a.refuse('https://x.com'), undefined);
  assert.deepEqual(a.facts(), { count: 3 }); a.start(); assert.equal(began, 1);
});

test('a broken add-on, or one that others can change, says so and stops nothing else', async () => {
  const data = home(), said = [];
  put(data, 'a-broken', { actions: ['broken'] }, 'throw Error("no luck")'); put(data, 'b-garden', { actions: ['garden'] }, GOOD);
  makeWritable(put(data, 'c-open', { actions: ['open-door'] }, GOOD));
  const a = addons({ data, host: { data, began() { throw Error('late'); } }, say: line => said.push(line) });
  assert.match(a.run({ action: 'broken' }).error, /no luck/); assert.match(a.run({ action: 'open-door' }).error, /changed by others/);
  assert.equal((await a.run({ action: 'garden', target: 1 })).got, 1); a.start(); assert.equal(said.length, 3);
});

test('the model hears about an add-on only where it is installed and set up', () => {
  const data = home(), folder = put(data, 'garden', { actions: ['garden'], texts: [{ file: 'a.txt' }, { file: 'b.txt', with: 'site.json' }] });
  fs.writeFileSync(path.join(folder, 'a.txt'), 'Garden: action garden {x:1}.\n'); fs.writeFileSync(path.join(folder, 'b.txt'), 'The site is {place}.\n');
  const ask = where => JSON.parse(execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', '-c', `import importlib.util,json,sys
s=importlib.util.spec_from_file_location('w',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);print(json.dumps(m.add_ons()))`, PLUGIN], { env: { ...process.env, HERMES_HOME: path.join(where, 'agent') } }));
  assert.deepEqual(ask(home()), [[], '']);
  assert.deepEqual(ask(data), [['garden'], 'Garden: action garden {x:1}. ']);
  fs.writeFileSync(path.join(data, 'site.json'), '{"place":"north"}');
  assert.equal(ask(data)[1], 'Garden: action garden {x:1}. The site is north. ');
});
