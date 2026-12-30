import test from 'node:test'
import assert from 'node:assert/strict'
import { listAssistants, disconnectAssistant, signOut } from '../src/lib/api.js'

test('account actions keep website logout separate from disconnecting one assistant', async t => {
  const assistants = [{ id: 'first', name: 'Helper' }, { id: 'second', name: 'Helper' }]
  const requests = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    requests.push([path, options])
    if (path === '/api/auth/assistants') return Response.json({ assistants })
    return new Response(null, { status: 204 })
  })
  assert.deepEqual(await listAssistants(), assistants)
  await disconnectAssistant('second')
  await signOut()
  assert.deepEqual(requests.map(([url, options]) => [url, options.method || 'GET']), [
    ['/api/auth/assistants', 'GET'],
    ['/api/auth/assistants/second', 'DELETE'],
    ['/api/auth/logout', 'POST'],
  ])
  assert.equal(requests[1][1].headers['X-Avails-Action'], 'disconnect')
  assert.ok(requests.every(([, options]) => options.credentials === 'include'))
})

test('failed account actions do not report success', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }))
  await assert.rejects(listAssistants())
  await assert.rejects(disconnectAssistant('example'))
  await assert.rejects(signOut())
})
