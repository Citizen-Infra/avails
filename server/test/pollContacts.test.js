import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, readdir, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import express from 'express';
import cookieParser from 'cookie-parser';

const dir = await mkdtemp(join(tmpdir(), 'avails-contacts-'));
after(() => rm(dir, { recursive: true, force: true }));
process.env.DATA_DIR = dir;
const key = randomBytes(32).toString('base64');
process.env.AVAILS_CONTACT_KEY = key;
process.env.RESEND_API_KEY = 'fixture';
const did = 'did:plc:organizer';
const pollUri = 'at://' + did + '/chat.avails.scheduling.poll/one';
const base = '/api/polls/' + did + '/one';
const guest = 'guest@example.test';
const owner = 'host@example.test';
const posted = { name: 'Guest', slots: ['2032-04-01T09:00'], email: guest };
const input = { title: 'Planning', dates: ['2032-04-01'], timeRange: { start: '09:00', end: '12:00' },
  slotMinutes: 30, timezone: 'UTC', notifyAfter: 1, notifyEmail: owner };
const final = { finalTime: '2032-04-01T09:00:00.000Z', finalDuration: 30 };
let poll;
const responses = new Map();
let rejectDelivery = false;
const sent = [];
const writes = [];
const oauthSession = { async fetchHandler(path, init) {
  const { record } = JSON.parse(init.body);
  if (record) { poll = record; writes.push(record); }
  return Response.json({ uri: pollUri, cid: 'fixture' });
} };
const sessions = new Map([['fixture', { did, oauthSession }]]);
mock.module('../src/lib/sessionStore.js', { namedExports: { sessions, getSession: id => sessions.get(id) } });
mock.module('../src/routes/auth.js', { namedExports: { getClient: () => null } });
mock.module('../src/lib/email.js', { namedExports: { sendEmail: async mail => { sent.push(mail); return rejectDelivery ? { error: { message: 'private' } } : { id: 'test' }; } } });
mock.module('../src/lib/serviceSession.js', { namedExports: {
  isServiceConfigured: () => true,
  getServiceIdentity: async () => ({ did: 'did:plc:service', pds: 'https://service.test' }),
  serviceCreateRecord: async (collection, record) => {
    const rkey = 'r' + (responses.size + 1);
    const uri = 'at://did:plc:service/' + collection + '/' + rkey;
    responses.set(rkey, { uri, value: record });
    writes.push(record);
    return { uri };
  },
  serviceGetRecord: async (_, id) => responses.get(id),
  servicePutRecord: async (_, id, record) => { writes.push(record); responses.get(id).value = record; },
  serviceDeleteRecord: async (_, id) => responses.delete(id),
} });
let history;
const http = globalThis.fetch;
globalThis.fetch = async url => {
  const u = new URL(url);
  if (u.hostname === 'plc.directory') return Response.json({ service: [{ id: '#atproto_pds', serviceEndpoint: 'https://creator.test' }] });
  if (u.pathname.endsWith('getRecord')) return Response.json({ value: poll, uri: pollUri, cid: 'before' });
  if (u.pathname.endsWith('listRecords') && u.searchParams.get('collection') === 'chat.avails.scheduling.poll') {
    if (history) return history(u.searchParams.get('cursor'));
    return Response.json({ records: [{ uri: pollUri, value: { ...poll, responseCount: 99, notifyEmail: owner } }] });
  }
  if (u.pathname.endsWith('listRecords')) return Response.json({ records: u.hostname === 'service.test' ? [...responses.values()] : [] });
  throw new Error('Unexpected network request');
};
after(() => { globalThis.fetch = http; });
const { default: polls } = await import('../src/routes/polls.js');
const { default: votes } = await import('../src/routes/responses.js');
const { callTool } = await import('../src/mcp/tools.js');

async function fixture(t) {
  responses.clear();
  sent.length = writes.length = 0;
  const server = express().use(express.json(), cookieParser()).use('/api/polls', polls, votes).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return async (method, path, body) => {
    const res = await http('http://127.0.0.1:' + server.address().port + path, {
      method, headers: { 'Content-Type': 'application/json', Cookie: 'avails_session=fixture' },
      body: JSON.stringify(body),
    });
    assert.ok(res.ok, method + ' ' + path + ' ' + res.status);
    return res.json();
  };
}

