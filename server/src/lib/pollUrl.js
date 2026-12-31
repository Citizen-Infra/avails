// The long record path remains valid in calendar and email links (#130).
// Sharing callers can supply an alias from the server-owned poll index.
// The trailing-slash strip is not decoration: CLIENT_URL is hand-entered in
// Railway, and `https://host/` + `/p/...` would produce a double slash.
// legacyHostRedirect.js strips it for the same reason.
export function pollUrl(did, rkey, slug) {
  const base = String(process.env.CLIENT_URL || 'http://localhost:5173')
    .trim()
    .replace(/\/+$/, '');
  return slug ? `${base}/p/${slug}` : `${base}/p/${did}/${rkey}`;
}
