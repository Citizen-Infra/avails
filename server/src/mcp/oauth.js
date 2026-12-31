// server/src/mcp/oauth.js
//
// MCP authorization server routes. Two rules shape this file:
//
// 1. The Bluesky callback binds nothing. A one-time code carries the signed-in
//    account, and the client is linked only at the token exchange, after the
//    PKCE and redirect checks pass — and never rebound to a different account.
// 2. No request reaches Bluesky before the person has seen the app's name and
//    the address the code will be sent to, and allowed it. The consent, the
//    handle form and the Bluesky callback are all bound to the browser that
//    opened the page, via a short-lived cookie and single-use flow ids.
import { Router } from 'express';
import express from 'express';
import crypto from 'node:crypto';
import { getClient as getOAuthClient } from '../routes/auth.js';
import { registerClient, getClient, validRedirectUri, withClientLock } from './clients.js';
import { signToken } from './jwt.js';
import { getExternalBase } from './issuers.js';
import { markDirty, saveStoreNow } from '../lib/persistence.js';
import { ATPROTO_SCOPE, ATPROTO_SCOPES } from '../lib/oauthScopes.js';

const router = Router();

const PENDING_TTL_MS = 10 * 60 * 1000;
const CODE_TTL_MS = 5 * 60 * 1000;
const REFRESH_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;

// The flow cookie ties the whole flow — consent, handle and the Bluesky
// callback — to the browser that opened the consent page. SameSite=Lax, not
// Strict: the return from Bluesky is a cross-site top-level navigation, which
// Strict would drop. Path=/ so /api/auth/callback can read it.
// Read configuration at request time: dotenv runs after module imports.
// Never accept the unprefixed development cookie on a secure deployment.
export function mcpFlowCookie() {
  const secure = process.env.NODE_ENV === 'production' || getExternalBase().startsWith('https://')
    || process.env.ATPROTO_REDIRECT_URI?.startsWith('https://') === true;
  return { name: secure ? '__Host-avails_mcp_flow' : 'avails_mcp_flow', secure };
}

// Each new pending step gets ten minutes. Keep the nonce stable across tabs.
function setFlowCookie(res, nonce) {
  const { name, secure } = mcpFlowCookie();
  res.cookie(name, nonce, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    maxAge: PENDING_TTL_MS,
    path: '/',
  });
}

const NONCE_PATTERN = /^[A-Za-z0-9_-]{22}$/;

const isString = (v) => typeof v === 'string' && v.length > 0;

// Marks the app state of an MCP flow, so its Bluesky callback is still known
// to be MCP after the pending record has been swept.
const MCP_STATE_PREFIX = 'mcp:';

// id → pending flow record. kind 'consent' is the page awaiting a decision;
// 'allowed' is a consent given and waiting for a handle; 'atproto' is keyed by
// the app state given to the ATProto SDK. All in-memory: nothing here outlives
// a restart, and a person whose flow was interrupted simply starts again from
// the app.
const pendingFlows = new Map();
// code → { mcpClientId, did, handle, codeChallenge, redirectUri, createdAt }.
// The DID rides on the code; the client is linked only when it is exchanged.
const authCodes = new Map();

function sweep(map, ttl) {
  const cutoff = Date.now() - ttl;
  for (const [key, val] of map) if (!val?.createdAt || val.createdAt < cutoff) map.delete(key);
}

function addPending(record) {
  sweep(pendingFlows, PENDING_TTL_MS);
  const prefix = record.kind === 'atproto' ? MCP_STATE_PREFIX : '';
  const id = prefix + crypto.randomBytes(16).toString('hex');
  pendingFlows.set(id, { ...record, createdAt: Date.now() });
  return id;
}

function dropPending(id) {
  pendingFlows.delete(id);
}

// A pending record of one kind, or null. Expired records are removed, so every
// time limit on this flow is enforced where the record is used, not only when
// a newer sign-in happens to sweep it.
function peekPending(id, kind) {
  const pending = isString(id) ? pendingFlows.get(id) : undefined;
  if (!pending || pending.kind !== kind) return null;
  if (pending.createdAt < Date.now() - PENDING_TTL_MS) {
    dropPending(id);
    return null;
  }
  return pending;
}

