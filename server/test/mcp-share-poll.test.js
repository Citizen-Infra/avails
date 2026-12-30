import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

process.env.CA_MEMBERSHIP_URL = 'https://ca.test';
process.env.CA_CONFIG_SECRET = 'svc-secret';

let fetchImpl;
globalThis.fetch = (...a) => fetchImpl(...a);

const { callTool } = await import('../src/mcp/tools.js');

describe('share_poll membership gate', () => {
  it('denies a non-member before any Telegram or PDS call', async () => {
    let telegramCalled = false;
    fetchImpl = async (url) => {
      const u = String(url);
      if (u.includes('/api/memberships')) {
        return { ok: true, json: async () => ({ subject: 'did:plc:art', memberships: [] }) }; // not a member
      }
      if (u.includes('telegram')) telegramCalled = true;
      return { ok: true, json: async () => ({}) };
    };
    await assert.rejects(
      () => callTool('share_poll', { did: 'did:plc:creator', rkey: 'r1', community: 'cibc' }, { did: 'did:plc:art' }),
      /not a member of "cibc"/
    );
    assert.equal(telegramCalled, false);
  });
});

it('uses the indexed link in the returned result and mocked Telegram payload', async () => {
  const { indexPoll, pollSlug } = await import('../src/lib/pollIndex.js');
  const did = 'did:plc:creator', rkey = 'fixture';
  indexPoll(did, rkey, { title: 'Plan together' });
  process.env.TELEGRAM_BOT_TOKEN = 'fixture';
  let message;
  fetchImpl = async (url, options) => {
    const { pathname } = new URL(url);
    if (pathname === '/api/memberships') return Response.json({ memberships: [{ community_id: 'test' }] });
    if (pathname === '/api/config') return Response.json({ communities: { test: { output_channel: 'fixture' } } });
    if (decodeURIComponent(pathname) === '/' + did) return Response.json({});
    if (pathname.endsWith('getRecord')) return Response.json({ value: { title: 'Plan together' } });
    assert.equal(pathname, '/botfixture/sendMessage');
    message = JSON.parse(options.body).text;
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  const result = JSON.parse(await callTool('share_poll', { did, rkey, community: 'test' }, { did }));
  assert.equal(new URL(result.url).pathname, '/p/' + pollSlug(did, rkey));
  assert.ok(message.endsWith(result.url));
});
