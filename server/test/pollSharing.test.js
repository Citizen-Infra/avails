import test from 'node:test';
import assert from 'node:assert/strict';
import { indexPoll, pollSlug, resolvePollSlug, removePoll, listByCommunity, restorePollSlugs } from '../src/lib/pollIndex.js';
import { callTool } from '../src/mcp/tools.js';

const did = 'did:plc:fixture';

test('readable slugs are distinct, survive edits and restart, and disappear on deletion', () => {
  for (const key of ['one', 'two']) indexPoll(did, key, { title: 'Café / planning? #1' });
  const slug = pollSlug(did, 'one');
  assert.match(slug, /^cafe-planning-1-[a-z0-9]+$/);
  assert.notEqual(slug, pollSlug(did, 'two'));
  indexPoll(did, 'one', { title: 'Updated' });
  restorePollSlugs();
  assert.equal(pollSlug(did, 'one'), slug);
  assert.deepEqual(resolvePollSlug(slug), { did, rkey: 'one' });
  removePoll(did, 'one');
  assert.equal(resolvePollSlug(slug), undefined);
  assert.equal(pollSlug(did, 'one'), undefined);
});

test('restored legacy entries get stable bounded slugs including empty and long titles', () => {
  for (const [key, title] of [['empty', '🌱'], ['long', 'a'.repeat(200)]]) {
    indexPoll(did, key, { community: key, title });
    const [entry] = listByCommunity(key);
    delete entry.slug;
    restorePollSlugs();
    const slug = entry.slug;
    assert.match(slug, /^[a-z0-9-]{1,80}$/);
    restorePollSlugs();
    assert.equal(entry.slug, slug);
    assert.deepEqual(resolvePollSlug(slug), { did, rkey: key });
  }
});

test('MCP creation returns the indexed URL and retains the record identity', async () => {
  const oauthSession = { fetchHandler: async () => Response.json({ uri: 'at://' + did + '/poll/mcp', cid: 'fixture' }) };
  const result = JSON.parse(await callTool('create_poll', {
    title: 'Team sync', dates: ['2032-04-01'], timeRange: { start: '09:00', end: '10:00' },
    timezone: 'UTC', slotMinutes: 30,
  }, { did, oauthSession }));
  assert.equal(result.rkey, 'mcp');
  assert.equal(new URL(result.url).pathname, '/p/' + pollSlug(did, 'mcp'));
});

test('scheduled cards use the poll timezone and expose no response or meeting data', async () => {
  const { pollCard } = await import('../src/lib/pollCard.js');
  const card = pollCard({
    title: 'Planning', timezone: 'America/Los_Angeles', finalTime: '2032-04-02T01:00:00Z',
    responses: [{ name: 'PRIVATE' }], meetingUrl: 'PRIVATE', description: 'PRIVATE',
  });
  assert.deepEqual(card, {
    title: 'Planning', status: 'Scheduled', headline: 'Thursday, April 1, 2032',
    detail: '6:00 PM  ·  America/Los_Angeles',
  });
});
