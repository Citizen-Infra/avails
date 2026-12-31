import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { ATPROTO_SCOPE } from '../lib/oauthScopes.js';
import { BudgetedOAuthClient, fetchOAuth } from '../lib/budgetedOAuthClient.js';
import { JoseKey } from '@atproto/jwk-jose';
import { createSession, deleteSession, getSession, sessions } from '../lib/sessionStore.js';
import { registerStore, markDirty } from '../lib/persistence.js';
import { redirectMcpClient } from '../lib/mcpCallbackRedirect.js';
import { callLoginState, callLoginReturn } from '../lib/callLoginReturn.js';
import { beginMcpCallback, mcpFlowCookie, mcpFlowCookieMatches, sendMcpErrorPage, tryMcpCallback } from '../mcp/oauth.js';

const router = Router();

// In-memory stores for the ATProto OAuth client
// stateStore: temporary OAuth flow state (CSRF protection), keyed by random state string
const oauthStateStore = new Map();
const WEB_FLOW_TTL_MS = 10 * 60 * 1000;
const NONCE = /^[a-f0-9]{64}$/;

function webFlowCookie() {
  const secure = process.env.NODE_ENV === 'production' || process.env.ATPROTO_REDIRECT_URI?.startsWith('https://');
  return { name: secure ? '__Host-avails_web_flow' : 'avails_web_flow', secure };
}

// The SDK sends its own state to the provider and keeps this application
// state on the server. The browser nonce may span tabs, each of which gets
// an independent, single-use SDK state and expiry.
function matchesWebFlow(appState, cookie) {
  if (typeof appState !== 'string' || typeof cookie !== 'string' || !NONCE.test(cookie)) return false;
  const [kind, expires, nonce] = appState.split(':');
  return kind === 'web' && Number(expires) > Date.now() && NONCE.test(nonce)
    && timingSafeEqual(Buffer.from(cookie), Buffer.from(nonce));
}

// oauthSessionStore: ATProto session data keyed by DID — managed by the OAuth client itself
// Persisted to disk so sessions survive deploys
export const oauthSessionStore = new Map();
registerStore('oauth-sessions', oauthSessionStore);

// Also persist the app-level session map (cookie → {did, handle, createdAt})
// Note: we can't persist the live oauthSession object, but we store the DID
// and rebuild the live session via client.restore(did) on startup
registerStore('app-sessions', sessions);

// Simple in-process lock — prevents concurrent token refreshes for the same DID
function createLock() {
  const locks = new Map(); // key → Promise
  return async (key, fn) => {
    while (locks.has(key)) {
      await locks.get(key);
    }
    const promise = fn();
    locks.set(key, promise.finally(() => locks.delete(key)));
    return promise;
  };
}

const requestLock = createLock();

// Report actual initialization without constructing a client or restoring a session.
let _client = null;
export function oauthClientReady() {
  return _client !== null;
}

export async function getClient() {
  if (_client) return _client;

  const clientId = process.env.ATPROTO_CLIENT_ID;
  const redirectUri = process.env.ATPROTO_REDIRECT_URI;

  if (!clientId || !redirectUri) {
    throw new Error('ATPROTO_CLIENT_ID and ATPROTO_REDIRECT_URI must be set');
  }

  // Derive base URL from the client ID URL (e.g. https://avails.citizeninfra.org)
  const clientUri = new URL(clientId).origin;

  // Load the signing key from env var. Generate one with:
  // node --input-type=module -e "import{generateKeyPair,exportJWK}from'jose';import crypto from'crypto';const{privateKey}=await generateKeyPair('ES256',{extractable:true});const j=await exportJWK(privateKey);j.kid=crypto.randomUUID();j.alg='ES256';j.use='sig';console.log(JSON.stringify(j))"
  if (!process.env.ATPROTO_PRIVATE_KEY) {
    throw new Error('ATPROTO_PRIVATE_KEY env var required (base64-encoded JSON ES256 JWK)');
  }
  // Base64-decode the key to avoid Railway env var escaping issues with JSON
  let keyJson;
  try {
    keyJson = Buffer.from(process.env.ATPROTO_PRIVATE_KEY, 'base64').toString('utf8');
    JSON.parse(keyJson); // validate it's valid JSON
  } catch {
    // Fall back to treating it as raw JSON (for local dev)
    keyJson = process.env.ATPROTO_PRIVATE_KEY;
  }
  const key = await JoseKey.fromImportable(keyJson);

  _client = new BudgetedOAuthClient({
    clientMetadata: {
      client_id: clientId,
      client_name: 'Avails',
      client_uri: clientUri,
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      application_type: 'web',
      token_endpoint_auth_method: 'private_key_jwt',
      token_endpoint_auth_signing_alg: 'ES256',
      dpop_bound_access_tokens: true,
      scope: ATPROTO_SCOPE,
      jwks_uri: `${clientUri}/api/auth/jwks.json`,
    },

    keyset: [key],

    requestLock,

    stateStore: {
      async set(key, value) {
        oauthStateStore.set(key, value);
        if (value.appState?.startsWith('web:')) {
          setTimeout(() => oauthStateStore.delete(key), WEB_FLOW_TTL_MS).unref();
        }
      },
      async get(key) { return oauthStateStore.get(key); },
      async del(key) { oauthStateStore.delete(key); },
    },

    sessionStore: {
      async set(sub, value) { oauthSessionStore.set(sub, value); markDirty('oauth-sessions'); },
      async get(sub) { return oauthSessionStore.get(sub); },
      async del(sub) { oauthSessionStore.delete(sub); markDirty('oauth-sessions'); },
    },
  });

  return _client;
}

