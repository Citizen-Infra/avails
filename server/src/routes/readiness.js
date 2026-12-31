import { bearerFrom, secretMatches } from '../lib/bearerAuth.js';
import { fetchOAuth } from '../lib/budgetedOAuthClient.js';
import { loginHost } from '../lib/serviceSession.js';

async function describePds(fetchPds, signal) {
  const url = new URL(loginHost());
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return false;
  url.pathname = url.pathname.replace(/\/$/, '') + '/xrpc/com.atproto.server.describeServer';
  const response = await fetchPds(url, { signal, redirect: 'error' });
  if (!response.ok) return false;
  const server = await response.json();
  return typeof server?.did === 'string' && server.did.startsWith('did:');
}

// Limit the response time even if a filesystem call cannot be cancelled.
// Concurrent requests share the probe until the underlying work finishes.
function probe(check, timeoutMs) {
  let pending;
  return () => {
    if (pending) return pending;
    const controller = new AbortController();
    let timeout;
    const expired = new Promise(resolve => {
      timeout = setTimeout(() => {
        controller.abort();
        resolve(false);
      }, timeoutMs);
    });
    const result = Promise.resolve().then(() => check(controller.signal))
      .then(value => value === true, () => false)
      .finally(() => {
        clearTimeout(timeout);
        pending = undefined;
      });
    pending = Promise.race([result, expired]);
    return pending;
  };
}

export function readinessHandler({ oauthReady, sessionReady, fetchPds = fetchOAuth, timeoutMs = 3000 }) {
  const oauth = probe(oauthReady, timeoutMs);
  const sessions = probe(sessionReady, timeoutMs);
  const pds = probe(signal => describePds(fetchPds, signal), timeoutMs);
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!secretMatches(bearerFrom(req), process.env.AVAILS_ADMIN_SECRET)) {
      return res.status(403).json({ error: 'Invalid key' });
    }
    const [client, storage, reachable] = await Promise.all([oauth(), sessions(), pds()]);
    const ready = client && storage && reachable;
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'degraded',
      checks: { oauth: client, sessions: storage, pds: reachable },
    });
  };
}
