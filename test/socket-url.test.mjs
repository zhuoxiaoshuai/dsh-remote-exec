import assert from 'node:assert/strict'
import test from 'node:test'
import { HostAddressError, hostDiagnostics, openPluginSocket, pluginSocketUrl } from '../src/client/socket-url.ts'

function withDocument(baseURI, body) {
  const previousTransport = globalThis.__DSH_TRANSPORT__
  const previousDocument = globalThis.document
  delete globalThis.__DSH_TRANSPORT__
  globalThis.document = { baseURI }
  try { body() } finally {
    if (previousTransport === undefined) delete globalThis.__DSH_TRANSPORT__
    else globalThis.__DSH_TRANSPORT__ = previousTransport
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  }
}

test('desktop stream base is the host origin, not the page', () => {
  globalThis.__DSH_TRANSPORT__ = { streamBaseUrl: 'http://127.0.0.1:43123' }
  try {
    withDocument('dsh-app://app/', () => {
      globalThis.__DSH_TRANSPORT__ = { streamBaseUrl: 'http://127.0.0.1:43123' }
      assert.equal(pluginSocketUrl('conv/1'), 'ws://127.0.0.1:43123/plugins/remote-exec')
    })
  } finally {
    delete globalThis.__DSH_TRANSPORT__
  }
})

test('https stream base becomes wss', () => {
  globalThis.__DSH_TRANSPORT__ = { streamBaseUrl: 'https://127.0.0.1:9/' }
  try {
    assert.equal(pluginSocketUrl('s'), 'wss://127.0.0.1:9/plugins/remote-exec')
  } finally {
    delete globalThis.__DSH_TRANSPORT__
  }
})

test('without a transport the document base is the host origin', () => {
  withDocument('http://127.0.0.1:8080/index.html', () => {
    assert.equal(pluginSocketUrl('a b'), 'ws://127.0.0.1:8080/plugins/remote-exec')
  })
  withDocument('https://example.test/app/', () => {
    assert.equal(pluginSocketUrl(''), 'wss://example.test/plugins/remote-exec')
  })
})

test('a non-http base fails instead of using the page host', () => {
  withDocument('dsh-app://app/', () => {
    assert.throws(() => pluginSocketUrl('s'), HostAddressError)
  })
  globalThis.__DSH_TRANSPORT__ = { streamBaseUrl: 'dsh-app://app/' }
  try {
    assert.throws(() => pluginSocketUrl('s'), HostAddressError)
  } finally {
    delete globalThis.__DSH_TRANSPORT__
  }
})

test('the host carrier creates the socket when it offers one', () => {
  const created = []
  globalThis.__DSH_TRANSPORT__ = {
    streamBaseUrl: 'http://127.0.0.1:43123',
    createWebSocket(url) { created.push(url); return { carrier: true, url } },
  }
  try {
    const socket = openPluginSocket('ws://127.0.0.1:43123/plugins/remote-exec?controlVersion=2')
    assert.deepEqual(socket, { carrier: true, url: 'ws://127.0.0.1:43123/plugins/remote-exec?controlVersion=2' })
    assert.deepEqual(created, ['ws://127.0.0.1:43123/plugins/remote-exec?controlVersion=2'])
  } finally {
    delete globalThis.__DSH_TRANSPORT__
  }
})

test('without a carrier the socket uses the page WebSocket', () => {
  class FakeSocket { constructor(url) { this.url = url } }
  const previous = globalThis.WebSocket
  globalThis.WebSocket = FakeSocket
  try {
    const socket = openPluginSocket('ws://127.0.0.1:1/x')
    assert.ok(socket instanceof FakeSocket)
    assert.equal(socket.url, 'ws://127.0.0.1:1/x')
  } finally {
    if (previous === undefined) delete globalThis.WebSocket
    else globalThis.WebSocket = previous
  }
})

test('diagnostics name both sides of the pairing', () => {
  globalThis.__DSH_TRANSPORT__ = { streamBaseUrl: 'http://127.0.0.1:15511' }
  const previousLocation = globalThis.location
  globalThis.location = { origin: 'dsh-app://app' }
  try {
    assert.equal(hostDiagnostics(), '页面 dsh-app://app → 宿主 http://127.0.0.1:15511')
  } finally {
    delete globalThis.__DSH_TRANSPORT__
    if (previousLocation === undefined) delete globalThis.location
    else globalThis.location = previousLocation
  }
})
