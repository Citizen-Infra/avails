// Account binding happens at the token exchange, never at the Bluesky callback,
// and each refresh token is bound to the account it was issued for. These tests
// hold that line: a different account must never take over a client, and the
// first account must never lose its access or refresh to someone else's sign-in.
import { describe, it, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cookieParser from 'cookie-parser';
import crypto from 'node:crypto';
import { REDIRECT, pkce, registerClient, formPost, exchangeToken, openConsent, startMcpFlow } from './helpers/mcpBrowser.js';

process.env.MCP_JWT_SECRET = 'test-only-signing-secret';

let savedClients;
let failSave = false;
let capturedState = null;
const authorizeCalls = [];
mock.module('../src/lib/persistence.js', {
  namedExports: {
    registerStore: (name, map) => { if (name === 'mcp-clients') savedClients = map; },
    markDirty: () => {},
    saveNow: async () => {},
    saveStoreNow: async () => { if (failSave) throw new Error('disk unavailable'); },
    startPersistence: async () => {},
  },
});
mock.module('../src/routes/auth.js', {
  namedExports: {
    getClient: async () => ({
      authorize: async (_handle, options) => { capturedState = options.state; authorizeCalls.push(options); return 'https://pds.example/authorize'; },
      restore: async () => null,
    }),
  },
});

const { verifyToken } = await import('../src/mcp/jwt.js');
const { default: oauthRouter, tryMcpCallback } = await import('../src/mcp/oauth.js');
const { getClient } = await import('../src/mcp/clients.js');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/mcp', oauthRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
process.env.CLIENT_URL = base;
after(() => server.close());

const A = 'did:plc:first';
const B = 'did:plc:second';

// Full browser flow for one account, ending at a one-time code.
async function codeFor(client, did, handle = 'someone.example.test') {
  const flow = await startMcpFlow({ base, client });
  assert.equal(flow.started.status, 302);
  const redirect = await tryMcpCallback(capturedState, did, handle);
  assert.ok(redirect);
  return { code: new URL(redirect).searchParams.get('code'), verifier: flow.verifier };
}

async function exchange(client, { code, verifier }, extra = {}) {
  return exchangeToken(base, {
    grant_type: 'authorization_code', code, client_id: client.client_id,
    redirect_uri: REDIRECT, code_verifier: verifier, ...extra,
  });
}

async function refresh(client, refreshToken) {
  return exchangeToken(base, { grant_type: 'refresh_token', client_id: client.client_id, refresh_token: refreshToken });
}

describe('account binding at the token exchange', () => {
  it('another account finishing Bluesky sign-in without exchanging its code changes nothing', async () => {
    const { body: client } = await registerClient(base);
    const first = await codeFor(client, A);
    const tokens = await exchange(client, first);
    assert.equal(tokens.status, 200);
    assert.equal(verifyToken(process.env.MCP_JWT_SECRET, tokens.body.access_token).sub, A);

    // A different account walks all the way through Bluesky — and stops there.
    const intruder = await codeFor(client, B, 'someone-else.example.test');
    assert.ok(intruder.code, 'the intruder is issued a code; binding is what must fail, not the callback');
    assert.equal(getClient(client.client_id).did, A, 'the callback alone must not change the binding');
    assert.equal(verifyToken(process.env.MCP_JWT_SECRET, tokens.body.access_token).sub, A);

    const refreshed = await refresh(client, tokens.body.refresh_token);
    assert.equal(refreshed.status, 200);
    assert.equal(verifyToken(process.env.MCP_JWT_SECRET, refreshed.body.access_token).sub, A, 'refresh still mints for the first account');
  });

  it('another account cannot link the client even with a valid code and PKCE check', async () => {
    const { body: client } = await registerClient(base);
    const first = await codeFor(client, A);
    await exchange(client, first);

    const intruder = await codeFor(client, B, 'someone-else.example.test');
    const refused = await exchange(client, intruder);
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error, 'invalid_grant');
    assert.equal(getClient(client.client_id).did, A, 'the binding is unchanged');

    const after = await codeFor(client, A);
    const again = await exchange(client, after);
    assert.equal(again.status, 200, 'the rightful account can still complete a fresh flow');
    assert.equal(verifyToken(process.env.MCP_JWT_SECRET, again.body.access_token).sub, A);
  });

  it('a wrong PKCE value, wrong client, wrong or missing redirect, or an expired or used code never links an account', async () => {
    // A fresh unbound client per case: none of them may end up bound.
    const cases = [
      ['wrong PKCE', async (client, code, verifier) => exchange(client, { code, verifier: pkce().verifier })],
      ['wrong client', async (client, code, verifier) => {
        const { body: other } = await registerClient(base);
        return exchangeToken(base, { grant_type: 'authorization_code', code, client_id: other.client_id, redirect_uri: REDIRECT, code_verifier: verifier });
      }],
      ['wrong redirect', async (client, code, verifier) => exchange(client, { code, verifier }, { redirect_uri: 'http://127.0.0.1:9999/other' })],
      ['missing redirect', async (client, code, verifier) => exchangeToken(base, { grant_type: 'authorization_code', code, client_id: client.client_id, code_verifier: verifier })],
    ];
    for (const [name, attempt] of cases) {
      const { body: client } = await registerClient(base);
      const { code, verifier } = await codeFor(client, B);
      const result = await attempt(client, code, verifier);
      assert.equal([400, 403].includes(result.status), true, `${name}: refused (${result.status})`);
      assert.equal(getClient(client.client_id).did, null, `${name}: no account was linked`);
    }

    // A used code is refused a second time; only its first, successful use binds.
    {
      const { body: client } = await registerClient(base);
      const { code, verifier } = await codeFor(client, B);
      const first = await exchange(client, { code, verifier });
      assert.equal(first.status, 200);
      assert.equal(getClient(client.client_id).did, B, 'the first use of a code binds, as it should');
      const second = await exchange(client, { code, verifier });
      assert.equal(second.status, 400);
      assert.equal(second.body.error, 'invalid_grant');
    }

    // An expired code is refused at the exchange, not just swept later.
    const { body: client } = await registerClient(base);
    const { code, verifier } = await codeFor(client, B);
    const realNow = Date.now;
    Date.now = () => realNow() + 6 * 60 * 1000;
    try {
      const result = await exchange(client, { code, verifier });
      assert.equal(result.status, 400);
      assert.equal(result.body.error, 'invalid_grant');
    } finally { Date.now = realNow; }
    assert.equal(getClient(client.client_id).did, null);
  });

  it('two codes for different accounts exchanged at once can never both succeed', async () => {
    const { body: client } = await registerClient(base);
    const first = await codeFor(client, A);
    const second = await codeFor(client, B, 'someone-else.example.test');
    const results = await Promise.all([exchange(client, first), exchange(client, second)]);
    const successes = results.filter((r) => r.status === 200);
    assert.equal(successes.length, 1, 'exactly one account may be linked: ' + JSON.stringify(results.map((r) => r.status)));
    const winner = successes[0];
    const winnerDid = verifyToken(process.env.MCP_JWT_SECRET, winner.body.access_token).sub;
    assert.equal(getClient(client.client_id).did, winnerDid, 'the client is bound to whichever exchange won');
    const refreshed = await refresh(client, winner.body.refresh_token);
    assert.equal(refreshed.status, 200);
    assert.equal(verifyToken(process.env.MCP_JWT_SECRET, refreshed.body.access_token).sub, winnerDid, 'refresh stays with that account');
  });

  it('a failed save returns no tokens and leaves no partial link, without undoing another request’s changes', async () => {
    // First: a fresh client whose very first exchange cannot be persisted.
    const { body: client } = await registerClient(base);
    const doomed = await codeFor(client, A);
    failSave = true;
    const failed = await exchange(client, doomed);
    failSave = false;
    assert.equal(failed.status, 500);
    assert.equal(failed.body.access_token, undefined);
    assert.equal(failed.body.refresh_token, undefined);
    assert.equal(getClient(client.client_id).did, null, 'no partial link survives a failed save');
    assert.equal(getClient(client.client_id).refreshTokenHash, undefined);

    // Second: an already-linked client with a live refresh token. A failed
    // rotation must not disturb the working refresh token.
    const retry = await codeFor(client, A);
    assert.equal((await exchange(client, retry)).status, 200, 'the account can complete a fresh flow after the failure');
    const tokens = (await exchange(client, await codeFor(client, A))).body;
    const hashBeforeFailedRotation = getClient(client.client_id).refreshTokenHash;
    failSave = true;
    const failedRefresh = await refresh(client, tokens.refresh_token);
    failSave = false;
    assert.equal(failedRefresh.status, 500);
    assert.equal(getClient(client.client_id).did, A);
    assert.equal(getClient(client.client_id).refreshTokenHash, hashBeforeFailedRotation, 'the failed rotation restored the previous token');
    assert.equal((await refresh(client, tokens.refresh_token)).status, 200, 'the prior refresh token is still usable');
  });

  it('refresh tokens rotate on each use, a used one fails, and a restart keeps the account with the token', async () => {
    const { body: client } = await registerClient(base);
    const tokens = (await exchange(client, await codeFor(client, A))).body;
    const second = await refresh(client, tokens.refresh_token);
    assert.equal(second.status, 200);
    assert.notEqual(second.body.refresh_token, tokens.refresh_token);
    assert.equal(verifyToken(process.env.MCP_JWT_SECRET, second.body.access_token).sub, A);
    assert.equal((await refresh(client, tokens.refresh_token)).status, 400, 'a used refresh token fails');

    // A restart rebuilds the map from the volume; the saved account travels with the token.
    const persisted = JSON.parse(JSON.stringify(savedClients.get(client.client_id)));
    savedClients.delete(client.client_id);
    savedClients.set(client.client_id, persisted);
    const third = await refresh(client, second.body.refresh_token);
    assert.equal(third.status, 200);
    assert.equal(verifyToken(process.env.MCP_JWT_SECRET, third.body.access_token).sub, A, 'refresh after a restart still mints for the saved account');
  });

  it('a refresh token whose saved account is missing or mismatched is refused', async () => {
    const { body: client } = await registerClient(base);
    const tokens = (await exchange(client, await codeFor(client, A))).body;

    const preFixShape = getClient(client.client_id);
    delete preFixShape.refreshDid;
    assert.equal((await refresh(client, tokens.refresh_token)).status, 400, 'a pre-fix token with no saved account is refused');

    const mismatched = getClient(client.client_id);
    mismatched.refreshDid = B;
    assert.equal((await refresh(client, tokens.refresh_token)).status, 400, 'a saved account that disagrees with the binding is refused');
  });
});
