// The return from Bluesky, end to end: the real callback route and the
// installed ATProto SDK. Only outside HTTP is faked. The SDK sends its own
// `state` to the authorization server and keeps ours in its state store, so a
// mocked client that echoes our state back cannot test this route.
import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import { JoseKey } from '@atproto/jwk-jose';
import { REDIRECT, authorizeUrl, exchangeToken, formPost, openConsent, pkce, registerClient } from './helpers/mcpBrowser.js';

const pds = 'https://pds.example.invalid';
const issuer = 'https://issuer.example.invalid';
const did = 'did:plc:abcdefghijklmnopqrstuvwx';

const dataDir = mkdtempSync(path.join(tmpdir(), 'avails-callback-test-'));
process.env.DATA_DIR = dataDir;
process.env.MCP_JWT_SECRET = 'test-only-signing-secret';
process.env.ATPROTO_CLIENT_ID = 'https://avails.example.invalid/api/auth/client-metadata-v4.json';
process.env.ATPROTO_REDIRECT_URI = 'https://avails.example.invalid/api/auth/callback';
const signingKey = await JoseKey.generate(['ES256'], 'synthetic-signing-key');
process.env.ATPROTO_PRIVATE_KEY = Buffer.from(JSON.stringify(signingKey.privateJwk)).toString('base64');

// What the authorization server received, reset before each test.
let sentState;
let tokenCalls;

const json = (value) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const { hostname } = new URL(request.url);
  if (hostname === '127.0.0.1') return realFetch(input, init);
  switch (request.url) {
    case `${pds}/.well-known/oauth-protected-resource`:
      return json({ resource: pds, authorization_servers: [issuer] });
    case `${issuer}/.well-known/oauth-authorization-server`:
      return json({
        issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
        pushed_authorization_request_endpoint: `${issuer}/par`,
        token_endpoint_auth_methods_supported: ['private_key_jwt'],
        token_endpoint_auth_signing_alg_values_supported: ['ES256'],
        dpop_signing_alg_values_supported: ['ES256'], response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: true,
      });
    case `${issuer}/par`:
      sentState = new URLSearchParams(await request.text()).get('state');
      return json({ request_uri: 'urn:ietf:params:oauth:request_uri:synthetic', expires_in: 60 });
    case `${issuer}/token`:
      tokenCalls++;
      return json({
        token_type: 'DPoP', sub: did, scope: new URLSearchParams(await request.text()).get('scope') || 'atproto',
        expires_in: 3600, access_token: 'synthetic-access', refresh_token: 'synthetic-refresh',
      });
    case `https://plc.directory/${encodeURIComponent(did)}`:
      return json({
        '@context': 'https://www.w3.org/ns/did/v1', id: did, alsoKnownAs: ['at://fixture.example.invalid'],
        service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: pds }],
      });
    default:
      throw new Error(`Unexpected outside request: ${request.url}`);
  }
};

const { default: authRouter } = await import('../src/routes/auth.js');
const { default: mcpRouter } = await import('../src/mcp/oauth.js');
const { sessions } = await import('../src/lib/sessionStore.js');
const { getClient: getMcpClient } = await import('../src/mcp/clients.js');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api/auth', authRouter);
app.use('/mcp', mcpRouter);
app.use((err, _req, res, _next) => res.status(500).json({ error: err.name }));
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
process.env.CLIENT_URL = base;

after(() => {
  server.close();
  globalThis.fetch = realFetch;
});
// createSession() saves in the background, so the folder must outlive the tests.
process.on('exit', () => rmSync(dataDir, { recursive: true, force: true }));

beforeEach(() => {
  sessions.clear();
  sentState = undefined;
  tokenCalls = 0;
});

// Walks an MCP sign-in up to the redirect to Bluesky. The SDK resolves a PDS
// address the same way as a handle, without needing DNS.
async function startMcpSignIn() {
  const { body: client } = await registerClient(base);
  const { verifier, challenge } = pkce();
  const params = {
    response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT,
    state: 'client-state', code_challenge: challenge, code_challenge_method: 'S256', handle: pds,
  };
  const page = await openConsent(base, params);
  const allowed = await formPost(`${base}/mcp/consent`, { consent_id: page.consentId, decision: 'allow' }, { cookie: page.cookie, origin: base });
  assert.equal(allowed.status, 302);
  assert.ok(allowed.headers.get('location').startsWith(`${issuer}/authorize`));
  return { client, verifier, params, cookie: page.cookie, state: sentState };
}

function returnFromBluesky(state, cookie) {
  const query = new URLSearchParams({ state, iss: issuer, code: 'synthetic-code' });
  return fetch(`${base}/api/auth/callback?${query}`, { redirect: 'manual', headers: cookie ? { cookie } : {} });
}

async function assertRefused(response) {
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Sign-in could not be completed/);
  assertNoWebSignIn(response);
  assert.equal(tokenCalls, 0, 'the Bluesky code must not be exchanged');
}

