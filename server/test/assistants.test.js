import { after, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import { REDIRECT, registerClient, exchangeToken, startMcpFlow } from './helpers/mcpBrowser.js';

const dir = await mkdtemp(path.join(tmpdir(), 'avails-assistants-'));
process.env.DATA_DIR = dir;
process.env.MCP_JWT_SECRET = 'test-only-secret';
process.env.ATPROTO_CLIENT_ID = 'https://example.test/client';
process.env.ATPROTO_REDIRECT_URI = 'https://example.test/callback';
process.env.ATPROTO_PRIVATE_KEY = '{}';
// Logout starts a background flush of every registered store. Wait for it
// before removing this test's volume, even if the assertions finish first.
const persistence = await import('../src/lib/persistence.js');
const flushes = [];
mock.module('../src/lib/persistence.js', { namedExports: {
  ...persistence,
  saveNow() {
    const flush = persistence.saveNow();
    flushes.push(flush);
    return flush;
  },
} });
let state;
mock.module('@atproto/jwk-jose', { namedExports: { JoseKey: { fromImportable: async () => ({}) } } });
mock.module('../src/lib/budgetedOAuthClient.js', { namedExports: {
  fetchOAuth: async () => { throw new Error('Unexpected network request'); },
  BudgetedOAuthClient: class {
    async authorize(_handle, options) { state = options.state; return 'https://example.test/authorize'; }
    async restore() { return {}; }
  },
} });
const { default: auth } = await import('../src/routes/auth.js');
const { default: oauth, tryMcpCallback } = await import('../src/mcp/oauth.js');
const { default: assistants } = await import('../src/routes/assistants.js');
const { sessions } = await import('../src/lib/sessionStore.js');
const { mcpClients, withClientLock } = await import('../src/mcp/clients.js');
const { extractAuthContext } = await import('../src/mcp/handler.js');
const app = express();
app.use(cookieParser());
app.use('/api/auth', auth);
app.use('/api/auth/assistants', assistants);
app.use('/mcp', oauth);
app.use((_error, _req, res, _next) => res.sendStatus(500));
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = process.env.CLIENT_URL = 'http://127.0.0.1:' + server.address().port;
const url = base + '/api/auth/assistants';
after(async () => {
  await new Promise(resolve => server.close(resolve));
  await Promise.all(flushes);
  await rm(dir, { recursive: true, force: true });
});

const did = 'did:plc:owner';
const headers = { cookie: 'avails_session=owner', 'X-Avails-Account': did, 'X-Avails-Action': 'disconnect' };
sessions.set('owner', { did });
sessions.set('other', { did: 'did:plc:other' });
const disconnect = (id, h = headers) => fetch(url + '/' + id, { method: 'DELETE', headers: h });
const context = tokens => extractAuthContext({ headers: { authorization: 'Bearer ' + tokens.access_token } });
const refresh = (client, tokens) => exchangeToken(base, {
  grant_type: 'refresh_token', client_id: client.client_id, refresh_token: tokens.refresh_token,
});
async function consent(client) {
  const flow = await startMcpFlow({ base, client });
  const location = await tryMcpCallback(state, did, 'owner.test');
  const code = new URL(location).searchParams.get('code');
  return () => exchangeToken(base, {
    grant_type: 'authorization_code', code, client_id: client.client_id,
    redirect_uri: REDIRECT, code_verifier: flow.verifier,
  });
}
async function connect(client) {
  const exchange = await consent(client);
  const result = await exchange();
  assert.equal(result.status, 200);
  return result.body;
}

it('lists only owned links, disconnects one durably and requires fresh consent even in the same second', async t => {
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { body: a } = await registerClient(base);
  const { body: b } = await registerClient(base);
  const original = await connect(a);
  const other = await connect(b);
  const staleExchange = await consent(a);
  assert.equal((await fetch(url)).status, 401);
  const list = await (await fetch(url, { headers })).json();
  assert.deepEqual(list.assistants.map(row => row.id), [a.client_id, b.client_id]);
  assert.deepEqual(Object.keys(list.assistants[0]).sort(), ['connectedAt', 'id', 'name', 'redirectOrigin']);
  assert.equal(list.assistants[0].redirectOrigin, new URL(REDIRECT).origin);
  const outsider = { ...headers, 'X-Avails-Account': 'did:plc:other', cookie: 'avails_session=other' };
  assert.deepEqual(await (await fetch(url, { headers: outsider })).json(), { did: 'did:plc:other', assistants: [] });
  assert.equal((await disconnect(a.client_id, outsider)).status, 404);
  assert.equal((await disconnect(a.client_id, { cookie: headers.cookie })).status, 403);
  assert.equal((await context(original)).did, did);
  assert.equal((await disconnect(a.client_id)).status, 204);
  assert.equal((await staleExchange()).status, 400);
  assert.equal(await context(original), null);
  assert.equal((await refresh(a, original)).status, 400);
  assert.equal((await context(other)).did, did);
  assert.equal((await refresh(b, other)).status, 200);
  assert.equal(sessions.get('owner').did, did);
  const reload = async () => {
    const records = JSON.parse(await readFile(path.join(dir, 'mcp-clients.json'), 'utf8'));
    mcpClients.clear();
    for (const [id, entry] of Object.entries(records)) mcpClients.set(id, entry);
  };
  await reload();
  assert.equal(mcpClients.get(a.client_id).did, null);
  assert.equal(mcpClients.get(a.client_id).refreshTokenHash, undefined);
  const fresh = await connect(a);
  await reload();
  assert.equal(await context(original), null);
  assert.equal((await refresh(a, original)).status, 400);
  assert.equal((await context(fresh)).did, did);
});

it('serializes disconnect with renewal and leaves no usable token from either ordering', async () => {
  for (const renewFirst of [true, false]) {
    const { body: client } = await registerClient(base);
    const original = await connect(client);
    let release;
    const held = withClientLock(client.client_id, () => new Promise(resolve => { release = resolve; }));
    await Promise.resolve();
    const request = async fn => {
      const reached = new Promise(resolve => server.once('request', resolve));
      const result = fn();
      await reached;
      return { result };
    };
    const renew = () => refresh(client, original);
    const revoke = () => disconnect(client.client_id);
    const first = await request(renewFirst ? renew : revoke);
    const second = await request(renewFirst ? revoke : renew);
    release();
    await held;
    const renewal = await (renewFirst ? first : second).result;
    assert.equal((await (renewFirst ? second : first).result).status, 204);
    assert.equal(await context(original), null);
    if (renewal.status === 200) {
      assert.equal(await context(renewal.body), null);
      assert.equal((await refresh(client, renewal.body)).status, 400);
    } else assert.equal(renewal.status, 400);
  }
});

it('a failed disconnect preserves the grant and the next attempt can succeed', async () => {
  const { body: client } = await registerClient(base);
  const tokens = await connect(client);
  const tmp = path.join(dir, 'mcp-clients.json.tmp');
  await mkdir(tmp);
  try {
    assert.equal((await disconnect(client.client_id)).status, 500);
    assert.equal((await context(tokens)).did, did);
    const saved = JSON.parse(await readFile(path.join(dir, 'mcp-clients.json'), 'utf8'));
    assert.equal(saved[client.client_id].did, did);
  } finally {
    await rmdir(tmp);
  }
  assert.equal((await refresh(client, tokens)).status, 200);
  assert.equal((await disconnect(client.client_id)).status, 204);
});

it('refuses actions from a tab displaying a different account without changing the active session', async () => {
  const { body: client } = await registerClient(base);
  const tokens = await connect(client);
  const stale = { ...headers, 'X-Avails-Account': 'did:plc:other' };
  const list = await (await fetch(url, { headers })).json();
  assert.equal(list.did, did);
  assert.equal((await disconnect(client.client_id, stale)).status, 409);
  assert.equal((await disconnect(client.client_id, { cookie: headers.cookie, 'X-Avails-Action': 'disconnect' })).status, 403);
  const logout = await fetch(base + '/api/auth/logout', { method: 'POST', headers: stale });
  assert.equal(logout.status, 409);
  assert.equal(logout.headers.get('set-cookie'), null);
  assert.equal(sessions.get('owner').did, did);
  assert.equal((await context(tokens)).did, did);
});

it('website logout ends the browser session while MCP access and renewal continue', async () => {
  const { body: client } = await registerClient(base);
  const tokens = await connect(client);
  const response = await fetch(base + '/api/auth/logout', { method: 'POST', headers });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('set-cookie'), /avails_session=;/);
  assert.equal((await fetch(url, { headers })).status, 401);
  assert.equal((await context(tokens)).did, did);
  assert.equal((await refresh(client, tokens)).status, 200);
});
