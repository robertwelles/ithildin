import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../track/server.js';
import { EXAMPLE_SITE } from '../track/site.js';

const UPC = '036000291452';

async function start(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ithildin-'));
  const logFile = options.logFile ?? path.join(dir, 'log', 'events.jsonl');
  const server = createServer({ site: EXAMPLE_SITE, logFile, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = async () => { if (server.listening) { server.closeAllConnections(); server.close(); await once(server, 'close'); } };
  t.after(async () => { await stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, {
      method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body),
    });
    return [res.status, await res.json()];
  };
  return { base, call, stop, logFile };
}

test('link, read, look up, and survive a restart with a torn last line', async (t) => {
  const a = await start(t);
  assert.equal((await a.call('POST', '/api/links', { tag: 7, barcode: UPC }))[0], 201);
  assert.equal((await a.call('POST', '/api/links', { tag: 7, barcode: UPC }))[0], 409);
  assert.deepEqual(await a.call('POST', '/api/reads', [{ reader: 'bench', tag: 7 }, { reader: 'conveyor', tag: 7 }]), [200, { accepted: 2 }]);
  const [, before] = await a.call('GET', '/api/items/7-1');
  assert.equal(before.zone, 'belt');
  await a.stop();
  fs.appendFileSync(a.logFile, '{"type":"read","rea');

  const b = await start(t, { logFile: a.logFile });
  assert.deepEqual((await b.call('GET', '/api/items/7-1'))[1], before);
  assert.equal((await b.call('DELETE', '/api/links/7'))[0], 200);
  await b.stop();
  const c = await start(t, { logFile: a.logFile });
  assert.deepEqual((await c.call('GET', '/api/items'))[1], []);
});

test('a batch with one bad read is refused whole', async (t) => {
  const { call } = await start(t);
  await call('POST', '/api/links', { tag: 7, barcode: UPC });
  assert.equal((await call('POST', '/api/reads', [{ reader: 'bench', tag: 7 }, { reader: 'nope', tag: 7 }]))[0], 400);
  assert.equal((await call('GET', '/api/items/7-1'))[1].zone, null);
});

test('future times, wrong types and large bodies are refused', async (t) => {
  const { call, base } = await start(t);
  assert.equal((await call('POST', '/api/reads', { reader: 'bench', tag: 7, at: Date.now() + 3_600_000 }))[0], 400);
  assert.equal((await fetch(`${base}/api/reads`, { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await call('POST', '/api/reads', { x: 'a'.repeat(1 << 20) }))[0], 413);
  assert.equal((await call('POST', '/api/reads', null))[0], 400);
});

test('the token guards the API', async (t) => {
  const { call } = await start(t, { token: 'secret' });
  assert.equal((await call('GET', '/api/items'))[0], 401);
  assert.equal((await call('GET', '/api/items', null, { authorization: 'Bearer secret' }))[0], 200);
});

test('serves the page in live mode and nothing outside its folders', async (t) => {
  const { base } = await start(t);
  assert.match(await (await fetch(`${base}/`)).text(), /name="mode" content="live"/);
  for (const p of ['/package.json', '/app/..%2fpackage.json', '/track/../package.json', '/.git/config']) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }
});
