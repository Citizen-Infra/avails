// Single-process Railway service. Only this module reads the private files.
// Poll and response keys are public references, never credentials for reading
// or replacing an address. A guest opts in on creation, not on slot edits.
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const DAY = 86400000;
const pending = new Map();
const folder = () => join(process.env.DATA_DIR || './data', 'poll-contacts');
const idFor = (did, rkey) => createHash('sha256').update(JSON.stringify([did, rkey])).digest('hex');

export function publicRecord(record) {
  const { email, notifyEmail, creatorEmail, notifyEmails, ...safe } = record;
  return safe;
}

export function validAddress(value) {
  return typeof value === 'string' && value.length <= 200 && /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(value);
}

function contactKey() {
  const encoded = process.env.AVAILS_CONTACT_KEY;
  if (process.env.NODE_ENV === 'production' && !process.env.DATA_DIR) return null;
  if (!encoded || [process.env.SESSION_SECRET, process.env.MCP_JWT_SECRET,
    process.env.AVAILS_ADMIN_SECRET, process.env.AVAILS_SERVICE_SECRET, process.env.CA_CONFIG_SECRET,
    process.env.RESEND_API_KEY, process.env.ATPROTO_PRIVATE_KEY].includes(encoded)) return null;
  const key = Buffer.from(encoded, 'base64');
  return key.length === 32 && key.toString('base64') === encoded ? key : null;
}

// Format v1: 12-byte random nonce, 16-byte authentication tag, ciphertext.
// Authenticate the poll identity too, so swapping files fails closed.
function decode(bytes, key, id) {
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from('poll-contacts:v1:' + id));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
}

async function commit(path, key, id, data) {
  if (!data.organizer && !data.claimed && !Object.keys(data.guests).length) {
    await unlink(path);
  } else {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from('poll-contacts:v1:' + id));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
    await mkdir(folder(), { recursive: true, mode: 0o700 });
    const temp = path + '.' + randomUUID() + '.tmp';
    const file = await open(temp, 'wx', 0o600);
    try {
      try {
        await file.writeFile(Buffer.concat([iv, cipher.getAuthTag(), encrypted]));
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temp, path);
    } catch (err) {
      await unlink(temp).catch(() => {});
      throw err;
    }
  }
  const directory = await open(folder(), 'r');
  try { await directory.sync(); } finally { await directory.close(); }
}

function serialized(id, task) {
  const operation = (pending.get(id) || Promise.resolve()).then(task).finally(() => {
    if (pending.get(id) === operation) pending.delete(id);
  });
  pending.set(id, operation);
  return operation;
}

// Never let a failed courtesy notification undo a completed PDS write.
// No process cache: a failed read, including key mismatch, cannot be replaced
// by an empty snapshot. Never log contact data or provider error strings.
function change(id, fn, now = Date.now()) {
  return serialized(id, async () => {
    const key = contactKey();
    const path = join(folder(), id);
    try {
      let bytes;
      try { bytes = await readFile(path); }
      catch (err) { if (err.code !== 'ENOENT') throw err; }
      if (bytes && !key) throw new Error('No contact key');
      const data = bytes ? decode(bytes, key, id) : { guests: {} };
      const before = JSON.stringify(data);
      if (data.expires <= now) {
        delete data.organizer;
        delete data.claimed;
        data.guests = {};
        delete data.expires;
      }
      const result = fn(data);
      if (before !== JSON.stringify(data)) {
        if (!key) throw new Error('No contact key');
        await commit(path, key, id, data);
      }
      return result;
    } catch {
      console.warn('Private poll contact operation unavailable');
      return false;
    }
  });
}

function save(did, rkey, email, update) {
  if (!process.env.RESEND_API_KEY || !validAddress(email) || !contactKey()) return false;
  return change(idFor(did, rkey), data => {
    data.expires ??= Date.now() + 180 * DAY;
    update(data);
    return true;
  });
}

// Resend can resolve with an error. Report accepted submissions, never
// provider details (which may include a recipient), to the caller.
export function acceptedCount(results) {
  return results.filter(r => r.status === 'fulfilled' && r.value && !r.value.error).length;
}

export function saveOrganizer(did, rkey, email) {
  return save(did, rkey, email, data => { data.organizer = email; });
}

export function saveGuest(did, rkey, home, responseKey, email) {
  if (!responseKey) return false;
  return save(did, rkey, email, data => { data.guests[home + '/' + responseKey] = email; });
}

export function removeGuest(did, rkey, home, responseKey) {
  return change(idFor(did, rkey), data => {
    delete data.guests[home + '/' + responseKey];
    return true;
  });
}

export function removePollContacts(did, rkey) {
  return change(idFor(did, rkey), data => {
    delete data.organizer;
    delete data.claimed;
    data.guests = {};
    return true;
  });
}

// Reserve before delivery. At most one attempt, even across restarts.
export function claimOrganizer(did, rkey, legacy) {
  return change(idFor(did, rkey), data => {
    const email = data.organizer || legacy;
    if (data.claimed || !validAddress(email)) return null;
    data.claimed = true;
    delete data.organizer;
    data.expires ??= Date.now() + 180 * DAY;
    return email;
  });
}

// Only send to current responses, never to arbitrary recipients supplied at
// finalize. Legacy contacts are read for delivery only, never bulk imported.
export async function recipients(did, rkey, responses, finalTime) {
  const contacts = await change(idFor(did, rkey), data => {
    if (data.expires && finalTime !== undefined) {
      if (finalTime && !Number.isFinite(Date.parse(finalTime))) throw new Error('Invalid meeting time');
      data.expires = finalTime ? Math.max(Date.now(), Date.parse(finalTime)) + 30 * DAY : Date.now() + 180 * DAY;
    }
    return data.guests;
  });
  const emails = new Set();
  for (const response of responses) {
    const ref = response.home + '/' + response.uri?.split('/').pop();
    const email = contacts?.[ref] || response.email;
    if (validAddress(email)) emails.add(email);
  }
  return { emails: [...emails], ...(contacts === false && { emailUnavailable: true }) };
}

export async function pruneContacts(now = Date.now()) {
  try {
    for (const id of await readdir(folder())) {
      if (/^[a-f0-9]{64}$/.test(id)) await change(id, () => true, now);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('Private contact cleanup unavailable');
  }
}

export function startContactCleanup() {
  void pruneContacts();
  setInterval(() => void pruneContacts(), DAY).unref();
}