test('new addresses stay private through creation, edits, scheduling, link changes and cancellation', async t => {
  const request = await fixture(t);
  await request('POST', '/api/polls', input);
  assert.equal(poll.notifyEmail, undefined);
  await request('POST', base + '/responses', posted);
  await request('POST', base + '/responses', { ...posted, name: 'Other', email: undefined });
  assert.deepEqual(sent.map(m => m.to), [owner]);
  await request('PUT', base + '/responses/r1', { ...posted, email: 'replacement@example.test' });
  assert.doesNotMatch(JSON.stringify(await request('GET', base)), /@example/);
  await request('PUT', base + '/finalize', { ...final, notifyEmails: ['injected@example.test'] });
  await request('PUT', base + '/meeting-link', { meetingUrl: 'https://meet.example.org/room' });
  await request('DELETE', base + '/finalize');
  assert.deepEqual(sent.map(m => m.to), [owner, guest, guest, guest]);
  assert.doesNotMatch(JSON.stringify(writes), /@example/);
  await request('DELETE', base + '/responses/r1');
  await request('PUT', base + '/finalize', final);
  assert.equal(sent.length, 4);
  await request('DELETE', base);
});

test('MCP uses private contacts including service responses and filters legacy fields from reads', async t => {
  const request = await fixture(t);
  const auth = { did, oauthSession };
  await callTool('create_poll', input, auth);
  assert.equal(poll.notifyEmail, undefined);
  await request('POST', base + '/responses', posted);
  poll.creatorEmail = owner;
  poll.notifyEmail = owner;
  responses.get('r1').value.email = 'legacy@example.test';
  responses.set('other', { uri: 'at://svc/r/other', value: { name: 'Wrong poll', pollUri: pollUri.replace(did, 'did:plc:different'), email: owner } });
  assert.doesNotMatch(JSON.stringify(await request('GET', base)), /@example|Wrong poll/);
  assert.doesNotMatch(await callTool('get_poll', { did, rkey: 'one' }, auth), /@example|Wrong poll/);
  await callTool('schedule', { did, rkey: 'one', ...final }, auth);
  assert.deepEqual(sent.map(m => m.to), [owner, guest]);
  assert.equal(poll.creatorEmail, undefined);
  await callTool('delete_poll', { did, rkey: 'one' }, auth);
});

test('no key still permits voting and explicitly reports mail unavailable', async t => {
  const request = await fixture(t);
  delete process.env.AVAILS_CONTACT_KEY;
  t.after(() => { process.env.AVAILS_CONTACT_KEY = key; });
  assert.equal((await request('POST', '/api/polls', input)).emailUnavailable, true);
  assert.equal((await request('POST', base + '/responses', posted)).emailUnavailable, true);
  assert.doesNotMatch(JSON.stringify(writes), /@example/);
  assert.equal(sent.length, 0);
});

test('encrypted store survives reloads, isolates polls, serializes claims and expires', async () => {
  const store = await import('../src/lib/pollContacts.js');
  const rows = Array.from({ length: 8 }, (_, i) => ({ uri: 'at://svc/response/' + i, home: 'service' }));
  await Promise.all(rows.map((_, i) => store.saveGuest(did, 'private', 'service', String(i), i + '@example.test')));
  await store.saveOrganizer(did, 'private', owner);
  const folder = join(dir, 'poll-contacts');
  const [file] = await readdir(folder);
  const path = join(folder, file);
  const bytes = await readFile(path);
  assert.equal(bytes.includes('@example'), false);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const restored = await import('../src/lib/pollContacts.js?restored');
  assert.equal((await restored.recipients(did, 'private', rows)).emails.length, 8);
  assert.deepEqual((await restored.recipients('did:plc:other', 'private', rows)).emails, []);
  assert.deepEqual((await restored.recipients(did, 'private', [{ ...rows[0], home: 'creator' }])).emails, []);
  const claims = await Promise.all(rows.map(() => restored.claimOrganizer(did, 'private')));
  assert.deepEqual(claims.filter(Boolean), [owner]);
  await restored.removeGuest(did, 'private', 'service', '0');
  assert.equal((await restored.recipients(did, 'private', rows)).emails.length, 7);
  await restored.pruneContacts(Date.now() + 181 * 86400000);
  assert.deepEqual(await readdir(folder), []);
});

test('wrong keys and modified ciphertext cannot overwrite private contacts', async () => {
  const store = await import('../src/lib/pollContacts.js');
  await store.saveGuest(did, 'tamper', 'service', '1', guest);
  const folder = join(dir, 'poll-contacts');
  const [file] = await readdir(folder);
  const path = join(folder, file);
  const bytes = await readFile(path);
  process.env.AVAILS_CONTACT_KEY = randomBytes(32).toString('base64');
  assert.equal(await store.saveOrganizer(did, 'tamper', owner), false);
  process.env.AVAILS_CONTACT_KEY = key;
  assert.deepEqual(await readFile(path), bytes);
  bytes[bytes.length - 1] ^= 1;
  await writeFile(path, bytes);
  assert.equal(await store.saveOrganizer(did, 'tamper', owner), false);
  assert.deepEqual(await readFile(path), bytes);
});


