import test from 'node:test'
import assert from 'node:assert/strict'
import { listAssistants, disconnectAssistant, signOut } from '../src/lib/api.js'

const did = 'did:plc:alice'

test('account actions keep website logout separate from disconnecting one assistant', async t => {
  const assistants = [{ id: 'first', name: 'Helper' }, { id: 'second', name: 'Helper' }]
  const requests = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    requests.push([path, options])
    if (path === '/api/auth/assistants') return Response.json({ did, assistants })
    return new Response(null, { status: 204 })
  })
  assert.deepEqual(await listAssistants(did), assistants)
  await disconnectAssistant('second', did)
  await signOut(did)
  assert.deepEqual(requests.map(([url, options]) => [url, options.method || 'GET']), [
    ['/api/auth/assistants', 'GET'],
    ['/api/auth/assistants/second', 'DELETE'],
    ['/api/auth/logout', 'POST'],
  ])
  assert.equal(requests[1][1].headers['X-Avails-Action'], 'disconnect')
  assert.ok(requests.slice(1).every(([, options]) => options.headers['X-Avails-Account'] === did))
  assert.ok(requests.every(([, options]) => options.credentials === 'include'))
})

test('failed account actions do not report success', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }))
  await assert.rejects(listAssistants(did))
  await assert.rejects(disconnectAssistant('example', did))
  await assert.rejects(signOut(did))
})

test('rejects another account’s list and stale actions after a session switch', async t => {
  t.mock.method(globalThis, 'fetch', async path => path === '/api/auth/assistants'
    ? Response.json({ did: 'did:plc:bob', assistants: [{ id: 'bob-assistant' }] })
    : new Response(null, { status: 409 }))
  await assert.rejects(listAssistants(did), { name: 'AccountChangedError' })
  await assert.rejects(disconnectAssistant('first', did), { name: 'AccountChangedError' })
  await assert.rejects(signOut(did), { name: 'AccountChangedError' })
})
