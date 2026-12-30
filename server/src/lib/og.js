import { pollSlug, resolvePollSlug } from './pollIndex.js';
import { pollCard, renderPollCard } from './pollCard.js';
import fs from 'fs';
import path from 'path';

// Open Graph metadata injection for poll URLs. SPA crawlers don't execute
// JS so they only see whatever HTML the server returns — this rewrites the
// default <title>/<meta> tags in client/dist/index.html to poll-specific
// values before serving, so Telegram/Slack/Discord/etc render rich previews.

let cachedIndexHtml = null;

function readIndexHtml(clientDist) {
  if (cachedIndexHtml) return cachedIndexHtml;
  try {
    cachedIndexHtml = fs.readFileSync(path.join(clientDist, 'index.html'), 'utf8');
    return cachedIndexHtml;
  } catch {
    return null;
  }
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Format a YYYY-MM-DD date string in UTC (server timezone-agnostic).
// Format is "Wkd Mon D" without a comma between weekday and month so
// multiple dates can be joined with ", " cleanly.
function formatDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const date = new Date(Date.UTC(y, m - 1, d));
  const wd = date.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  const md = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${wd} ${md}`;
}

// Build the OG description from the poll record. Deliberately does NOT mention
// response count — that's poll-state info that shouldn't leak into link previews,
// and in hideResponsesUntilSubmit polls it would be counterproductive.
//
// Priority: authored poll.description > computed dates/times summary. If the
// creator wrote a description, that's what they want to share — don't push it
// down with noisy metadata.
export function buildOgDescription(poll) {
  if (poll.description && poll.description.trim()) {
    const d = poll.description.trim();
    // Most platforms truncate OG descriptions around 200 chars — clamp ourselves
    // so we keep a clean ellipsis instead of a mid-word cut.
    return d.length > 200 ? d.slice(0, 197).trimEnd() + '…' : d;
  }

  // No description — synthesize one from the poll shape.
  const parts = [];

  if (poll.finalTime) {
    try {
      const when = new Date(poll.finalTime).toLocaleString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZone: poll.timezone || 'UTC',
      });
      parts.push(`Scheduled ${when}`);
    } catch {}
  }

  const dates = Array.isArray(poll.dates) ? poll.dates : [];
  if (dates.length > 0) {
    if (dates.length <= 3) {
      parts.push(dates.map(formatDate).join(', '));
    } else {
      parts.push(`${dates.length} dates, ${formatDate(dates[0])}–${formatDate(dates[dates.length - 1])}`);
    }
  }

  const tr = poll.timeRange || {
    start: poll.earliestTime || '09:00',
    end: poll.latestTime || '17:00',
  };
  if (tr.start && tr.end) {
    parts.push(`${tr.start}–${tr.end}${poll.timezone ? ' ' + poll.timezone : ''}`);
  }

  return parts.join(' · ') || 'Group scheduling on AT Protocol';
}

/**
 * Replace default OG/twitter/title tags in the index.html template with
 * poll-specific values. Uses targeted regexes keyed on property/name so the
 * replacement updates the owned template's OG and Twitter tags together.
 */
export function injectOg(html, { title, description, url, image, imageAlt }) {
  const t = escapeHtml(title);
  const d = escapeHtml(description);
  const u = escapeHtml(url);
  const img = image ? escapeHtml(image) : null;

  let out = html
    // Callbacks keep authored $& / $` / $' text literal, not replacement syntax.
    .replace(/<title>[\s\S]*?<\/title>/, () => `<title>${t}</title>`)
    .replace(/<meta\s+name="description"\s+content="[^"]*"\s*\/?\s*>/i, () => `<meta name="description" content="${d}" />`)
    .replace(/<meta\s+property="og:title"\s+content="[^"]*"\s*\/?\s*>/i, () => `<meta property="og:title" content="${t}" />`)
    .replace(/<meta\s+property="og:description"\s+content="[^"]*"\s*\/?\s*>/i, () => `<meta property="og:description" content="${d}" />`)
    .replace(/<meta\s+property="og:url"\s+content="[^"]*"\s*\/?\s*>/i, () => `<meta property="og:url" content="${u}" />`)
    .replace(/<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?\s*>/i, () => `<meta name="twitter:title" content="${t}" />`)
    .replace(/<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?\s*>/i, () => `<meta name="twitter:description" content="${d}" />`);

  if (img) {
    out = out
      .replace(/<meta\s+property="og:image"\s+content="[^"]*"\s*\/?\s*>/i, () => `<meta property="og:image" content="${img}" />`)
      .replace(/<meta\s+name="twitter:image"\s+content="[^"]*"\s*\/?\s*>/i, () => `<meta name="twitter:image" content="${img}" />`);
  }

  if (imageAlt) {
    const alt = escapeHtml(imageAlt);
    out = out.replace(/(<meta\s+(?:property="og:image:alt"|name="twitter:image:alt")\s+content=")[^"]*/gi,
      (_, prefix) => prefix + alt);
  }

  return out;
}

