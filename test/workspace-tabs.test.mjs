import test from 'node:test'
import assert from 'node:assert/strict'
import { WorkspaceTabs, workspaceTabKey } from '../src/workspace/tabs.ts'

const terminal = (id, title = id) => ({ source: 'terminal', id, title })

test('keys identify a terminal tab by source and id', () => {
  const tabs = new WorkspaceTabs()
  tabs.open(terminal('same', 'Terminal'))
  assert.equal(workspaceTabKey(terminal('same')), 'terminal:same')
  assert.deepEqual(tabs.getSnapshot().tabs, [terminal('same', 'Terminal')])
  assert.equal(tabs.getSnapshot().active, 'terminal:same')
})

test('opening an existing connection updates one tab instead of adding another', () => {
  const tabs = new WorkspaceTabs()

  tabs.open(terminal('connection', 'Old title'))
  tabs.open(terminal('connection', 'New title'))

  assert.equal(tabs.getSnapshot().tabs.length, 1)
  assert.deepEqual(tabs.getSnapshot().tabs[0], terminal('connection', 'New title'))
  assert.equal(tabs.getSnapshot().active, 'terminal:connection')
})

test('two views can subscribe to the same snapshot', () => {
  const tabs = new WorkspaceTabs()
  const snapshots = [[], []]
  const unsubscribeA = tabs.subscribe(() => snapshots[0].push(tabs.getSnapshot()))
  const unsubscribeB = tabs.subscribe(() => snapshots[1].push(tabs.getSnapshot()))

  tabs.open(terminal('one'))
  tabs.open(terminal('two'))

  assert.equal(snapshots[0].length, 2)
  assert.equal(snapshots[1].length, 2)
  assert.equal(snapshots[0][0], snapshots[1][0])
  assert.equal(snapshots[0][1], snapshots[1][1])
  unsubscribeA()
  unsubscribeB()
})

test('select, split, and close maintain active and secondary state', () => {
  const tabs = new WorkspaceTabs()
  tabs.open(terminal('one'))
  tabs.open(terminal('two'))
  tabs.open(terminal('three'))

  tabs.select('terminal:one')
  tabs.split('terminal:two')
  assert.equal(tabs.getSnapshot().active, 'terminal:one')
  assert.equal(tabs.getSnapshot().secondary, 'terminal:two')

  tabs.select('terminal:two')
  assert.equal(tabs.getSnapshot().active, 'terminal:two')
  assert.equal(tabs.getSnapshot().secondary, 'terminal:one')

  tabs.closed('terminal:two')
  assert.equal(tabs.getSnapshot().active, 'terminal:one')
  assert.equal(tabs.getSnapshot().secondary, undefined)
  assert.deepEqual(tabs.getSnapshot().tabs.map(tab => tab.id), ['one', 'three'])
})

test('unknown keys do not change state or notify views', () => {
  const tabs = new WorkspaceTabs()
  let notifications = 0
  tabs.subscribe(() => { notifications++ })
  tabs.open(terminal('one'))
  const before = tabs.getSnapshot()

  tabs.select('terminal:missing')
  tabs.split('terminal:missing')
  tabs.closed('terminal:missing')

  assert.equal(tabs.getSnapshot(), before)
  assert.equal(notifications, 1)
})

test('dispose clears state and removes all listeners', () => {
  const tabs = new WorkspaceTabs()
  let notifications = 0
  tabs.subscribe(() => { notifications++ })
  tabs.open(terminal('one'))
  tabs.split()

  tabs.dispose()
  assert.deepEqual(tabs.getSnapshot(), { tabs: [], active: undefined, secondary: undefined })
  assert.equal(notifications, 3)

  tabs.open(terminal('two'))
  assert.equal(notifications, 3)
})
