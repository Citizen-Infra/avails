// Both link formats identify the same poll. Browser storage must always use
// the original record path so switching links doesn't lose a guest response.
export function pollPath({ did, rkey, slug }) {
  return slug ? `/p/${slug}` : `/p/${did}/${rkey}`
}

// Before aliases, guests were stored under window.location.pathname. Some
// unfurlers shared percent-encoded DIDs and links could include a final slash.
export function responseKeys({ did, rkey }) {
  const raw = pollPath({ did, rkey })
  const escaped = pollPath({ did: encodeURIComponent(did), rkey: encodeURIComponent(rkey) })
  return [raw, escaped].flatMap(path => ['avails:response:' + path, 'avails:response:' + path + '/'])
}