function nonceMatches(cookieValue, pending) {
  if (!isString(cookieValue) || !isString(pending.nonce)) return false;
  const a = Buffer.from(cookieValue);
  const b = Buffer.from(pending.nonce);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** True when the flow cookie presented to the callback is the one bound to this flow. */
export function mcpFlowCookieMatches(cookieValue, pending) {
  return nonceMatches(cookieValue, pending);
}

// A state-changing form POST must come from one of our own pages: same Origin,
// or — when a browser sends Origin: null (or none) from a privacy-restricted
// context — same-origin fetch metadata. Anything else is another site driving
// our forms. Both sides are compared as origins, because a hand-written
// trailing slash in CLIENT_URL (corsOrigins.js documents that this happens)
// would otherwise refuse every consent POST.
const externalOrigin = () => {
  try { return new URL(getExternalBase()).origin; } catch { return getExternalBase(); }
};

function isSameOrigin(req) {
  const origin = req.get('origin');
  if (origin !== undefined && origin !== 'null') {
    try { return new URL(origin).origin === externalOrigin(); } catch { return false; }
  }
  return req.get('sec-fetch-site') === 'same-origin';
}

// The pending record when the request is bound to it (our origin, the right
// kind, the right cookie nonce), or null after answering the request itself.
function boundPending(req, res, id, kind) {
  if (!isSameOrigin(req)) {
    res.status(403).json({ error: 'invalid_origin' });
    return null;
  }
  const pending = peekPending(id, kind);
  if (!pending || !nonceMatches(req.cookies?.[mcpFlowCookie().name], pending)) {
    res.status(400).json({ error: kind === 'consent' ? 'invalid_consent' : 'invalid_request' });
    return null;
  }
  return pending;
}

const escapeHtml = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Non-https destinations show their scheme too, so a private-use scheme such
// as com.evil.app://claude.ai cannot pass itself off as claude.ai.
function redirectTarget(redirectUri) {
  const url = new URL(redirectUri);
  if (url.protocol === 'https:') return url.host;
  return url.host ? `${url.protocol}//${url.host}` : url.protocol;
}

const PAGE_STYLE = `
  @font-face { font-family: 'Public Sans'; src: url('/fonts/public-sans-latin-normal.woff2') format('woff2'); font-weight: 400 700; font-display: swap; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px;
    font-family: 'Public Sans', ui-sans-serif, system-ui, sans-serif; background: #F4F44D; color: #14233A; }
  main { width: 100%; max-width: 420px; background: #FFFFFF; border: 1px solid #C8CE91; border-radius: 4px; padding: 32px; }
  h1 { margin: 0 0 16px; font-size: 24px; font-weight: 700; letter-spacing: -0.02em; }
  p { margin: 0 0 12px; font-size: 16px; line-height: 1.5; color: #253749; }
  form { margin-top: 24px; }
  label { display: block; margin-bottom: 8px; font-size: 16px; font-weight: 600; }
  input[type="text"] { width: 100%; padding: 10px 12px; font: inherit; color: #14233A; background: #FFFFFF;
    border: 1px solid #53667B; border-radius: 4px; }
  input[type="text"]:focus-visible { outline: 3px solid #14233A; outline-offset: 3px; }
  .actions { display: flex; gap: 12px; }
  button { flex: 1; min-height: 44px; padding: 10px 20px; font: inherit; font-weight: 600; cursor: pointer;
    border-radius: 4px; border: 1px solid transparent; }
  button:focus-visible { outline: 3px solid #14233A; outline-offset: 3px; }
  button.primary { background: #2545EF; color: #FFFFFF; }
  button.primary:hover { background: #1832CA; }
  button.outline { background: #FFFFFF; color: #14233A; border-color: #53667B; }
  button.outline:hover { background: #FFFDD4; }
`;

// Sign-in pages are never framed or cached, and send no Referer off-site. The
// CSP allows only our own styles and the locally bundled font: no scripts, and
// deliberately no form-action rule — Chromium checks form-action against the
// whole redirect chain of a form submission, which would block the Deny
// redirect to the client's callback and the redirect to Bluesky.
export function sendPage(res, body, { title = 'Sign in to Avails' } = {}) {
  res.set({
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; frame-ancestors 'none'",
  });
  return res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>
<style>${PAGE_STYLE}</style>
</head>
<body>${body}
</body>
</html>`);
}

function consentPage({ clientName, redirectUri, consentId }) {
  return `<main>
<h1>Connect an app</h1>
<p><strong>${escapeHtml(clientName)}</strong> wants to sign in to Avails with your Bluesky account.</p>
<p>After you sign in, it returns to <strong>${escapeHtml(redirectTarget(redirectUri))}</strong>.</p>
<form method="POST" action="/mcp/consent">
  <input type="hidden" name="consent_id" value="${escapeHtml(consentId)}">
  <div class="actions">
    <button type="submit" name="decision" value="deny" class="outline">Deny</button>
    <button type="submit" name="decision" value="allow" class="primary">Allow</button>
  </div>
</form>
</main>`;
}

function handlePage(flowId) {
  return `<main>
<h1>Sign in to Avails</h1>
<p>Enter your Bluesky handle to continue.</p>
<form method="POST" action="/mcp/handle">
  <input type="hidden" name="flow_id" value="${escapeHtml(flowId)}">
  <label for="handle">Bluesky handle</label>
  <input id="handle" type="text" name="handle" placeholder="yourname.bsky.social" required autofocus>
  <div class="actions"><button type="submit" class="primary">Continue with Bluesky</button></div>
</form>
</main>`;
}

export function sendMcpErrorPage(res) {
  return sendPage(res, `<main>
<h1>Sign-in could not be completed</h1>
<p>Close this page and start again from the app.</p>
</main>`, { title: 'Avails' });
}

// Redirect back to the MCP client with its own state plus the given params.
function clientRedirect(pending, params) {
  const url = new URL(pending.redirectUri);
  url.searchParams.set('state', pending.clientState);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

function refreshHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function mintAccessToken({ did, handle, clientId, generation }) {
  const base = getExternalBase();
  return signToken(getJwtSecret(), {
    sub: did, iss: base, aud: base, client_id: clientId,
    mcp_client_id: clientId, handle, generation,
  }, 24 * 60 * 60);
}

function getJwtSecret() {
  return process.env.MCP_JWT_SECRET || process.env.SESSION_SECRET;
}

// Refresh tokens record the account they were issued for (refreshDid); a
// refresh mints only for that account, so a later sign-in by someone else can
// never redirect an existing token's use. The verifier is durable before it is
// returned, and a write failure restores the previous token untouched.
async function issueTokens(client, { did, handle }) {
  const refreshToken = crypto.randomBytes(32).toString('base64url');
  const previousHash = client.refreshTokenHash;
  const previousExpiry = client.refreshTokenExpiresAt;
  const previousDid = client.refreshDid;
  client.refreshTokenHash = refreshHash(refreshToken);
  client.refreshTokenExpiresAt = Date.now() + REFRESH_LIFETIME_MS;
  client.refreshDid = did;
  markDirty('mcp-clients');
  try {
    await saveStoreNow('mcp-clients');
  } catch (error) {
    client.refreshTokenHash = previousHash;
    client.refreshTokenExpiresAt = previousExpiry;
    client.refreshDid = previousDid;
    markDirty('mcp-clients');
    throw error;
  }
  return {
    access_token: mintAccessToken({ did, handle, clientId: client.client_id, generation: client.generation }),
    token_type: 'Bearer',
    expires_in: 24 * 60 * 60,
    refresh_token: refreshToken,
  };
}

// Starts the ATProto sign-in for a flow whose consent has been given. The
// pending record keeps every detail the person approved, so the handle form
// and the callback cannot change them. Every failure path answers the request;
// nothing here can reject.
async function startAtprotoFlow(res, pending) {
  let internalState = null;
  try {
    const oauthClient = await getOAuthClient();
    internalState = addPending({ ...pending, kind: 'atproto' });
    const authUrl = await oauthClient.authorize(pending.handle, {
      state: internalState,
      scope: ATPROTO_SCOPE,
    });
    setFlowCookie(res, pending.nonce);
    res.redirect(authUrl.toString());
  } catch (err) {
    if (internalState) dropPending(internalState);
    console.warn('MCP authorize: sign-in could not start:', err.name || 'error');
    return res.status(400).json({ error: 'sign_in_failed' });
  }
}

// --- Well-known endpoints ---

// RFC 9728 — Protected Resource Metadata
router.get('/.well-known/oauth-protected-resource', (req, res) => {
  const base = getExternalBase();
  res.json({
    resource: `${base}/mcp`,
    authorization_servers: [base],
    bearer_methods_supported: ['header'],
  });
});

// RFC 8414 — Authorization Server Metadata
router.get('/.well-known/oauth-authorization-server', (req, res) => {
  const base = getExternalBase();
  res.json({
    issuer: base,
    authorization_endpoint: `${base}/mcp/authorize`,
    token_endpoint: `${base}/mcp/token`,
    registration_endpoint: `${base}/mcp/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: ATPROTO_SCOPES,
  });
});

