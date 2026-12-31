import crypto from 'node:crypto';
import { registerStore, markDirty } from '../lib/persistence.js';

export const mcpClients = new Map();
registerStore('mcp-clients', mcpClients);

const MAX_REDIRECT_URIS = 5;
const MAX_REDIRECT_URI_LENGTH = 2000;
const MAX_CLIENT_NAME_LENGTH = 100;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

// A safe redirect address: https, http on a loopback host, or a private-use
// scheme with a dot in it (RFC 8252, e.g. com.example.app:). Never javascript:,
// data: or file:, never a fragment, never embedded credentials. This is
// checked at registration and again on every authorize request, so a client
// registered before the check existed cannot use an unsafe address either.
export function validRedirectUri(value) {
  if (typeof value !== 'string' || value.length > MAX_REDIRECT_URI_LENGTH) return false;
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:') return LOOPBACK_HOSTS.has(url.hostname);
  return /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+:$/.test(url.protocol);
}

/**
 * Register a new MCP client (RFC 7591 Dynamic Client Registration)
 * @param {Object} registration - Registration body
 * @param {string[]} registration.redirect_uris - Redirect URIs (validated shape)
 * @param {string} registration.client_name - Human-readable client name (app-supplied, capped)
 * @returns {{ client_id: string, redirect_uris: string[], client_name: string, grant_types: string[], response_types: string[], token_endpoint_auth_method: string }}
 * @throws {Error} If the redirect URIs are not safe addresses
 */
export function registerClient(registration) {
  const redirect_uris = registration.redirect_uris;
  if (!Array.isArray(redirect_uris) || redirect_uris.length === 0
    || redirect_uris.length > MAX_REDIRECT_URIS || !redirect_uris.every(validRedirectUri)) {
    throw new Error('redirect_uris must be 1 to 5 safe addresses (https, loopback http, or a private-use scheme)');
  }
  const client_id = crypto.randomUUID();
  const client_name = typeof registration.client_name === 'string'
    ? registration.client_name.slice(0, MAX_CLIENT_NAME_LENGTH)
    : 'Unknown Client';
  const client = {
    client_id,
    redirect_uris,
    client_name,
    grant_types: registration.grant_types || ['authorization_code'],
    response_types: registration.response_types || ['code'],
    token_endpoint_auth_method: registration.token_endpoint_auth_method || 'none',
    application_type: registration.application_type || 'native',
    did: null,
    createdAt: new Date().toISOString(),
  };
  mcpClients.set(client_id, client);
  markDirty('mcp-clients');
  return client;
}

/**
 * Get a client by client_id
 * @param {string} clientId - UUID of the registered client
 * @returns {Object|null} Client object or null if not found
 */
export function getClient(clientId) {
  return mcpClients.get(clientId) || null;
}

// Serializes token issuance and disconnection per client. A refresh and an exchange for the same
// client both mutate the client record and roll back on failure, so they must
// not interleave. A waiter never inherits the holder's rejection.
const exchangeLocks = new Map();
export function withClientLock(clientId, fn) {
  const previous = exchangeLocks.get(clientId) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  const tail = run.then(() => {}, () => {});
  exchangeLocks.set(clientId, tail);
  tail.then(() => { if (exchangeLocks.get(clientId) === tail) exchangeLocks.delete(clientId); });
  return run;
}
