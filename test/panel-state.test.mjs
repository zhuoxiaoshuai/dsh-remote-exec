import test from 'node:test'
import assert from 'node:assert/strict'
import { omitServiceActionValues, omitServiceValues, pruneServiceActions, retainVisitedTerminals, shouldMountTerminal } from '../src/client/panel-state.ts'

test('terminal resources mount only for active, split, or previously visited services', () => {
  const roster = ['a', 'b', 'c', 'd']
  assert.deepEqual(roster.filter(id => shouldMountTerminal(id, 'a', 'b', new Set())), ['a', 'b'])
  const visited = retainVisitedTerminals(new Set(), 'a', 'b', roster)
  assert.deepEqual([...visited], ['a', 'b'])
  const switched = retainVisitedTerminals(visited, 'c', undefined, roster)
  assert.deepEqual(roster.filter(id => shouldMountTerminal(id, 'c', undefined, switched)), ['a', 'b', 'c'])
  assert.equal(shouldMountTerminal('d', 'c', undefined, switched), false)
  assert.equal(retainVisitedTerminals(switched, 'c', undefined, roster), switched)
})

test('closing a service drops its visited terminal and keeps siblings reusable', () => {
  const visited = retainVisitedTerminals(new Set(['a', 'b', 'gone']), 'a', 'gone', ['a', 'b', 'gone'])
  const closed = retainVisitedTerminals(visited, 'a', undefined, ['a', 'b'])
  assert.deepEqual([...closed], ['a', 'b'])
  assert.equal(shouldMountTerminal('gone', 'a', undefined, closed), false)
  assert.equal(shouldMountTerminal('b', 'a', undefined, closed), true)
})

test('removing a service clears only its panel maps and action tokens', () => {
  const removed = new Set(['gone'])
  const values = { gone: true, kept: false }
  assert.deepEqual(omitServiceValues(values, removed), { kept: false })
  assert.equal(omitServiceValues(values, new Set()), values)
  const pending = { 'gone:clone-service': true, 'kept:reconnect': true, 'close-service:gone\u0000kept': true, 'close-service:kept\u0000other': false }
  assert.deepEqual(omitServiceActionValues(pending, removed), { 'kept:reconnect': true, 'close-service:kept\u0000other': false })
  const actions = new Map([['gone:clone-service', Symbol()], ['kept:reconnect', Symbol()], ['close-service:gone\u0000kept', Symbol()]])
  pruneServiceActions(actions, removed)
  assert.deepEqual([...actions.keys()], ['kept:reconnect'])
})
