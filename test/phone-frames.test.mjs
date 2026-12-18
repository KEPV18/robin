// The phone's pictures on one open line: each packet is length-prefixed, a new picture goes out without a new
// request, and the line ends when the phone stops watching.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Phone } = require('../desktop/electron/phone/remote.cjs');

function fakePhone() {
  const phone = Object.create(Phone.prototype);
  const layer = { seq: 0, image: null, fields: [], taken() {} };
  Object.assign(phone, { watching: true, layers: new Map([[1, layer]]), waiting: new Set(), viewers: new Set(), notes: [], moved: false,
    sync() {}, tune(ms) { this.tuned = ms; }, views: () => [{ wc: { id: 1 }, x: 0, y: 0, w: 400, h: 300, site: true }] });
  phone.wake = () => { for (const look of [...phone.waiting]) look(); };
  phone.picture = (bytes) => { layer.image = Buffer.from(bytes); layer.seq = (layer.seq || 0) + 1; phone.wake(); };
  return phone;
}
function packets(stream, onPacket) {
  let pending = Buffer.alloc(0);
  stream.on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4 && pending.length >= 4 + pending.readUInt32BE(0)) {
      const size = pending.readUInt32BE(0), body = pending.subarray(4, 4 + size);
      pending = pending.subarray(4 + size);
      const headSize = body.readUInt32BE(0), head = JSON.parse(body.subarray(4, 4 + headSize));
      onPacket(head, body.subarray(4 + headSize));
    }
  });
}

test('pictures stream on one line until the phone stops watching', async (t) => {
  const phone = fakePhone();
  const server = http.createServer((req, res) => phone.frames(new URL(req.url, 'http://x').searchParams, req, res));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  phone.picture([1, 2, 3]);

  const seen = [];
  const finished = new Promise((resolve) => {
    http.get(`http://127.0.0.1:${server.address().port}/frames?w=400&h=300&d=2`, (res) => {
      assert.equal(res.statusCode, 200);
      packets(res, (head, images) => {
        seen.push({ seq: head.seq, bytes: [...images] });
        if (seen.length === 1) setTimeout(() => phone.picture([4, 5]), 20);
        if (seen.length === 2) { phone.watching = false; phone.wake(); }
      });
      res.on('end', resolve);
    });
  });
  await finished;
  assert.deepEqual(seen, [{ seq: 1, bytes: [1, 2, 3] }, { seq: 2, bytes: [4, 5] }]);
  assert.deepEqual(phone.look, { w: 400, h: 300, d: 2 });
  assert.equal(phone.viewers.size, 0, 'a closed line no longer counts as watching');
});

test('a laptop that is not watched answers with no content', async (t) => {
  const phone = fakePhone(); phone.watching = false;
  const server = http.createServer((req, res) => phone.frames(new URL(req.url, 'http://x').searchParams, req, res));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const status = await new Promise((resolve) => http.get(`http://127.0.0.1:${server.address().port}/frames`, (res) => { res.resume(); resolve(res.statusCode); }));
  assert.equal(status, 204);
});
