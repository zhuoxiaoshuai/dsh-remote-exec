import assert from 'node:assert/strict'
import test from 'node:test'
import { HostAddressError, pluginSocketUrl } from '../src/client/socket-url.ts'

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
      assert.equal(pluginSocketUrl('conv/1'), 'ws://127.0.0.1:43123/plugins/remote-exec?conversationId=conv%2F1')
    })
  } finally {
    delete globalThis.__DSH_TRANSPORT__
  }
})

test('https stream base becomes wss', () => {
  globalThis.__DSH_TRANSPORT__ = { streamBaseUrl: 'https://127.0.0.1:9/' }
  try {
    assert.equal(pluginSocketUrl('s'), 'wss://127.0.0.1:9/plugins/remote-exec?conversationId=s')
  } finally {
    delete globalThis.__DSH_TRANSPORT__
  }
})

test('without a transport the document base is the host origin', () => {
  withDocument('http://127.0.0.1:8080/index.html', () => {
    assert.equal(pluginSocketUrl('a b'), 'ws://127.0.0.1:8080/plugins/remote-exec?conversationId=a%20b')
  })
  withDocument('https://example.test/app/', () => {
    assert.equal(pluginSocketUrl(''), 'wss://example.test/plugins/remote-exec?conversationId=')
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
