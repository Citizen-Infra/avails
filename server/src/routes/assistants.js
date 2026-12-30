import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { getSession } from '../lib/sessionStore.js';
import { markDirty, saveStoreNow } from '../lib/persistence.js';
import { getClient, mcpClients, validRedirectUri, withClientLock } from '../mcp/clients.js';

const router = Router();

// Revocation is local. It must work even if the user's PDS is unavailable.
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const session = getSession(req.cookies?.avails_session);
  if (!session?.did) return res.sendStatus(401);
  req.userDid = session.did;
  next();
});

function describe(client) {
  const uri = client.linkedRedirect ?? (client.redirect_uris?.length === 1 && client.redirect_uris[0]);
  const url = validRedirectUri(uri) ? new URL(uri) : null;
  return {
    id: client.client_id,
    name: client.client_name,
    redirectOrigin: url && (url.origin === 'null' ? url.protocol : url.origin),
    connectedAt: client.boundAtSec ? client.boundAtSec * 1000 : null,
  };
}

router.get('/', (req, res) => {
  const assistants = [];
  for (const client of mcpClients.values()) {
    if (client.did === req.userDid) assistants.push(describe(client));
  }
  res.json({ did: req.userDid, assistants });
});

function validateDisconnect(req, res, next) {
  if (req.get('X-Avails-Action') !== 'disconnect') return res.sendStatus(403);
  // The cookie authenticates the user. The header binds the confirmation
  // to the identity shown in the tab, even after a switch elsewhere.
  const expected = req.get('X-Avails-Account');
  if (!expected) return res.sendStatus(403);
  if (expected !== req.userDid) return res.sendStatus(409);
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(req.params.id)) return res.sendStatus(400);
  next();
}

router.delete('/:id', validateDisconnect, async (req, res, next) => {
  const { id } = req.params;
  try {
    const removed = await withClientLock(id, async () => {
      const client = getClient(id);
      if (client?.did !== req.userDid) return false;
      const previous = { ...client };
      // Retain the app registration. Discard the grant and invalidate access
      // tokens and unfinished consent flows even across same-second reconnects.
      client.did = null;
      client.generation = randomUUID();
      for (const key of ['handle', 'boundAtSec', 'linkedRedirect', 'refreshDid', 'refreshTokenHash', 'refreshTokenExpiresAt']) {
        delete client[key];
      }
      markDirty('mcp-clients');
      try {
        await saveStoreNow('mcp-clients');
      } catch (error) {
        delete client.generation;
        Object.assign(client, previous);
        markDirty('mcp-clients');
        throw error;
      }
      return true;
    });
    res.sendStatus(removed ? 204 : 404);
  } catch (error) {
    next(error);
  }
});

export default router;
