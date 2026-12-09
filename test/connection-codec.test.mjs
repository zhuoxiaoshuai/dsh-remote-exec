import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConnectionStore } from '../src/connection-store.ts'

test('a source codec explicitly persists public configuration and preserves legitimate token-named metadata', t => {
  const directory = mkdtempSync(join(tmpdir(), 'source-codec-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const codec = {
    encode(row) { return { id: row.id, name: row.name, type: 'fixture', target: { node: row.target.node, tokenCount: row.target.tokenCount } } },
    decode(row) { if (typeof row.target?.node !== 'string') throw new Error('Invalid fixture'); return this.encode(row) },
  }
  const store = new ConnectionStore('conversation', directory)
  store.registerCodec('fixture', codec)
  store.save([{ id: 'one', name: 'One', type: 'fixture', target: { node: 'node', tokenCount: 12, credential: 'must-not-save' } }])
  assert.equal(readFileSync(store.path, 'utf8').includes('must-not-save'), false)
  assert.deepEqual(store.load()[0].target, { node: 'node', tokenCount: 12 })
  const restored = new ConnectionStore('conversation', directory)
  restored.registerCodec('fixture', codec)
  assert.deepEqual(restored.load(), store.load())
})
test('one invalid source row is skipped without discarding readable connections', t => {
  const directory = mkdtempSync(join(tmpdir(), 'source-codec-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const store = new ConnectionStore('conversation', directory)
  const codec = { encode: value => value, decode(value) { if (value.target?.node === 'bad') throw new Error('Invalid fixture'); return value } }
  store.registerCodec('fixture', codec)
  writeFileSync(store.path, JSON.stringify({ version: 1, conversationId: 'conversation', connections: [
    { id: 'good', name: 'Good', type: 'fixture', target: { node: 'good' } },
    { id: 'bad', name: 'Bad', type: 'fixture', target: { node: 'bad' } },
  ] }))
  const rows = store.load()
  assert.deepEqual(rows.map(row => row.id), ['good'])
  assert.match(store.migrationWarnings[0], /已跳过/)
})

test('source serialization cannot change the identity of a persisted connection', t => {
  const directory = mkdtempSync(join(tmpdir(), 'source-codec-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const store = new ConnectionStore('conversation', directory)
  store.registerCodec('fixture', { decode: value => value, encode: value => ({ ...value, id: 'other' }) })
  assert.throws(() => store.save([{ id: 'one', name: 'One', type: 'fixture' }]), /changed identity/)
})