// Expose client metadata at the URL declared as client_id.
// Path is versioned so we can rotate the client_id when scopes change — ATProto
// OAuth has no prompt=consent; bsky caches grants per client_id and auto-approves
// existing users without re-prompting for new scopes (see #49). Bumping the path
// forces every user through a fresh consent flow with the current scope set.
router.get('/client-metadata-v4.json', async (req, res, next) => {
  try {
    const client = await getClient();
    res.json(client.clientMetadata);
  } catch (err) {
    next(err);
  }
});

// Expose JWKS so ATProto servers can verify our private_key_jwt assertions
router.get('/jwks.json', async (req, res, next) => {
  try {
    const client = await getClient();
    res.json(client.jwks);
  } catch (err) {
    next(err);
  }
});

// GET /api/auth/login?handle=user.bsky.social
router.get('/login', async (req, res, next) => {
  try {
    const handle = req.query.handle;
    if (!handle) return res.status(400).json({ error: 'handle query param required' });

    const client = await getClient();

    const ac = new AbortController();
    req.on('close', () => ac.abort());

    const { name, secure } = webFlowCookie();
    const existing = req.cookies?.[name];
    const nonce = typeof existing === 'string' && NONCE.test(existing)
      ? existing : randomBytes(32).toString('hex');
    const url = await client.authorize(handle, {
      signal: ac.signal,
      scope: ATPROTO_SCOPE,
      state: `web:${Date.now() + WEB_FLOW_TTL_MS}:${nonce}:${callLoginState(req.query.call) ?? ''}`,
    });

    res.cookie(name, nonce, {
      httpOnly: true, secure,
      sameSite: 'lax', path: '/', maxAge: WEB_FLOW_TTL_MS,
    });
    res.set('Cache-Control', 'no-store');
    res.redirect(url.toString());
  } catch (err) {
    next(err);
  }
});

// GET /api/auth/callback
router.get('/callback', async (req, res, next) => {
  try {
    const params = new URLSearchParams(req.url.split('?')[1] || '');

    // An MCP flow is detected by its state BEFORE any ATProto code is exchanged
    // or any web session is created: a failed MCP browser check must never
    // fall through to web sign-in, set a web cookie or leave a new web session
    // behind. The whole MCP flow is bound to the browser that opened the
    // consent page, so the Bluesky callback must present that browser's flow
    // cookie.
    //
    // The `state` in the URL is the SDK's own value. Ours is the appState the
    // SDK stored under it, read here because callback() only returns it after
    // the code has been exchanged.
    // The browser check and SDK must agree on exactly one state.
    if (params.getAll('state').length > 1) return res.sendStatus(400);
    const appState = oauthStateStore.get(params.get('state'))?.appState;
    const mcpPending = beginMcpCallback(appState);
    if (mcpPending) {
      if (mcpPending.expired) {
        console.warn('MCP callback refused: sign-in window expired');
        return sendMcpErrorPage(res);
      }
      if (!mcpFlowCookieMatches(req.cookies?.[mcpFlowCookie().name], mcpPending)) {
        console.warn('MCP callback refused: not the browser that started this sign-in');
        return sendMcpErrorPage(res);
      }
      const client = await getClient();
      const result = await client.callback(params);
      const did = result.session.did || result.session.sub;
      const handle = await resolveHandle(did);
      const redirectUrl = await tryMcpCallback(appState, did, handle);
      if (!redirectUrl) return sendMcpErrorPage(res);
      return redirectMcpClient(res, redirectUrl);
    }

    // callback() consumes SDK state. Leave it intact for the originating
    // browser when another browser attempts to finish this sign-in.
    if (!matchesWebFlow(appState, req.cookies?.[webFlowCookie().name])) {
      return res.status(403).type('text').send('Sign-in could not be completed. Please start again in the same browser.');
    }
    const client = await getClient();
    const result = await client.callback(params);
    const session = result.session;

    // The DID might be on .sub or .did depending on SDK version
    const did = session.did || session.sub;

    const handle = await resolveHandle(did);

    const sessionId = createSession(session, did, handle);

    const isProduction = process.env.NODE_ENV === 'production';
    res.cookie('avails_session', sessionId, {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    });

    const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';
    // Application state is returned by the verified OAuth callback. Only this
    // fixed route/UUID shape is allowed; never accept an arbitrary redirect URL.
    const returnState = result.state.split(':').slice(3).join(':');
    res.redirect(clientUrl.replace(/\/$/, '') + callLoginReturn(returnState));
  } catch (err) {
    next(err);
  }
});

// Resolve the handle for a DID via the PLC directory, falling back to the DID.
async function resolveHandle(did) {
  try {
    const plcRes = await fetchOAuth(`https://plc.directory/${encodeURIComponent(did)}`);
    if (plcRes.ok) {
      const plcDoc = await plcRes.json();
      const aka = plcDoc.alsoKnownAs?.find(a => a.startsWith('at://'));
      if (aka) return aka.replace('at://', '');
    }
  } catch {
    // Handle resolution failed — fall back to DID
  }
  return did;
}

// GET /api/auth/session
router.get('/session', (req, res) => {
  const sessionId = req.cookies?.avails_session;
  if (!sessionId) return res.json({ authenticated: false });

  const session = getSession(sessionId);
  if (!session) return res.json({ authenticated: false });

  res.json({
    authenticated: true,
    did: session.did,
    handle: session.handle,
  });
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  const sessionId = req.cookies?.avails_session;
  // Older clients omit this header. Never clear a newly switched account
  // when a tab specifies which identity it is signing out.
  const expected = req.get('X-Avails-Account');
  if (expected && getSession(sessionId)?.did !== expected) return res.sendStatus(409);
  if (sessionId) {
    deleteSession(sessionId);
  }
  res.clearCookie('avails_session');
  res.json({ ok: true });
});

export default router;
