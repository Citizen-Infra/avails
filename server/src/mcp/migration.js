// One-time migration of MCP client records written by an older version of the
// sign-in flow. Those records are not trusted under the current flow, so each
// client's account link and refresh-token verifier is cleared once, at startup,
// and those connections sign in again. A persisted marker makes the migration
// run exactly once — later startups keep new links, including links created
// after this deployed.
//
// Deliberately local: no OAuth client, no network, and it does not restore any
// OAuth session at startup (see CLAUDE.md). It only clears fields on records
// that are already in memory after persistence loaded them.
import { mcpClients } from './clients.js';
import { registerStore, markDirty, saveStoreNow } from '../lib/persistence.js';

export const mcpSecurityMigration = new Map();
registerStore('mcp-security-migration', mcpSecurityMigration);

/**
 * Clear pre-fix account links and refresh verifiers once. Idempotent: returns
 * false without touching anything when the marker says it already ran.
 *
 * Both writes are the throwing kind: if the marker cannot be persisted, the
 * migration must not count as done, or a later restart would re-run it and
 * clear links created after this boot. A failed write reaches startup, where
 * Railway keeps the previous deployment serving until this one is healthy.
 *
 * @returns {Promise<boolean>} true when this call performed the migration
 */
export async function migrateLegacyMcpLinks() {
  if (mcpSecurityMigration.get('applied')) return false;
  let cleared = 0;
  for (const client of mcpClients.values()) {
    if ('did' in client || 'refreshTokenHash' in client) {
      client.did = null;
      delete client.handle;
      delete client.refreshTokenHash;
      delete client.refreshTokenExpiresAt;
      delete client.refreshDid;
      delete client.boundAtSec;
      cleared++;
    }
  }
  mcpSecurityMigration.set('applied', new Date().toISOString());
  markDirty('mcp-clients');
  markDirty('mcp-security-migration');
  try {
    await saveStoreNow('mcp-clients');
    await saveStoreNow('mcp-security-migration');
  } catch (error) {
    mcpSecurityMigration.delete('applied');
    throw error;
  }
  if (cleared > 0) {
    console.log(`MCP: cleared ${cleared} saved account link(s); those connections will sign in again`);
  }
  return true;
}