// --- RFC 7591 Dynamic Client Registration ---

router.post('/register', express.json({ limit: '16kb' }), (req, res) => {
  try {
    const { redirect_uris, client_name, grant_types, response_types, token_endpoint_auth_method, application_type } = req.body || {};
    if (!Array.isArray(redirect_uris) || redirect_uris.length === 0) {
      return res.status(400).json({ error: 'redirect_uris required (array with at least one URI)' });
    }
    const result = registerClient({
      redirect_uris,
      client_name,
      grant_types: grant_types || ['authorization_code'],
      response_types: response_types || ['code'],
      token_endpoint_auth_method: token_endpoint_auth_method || 'none',
      application_type: application_type || 'native',
    });
    console.log(`MCP client registered: ${result.client_id}`);
    res.status(201).json({
      client_id: result.client_id,
      redirect_uris: result.redirect_uris,
      client_name: result.client_name,
      grant_types: result.grant_types,
      response_types: result.response_types,
      token_endpoint_auth_method: result.token_endpoint_auth_method,
    });
  } catch (err) {
    if (/redirect_uris/.test(err.message)) {
      return res.status(400).json({ error: err.message });
    }
    console.error('MCP register error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// --- OAuth Authorize: validate, then ask the person ---

router.get('/authorize', async (req, res) => {
  try {
    const { response_type, client_id, redirect_uri: redirectUri, state, code_challenge, code_challenge_method, handle } = req.query;

    if (!isString(response_type) || !isString(client_id) || !isString(redirectUri) || !isString(state) || !isString(code_challenge)) {
      return res.status(400).json({ error: 'Missing required OAuth parameters (response_type, client_id, redirect_uri, state, code_challenge)' });
    }
    if (response_type !== 'code') {
      return res.status(400).json({ error: 'Only response_type=code is supported' });
    }
    if (code_challenge_method !== undefined && code_challenge_method !== 'S256') {
      return res.status(400).json({ error: 'Only code_challenge_method=S256 is supported' });
    }

    const mcpClient = getClient(client_id);
    if (!mcpClient) {
      return res.status(404).json({ error: 'Client not found. Register first via POST /mcp/register.' });
    }
    // Shape is re-checked here, not only at registration, so a client that was
    // registered before this check existed cannot use an unsafe address.
    if (!validRedirectUri(redirectUri) || !mcpClient.redirect_uris.includes(redirectUri)) {
      return res.status(400).json({ error: 'redirect_uri does not match registered URIs' });
    }

    // One nonce per browser: a valid cookie is reused so concurrent flows in
    // one browser coexist; anything else in format is replaced, never adopted.
    const existing = req.cookies?.[mcpFlowCookie().name];
    const nonce = typeof existing === 'string' && NONCE_PATTERN.test(existing)
      ? existing
      : crypto.randomBytes(16).toString('base64url');
    const consentId = addPending({
      kind: 'consent',
      generation: mcpClient.generation,
      mcpClientId: client_id,
      redirectUri,
      codeChallenge: code_challenge,
      clientState: state,
      handle: isString(handle) ? handle : null,
      nonce,
    });
    setFlowCookie(res, nonce);
    return sendPage(res, consentPage({ clientName: mcpClient.client_name, redirectUri, consentId }));
  } catch (err) {
    console.error('MCP authorize error:', err.message);
    res.status(500).json({ error: 'server_error' });
  }
});

// --- Consent: the decision itself ---

router.post('/consent', express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
  const { consent_id, decision } = req.body || {};
  const pending = boundPending(req, res, consent_id, 'consent');
  if (!pending) return;
  dropPending(consent_id); // single use, whatever the decision
  if (decision !== 'allow') {
    return res.redirect(clientRedirect(pending, { error: 'access_denied' }));
  }
  if (pending.handle) return startAtprotoFlow(res, pending);
  const flowId = addPending({ ...pending, kind: 'allowed' });
  setFlowCookie(res, pending.nonce);
  return sendPage(res, handlePage(flowId));
});

// --- Handle: only after Allow, the sign-in itself starts ---

router.post('/handle', express.urlencoded({ extended: false, limit: '4kb' }), async (req, res) => {
  const { flow_id, handle } = req.body || {};
  const allowed = boundPending(req, res, flow_id, 'allowed');
  if (!allowed) return;
  if (!isString(handle) || handle.length > 256) {
    return res.status(400).json({ error: 'invalid_request' });
  }
  dropPending(flow_id);
  return startAtprotoFlow(res, { ...allowed, handle });
});

// Note: the ATProto OAuth callback goes through /api/auth/callback (the single
// configured redirect URI). That route calls beginMcpCallback() to detect an
// MCP flow before any web session is created, checks the flow cookie, and then
// calls tryMcpCallback() to issue the one-time code.

/**
 * The live 'atproto' pending record for a Bluesky callback, `{ expired: true }`
 * for an MCP flow past its time limit (swept or not), or null when this
 * callback is not an MCP flow. An expired MCP flow must be answered as MCP —
 * the error page — never fall through to web sign-in.
 *
 * @param {string} appState - the state we gave the SDK, not the one in the
 *                            callback URL, which the SDK generates itself
 */
export function beginMcpCallback(appState) {
  if (!isString(appState) || !appState.startsWith(MCP_STATE_PREFIX)) return null;
  return peekPending(appState, 'atproto') ?? { expired: true };
}

/**
 * Complete the Bluesky side of an MCP flow: issue a one-time code carrying the
 * signed-in account and return the redirect URL for the MCP client. Binds
 * nothing; the account is linked to the client only when the code is exchanged.
 *
 * @param {string} state - the app state given to the ATProto SDK
 * @param {string} did - the authenticated user's DID
 * @param {string} handle - the authenticated user's handle
 * @returns {string|null} redirect URL for the MCP client, or null if this is
 *                        not a live MCP flow
 */
export async function tryMcpCallback(state, did, handle) {
  if (!isString(state)) return null;
  const pending = pendingFlows.get(state);
  if (!pending || pending.kind !== 'atproto') return null;
  dropPending(state);

  // Enforce the flow's time limit where it is used, not only when a newer
  // sign-in happens to sweep it.
  if (pending.createdAt < Date.now() - PENDING_TTL_MS) {
    return clientRedirect(pending, { error: 'access_denied' });
  }
  if (!getClient(pending.mcpClientId)) {
    console.warn(`MCP callback: client ${pending.mcpClientId} is no longer registered`);
    return clientRedirect(pending, { error: 'access_denied' });
  }
  const code = crypto.randomBytes(32).toString('hex');
  sweep(authCodes, CODE_TTL_MS);
  authCodes.set(code, {
    mcpClientId: pending.mcpClientId,
    generation: pending.generation,
    did,
    handle,
    codeChallenge: pending.codeChallenge,
    redirectUri: pending.redirectUri,
    createdAt: Date.now(),
  });
  return clientRedirect(pending, { code });
}

// --- Token Exchange ---

router.post('/token', express.urlencoded({ extended: false, limit: '16kb' }), async (req, res) => {
  try {
    const { grant_type, code, client_id, redirect_uri, code_verifier, refresh_token } = req.body || {};

    if (grant_type === 'refresh_token') {
      const client = isString(client_id) ? getClient(client_id) : null;
      if (!client || !isString(refresh_token)) return res.status(400).json({ error: 'invalid_grant' });
      // Validate inside the same lock as rotation and disconnect. A queued
      // request must never rely on a verifier that has since been replaced.
      const tokens = await withClientLock(client_id, () => {
        if (!client.did || client.refreshDid !== client.did || !client.refreshTokenHash
          || !Number.isFinite(client.refreshTokenExpiresAt) || client.refreshTokenExpiresAt <= Date.now()) {
          return null;
        }
        const presented = Buffer.from(refreshHash(refresh_token), 'hex');
        const stored = Buffer.from(client.refreshTokenHash, 'hex');
        if (presented.length !== stored.length || !crypto.timingSafeEqual(presented, stored)) return null;
        return issueTokens(client, { did: client.did, handle: client.handle });
      });
      if (!tokens) return res.status(400).json({ error: 'invalid_grant' });
      return res.json(tokens);
    }

    if (grant_type !== 'authorization_code') {
      return res.status(400).json({ error: 'unsupported_grant_type', error_description: 'Only authorization_code is supported' });
    }

    if (!isString(code) || !isString(client_id) || !isString(code_verifier)) {
      return res.status(400).json({ error: 'invalid_request', error_description: 'code, client_id, and code_verifier required' });
    }
    if (!isString(redirect_uri)) {
      return res.status(400).json({ error: 'invalid_request', error_description: 'redirect_uri is required and must match the authorize request' });
    }

    sweep(authCodes, CODE_TTL_MS);
    const authCode = authCodes.get(code);
    if (!authCode || authCode.createdAt < Date.now() - CODE_TTL_MS) {
      authCodes.delete(code); // one-time, whatever happens next
      return res.status(400).json({ error: 'invalid_grant', error_description: 'Invalid or expired authorization code' });
    }
    authCodes.delete(code);

    if (authCode.mcpClientId !== client_id) {
      return res.status(403).json({ error: 'invalid_client', error_description: 'Client ID mismatch' });
    }
    if (authCode.redirectUri !== redirect_uri) {
      return res.status(400).json({ error: 'invalid_grant', error_description: 'redirect_uri mismatch' });
    }
    const expected = crypto.createHash('sha256').update(code_verifier).digest('base64url');
    if (expected !== authCode.codeChallenge) {
      return res.status(400).json({ error: 'invalid_grant', error_description: 'PKCE verification failed' });
    }

    const client = getClient(client_id);
    if (!client) {
      return res.status(400).json({ error: 'invalid_grant' });
    }

    // Bind on the first successful exchange; never rebind to a different account.
    // The lock serializes concurrent exchanges and refreshes for this client, so
    // two accounts can never both succeed, and a failed save rolls back only
    // this exchange's changes.
    const outcome = await withClientLock(client_id, async () => {
      if (client.generation !== authCode.generation) {
        return { status: 400, body: { error: 'invalid_grant' } };
      }
      if (client.did && client.did !== authCode.did) {
        console.warn(`MCP token: client ${client_id} is bound to ${client.did}; refused a code for ${authCode.did}`);
        return { status: 400, body: { error: 'invalid_grant' } };
      }
      const previous = { did: client.did, handle: client.handle, boundAtSec: client.boundAtSec, linkedRedirect: client.linkedRedirect };
      const newlyBound = !client.did;
      client.did = authCode.did;
      client.handle = authCode.handle;
      client.linkedRedirect = authCode.redirectUri;
      // Access tokens issued before the current link are void: a pre-fix token
      // stays invalid even after the same account reconnects.
      if (newlyBound) client.boundAtSec = Math.floor(Date.now() / 1000);
      markDirty('mcp-clients');
      try {
        return { tokens: await issueTokens(client, { did: authCode.did, handle: authCode.handle }) };
      } catch (error) {
        client.did = previous.did;
        client.handle = previous.handle;
        client.boundAtSec = previous.boundAtSec;
        client.linkedRedirect = previous.linkedRedirect;
        markDirty('mcp-clients');
        return { failure: error };
      }
    });
    if (outcome.tokens) return res.json(outcome.tokens);
    if (outcome.body) return res.status(outcome.status).json(outcome.body);
    throw outcome.failure;
  } catch (err) {
    console.error('MCP token error:', err.message);
    res.status(500).json({ error: 'server_error' });
  }
});

export default router;