function assertNoWebSignIn(response) {
  assert.deepEqual(response.headers.getSetCookie().filter((c) => c.startsWith('avails_session=')), []);
  assert.equal(sessions.size, 0);
}

async function atMinutesFromNow(minutes, fn) {
  const realNow = Date.now;
  Date.now = () => realNow() + minutes * 60 * 1000;
  try { return await fn(); } finally { Date.now = realNow; }
}

describe('the return from Bluesky for an MCP sign-in', () => {
  for (const prefilled of [false, true]) {
    it(`keeps the browser binding through slow steps with a ${prefilled ? 'prefilled' : 'manually entered'} handle`, async () => {
      const { body: client } = await registerClient(base);
      const page = await openConsent(base, {
        response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT,
        state: 'slow', code_challenge: pkce().challenge, code_challenge_method: 'S256',
        ...(prefilled ? { handle: pds } : {}),
      });
      // Node fetch has no cookie jar. Apply the browser's Max-Age rule on
      // each response, including redirects. No Set-Cookie keeps the old expiry.
      let expiresAt = 0;
      function remember(response) {
        const header = response.headers.getSetCookie().find(c => c.startsWith(page.cookie + ';'));
        if (!header) return;
        assert.match(header, /^__Host-avails_mcp_flow=/);
        for (const attr of ['Path=/', 'Secure', 'HttpOnly', 'SameSite=Lax', 'Max-Age=600']) {
          assert.ok(header.split('; ').includes(attr), attr);
        }
        assert.doesNotMatch(header, /; Domain=/i);
        expiresAt = Date.now() + Number(header.match(/Max-Age=(\d+)/i)[1]) * 1000;
      }
      const cookie = () => Date.now() < expiresAt ? page.cookie : undefined;
      remember(page.res);
      let flowId;
      await atMinutesFromNow(6, async () => {
        const allowed = await formPost(`${base}/mcp/consent`, { consent_id: page.consentId, decision: 'allow' },
          { cookie: cookie(), origin: base });
        assert.equal(allowed.status, prefilled ? 302 : 200);
        remember(allowed);
        if (!prefilled) flowId = (await allowed.text()).match(/name="flow_id" value="([0-9a-f]+)"/)[1];
      });
      if (!prefilled) {
        await atMinutesFromNow(12, async () => {
          const started = await formPost(`${base}/mcp/handle`, { flow_id: flowId, handle: pds },
            { cookie: cookie(), origin: base });
          assert.equal(started.status, 302);
          remember(started);
        });
      }
      await atMinutesFromNow(prefilled ? 12 : 18, async () => {
        const response = await returnFromBluesky(sentState, cookie());
        assert.equal(response.status, 302);
        const target = new URL(response.headers.get('location'));
        assert.equal(target.searchParams.get('state'), 'slow');
        assert.ok(target.searchParams.get('code'));
        assertNoWebSignIn(response);
      });
    });
  }

  it('returns to the app with a code that signs in that account', async () => {
    const flow = await startMcpSignIn();
    const response = await returnFromBluesky(flow.state, flow.cookie);

    assert.equal(response.status, 302);
    const target = new URL(response.headers.get('location'));
    assert.equal(target.origin + target.pathname, REDIRECT);
    assert.equal(target.searchParams.get('state'), 'client-state');

    const exchanged = await exchangeToken(base, {
      grant_type: 'authorization_code', code: target.searchParams.get('code'),
      client_id: flow.client.client_id, redirect_uri: REDIRECT, code_verifier: flow.verifier,
    });
    assert.equal(exchanged.status, 200);
    assert.equal(getMcpClient(flow.client.client_id).did, did);
  });

  it('does not sign the browser in to the website', async () => {
    const flow = await startMcpSignIn();
    assertNoWebSignIn(await returnFromBluesky(flow.state, flow.cookie));
  });

  it('refuses a browser without the flow cookie, and the right browser can still finish', async () => {
    const flow = await startMcpSignIn();
    await assertRefused(await returnFromBluesky(flow.state));
    await assertRefused(await returnFromBluesky(flow.state, flow.cookie.replace(/^__Host-/, '')));
    const response = await returnFromBluesky(flow.state, flow.cookie);
    assert.ok(response.headers.get('location')?.startsWith(`${REDIRECT}?`));
  });

  it('refuses a browser with a different flow cookie', async () => {
    const flow = await startMcpSignIn();
    const other = await startMcpSignIn();
    assert.notEqual(other.cookie, flow.cookie);
    await assertRefused(await returnFromBluesky(flow.state, other.cookie));
  });

  it('refuses an expired sign-in', async () => {
    const flow = await startMcpSignIn();
    await atMinutesFromNow(11, async () => {
      await assertRefused(await returnFromBluesky(flow.state, flow.cookie));
    });
  });

  it('refuses an expired sign-in after a newer one has cleaned up its record', async () => {
    const flow = await startMcpSignIn();
    await atMinutesFromNow(11, async () => {
      const newer = await fetch(authorizeUrl(base, flow.params));
      assert.equal(newer.status, 200);
      await newer.text();
      await assertRefused(await returnFromBluesky(flow.state, flow.cookie));
    });
  });

  it('does not sign anyone in when a finished return is replayed', async () => {
    const flow = await startMcpSignIn();
    await returnFromBluesky(flow.state, flow.cookie);
    const replay = await returnFromBluesky(flow.state, flow.cookie);
    assert.equal(replay.headers.get('location'), null);
    assertNoWebSignIn(replay);
    assert.equal(tokenCalls, 1);
  });
});

