import { trackCompletion } from './analytics.js';

const API_BASE = '';

export async function apiFetch(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...options.headers,
    },
    ...options,
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(error.error || 'Request failed');
  }
  return res.json();
}

export async function getSession() { return apiFetch('/api/auth/session'); }
export class AccountChangedError extends Error {
  constructor() {
    super('Your account changed. Reload this page to see the current account.');
    this.name = 'AccountChangedError';
  }
}

async function accountAction(path, method, did, headers = {}) {
  if (!did) throw new AccountChangedError();
  const response = await fetch(path, {
    method, credentials: 'include', headers: { ...headers, 'X-Avails-Account': did },
  });
  if (response.status === 409 || response.status === 401) throw new AccountChangedError();
  return response;
}

export async function signOut(did) {
  const response = await accountAction('/api/auth/logout', 'POST', did);
  if (!response.ok) throw new Error('Could not sign out. Reload and try again.');
}
export async function listAssistants(expectedDid) {
  const { did, assistants } = await apiFetch('/api/auth/assistants', { cache: 'no-store' });
  if (!did || did !== expectedDid) throw new AccountChangedError();
  return assistants;
}
export async function disconnectAssistant(id, did) {
  const response = await accountAction(`/api/auth/assistants/${encodeURIComponent(id)}`, 'DELETE', did, {
    'X-Avails-Action': 'disconnect',
  });
  if (response.status !== 204) throw new Error('Could not disconnect this assistant.');
}
export async function createPoll(data) { return trackCompletion(apiFetch('/api/polls', { method: 'POST', body: JSON.stringify(data) }), 'poll_created'); }
export async function resolvePollSlug(slug, signal) {
  return apiFetch('/api/polls/by-slug/' + encodeURIComponent(slug), { signal });
}
export async function getPoll(did, rkey) { return apiFetch(`/api/polls/${did}/${rkey}`); }
export async function submitResponse(did, rkey, data) { return trackCompletion(apiFetch(`/api/polls/${did}/${rkey}/responses`, { method: 'POST', body: JSON.stringify(data) }), 'response_submitted'); }
export async function updateResponse(did, rkey, responseRkey, data) { return apiFetch(`/api/polls/${did}/${rkey}/responses/${responseRkey}`, { method: 'PUT', body: JSON.stringify(data) }); }
export async function finalizePoll(did, rkey, finalTime, finalDuration, notifyEmails, meetingUrl) { return trackCompletion(apiFetch(`/api/polls/${did}/${rkey}/finalize`, { method: 'PUT', body: JSON.stringify({ finalTime, finalDuration, notifyEmails, ...(meetingUrl !== undefined ? { meetingUrl } : {}) }) }), 'meeting_finalized'); }
// Changing the link on an already-scheduled poll re-issues the calendar invite,
// which is why it is not just another finalize: the server sends "the link
// changed", not "the meeting is booked". Unchanged values send nothing at all.
export async function setMeetingLink(did, rkey, meetingUrl) { return apiFetch(`/api/polls/${did}/${rkey}/meeting-link`, { method: 'PUT', body: JSON.stringify({ meetingUrl }) }); }
export async function unfinalizePoll(did, rkey) { return apiFetch(`/api/polls/${did}/${rkey}/finalize`, { method: 'DELETE' }); }
export async function updatePoll(did, rkey, data) { return apiFetch(`/api/polls/${did}/${rkey}`, { method: 'PUT', body: JSON.stringify(data) }); }
export async function getCommunities() { return apiFetch('/api/communities'); }
export async function getMyPolls() { return apiFetch('/api/polls/my'); }
export async function deletePoll(did, rkey) { return apiFetch(`/api/polls/${did}/${rkey}`, { method: 'DELETE' }); }
export async function deleteResponse(did, rkey, responseRkey) { return apiFetch(`/api/polls/${did}/${rkey}/responses/${responseRkey}`, { method: 'DELETE' }); }
export async function setGoogleCalendarEvent(did, rkey, googleEventId, googleCalendarId) { return apiFetch(`/api/polls/${did}/${rkey}/google-event`, { method: 'PUT', body: JSON.stringify({ googleEventId, googleCalendarId }) }); }
export async function publishToCommunityFeed(did, rkey, published = true) { return apiFetch(`/api/polls/${did}/${rkey}/publish-community`, { method: 'POST', body: JSON.stringify({ published }) }); }
export async function createAvailability(data) { return apiFetch('/api/availability', { method: 'POST', body: JSON.stringify(data) }); }
export async function getMyAvailability() { return apiFetch('/api/availability/mine'); }
export async function getEventAvailabilityGrant(eventDid) { return apiFetch(`/api/availability/event-grant/${encodeURIComponent(eventDid)}`); }
export async function deleteAvailability(rkey) { return apiFetch(`/api/availability/${rkey}`, { method: 'DELETE' }); }
export async function getCallBooking(id) { return apiFetch(`/api/calls/${encodeURIComponent(id)}`); }
export async function decideCallBooking(id, decision) { return apiFetch(`/api/calls/${encodeURIComponent(id)}/decision`, { method: 'POST', body: JSON.stringify({ decision }) }); }
