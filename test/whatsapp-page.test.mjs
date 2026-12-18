import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
// The page script lives in a template string, where \b or \d with one backslash silently turns into something else.
test('patterns in the WhatsApp page script keep their backslashes', () => {
  const src = fs.readFileSync(new URL('../desktop/electron/whatsapp.cjs', import.meta.url), 'utf8');
  const page = src.slice(src.indexOf('const PAGE=`') + 12, src.indexOf('})()`', src.indexOf('const PAGE=`')));
  assert.ok(page.length > 1000);
  assert.deepEqual(page.match(/(?<!\\)\\[bdswDSW]/g), null);
  assert.match('wds-ic-read', /^wds-ic-(?:read|delivered|sent)(?![a-z])/);
});
