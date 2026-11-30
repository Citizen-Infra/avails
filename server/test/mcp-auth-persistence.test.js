// The DID binding an MCP client needs is what extractAuthContext compares
// every later token against. It is now written only at the token exchange —
// the Bluesky callback binds nothing — so that is also the moment the binding
// must be durable: a restart between exchange and the 30s tick used to restore
// the client with `did: null` and silently treat every later request from that
// client as unauthenticated.
import { describe, it, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cookieParser from 'cookie-parser';
import { REDIRECT, pkce, registerClient, openConsent, formPost } from './helpers/mcpBrowser.js';

let saveNowCalls = 0;
let saveStoreNowCalls = 0;
mock.module('../src/lib/persistence.js', {
  namedExports: {
    saveNow: async () => { saveNowCalls++; },
    saveStoreNow: async () => { saveStoreNowCalls++; },
    registerStore: () => {},
    markDirty: () => {},
    startPersistence: async () => {},
  },
});

// The flow hands its internal state to the ATProto client's authorize();
// that is the only way to observe it, since pending flows are module-private.
let capturedState = null;
mock.module('../src/routes/auth.js', {
  namedExports: {
    getClient: async () => ({
      authorize: async (_handle, opts) => { capturedState = opts.state; return 'https://pds.example/authorize'; },
      restore: async () => null,
    }),
  },
});

const { getClient: getMcpClient } = await import('../src/mcp/clients.js');
const { tryMcpCallback, default: oauthRouter } = await import('../src/mcp/oauth.js');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/mcp', oauthRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
process.env.CLIENT_URL = base;
process.env.MCP_JWT_SECRET = 'test-only-signing-secret';
after(() => server.close());

async function walkToCode(client) {
  const { verifier, challenge } = pkce();
  const page = await openConsent(base, {
    response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT,
    state: 'client-state', code_challenge: challenge, code_challenge_method: 'S256',
  });
  const allowed = await formPost(`${base}/mcp/consent`, { consent_id: page.consentId, decision: 'allow' }, { cookie: page.cookie, origin: base, fetchSite: 'same-origin' });
  const flowId = (await allowed.text()).match(/name="flow_id" value="([0-9a-f]+)"/)[1];
  await formPost(`${base}/mcp/handle`, { flow_id: flowId, handle: 'someone.test' }, { cookie: page.cookie, origin: base, fetchSite: 'same-origin' });
  const redirect = await tryMcpCallback(capturedState, 'did:plc:someone', 'someone.test');
  assert.ok(redirect);
  return { code: new URL(redirect).searchParams.get('code'), verifier };
}

describe('MCP DID binding durability', () => {
  it('persists the binding at the token exchange, not at the callback', async () => {
    const { body: client } = await registerClient(base);
    const { code, verifier } = await walkToCode(client);

    // The callback changed nothing durable: no account is bound yet, nothing was saved.
    assert.equal(getMcpClient(client.client_id).did, null, 'the callback alone does not bind');
    assert.equal(saveNowCalls, 0);
    assert.equal(saveStoreNowCalls, 0);

    const response = await fetch(`${base}/mcp/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', code, client_id: client.client_id,
        redirect_uri: REDIRECT, code_verifier: verifier,
      }),
    });
    assert.equal(response.status, 200);
    assert.equal(getMcpClient(client.client_id).did, 'did:plc:someone', 'the exchange binds the account');
    assert.ok(saveStoreNowCalls >= 1, 'the binding is persisted before tokens are returned, not left to the 30s tick');
  });

  it('does nothing and persists nothing for a state that is not an MCP flow', async () => {
    saveNowCalls = 0;
    saveStoreNowCalls = 0;
    const out = await tryMcpCallback('not-a-pending-state', 'did:plc:x', 'x.test');
    assert.equal(out, null);
    assert.equal(saveNowCalls, 0);
    assert.equal(saveStoreNowCalls, 0);
  });
});