describe('the return from Bluesky for a website sign-in', () => {
  async function startWebSignIn(query = {}, cookie) {
    const login = await fetch(`${base}/api/auth/login?${new URLSearchParams({ handle: pds, ...query })}`, {
      redirect: 'manual', headers: cookie ? { cookie } : {},
    });
    assert.equal(login.status, 302);
    const flowCookie = login.headers.get('set-cookie');
    assert.match(flowCookie, /^__Host-avails_web_flow=/);
    assert.match(flowCookie, /; Secure/);
    assert.match(flowCookie, /; Path=\/;/);
    assert.doesNotMatch(flowCookie, /; Domain=/i);
    assert.match(flowCookie, /HttpOnly/);
    assert.match(flowCookie, /SameSite=Lax/);
    assert.ok(!flowCookie.includes(sentState), 'the public SDK state is not the browser secret');
    return { state: sentState, cookie: flowCookie.split(';')[0] };
  }

  async function webSignIn(query = {}, cookie) {
    const flow = await startWebSignIn(query, cookie);
    return returnFromBluesky(flow.state, [cookie, flow.cookie].filter(Boolean).join('; '));
  }

  it('refuses a missing or different browser cookie without exchanging or consuming the code', async () => {
    const flow = await startWebSignIn();
    const other = await startWebSignIn();
    assert.notEqual(flow.cookie, other.cookie);
    const ambiguous = new URLSearchParams({ state: flow.state, code: 'test', iss: issuer });
    ambiguous.append('state', other.state);
    const refused = await fetch(`${base}/api/auth/callback?${ambiguous}`, {
      redirect: 'manual', headers: { cookie: flow.cookie },
    });
    assert.equal(refused.status, 400);
    assert.equal(tokenCalls, 0);
    const previous = { did, handle: 'existing.example.invalid' };
    sessions.set('existing', previous);
    for (const cookie of [undefined, other.cookie + '; avails_session=existing']) {
      const denied = await returnFromBluesky(flow.state, cookie);
      assert.equal(denied.status, 403);
      assert.equal(denied.headers.get('set-cookie'), null);
      assert.equal(tokenCalls, 0);
      assert.deepEqual([...sessions], [['existing', previous]]);
    }
    const response = await returnFromBluesky(flow.state, flow.cookie);
    assert.equal(response.headers.get('location'), `${base}/`);
    assert.equal(tokenCalls, 1);
    assert.equal((await returnFromBluesky(flow.state, flow.cookie)).status, 403);
    assert.equal(tokenCalls, 1);
  });

  it('expires a web sign-in even when its cookie is presented later', async () => {
    const flow = await startWebSignIn();
    await atMinutesFromNow(11, async () => {
      const denied = await returnFromBluesky(flow.state, flow.cookie);
      assert.equal(denied.status, 403);
      assertNoWebSignIn(denied);
      assert.equal(tokenCalls, 0);
    });
  });

  it('allows parallel website sign-ins from the same browser', async () => {
    const first = await startWebSignIn();
    const second = await startWebSignIn({}, first.cookie);
    assert.equal(first.cookie, second.cookie);
    assert.equal((await returnFromBluesky(first.state, second.cookie)).status, 302);
    assert.equal((await returnFromBluesky(second.state, second.cookie)).status, 302);
  });

  it('creates a website session and returns home', async () => {
    const response = await webSignIn();
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), `${base}/`);
    const cookie = response.headers.getSetCookie().find((c) => c.startsWith('avails_session='));
    const session = await (await fetch(`${base}/api/auth/session`, { headers: { cookie: cookie.split(';')[0] } })).json();
    assert.deepEqual(session, { authenticated: true, did, handle: 'fixture.example.invalid' });
  });

  it('returns to the call the person came from', async () => {
    const call = 'f5dbd07c-0279-4f6e-8a6a-f320fe03cc6f';
    const response = await webSignIn({ call });
    assert.equal(response.headers.get('location'), `${base}/calls/${call}`);
  });

  it('still works in a browser with an MCP sign-in under way', async () => {
    const flow = await startMcpSignIn();
    const response = await webSignIn({}, flow.cookie);
    assert.equal(response.headers.get('location'), `${base}/`);
    assert.equal(sessions.size, 1);
  });
});
