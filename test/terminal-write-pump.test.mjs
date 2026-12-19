import assert from 'node:assert/strict'
import test from 'node:test'
import { TerminalWritePump } from '../src/client/terminal-write-pump.ts'

function fixture(options = {}) {
  const writes = []
  const resets = []
  const scheduled = []
  const cancelled = []
  const overflows = []
  const errors = []
  let nextHandle = 0
  const sink = {
    write(data, callback) { writes.push({ data, callback }) },
    reset() { resets.push(true) },
  }
  const pump = new TerminalWritePump(sink, {
    sliceChars: 4,
    maxBacklogChars: 8,
    schedule: run => { scheduled.push(run); return ++nextHandle },
    cancel: handle => { cancelled.push(handle) },
    onOverflow: () => { overflows.push(true) },
    onError: error => { errors.push(error) },
    ...options,
  })
  return { pump, writes, resets, scheduled, cancelled, overflows, errors }
}

test('write pump delivers bounded slices in order and yields between them', () => {
  const f = fixture()
  f.pump.write('abcdef')
  assert.deepEqual(f.writes.map(item => item.data), ['abcd'])
  f.pump.write('gh')
  f.writes[0].callback()
  assert.equal(f.scheduled.length, 1)
  f.scheduled.shift()()
  assert.deepEqual(f.writes.map(item => item.data), ['abcd', 'efgh'])
  f.writes[1].callback()
  assert.equal(f.scheduled.length, 0)
})

test('write pump drops backlog on overflow and waits for an explicit replay', () => {
  const f = fixture()
  f.pump.write('abcd')
  f.pump.write('efgh')
  f.pump.write('ijklmnop')
  assert.equal(f.overflows.length, 1)
  f.pump.write('ignored')
  f.writes[0].callback()
  assert.equal(f.scheduled.length, 0)
  assert.deepEqual(f.writes.map(item => item.data), ['abcd'])

  f.pump.replay('snapshot')
  assert.equal(f.resets.length, 1)
  assert.deepEqual(f.writes.map(item => item.data), ['abcd', 'snap'])
  f.writes[1].callback()
  f.scheduled.shift()()
  assert.deepEqual(f.writes.map(item => item.data), ['abcd', 'snap', 'shot'])
  f.writes[2].callback()
  f.pump.write('live')
  assert.deepEqual(f.writes.map(item => item.data), ['abcd', 'snap', 'shot', 'live'])
})

test('replay waits for the in-flight write before resetting the terminal', () => {
  const f = fixture()
  f.pump.write('abcd')
  f.pump.replay('new')
  assert.equal(f.resets.length, 0)
  assert.deepEqual(f.writes.map(item => item.data), ['abcd'])
  f.writes[0].callback()
  assert.equal(f.resets.length, 1)
  assert.deepEqual(f.writes.map(item => item.data), ['abcd', 'new'])
  f.writes[1].callback()
})

test('a failing sink reports once and keeps the pump alive for later slices', () => {
  const writeErrors = []
  const fixtureWrites = []
  let fail = true
  const pump = new TerminalWritePump({
    write(data, callback) {
      if (fail) { fail = false; throw new Error('write failed') }
      fixtureWrites.push(data)
      callback()
    },
    reset() {},
  }, {
    sliceChars: 4,
    maxBacklogChars: 32,
    schedule: run => { run(); return 1 },
    cancel() {},
    onError: error => { writeErrors.push(error) },
  })
  pump.write('abcdefgh')
  assert.equal(writeErrors.length, 1)
  assert.deepEqual(fixtureWrites, ['efgh'])
})

test('dispose cancels timers and ignores late callbacks', () => {
  const f = fixture()
  f.pump.write('abcdef')
  f.pump.write('ghij')
  f.writes[0].callback()
  assert.equal(f.scheduled.length, 1)
  const timerHandle = f.scheduled.length
  assert.ok(timerHandle > 0)
  f.pump.dispose()
  assert.equal(f.cancelled.length, 1)
  f.writes[0].callback()
  assert.equal(f.scheduled.length, 1)
  f.pump.replay('after dispose')
  assert.equal(f.writes.length, 1)
})