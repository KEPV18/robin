import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vault from '../lib/vault.cjs';
import { cleanGatewayEnvironment } from '../lib/agent-runtime.mjs';
import { privateDirectory, assertPrivate } from './private-fixture.mjs';

test('an upgrade migrates provider data without dropping unrelated environment entries', async t => {
  const folder = privateDirectory('robin-upgrade-');
  t.after(() => fs.rmSync(folder, {recursive:true, force:true}));
  const file = path.join(folder, 'providers.json');
  const env = path.join(folder, '.env');
  const record = { custom: { variable:'ROBIN_CUSTOM_API_KEY', key:'local test value', base:'http://localhost:8788/v1' } };
  fs.writeFileSync(file, JSON.stringify(record), {mode:0o600});
  fs.writeFileSync(env, '# personal\nEXAMPLE=kept\nAPI_SERVER_KEY="old"\nROBIN_CUSTOM_API_KEY="local test value"\n');
  assert.deepEqual(vault.get(file), record);
  const first = fs.readFileSync(file,'utf8');
  assertPrivate(file);
  assert.deepEqual(vault.get(file), record);
  assert.equal(fs.readFileSync(file,'utf8'),first);
  if (process.platform === 'win32') {
    assert.ok(first.startsWith(vault.marker));
    assert.ok(!first.includes(record.custom.key));
    assert.throws(() => vault.unpack(first,'phone.json'), /Incorrect credential file/);
  }
  await cleanGatewayEnvironment(folder,record);
  assert.equal(fs.readFileSync(env,'utf8'),'# personal\nEXAMPLE=kept\n');
  fs.writeFileSync(file, vault.marker + 'invalid');
  assert.throws(() => vault.get(file));
  assert.equal(fs.readFileSync(file,'utf8'), vault.marker + 'invalid');
});