test('a provider rejection is reported without undoing a scheduled poll', async t => {
  const request = await fixture(t);
  await request('POST', '/api/polls', { ...input, notifyEmail: undefined, notifyAfter: undefined });
  await request('POST', base + '/responses', posted);
  rejectDelivery = true;
  t.after(() => { rejectDelivery = false; });
  const result = await request('PUT', base + '/finalize', final);
  assert.equal(result.ok, true);
  assert.equal(result.emailUnavailable, true);
  assert.doesNotMatch(JSON.stringify(result), /private|@example/);
  await request('DELETE', base);
});

test('closed polls expire after 30 days and reopening restores open retention', async () => {
  const store = await import('../src/lib/pollContacts.js');
  const votes = [{ home: 'service', uri: 'at://svc/response/1' }];
  for (const id of ['closed', 'reopened']) {
    await store.saveGuest(did, id, 'service', '1', guest);
    await store.recipients(did, id, votes, new Date().toISOString());
  }
  await store.recipients(did, 'reopened', votes, null);
  await store.pruneContacts(Date.now() + 31 * 86400000);
  assert.deepEqual((await store.recipients(did, 'closed', votes)).emails, []);
  assert.deepEqual((await store.recipients(did, 'reopened', votes)).emails, [guest]);
});

test('email is unavailable without a delivery provider or durable writable directory', async t => {
  const store = await import('../src/lib/pollContacts.js');
  delete process.env.RESEND_API_KEY;
  t.after(() => { process.env.RESEND_API_KEY = 'fixture'; process.env.DATA_DIR = dir; });
  assert.equal(await store.saveGuest(did, 'nomail', 'service', '1', guest), false);
  process.env.RESEND_API_KEY = 'fixture';
  process.env.DATA_DIR = join(dir, 'file');
  await writeFile(process.env.DATA_DIR, 'not a directory');
  assert.equal(await store.saveOrganizer(did, 'no-volume', owner), false);
});

test('private organizer enrollment requires a positive whole response threshold', async () => {
  const { validatePollCreate } = await import('../src/middleware/validate.js');
  for (const notifyAfter of [undefined, 1.5]) {
    const req = { body: { ...input, notifyAfter } };
    let status;
    const res = { status(code) { status = code; return this; }, json() {} };
    validatePollCreate(req, res, () => {});
    assert.equal(status, 400);
    await assert.rejects(callTool('create_poll', req.body, { did, oauthSession }), /response count/);
  }
});

test('a missing key cannot silently accept an old organizer or guest contact', async t => {
  const store = await import('../src/lib/pollContacts.js');
  await store.saveGuest(did, 'offline', 'creator', 'one', guest);
  delete process.env.AVAILS_CONTACT_KEY;
  t.after(() => { process.env.AVAILS_CONTACT_KEY = key; });
  const result = await store.recipients(did, 'offline', [{ home: 'creator', uri: 'at://test/response/one' }]);
  assert.deepEqual(result, { emails: [], emailUnavailable: true });
  assert.equal(await store.claimOrganizer(did, 'offline', owner), false);
});

test('My polls returns only aggregate participation as responses change', async t => {
  const request = await fixture(t);
  await request('POST', '/api/polls', input);
  async function check(expected) {
    const { polls: [card] } = await request('GET', '/api/polls/my');
    assert.equal(card.responseCount, expected);
    assert.equal(card.notifyAfter, 1);
    assert.doesNotMatch(JSON.stringify(card), /@example|Guest|slots/);
  }
  await check(0);
  await request('POST', base + '/responses', posted);
  await check(1);
  await request('DELETE', base + '/responses/r1');
  await check(0);
  await request('DELETE', base);
});

test('My polls follows opaque cursors past 100, deduplicates and counts older active polls', async t => {
  const request = await fixture(t);
  t.after(() => { history = undefined; });
  const records = Array.from({ length: 101 }, (_, i) => ({
    uri: pollUri + i, value: { title: 'Poll ' + i, createdAt: new Date(i * 1000).toISOString(),
      notifyEmail: owner, finalTime: i === 0 ? null : final.finalTime },
  }));
  const seen = [];
  history = cursor => {
    seen.push(cursor);
    return Response.json(cursor ? { records: records.slice(0, 2) }
      : { records: records.slice(1), cursor: 'next+/=&' });
  };
  const { polls } = await request('GET', '/api/polls/my');
  assert.deepEqual(seen, [null, 'next+/=&']);
  assert.equal(polls.length, 101);
  assert.equal(polls[0].title, 'Poll 100');
  assert.equal(polls.at(-1).responseCount, 0);
  assert.doesNotMatch(JSON.stringify(polls), /@example/);
});

test('My polls rejects a repeated cursor instead of showing partial history', async t => {
  const request = await fixture(t);
  t.after(() => { history = undefined; });
  let reads = 0;
  history = () => {
    reads++;
    return Response.json({ records: [], cursor: 'same' });
  };
  await assert.rejects(request('GET', '/api/polls/my'), /GET .* 502/);
  assert.equal(reads, 2);
});
