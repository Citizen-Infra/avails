// Pre-fix links, refresh tokens and access tokens are not trusted. A one-time
// startup migration clears them so everyone re-signs in: old links must not
// block a reconnect, and old tokens must stay invalid even after the same
// account reconnects. The migration runs once and never clears new links.
import { describe, it, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import { REDIRECT, pkce, registerClient, startMcpFlow, exchangeToken } from './helpers/mcpBrowser.js';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'avails-migration-'));
process.env.DATA_DIR = dir; // before any module that registers a store
process.env.MCP_JWT_SECRET = 'test-only-signing-secret';

let capturedState = null;
mock.module('../src/routes/auth.js', {
  namedExports: {
    getClient: async () => ({
      authorize: async (_handle, options) => { capturedState = options.state; return 'https://pds.example/authorize'; },
      restore: async () => ({ mocked: true }),
    }),
  },
});

const { saveStoreNow } = await import('../src/lib/persistence.js');
const { mcpClients, getClient } = await import('../src/mcp/clients.js');
const { migrateLegacyMcpLinks, mcpSecurityMigration } = await import('../src/mcp/migration.js');
const { default: oauthRouter, tryMcpCallback } = await import('../src/mcp/oauth.js');
const { verifyToken } = await import('../src/mcp/jwt.js');
const { extractAuthContext } = await import('../src/mcp/handler.js');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/mcp', oauthRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
process.env.CLIENT_URL = base;
after(async () => { server.close(); await fs.rm(dir, { recursive: true, force: true }); });

const A = 'did:plc:sameaccount';

function legacyClient(client_id, did) {
  return {
    client_id, redirect_uris: [REDIRECT], client_name: `Legacy ${client_id}`,
    did, handle: 'old.example.test', refreshTokenHash: crypto.randomBytes(32).toString('hex'),
    refreshTokenExpiresAt: Date.now() + 90 * 24 * 60 * 60 * 1000,
    createdAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
  };
}

async function reloadFromDisk() {
  mcpClients.clear();
  mcpSecurityMigration.clear();
  for (const [name, map] of [['mcp-clients', mcpClients], ['mcp-security-migration', mcpSecurityMigration]]) {
    try {
      const data = JSON.parse(await fs.readFile(path.join(dir, `${name}.json`), 'utf8'));
      for (const [key, value] of Object.entries(data)) map.set(key, value);
    } catch { /* first boot: no file yet */ }
  }
}

// The same token shape signToken writes, with an explicit issued-at so a token
// minted "before the fix" can be reproduced.
function signWithIat(claims, iat) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const enc = (value) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  const message = `${enc(header)}.${enc({ ...claims, iat, exp: iat + 24 * 60 * 60, jti: crypto.randomUUID() })}`;
  return `${message}.${crypto.createHmac('sha256', process.env.MCP_JWT_SECRET).update(message).digest('base64url')}`;
}

async function walkToCode(clientId) {
  const flow = await startMcpFlow({ base, client: { client_id: clientId, redirect_uris: [REDIRECT] } });
  assert.equal(flow.started.status, 302);
  const redirect = await tryMcpCallback(capturedState, A, 'someone.example.test');
  assert.ok(redirect);
  return { code: new URL(redirect).searchParams.get('code'), verifier: flow.verifier };
}

