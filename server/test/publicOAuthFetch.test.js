// Use the real fetch redirect machinery and Undici connector, with DNS and
// TLS replaced by in-memory fixtures. No network, even for allowed providers.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { Duplex } from 'node:stream';
import dns from 'node:dns';
import tls from 'node:tls';
import { AtprotoHandleResolverNode } from '@atproto-labs/handle-resolver-node';
import { fetchOAuth } from '../src/lib/budgetedOAuthClient.js';

const blocked = error => error.cause?.message === 'OAuth destination is not a public address';
const v4 = { address: '1.1.1.1', family: 4 };
const v6 = { address: '2606:4700:4700::1111', family: 6 };
const internal = { address: '10.0.0.1', family: 4 };

function fixture(t, { answers = [v4, v6], redirect, body = '{}' } = {}) {
  const opened = [];
  const lookup = t.mock.method(dns, 'lookup', (host, options, done) => {
    done(null, options.all ? answers : answers[0].address, options.all ? undefined : answers[0].family);
  });
  t.mock.method(tls, 'connect', options => {
    const socket = new Duplex({
      read() {},
      write(_body, _encoding, done) {
        const status = redirect ? '302 Found\r\nLocation: ' + redirect : '200 OK';
        this.push('HTTP/1.1 ' + status + '\r\nConnection: close\r\nContent-Length: ' + body.length + '\r\n\r\n' + body);
        done();
      },
    });
    socket.setNoDelay = socket.setKeepAlive = () => socket;
    queueMicrotask(() => {
      options.lookup(options.host, { all: answers.length > 1 }, (err, addresses) => {
        if (err) return socket.destroy(err);
        opened.push({ host: options.host, addresses });
        socket.emit('secureConnect');
      });
    });
    return socket;
  });
  return { opened, lookup };
}

it('blocks non-public literals before creating a socket', async t => {
  const connect = t.mock.method(tls, 'connect', () => assert.fail('Unexpected socket'));
  for (const host of [
    '127.0.0.1', '0.0.0.0', '169.254.169.254', '10.0.0.1', '100.64.0.1', '192.168.1.1',
    '224.1.2.3', '[::1]', '[::ffff:192.168.0.1]', '[fe80::1]', '[fc00::1]', '[2001:db8::1]',
    '[3fff::1]', '[64:ff9b::1]', '[ff02::1]',
  ]) {
    await assert.rejects(fetchOAuth('https://' + host), blocked);
  }
  assert.equal(connect.mock.callCount(), 0);
});

it('honors public dual-stack DNS answers and custom ports without resolving again', async t => {
  const { opened, lookup } = fixture(t);
  const response = await fetchOAuth(new Request('https://self-hosted.invalid:8443/metadata'));
  assert.deepEqual(await response.json(), {});
  assert.deepEqual(opened, [{ host: 'self-hosted.invalid', addresses: [v4, v6] }]);
  assert.equal(lookup.mock.callCount(), 1);
});

for (const answers of [[internal], [v4, internal], [v6, { address: 'fd00::1', family: 6 }]]) {
  it('rejects DNS replies containing ' + answers.map(a => a.address).join(', '), async t => {
    const { opened } = fixture(t, { answers });
    await assert.rejects(fetchOAuth('https://private.invalid'), blocked);
    assert.deepEqual(opened, []);
  });
}

it('preserves the SDK public-only lookup for HTTPS-only handles', async t => {
  const body = 'did:plc:abcdefghijklmnopqrstuvwx';
  const { opened } = fixture(t, { body });
  const resolver = new AtprotoHandleResolverNode({ fetch: fetchOAuth });
  assert.equal(await resolver.httpResolver.resolve('fixture.social'), body);
  assert.equal(opened.length, 1);
});

it('refuses non-public DNS answers in SDK handle resolution', async t => {
  const { opened } = fixture(t, { answers: [internal] });
  const resolver = new AtprotoHandleResolverNode({ fetch: fetchOAuth });
  assert.equal(await resolver.httpResolver.resolve('private.social'), null);
  assert.equal(opened.length, 0);
});

it('checks a redirect target even when it skips DNS', async t => {
  const { opened } = fixture(t, { redirect: 'https://[::1]/' });
  await assert.rejects(fetchOAuth('https://redirect.invalid', { redirect: 'follow' }), blocked);
  assert.equal(opened.length, 1);
});