async function fetchWithTimeout(url, timeoutMs = 5000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

// Minimal PDS resolution + poll fetch, local to this module to avoid cross-
// importing the route files (circular). Intentionally uses anonymous read —
// poll records are public ATProto data.
async function fetchPoll(did, rkey) {
  try {
    const plc = await fetchWithTimeout(`https://plc.directory/${encodeURIComponent(did)}`);
    if (!plc.ok) return null;
    const doc = await plc.json();
    const svc = doc.service?.find(
      (s) => s.id === '#atproto_pds' || s.type === 'AtprotoPersonalDataServer'
    );
    const pds = svc?.serviceEndpoint || 'https://bsky.social';
    const rec = await fetchWithTimeout(
      `${pds}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(did)}&collection=chat.avails.scheduling.poll&rkey=${encodeURIComponent(rkey)}`
    );
    if (!rec.ok) return null;
    const data = await rec.json();
    return data.value ? { poll: data.value, cid: data.cid } : null;
  } catch {
    return null;
  }
}

// Per-poll cache (keyed by did/rkey) so a burst of crawler hits doesn't hammer
// the PDS. Short TTL — polls change (title edits, finalize, unschedule), and
// we'd rather serve slightly-stale OG than block the response path.
const CACHE_TTL_MS = 60 * 1000;
const pollCache = new Map();
const images = new Map();
function remember(cache, key, value, limit) {
  if (cache.size >= limit) cache.delete(cache.keys().next().value);
  cache.set(key, value);
}

export function clearOgCache() {
  pollCache.clear();
  images.clear();
  cachedIndexHtml = null;
}

async function fetchPollCached(did, rkey) {
  const key = `${did}/${rkey}`;
  const now = Date.now();
  const hit = pollCache.get(key);
  if (hit && hit.expiresAt > now) return hit.record;
  const record = fetchPoll(did, rkey);
  remember(pollCache, key, { record, expiresAt: now + CACHE_TTL_MS }, 256);
  return record;
}

// Only indexed poll aliases can request rasterization. The public URL carries
// the record revision so edits and scheduling change the crawler cache key.
export function pollImageHandler(clientDist, render = renderPollCard) {
  return async (req, res) => {
    const { slug } = req.params;
    const target = resolvePollSlug(slug);
    if (!target) return res.sendStatus(404);
    const record = await fetchPollCached(target.did, target.rkey);
    try {
      if (record?.cid) {
        const key = slug + '/' + record.cid;
        let image = images.get(key);
        if (!image) {
          image = render(pollCard(record.poll));
          remember(images, key, image, 64);
          image.catch(() => images.delete(key));
        }
        const png = await image;
        return res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=120')
          .type('image/png').send(png);
      }
    } catch {
      // A missing native renderer or invalid poll must not break previews.
    }
    res.set('Cache-Control', 'no-store').sendFile(path.resolve(clientDist, 'og-image-open-index.png'));
  };
}

/**
 * Express handler for GET /p/:did/:rkey that serves the SPA with per-poll
 * OG metadata injected. Falls back to the unmodified template if the poll
 * can't be fetched (network issue, unknown DID, record deleted).
 */
export function pollOgHandler(clientDist) {
  return async (req, res) => {
    const target = req.params.slug ? resolvePollSlug(req.params.slug) : req.params;
    const { did, rkey } = target || {};
    const html = readIndexHtml(clientDist);
    if (!html) {
      // index.html not on disk yet (dev without a build) — let SPA fallback handle
      return res.status(404).send('index.html not found');
    }

    if (!target) return res.status(404).type('html').send(html);
    const record = await fetchPollCached(did, rkey);
    if (!record) return res.type('html').send(html);
    const { poll, cid } = record;
    const base = process.env.CLIENT_URL?.trim().replace(/\/+$/, '') || `${req.protocol}://${req.get('host')}`;
    const slug = pollSlug(did, rkey);
    const url = base + '/p/' + (slug || `${encodeURIComponent(did)}/${encodeURIComponent(rkey)}`);
    const title = poll.title ? `${poll.title} — Avails` : 'Avails — Group Scheduling';
    let description, image, imageAlt;
    try {
      description = buildOgDescription(poll);
      if (slug && cid) {
        const card = pollCard(poll);
        imageAlt = [card.title, card.status, card.headline, card.detail].join(' · ');
        image = `${url}/og.png?v=${encodeURIComponent(cid)}`;
      }
    } catch {
      // Keep the generic artwork and any text we could safely construct.
    }
    return res.type('html').send(injectOg(html, {
      title, description: description || 'Group scheduling on AT Protocol', url, image, imageAlt,
    }));
  };
}
