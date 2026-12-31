import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, mkdir, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { readinessHandler } from '../src/routes/readiness.js';

async function endpoint(t, overrides = {}) {
  process.env.AVAILS_ADMIN_SECRET = 'test-admin';
  process.env.AVAILS_SERVICE_PDS = 'https://pds.test';
  const app = express();
  app.get('/api/admin/readiness', readinessHandler({
    oauthReady: () => true,
    sessionReady: async () => true,
    fetchPds: async () => Response.json({ did: 'did:web:pds.test' }),
    ...overrides,
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return async (token = 'test-admin', suffix = '') => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/readiness${suffix}`, {
      headers: token ? { Authorization: 'Bearer ' + token } : {},
    });
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return { status: res.status, body: await res.json() };
  };
}

test('rejects missing, URL, wrong and unconfigured credentials before all probes', async t => {
  let calls = 0;
  const count = () => ++calls;
  const get = await endpoint(t, { oauthReady: count, sessionReady: count, fetchPds: count });
  for (const result of [await get(''), await get('', '?key=test-admin'), await get('other')]) {
    assert.equal(result.status, 403);
    assert.equal(result.body.checks, undefined);
  }
  delete process.env.AVAILS_ADMIN_SECRET;
  assert.equal((await get()).status, 403);
  assert.equal(calls, 0);
});

test('checks the configured login PDS or default without forwarding credentials', async t => {
  const requests = [];
  const get = await endpoint(t, { fetchPds: async (url, init) => {
    requests.push(new Request(url, init));
    return Response.json({ did: 'did:web:pds.test' });
  } });
  for (const host of ['pds.test', 'bsky.social']) {
    assert.deepEqual(await get('test-admin', '?pds=https://other.test'), {
      status: 200, body: { status: 'ready', checks: { oauth: true, sessions: true, pds: true } },
    });
    const req = requests.shift();
    assert.equal(req.url, `https://${host}/xrpc/com.atproto.server.describeServer`);
    assert.equal(req.method, 'GET');
    assert.equal(req.redirect, 'error');
    assert.equal(req.headers.has('authorization'), false);
    delete process.env.AVAILS_SERVICE_PDS;
  }
});

test('isolates failures and returns no provider or session details', async t => {
  let oauth = false;
  let sessions = false;
  const get = await endpoint(t, {
    oauthReady: () => oauth,
    sessionReady: async () => { if (!sessions) throw Error('private path'); return true; },
  });
  assert.deepEqual(await get(), { status: 503, body: {
    status: 'degraded', checks: { oauth: false, sessions: false, pds: true },
  } });
  oauth = sessions = true;
  assert.equal((await get()).status, 200);
});

test('bad, unreachable and slow PDS responses fail closed and allow recovery', async t => {
  const replies = [
    () => Response.json({ did: 'did:web:test' }, { status: 502 }),
    () => new Response('not JSON'),
    () => Response.json({}),
    () => { throw Error('upstream secret'); },
    signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    () => Response.json({ did: 'did:web:test' }),
  ];
  const get = await endpoint(t, {
    timeoutMs: 50,
    fetchPds: async (_, { signal }) => replies.shift()(signal),
  });
  const failures = replies.length - 1;
  for (let i = 0; i < failures; i++) {
    assert.deepEqual(await get(), { status: 503, body: {
      status: 'degraded', checks: { oauth: true, sessions: true, pds: false },
    } });
  }
  assert.equal((await get()).status, 200);
});

test('a stalled disk check is bounded, shared, and retried after it settles', async t => {
  let calls = 0;
  const { promise, resolve } = Promise.withResolvers();
  const get = await endpoint(t, {
    timeoutMs: 40,
    sessionReady: () => ++calls === 1 ? promise : true,
  });
  const results = await Promise.all([get(), get()]);
  for (const result of results) {
    assert.equal(result.status, 503);
    assert.deepEqual(result.body.checks, { oauth: true, sessions: false, pds: true });
  }
  assert.equal(calls, 1);
  resolve(true);
  assert.equal((await get()).status, 200);
  assert.equal(calls, 2);
});

test('rejects unsafe PDS configuration before sending a request', async t => {
  let calls = 0;
  const get = await endpoint(t, { fetchPds: () => { calls++; } });
  for (const url of ['http://pds.test', 'https://user:pw@pds.test', 'bad-url']) {
    process.env.AVAILS_SERVICE_PDS = url;
    assert.equal((await get()).status, 503);
  }
  assert.equal(calls, 0);
});

test('probes the registered session volume without changing sessions or snapshots', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'avails-readiness-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  process.env.DATA_DIR = dir;
  const { registerStore, saveStoreNow, sessionStorageReady } = await import('../src/lib/persistence.js?readiness');
  const app = new Map([['fixture', { did: 'did:plc:test' }]]);
  registerStore('app-sessions', app);
  assert.equal(await sessionStorageReady(), false);
  registerStore('oauth-sessions', new Map());
  assert.equal(await sessionStorageReady(), true);
  assert.deepEqual(await readdir(dir), []);
  const file = path.join(dir, 'app-sessions.json');
  await mkdir(file);
  await assert.rejects(saveStoreNow('app-sessions'));
  await rmdir(file);
  assert.equal(await sessionStorageReady(), false);
  await saveStoreNow('app-sessions');
  const before = await readFile(file, 'utf8');
  app.set('unsaved', { did: 'did:plc:pending' });
  assert.equal(await sessionStorageReady(), true);
  assert.equal(await readFile(file, 'utf8'), before);
  assert.deepEqual([...app.keys()], ['fixture', 'unsaved']);
  assert.deepEqual(await readdir(dir), ['app-sessions.json']);
  app.set('invalid', { createdAt: 1n });
  await assert.rejects(saveStoreNow('app-sessions'));
  assert.equal(await sessionStorageReady(), false);
});
