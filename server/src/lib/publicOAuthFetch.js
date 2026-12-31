import dns from 'node:dns';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { Agent, buildConnector, fetch as undiciFetch } from 'undici';

const globalV6 = ipaddr.parseCIDR('2000::/3');
const documentationV6 = ipaddr.parseCIDR('3fff::/20');

function isPublic(address) {
  // Normalize IPv4-mapped IPv6 before classification. ipaddr's fallback
  // "unicast" also includes IPv6 space not allocated for global routing.
  const ip = ipaddr.process(address);
  return ip.range() === 'unicast' &&
    (ip.kind() === 'ipv4' || (ip.match(globalV6) && !ip.match(documentationV6)));
}

const blocked = () => new Error('OAuth destination is not a public address');

// Check the very answers Node will use to open the socket, including every
// candidate for dual-stack fallback. Never resolve a second time after checking.
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, options, (error, result, family) => {
    if (error) return callback(error);
    const answers = Array.isArray(result) ? result : [{ address: result }];
    if (!answers.length || !answers.every(({ address }) => isPublic(address))) {
      return callback(blocked());
    }
    callback(null, result, family);
  });
}

const connect = buildConnector({ lookup: publicLookup });
const dispatcher = new Agent({
  connect(options, callback) {
    // IP literals skip DNS entirely. Check at connection time, so the same
    // guard applies to each new origin reached by a followed redirect.
    if (isIP(options.hostname) && !isPublic(options.hostname)) return callback(blocked());
    return connect(options, callback);
  },
});

export function publicOAuthFetch(input, init) {
  const url = new URL(input instanceof Request ? input.url : input);
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Unsupported OAuth destination');
  // The SDK's HTTPS handle resolver supplies its own single-use dispatcher
  // and verifies that its public-only DNS lookup ran. Replacing it silently
  // breaks handles served only via .well-known. Use compatible Undici here
  // because Node 26's built-in fetch cannot dispatch to that SDK client.
  if (init?.dispatcher) {
    if (input.method !== 'GET' || input.redirect !== 'error' || url.protocol !== 'https:'
      || url.pathname !== '/.well-known/atproto-did') throw new Error('Unexpected OAuth dispatcher');
    return undiciFetch(url, { ...init, redirect: 'error' });
  }
  return fetch(input, { ...init, dispatcher });
}
