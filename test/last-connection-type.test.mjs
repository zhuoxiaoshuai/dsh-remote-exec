import assert from 'node:assert/strict'
import { test } from 'node:test'
import { connectionTypeOrder, LAST_CONNECTION_TYPE_KEY, readLastConnectionType, writeLastConnectionType } from '../src/client/last-connection-type.ts'

const memoryStorage = () => {
  const map = new Map()
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value) },
  }
}

test('connection type radios show FinOS first when available, otherwise SSH first', () => {
  assert.deepEqual(connectionTypeOrder(true), ['finos', 'ssh', 'docker'])
  assert.deepEqual(connectionTypeOrder(false), ['ssh', 'docker'])
})

test('readLastConnectionType defaults to ssh without storage or history', () => {
  assert.equal(readLastConnectionType(undefined, false), 'ssh')
  assert.equal(readLastConnectionType(memoryStorage(), true), 'ssh')
})

test('readLastConnectionType round-trips the last written type', () => {
  const storage = memoryStorage()
  writeLastConnectionType(storage, 'docker')
  assert.equal(readLastConnectionType(storage, false), 'docker')
  writeLastConnectionType(storage, 'finos')
  assert.equal(readLastConnectionType(storage, true), 'finos')
})

test('readLastConnectionType falls back to ssh for unknown values', () => {
  const storage = memoryStorage()
  storage.setItem(LAST_CONNECTION_TYPE_KEY, 'vnc')
  assert.equal(readLastConnectionType(storage, true), 'ssh')
  storage.setItem(LAST_CONNECTION_TYPE_KEY, '')
  assert.equal(readLastConnectionType(storage, true), 'ssh')
})

test('readLastConnectionType falls back to ssh when finos overlay is unavailable', () => {
  const storage = memoryStorage()
  writeLastConnectionType(storage, 'finos')
  assert.equal(readLastConnectionType(storage, false), 'ssh')
  assert.equal(readLastConnectionType(storage, true), 'finos')
})

test('storage failures degrade to ssh instead of throwing', () => {
  const broken = { getItem() { throw new Error('denied') }, setItem() { throw new Error('denied') } }
  assert.equal(readLastConnectionType(broken, true), 'ssh')
  assert.doesNotThrow(() => writeLastConnectionType(broken, 'docker'))
  assert.doesNotThrow(() => writeLastConnectionType(undefined, 'docker'))
})
