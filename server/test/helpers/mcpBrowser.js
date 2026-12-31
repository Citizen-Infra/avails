// Test-side browser helpers for the MCP OAuth flow. These model what a real
// browser sends — cookies, Origin and Sec-Fetch-Site headers — rather than
// relying on Node fetch quirks, because the consent step's security depends on
// exactly those request attributes. Node's fetch neither enforces cookie rules
// nor adds fetch metadata on its own, so each test states them explicitly.
import crypto from 'node:crypto';

export const FLOW_COOKIE = 'avails_mcp_flow';
export const REDIRECT = 'http://127.0.0.1:9999/callback';

export function pkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
}

// The flow cookie from a Set-Cookie header list, as 'name=value' (attributes stripped).
export function flowCookieFrom(response) {
  const set = (response.headers.getSetCookie?.() || []).find((c) =>
    c.startsWith(`${FLOW_COOKIE}=`) || c.startsWith(`__Host-${FLOW_COOKIE}=`));
  return set ? set.split(';')[0] : null;
}

export async function registerClient(base, { redirect_uris = [REDIRECT], client_name = 'Test client' } = {}) {
  const res = await fetch(`${base}/mcp/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ redirect_uris, client_name }),
  });
  return { res, body: await res.json() };
}

export function authorizeUrl(base, params) {
  return `${base}/mcp/authorize?${new URLSearchParams(params)}`;
}

// A browser form POST. `origin: undefined` sends no Origin header at all;
// `origin: 'null'` sends the literal Origin: null some browsers emit.
export function formPost(url, params, { cookie, origin, fetchSite } = {}) {
  const headers = { 'content-type': 'application/x-www-form-urlencoded' };
  if (cookie !== undefined) headers.cookie = cookie;
  if (origin !== undefined) headers.origin = origin;
  if (fetchSite !== undefined) headers['sec-fetch-site'] = fetchSite;
  return fetch(url, { method: 'POST', redirect: 'manual', headers, body: new URLSearchParams(params) });
}

export async function exchangeToken(base, body) {
  const res = await fetch(`${base}/mcp/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

// Opens an authorize request and returns the page, the flow cookie and the
// consent id from it. `withCookie` lets a second flow reuse a browser's cookie.
export async function openConsent(base, params, { withCookie } = {}) {
  const res = await fetch(authorizeUrl(base, params), {
    redirect: 'manual',
    headers: withCookie ? { cookie: withCookie } : {},
  });
  const html = await res.text();
  return {
    res,
    html,
    cookie: flowCookieFrom(res) || withCookie || null,
    consentId: html.match(/name="consent_id" value="([0-9a-f]+)"/)?.[1] || null,
  };
}

// Walks authorize → consent (allow) → handle, the way a person using a real
// browser does, and returns the ATProto state the mocked OAuth client captured.
// The mocked `authorize` implementation must record `options.state`.
export async function startMcpFlow({ base, client, state = 'client-state', handle = 'someone.example.test', cookie } = {}) {
  const { verifier, challenge } = pkce();
  const page = await openConsent(base, {
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: REDIRECT,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }, { withCookie: cookie });
  const allowed = await formPost(`${base}/mcp/consent`, { consent_id: page.consentId, decision: 'allow' }, { cookie: page.cookie, origin: base, fetchSite: 'same-origin' });
  const allowedHtml = await allowed.text();
  const flowId = allowedHtml.match(/name="flow_id" value="([0-9a-f]+)"/)?.[1];
  const started = await formPost(`${base}/mcp/handle`, { flow_id: flowId, handle }, { cookie: page.cookie, origin: base, fetchSite: 'same-origin' });
  return { verifier, challenge, cookie: page.cookie, consentId: page.consentId, flowId, started };
}
