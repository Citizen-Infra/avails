import { timeToMinutes } from './pollTime.js';
import { isServiceConfigured, getServiceIdentity } from './serviceSession.js';

const RESPONSE_COLLECTION = 'chat.avails.scheduling.response';
const MAX_PAGES = 20; // 20 * 100 = 2000 records; warn if exceeded rather than truncate silently
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Build the exact creator-timezone slot keys represented by a poll's current
 * dates, time range, and interval. Legacy field names remain readable because
 * old poll records still use them.
 */
export function currentPollSlots(poll) {
  const valid = new Set();
  if (!poll || !Array.isArray(poll.dates)) return valid;

  const range = poll.timeRange || (
    poll.earliestTime && poll.latestTime
      ? { start: poll.earliestTime, end: poll.latestTime }
      : null
  );
  const slotMinutes = Number(poll.slotMinutes ?? poll.slotDuration ?? 30);
  const start = timeToMinutes(range?.start);
  const end = timeToMinutes(range?.end, { allowEndOfDay: true });

  if (
    start === null || end === null || start >= end ||
    !Number.isInteger(slotMinutes) || slotMinutes <= 0 || slotMinutes > 1440
  ) {
    return valid;
  }

  for (const date of poll.dates) {
    if (typeof date !== 'string' || !DATE_RE.test(date)) continue;
    for (let minute = start; minute < end; minute += slotMinutes) {
      const hours = String(Math.floor(minute / 60)).padStart(2, '0');
      const minutes = String(minute % 60).padStart(2, '0');
      valid.add(`${date}T${hours}:${minutes}`);
    }
  }

  return valid;
}

/**
 * Keep response metadata intact while constraining every response to slots the
 * current poll can actually render. Stored records remain untouched so edits do
 * not rewrite participant data or require write access to legacy repositories.
 */
export function sanitizePollResponses(responses, poll) {
  const validSlots = currentPollSlots(poll);
  return (Array.isArray(responses) ? responses : []).map((response) => ({
    ...response,
    slots: Array.isArray(response?.slots)
      ? response.slots.filter((slot) => validSlots.has(slot))
      : [],
  }));
}

async function resolvePds(did) {
  const res = await fetch(`https://plc.directory/${encodeURIComponent(did)}`);
  if (!res.ok) throw new Error(`resolve PDS ${did}: ${res.status}`);
  const doc = await res.json();
  const svc = doc.service?.find((s) => s.id === '#atproto_pds' || s.type === 'AtprotoPersonalDataServer');
  return svc?.serviceEndpoint || 'https://bsky.social';
}

// Visit one page at a time. Only complete scans can establish a zero count.
async function visitResponses(pds, repo, visit, signal) {
  let cursor;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = `${pds}/xrpc/com.atproto.repo.listRecords?repo=${encodeURIComponent(repo)}&collection=${encodeURIComponent(RESPONSE_COLLECTION)}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await fetch(url, { signal });
    if (!res.ok) return false;
    const data = await res.json();
    if (!Array.isArray(data.records)) return false;
    for (const record of data.records) visit(record);
    cursor = data.cursor;
    if (!cursor) return true;
  }
  return false;
}

async function pagedResponses(pds, repo, creatorDid, rkey, home) {
  const out = [];
  const complete = await visitResponses(pds, repo, r => {
    if (r.value?.pollUri === `at://${creatorDid}/chat.avails.scheduling.poll/${rkey}`) {
      out.push({ ...r.value, uri: r.uri, cid: r.cid, home });
    }
  });
  if (!complete) console.warn(`[responseReads] incomplete response list for ${repo} poll ${rkey}`);
  return out;
}

// One scan per repository for all active polls. Never return partial totals
// or forward participant data to the dashboard.
export async function countPollResponses(pds, did, uris) {
  const counts = new Map(uris.map(uri => [uri, 0]));
  if (!counts.size) return counts;
  const signal = AbortSignal.timeout(3000);
  const seen = new Set();
  function count({ uri, value }) {
    const poll = value?.pollUri;
    if (!counts.has(poll) || seen.has(uri)) return;
    seen.add(uri);
    counts.set(poll, counts.get(poll) + 1);
  }
  async function scanService() {
    if (!isServiceConfigured()) return true;
    const service = await getServiceIdentity(signal);
    if (service.did === did) return true;
    return visitResponses(service.pds, service.did, count, signal);
  }
  try {
    const complete = await Promise.all([visitResponses(pds, did, count, signal), scanService()]);
    if (complete.every(Boolean)) return counts;
  } catch {
    // The creator should still be able to open polls during a repository outage.
  }
  return new Map();
}

// All responses for a poll, from the creator repo (legacy) + the service repo
// (new), constrained to the poll's current slot definition.
export async function fetchPollResponses(creatorDid, rkey, poll) {
  const results = [];
  try {
    const creatorPds = await resolvePds(creatorDid);
    results.push(...await pagedResponses(creatorPds, creatorDid, creatorDid, rkey, 'creator'));
  } catch (err) {
    console.warn(`[responseReads] creator repo read failed for ${creatorDid}:`, err.message);
  }
  if (isServiceConfigured()) {
    try {
      const { did, pds } = await getServiceIdentity();
      results.push(...await pagedResponses(pds, did, creatorDid, rkey, 'service'));
    } catch (err) {
      console.warn('[responseReads] service repo read failed:', err.message);
    }
  }
  return sanitizePollResponses(results, poll);
}
