import test from 'node:test'
import assert from 'node:assert/strict'
import { PanelController } from '../src/client/panel-controller.ts'
import { HostAddressError } from '../src/client/socket-url.ts'
import { ConversationControl } from '../src/client/conversation-control.ts'
const startTerminalWake = (createSocket, reveal) => new ConversationControl(createSocket, reveal, () => {}).retain()

test('native panel starts hidden, retains mount/target across collapse and blocks collapse during dialogs', () => {
  const panel = new PanelController()
  assert.equal(panel.getSnapshot().mounted, false)
  let focused = 0; panel.focusEntry = () => focused++
  panel.open('term-a'); panel.open('term-b')
  assert.equal(panel.getSnapshot().target.serviceId, 'term-b')
  panel.setDialogOpen(true); panel.collapse()
  assert.equal(panel.getSnapshot().expanded, true)
  panel.setDialogOpen(false); panel.collapse()
  assert.equal(panel.getSnapshot().expanded, false)
  assert.equal(panel.getSnapshot().mounted, true)
  assert.equal(focused, 1)
  const target = panel.getSnapshot().target
  panel.open(); assert.equal(panel.getSnapshot().target, target)
  panel.dispose(); const snapshot = panel.getSnapshot()
  panel.open('ignored'); assert.equal(panel.getSnapshot(), snapshot)
})
test('AI wakes native panel before first mount, after collapse, and without any conversation service', () => {
  const panel = new PanelController(), socket = { close() { this.closed = true } }
  const stop = startTerminalWake(() => socket, panel.open)
  socket.onmessage({ data: JSON.stringify({ type: 'open-request', serviceId: 'term-1' }) })
  assert.equal(panel.getSnapshot().expanded, true)
  assert.equal(panel.getSnapshot().target.serviceId, 'term-1')
  panel.collapse()
  socket.onmessage({ data: JSON.stringify({ type: 'open-request', serviceId: 'term-2' }) })
  assert.equal(panel.getSnapshot().target.serviceId, 'term-2')
  socket.onmessage({ data: 'bad json' })
  stop(); assert.equal(socket.closed, true)
  socket.onmessage({ data: JSON.stringify({ type: 'open-request', serviceId: 'ignored' }) })
  assert.equal(panel.getSnapshot().target.serviceId, 'term-2')
})
test('an unusable host address does not retry the wake socket', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let calls = 0
  const stop = startTerminalWake(() => { calls++; throw new HostAddressError() }, () => {})
  t.mock.timers.tick(30000)
  assert.equal(calls, 1)
  stop()
})
test('wake receiver reconnects with backoff and cancels retry on disposal', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sockets = []
  const stop = startTerminalWake(() => { const socket = { close() {} }; sockets.push(socket); return socket }, () => {})
  sockets[0].onclose(); t.mock.timers.tick(2000)
  assert.equal(sockets.length, 2)
  sockets[1].onclose(); stop(); t.mock.timers.tick(30000)
  assert.equal(sockets.length, 2)
})
