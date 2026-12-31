// The consent step: no request may reach Bluesky before the person has seen
// and approved the app, and every step of the flow — consent, handle, and the
// Bluesky callback — is bound to the browser that opened the consent page.
import { describe, it, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cookieParser from 'cookie-parser';
import { FLOW_COOKIE, REDIRECT, pkce, registerClient, authorizeUrl, formPost, openConsent, startMcpFlow } from './helpers/mcpBrowser.js';

mock.module('../src/lib/persistence.js', {
  namedExports: {
    saveNow: async () => {},
    saveStoreNow: async () => {},
    registerStore: () => {},
    markDirty: () => {},
    startPersistence: async () => {},
  },
});

// Stand-in for the ATProto OAuth client: authorize() records the state we must
// return from the Bluesky callback; nothing network ever runs.
let capturedState = null;
const authorizeCalls = [];
mock.module('../src/routes/auth.js', {
  namedExports: {
    getClient: async () => ({
      authorize: async (_handle, options) => { capturedState = options.state; authorizeCalls.push(options); return 'https://pds.example/authorize'; },
      restore: async () => null,
    }),
  },
});

const { default: oauthRouter, tryMcpCallback, beginMcpCallback, mcpFlowCookieMatches } = await import('../src/mcp/oauth.js');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/mcp', oauthRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
process.env.CLIENT_URL = base;
process.env.MCP_JWT_SECRET = 'test-only-signing-secret';
after(() => server.close());

function authorizeParams(client, state = 'client-state', extra = {}) {
  return {
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: REDIRECT,
    state,
    code_challenge: pkce().challenge,
    code_challenge_method: 'S256',
    ...extra,
  };
}

describe('consent before Bluesky', () => {
  it('ignores an unprefixed cookie in production and renews only approved transitions', async () => {
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const { body: client } = await registerClient(base);
      const old = 'avails_mcp_flow=' + 'a'.repeat(22);
      const page = await openConsent(base, authorizeParams(client), { withCookie: old });
      assert.match(page.cookie, /^__Host-avails_mcp_flow=/);
      assert.notEqual(page.cookie, '__Host-' + old);
      const post = (cookie, decision) => formPost(`${base}/mcp/consent`,
        { consent_id: page.consentId, decision }, { cookie, origin: base });
      const wrong = await post(page.cookie.slice('__Host-'.length), 'allow');
      assert.equal(wrong.status, 400);
      assert.deepEqual(wrong.headers.getSetCookie(), []);
      const denied = await post(page.cookie, 'deny');
      assert.equal(denied.status, 302);
      assert.deepEqual(denied.headers.getSetCookie(), []);
    } finally {
      if (env === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = env;
    }
  });

  it('shows a consent page naming the app and the code destination, with or without a handle, and never reaches Bluesky on GET', async () => {
    const { body: client } = await registerClient(base, { client_name: 'Example MCP client' });
    for (const extra of [{}, { handle: 'someone.example.test' }]) {
      const page = await openConsent(base, authorizeParams(client, 'st', extra));
      assert.equal(page.res.status, 200);
      assert.match(page.html, /Example MCP client/);
      assert.match(page.html, /value="allow"/);
      assert.match(page.html, /value="deny"/);
      // The page hardening the findings require.
      assert.equal(page.res.headers.get('referrer-policy'), 'same-origin');
      assert.equal(page.res.headers.get('x-frame-options'), 'DENY');
      assert.match(page.res.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
      assert.equal(page.res.headers.get('cache-control'), 'no-store');
      assert.ok(page.cookie, 'a flow cookie must be set');
      assert.match(page.cookie, new RegExp(`^${FLOW_COOKIE}=`));
      const setCookie = (page.res.headers.getSetCookie() || []).find((c) => c.startsWith(`${FLOW_COOKIE}=`));
      assert.match(setCookie, /HttpOnly/i);
      assert.doesNotMatch(setCookie, /; Secure/i);
      assert.match(setCookie, /SameSite=Lax/i, 'Lax so the cookie survives the cross-site return from Bluesky');
      assert.match(setCookie, /Path=\//, 'Path=/ so /api/auth/callback can read it');
      assert.equal(authorizeCalls.length, 0, 'no ATProto authorize may run before consent');
    }
  });

  it('escapes the app name and shows the full address including the scheme when it is not https', async () => {
    const { body: client } = await registerClient(base, {
      redirect_uris: ['https://app.example.test/cb'],
      client_name: '<script>alert(1)</script>',
    });
    const page = await openConsent(base, {
      response_type: 'code', client_id: client.client_id, redirect_uri: 'https://app.example.test/cb',
      state: 'st', code_challenge: pkce().challenge,
    });
    assert.doesNotMatch(page.html, /<script>alert/);
    assert.match(page.html, /&lt;script&gt;/);
    assert.match(page.html, /app\.example\.test/);

    const { body: schemeClient } = await registerClient(base, { redirect_uris: ['com.example.app://claude.ai/cb'] });
    const schemePage = await openConsent(base, {
      response_type: 'code', client_id: schemeClient.client_id, redirect_uri: 'com.example.app://claude.ai/cb',
      state: 'st', code_challenge: pkce().challenge,
    });
    assert.match(schemePage.html, /com\.example\.app:\/\//, 'a private-use scheme is shown in full');
    assert.doesNotMatch(schemePage.html, /undefined/);
  });

  it('refuses unsafe redirect addresses at registration and at use', async () => {
    const bad = [[], ['not a url'], [5], ['https://x.test/#frag'], ['javascript:alert(1)'], ['data:text/html,hi'],
      ['file:///etc/passwd'], ['http://evil.example.test/cb'], ['https://u:p@x.test/'], ['myapp:/cb'],
      [Array.from({ length: 6 }, (_, i) => `https://x.test/${i}`)]];
    for (const redirect_uris of bad) {
      const { res } = await registerClient(base, { redirect_uris });
      assert.equal(res.status, 400, JSON.stringify(redirect_uris));
    }
    for (const redirect_uris of [['https://x.test/cb'], ['http://localhost:3000/cb'], ['http://[::1]:3000/cb'], ['com.example.app:/cb']]) {
      const { res } = await registerClient(base, { redirect_uris });
      assert.equal(res.status, 201, JSON.stringify(redirect_uris));
    }
    // A client registered before the fix with an unsafe address cannot use it:
    // the same shape check runs on the authorize request itself.
    const { mcpClients } = await import('../src/mcp/clients.js');
    mcpClients.set('legacy-unsafe-client', {
      client_id: 'legacy-unsafe-client', redirect_uris: ['javascript:alert(1)'], client_name: 'Legacy',
      did: null, createdAt: new Date().toISOString(),
    });
    const refused = await fetch(authorizeUrl(base, {
      response_type: 'code', client_id: 'legacy-unsafe-client', redirect_uri: 'javascript:alert(1)',
      state: 'st', code_challenge: pkce().challenge,
    }), { redirect: 'manual' });
    assert.equal(refused.status, 400);
  });

  it('opening or reloading the consent page never counts as approval, and only Allow proceeds', async () => {
    const { body: client } = await registerClient(base);
    const page = await openConsent(base, authorizeParams(client));
    const again = await fetch(authorizeUrl(base, authorizeParams(client)), { headers: { cookie: page.cookie } });
    await again.text();
    assert.equal(authorizeCalls.length, 0, 'no GET may reach Bluesky');
    assert.equal((await formPost(`${base}/mcp/consent`, { consent_id: page.consentId, decision: 'allow' }, { origin: base })).status, 400, 'a POST without the flow cookie is refused');
  });

  it('Deny returns access_denied with the original state to the approved redirect address and starts no sign-in', async () => {
    const { body: client } = await registerClient(base);
    const page = await openConsent(base, authorizeParams(client, 'client-state-42'));
    const denied = await formPost(`${base}/mcp/consent`, { consent_id: page.consentId, decision: 'deny' }, { cookie: page.cookie, origin: base, fetchSite: 'same-origin' });
    assert.equal(denied.status, 302);
    const target = new URL(denied.headers.get('location'));
    assert.equal(target.origin + target.pathname, REDIRECT);
    assert.equal(target.searchParams.get('error'), 'access_denied');
    assert.equal(target.searchParams.get('state'), 'client-state-42');
    assert.equal(authorizeCalls.length, 0);
    assert.equal((await formPost(`${base}/mcp/consent`, { consent_id: page.consentId, decision: 'deny' }, { cookie: page.cookie, origin: base, fetchSite: 'same-origin' })).status, 400, 'a consent id is single-use whatever the decision');
  });

  it('binds consent and handle POSTs to our origin and the browser that loaded the page', async () => {
    const { body: client } = await registerClient(base);
    const page = await openConsent(base, authorizeParams(client));
    const allow = { consent_id: page.consentId, decision: 'allow' };
    const attempts = [
      ['wrong cookie', { cookie: `${FLOW_COOKIE}=wrong`, origin: base }, 400],
      ['foreign origin', { cookie: page.cookie, origin: 'https://evil.example.test' }, 403],
      ['Origin: null without fetch metadata', { cookie: page.cookie, origin: 'null' }, 403],
      ['no origin at all', { cookie: page.cookie, origin: undefined }, 403],
    ];
    for (const [name, opts, expected] of attempts) {
      assert.equal((await formPost(`${base}/mcp/consent`, allow, opts)).status, expected, name);
    }
    assert.equal(authorizeCalls.length, 0, 'nothing refused may reach Bluesky');
    // Origin: null is accepted only with same-origin fetch metadata.
    assert.equal((await formPost(`${base}/mcp/consent`, allow, { cookie: page.cookie, origin: 'null', fetchSite: 'cross-site' })).status, 403);
    const allowed = await formPost(`${base}/mcp/consent`, allow, { cookie: page.cookie, origin: 'null', fetchSite: 'same-origin' });
    assert.equal(allowed.status, 200, 'Origin: null with Sec-Fetch-Site: same-origin is a real browser case');
    const flowId = (await allowed.text()).match(/name="flow_id" value="([0-9a-f]+)"/)[1];

    const handle = { flow_id: flowId, handle: 'someone.example.test' };
    assert.equal((await formPost(`${base}/mcp/handle`, handle, { cookie: page.cookie, origin: 'https://evil.example.test' })).status, 403);
    assert.equal((await formPost(`${base}/mcp/handle`, handle, { origin: base })).status, 400, 'no cookie, though our origin: refused at the binding check');
    assert.equal((await formPost(`${base}/mcp/handle`, handle, { cookie: page.cookie, origin: base, fetchSite: 'same-origin' })).status, 302);
    assert.equal(authorizeCalls.length, 1);
    // The handle step id is single-use, and a consent id cannot be replayed into it.
    assert.equal((await formPost(`${base}/mcp/handle`, handle, { cookie: page.cookie, origin: base, fetchSite: 'same-origin' })).status, 400);
  });

  it('cannot be skipped: forged or expired ids never reach Bluesky', async () => {
    const { body: client } = await registerClient(base);
    const authorizeBefore = authorizeCalls.length;
    const page = await openConsent(base, authorizeParams(client));
    assert.equal((await formPost(`${base}/mcp/consent`, { consent_id: 'f'.repeat(32), decision: 'allow' }, { cookie: page.cookie, origin: base })).status, 400);
    assert.equal((await formPost(`${base}/mcp/consent`, { decision: 'allow' }, { cookie: page.cookie, origin: base })).status, 400);
    // A consent id is not a handle-step id: consent cannot be skipped.
    assert.equal((await formPost(`${base}/mcp/handle`, { flow_id: page.consentId, handle: 'x.test' }, { cookie: page.cookie, origin: base })).status, 400);

    // A flow opened at real time, then left past its TTL: the consent is refused
    // and the ATProto callback is answered with access_denied for the client,
    // never with a code.
    const stale = await openConsent(base, authorizeParams(client));
    const flow = await startMcpFlow({ base, client });
    assert.equal(flow.started.status, 302);
    const realNow = Date.now;
    Date.now = () => realNow() + 11 * 60 * 1000;
    try {
      assert.equal((await formPost(`${base}/mcp/consent`, { consent_id: stale.consentId, decision: 'allow' }, { cookie: stale.cookie, origin: base })).status, 400, 'an expired consent is refused');
      const redirect = await tryMcpCallback(capturedState, 'did:plc:someone', 'someone.example.test');
      assert.ok(redirect);
      const target = new URL(redirect);
      assert.equal(target.searchParams.get('error'), 'access_denied');
      assert.equal(target.searchParams.get('code'), null);
    } finally {
      Date.now = realNow;
    }
    assert.equal(authorizeCalls.length - authorizeBefore, 1, 'only the in-time flow started sign-in');
  });

  it('two sign-ins open at once in one browser do not mix, and a foreign cookie value is replaced not adopted', async () => {
    const { body: client } = await registerClient(base);
    const first = await openConsent(base, authorizeParams(client, 'one'));
    const second = await openConsent(base, authorizeParams(client, 'two'), { withCookie: first.cookie });
    assert.equal(second.cookie, first.cookie, 'one browser keeps one cookie across concurrent flows');
    assert.notEqual(second.consentId, first.consentId);
    for (const id of [second.consentId, first.consentId]) {
      const res = await formPost(`${base}/mcp/consent`, { consent_id: id, decision: 'allow' }, { cookie: first.cookie, origin: base, fetchSite: 'same-origin' });
      assert.equal(res.status, 200);
      await res.text();
    }
    // A cookie that is not ours in format is regenerated, never trusted.
    const odd = await openConsent(base, authorizeParams(client, 'three'), { withCookie: `${FLOW_COOKIE}=short` });
    assert.notEqual(odd.cookie, `${FLOW_COOKIE}=short`);
  });

  it('ties the Bluesky callback to the browser that opened the consent page', async () => {
    const { body: client } = await registerClient(base);
    const flow = await startMcpFlow({ base, client });
    assert.equal(flow.started.status, 302);
    const pending = beginMcpCallback(capturedState);
    assert.ok(pending, 'a live MCP flow is recognized before the ATProto code is exchanged');
    assert.equal(mcpFlowCookieMatches('wrong', pending), false);
    assert.equal(mcpFlowCookieMatches(undefined, pending), false);
    assert.equal(mcpFlowCookieMatches(flow.cookie.split(`${FLOW_COOKIE}=`)[1], pending), true);
    assert.equal(beginMcpCallback('not-a-pending-state'), null);
    assert.equal(beginMcpCallback(undefined), null);

    // An expired MCP flow is recognized as MCP, never as a web callback.
    const late = await startMcpFlow({ base, client });
    assert.equal(late.started.status, 302);
    const realNow = Date.now;
    Date.now = () => realNow() + 11 * 60 * 1000;
    try {
      const expired = beginMcpCallback(capturedState);
      assert.equal(expired?.expired, true, 'an expired MCP flow is answered as MCP, not as web sign-in');
      assert.equal(await tryMcpCallback(capturedState, 'did:plc:someone', 'someone.example.test'), null, 'the expired state is consumed');
    } finally {
      Date.now = realNow;
    }
  });

  it('accepts same-origin consent POSTs even when CLIENT_URL carries a trailing slash', async () => {
    const { body: client } = await registerClient(base);
    const page = await openConsent(base, authorizeParams(client));
    const realUrl = process.env.CLIENT_URL;
    process.env.CLIENT_URL = `${realUrl}/`;
    try {
      const allowed = await formPost(`${base}/mcp/consent`, { consent_id: page.consentId, decision: 'allow' }, { cookie: page.cookie, origin: realUrl, fetchSite: 'same-origin' });
      assert.equal(allowed.status, 200, 'the origin comparison normalizes the configured base');
      await allowed.text();
    } finally {
      process.env.CLIENT_URL = realUrl;
    }
  });

  it('a completed consent produces a code that binds nothing, and a stale callback state is not an MCP flow', async () => {
    const { body: client } = await registerClient(base);
    const flow = await startMcpFlow({ base, client });
    const redirect = await tryMcpCallback(capturedState, 'did:plc:someone', 'someone.example.test');
    assert.ok(redirect);
    const target = new URL(redirect);
    assert.equal(target.origin + target.pathname, REDIRECT);
    assert.equal(target.searchParams.get('state'), 'client-state');
    assert.ok(target.searchParams.get('code'));
    const { getClient } = await import('../src/mcp/clients.js');
    assert.equal(getClient(client.client_id).did, null, 'the callback alone must not bind the account');
    assert.equal(await tryMcpCallback(capturedState, 'did:plc:someone', 'someone.example.test'), null, 'the state is single-use');
    assert.equal(await tryMcpCallback('nope', 'did:plc:someone', 'someone.example.test'), null);
    assert.equal(await tryMcpCallback(undefined, 'did:plc:someone', 'someone.example.test'), null);
  });
});