describe('one-time migration of pre-fix links and tokens', () => {
  it('clears pre-fix links and refresh verifiers once, keeping the registrations, and records the marker on the volume', async () => {
    mcpClients.set('legacy-client', legacyClient('legacy-client', 'did:plc:old'));
    assert.equal(await migrateLegacyMcpLinks(), true);
    const client = getClient('legacy-client');
    assert.equal(client.did, null, 'the account link is cleared');
    assert.equal('handle' in client, false);
    assert.equal('refreshTokenHash' in client, false, 'pre-fix refresh tokens are not trusted');
    assert.equal('refreshTokenExpiresAt' in client, false);
    assert.deepEqual(client.redirect_uris, [REDIRECT], 'the registration is kept for reconnecting');
    await saveStoreNow('mcp-clients');
    await saveStoreNow('mcp-security-migration');
    const onDisk = JSON.parse(await fs.readFile(path.join(dir, 'mcp-clients.json'), 'utf8'));
    assert.equal(onDisk['legacy-client'].did, null, 'the cleared link is gone from the volume');
    const marker = JSON.parse(await fs.readFile(path.join(dir, 'mcp-security-migration.json'), 'utf8'));
    assert.ok(marker.applied, 'the marker survives a restart');
  });

  it('a later startup clears nothing and keeps new links', async () => {
    await reloadFromDisk();
    assert.equal(await migrateLegacyMcpLinks(), false, 'already applied');
    const fresh = {
      client_id: 'fresh-client', redirect_uris: [REDIRECT], client_name: 'Fresh',
      did: 'did:plc:new', handle: 'new.example.test', refreshDid: 'did:plc:new',
      refreshTokenHash: 'live-hash', refreshTokenExpiresAt: Date.now() + 9e12,
      boundAtSec: Math.floor(Date.now() / 1000), createdAt: new Date().toISOString(),
    };
    mcpClients.set('fresh-client', fresh);
    await saveStoreNow('mcp-clients');
    await reloadFromDisk();
    await migrateLegacyMcpLinks();
    const kept = getClient('fresh-client');
    assert.equal(kept.did, 'did:plc:new', 'a post-fix link is never cleared again');
    assert.equal(kept.refreshTokenHash, 'live-hash');
    assert.ok(kept.boundAtSec);
  });

  it('an old link does not block reconnecting, and old tokens stay invalid after the reconnect, even with the same account', async () => {
    // A pre-fix client, bound to the same account the person will reconnect with.
    mcpClients.set('reconnect-client', legacyClient('reconnect-client', A));
    mcpSecurityMigration.delete('applied'); // this test migrates its own state
    await migrateLegacyMcpLinks();
    assert.equal(getClient('reconnect-client').did, null, 'the old link would not have blocked a different account either');

    const { code, verifier } = await walkToCode('reconnect-client');
    // The pre-fix client reconnects through its own registration.
    const tokens = await exchangeToken(base, {
      grant_type: 'authorization_code', code, client_id: 'reconnect-client',
      redirect_uri: REDIRECT, code_verifier: verifier,
    });
    assert.equal(tokens.status, 200, 'reconnecting with the pre-fix client works');
    assert.equal(verifyToken(process.env.MCP_JWT_SECRET, tokens.body.access_token).sub, A);

    // The pre-fix refresh token is not the live verifier: it stays invalid.
    assert.equal((await exchangeToken(base, {
      grant_type: 'refresh_token', client_id: 'reconnect-client', refresh_token: 'pre-fix-refresh-token',
    })).status, 400);

    // A pre-fix access token, minted before the current link, stays invalid.
    const claims = { sub: A, iss: base, aud: base, client_id: 'reconnect-client', mcp_client_id: 'reconnect-client', handle: 'someone.example.test' };
    const stale = signWithIat(claims, Math.floor(Date.now() / 1000) - 3600);
    assert.equal(await extractAuthContext({ headers: { authorization: `Bearer ${stale}` } }), null, 'a token from before the current link is rejected');

    // The freshly issued token passes the same check.
    const freshContext = await extractAuthContext({ headers: { authorization: `Bearer ${tokens.body.access_token}` } });
    assert.equal(freshContext?.did, A);

    // Another restart keeps the new link and does not resurrect old tokens.
    await saveStoreNow('mcp-clients');
    await reloadFromDisk();
    assert.equal(await migrateLegacyMcpLinks(), false);
    assert.equal(getClient('reconnect-client').did, A);
    assert.equal(await extractAuthContext({ headers: { authorization: `Bearer ${stale}` } }), null);
  });
});
