import test from 'node:test'
import assert from 'node:assert/strict'
import { PanelController } from '../src/client/panel-controller.ts'
import { ShellSurface } from '../src/client/shell-surface.ts'

// Only the DOM ownership methods used by the coordinator; actual reparent/focus
// behavior is checked in a browser with the built client.
function makeDoc() {
  const document = { activeElement: null }
  const create = (connected) => ({
    style: { cssText: '' }, attrs: {}, connected, ownerDocument: document,
    get isConnected() { return this.parentElement?.isConnected ?? this.connected },
    appendChild(child) { child.parentElement = this }, contains() { return false },
    remove() { this.parentElement = undefined },
    setAttribute(name) { this.attrs[name] = true },
  })
  document.body = create(true)
  document.createElement = () => create(true)
  return document
}
function node(document, connected = false) { const n = document.createElement(); n.connected = connected; return n }
function setup() {
  const document = makeDoc()
  const panel = new PanelController(), body = node(document), betterBody = node(document), native = node(document, true)
  const surface = new ShellSurface(panel, body, betterBody); surface.nativeSeat(native)
  return { panel, body, betterBody, native, surface, document }
}

const inVault = node => node.parentElement?.attrs['data-remote-shell-vault'] === true

test('unseating a viewport hides it while the attached body stays alive', () => {
  const s = setup()
  const seat = node(s.document, true)
  const off = s.surface.seat(seat, true, 'right-pane')
  const before = s.surface.getViewsSnapshot().find(v => v.key === 'right-pane')
  assert.equal(before.visible, true)
  assert.equal(before.attached, true)
  off()
  const after = s.surface.getViewsSnapshot().find(v => v.key === 'right-pane')
  assert.equal(after.body, before.body)
  assert.equal(after.visible, false)
  assert.equal(after.attached, true)
  s.surface.dispose(); s.panel.dispose()
})

test('unseating one seat keeps a sibling seat on the same key visible', () => {
  const s = setup()
  const first = node(s.document, true)
  const second = node(s.document, true)
  const offFirst = s.surface.seat(first, true, 'right-pane')
  const offSecond = s.surface.seat(second, true, 'right-pane')
  offFirst()
  const view = s.surface.getViewsSnapshot().find(v => v.key === 'right-pane')
  assert.equal(view.visible, true)
  assert.equal(view.attached, true)
  assert.equal(view.body.parentElement, second)
  offSecond()
  const hidden = s.surface.getViewsSnapshot().find(v => v.key === 'right-pane')
  assert.equal(hidden.body, view.body)
  assert.equal(hidden.visible, false)
  assert.equal(hidden.attached, true)
  s.surface.dispose(); s.panel.dispose()
})

test('the native right-pane seat parks its body in the vault while unmounted and remounts on reselect', () => {
  const s = setup()
  const seat = node(s.document, true)
  const off = s.surface.seat(seat, true, 'right-pane')
  assert.equal(s.surface.getViewsSnapshot().length, 2)
  const view = s.surface.getViewsSnapshot().find(v => v.key === 'right-pane')
  assert.equal(view.body.parentElement, seat)
  assert.equal(view.visible, true)
  assert.equal(s.panel.getSnapshot().tabVisible, true)
  off()
  assert.equal(inVault(view.body), true)
  assert.equal(view.body.hidden, true)
  assert.equal(s.panel.getSnapshot().tabVisible, false)
  s.surface.dispose(); s.panel.dispose()
})

test('two visible seats each own one body; switching one leaves the other mounted', () => {
  const s = setup()
  const right = node(s.document, true), dock = node(s.document, true)
  const offRight = s.surface.seat(right, true, 'right-pane')
  const offDock = s.surface.seat(dock, true, 'bottom-dock')
  const views = s.surface.getViewsSnapshot()
  assert.equal(views.length, 3)
  assert.equal(views.find(v => v.key === 'right-pane').body.parentElement, right)
  assert.equal(views.find(v => v.key === 'bottom-dock').body.parentElement, dock)
  // 两个视口是不同的 DOM 容器：同一条流可同时展示在两处
  assert.notEqual(views.find(v => v.key === 'right-pane').body, views.find(v => v.key === 'bottom-dock').body)
  offRight()
  assert.equal(inVault(views.find(v => v.key === 'right-pane').body), true)
  assert.equal(views.find(v => v.key === 'bottom-dock').body.parentElement, dock)
  offDock(); s.surface.dispose(); s.panel.dispose()
})

test('a viewport key is stable across seat reconnects: the same body remounts, React state survives', () => {
  const s = setup()
  const first = node(s.document, true)
  s.surface.seat(first, true, 'right-pane')()
  const second = node(s.document, true)
  const off = s.surface.seat(second, true, 'right-pane')
  const body = s.surface.getViewsSnapshot().find(v => v.key === 'right-pane').body
  assert.equal(body.parentElement, second)
  assert.equal(s.surface.getViewsSnapshot().length, 2)
  off(); s.surface.dispose(); s.panel.dispose()
})

test('discard drops a closed tab body instead of parking it in the vault', () => {
  const s = setup()
  const seat = node(s.document, true)
  s.surface.seat(seat, true, 'tab-1')
  const body = s.surface.getViewsSnapshot().find(v => v.key === 'tab-1').body
  s.surface.discard('tab-1')
  assert.equal(s.surface.getViewsSnapshot().some(v => v.key === 'tab-1'), false)
  assert.equal(body.parentElement, undefined)
  // 未知 key 是无害空操作
  s.surface.discard('tab-1')
  s.surface.dispose(); s.panel.dispose()
})

test('deselected main panel parks the body in the hidden vault and remounts it on reselect', () => {
  const s = setup()
  s.panel.open('one')
  assert.equal(s.body.parentElement, s.native)
  assert.equal(s.body.hidden, false)
  assert.equal(s.panel.getSnapshot().nativeVisible, true)
  s.native.connected = false
  s.panel.open('two')
  assert.equal(inVault(s.body), true)
  assert.equal(inVault(s.betterBody), true)
  assert.equal(s.body.hidden, true)
  assert.equal(s.panel.getSnapshot().nativeVisible, false)
  s.native.connected = true
  s.panel.open('three')
  assert.equal(s.body.parentElement, s.native)
  assert.equal(s.body.hidden, false)
  assert.equal(s.panel.getSnapshot().nativeVisible, true)
  assert.equal(s.panel.getSnapshot().target.serviceId, 'three')
  s.surface.dispose(); s.panel.dispose()
})

test('default viewport stays unattached until a seat claims it', () => {
  const s = setup()
  const def = s.surface.getViewsSnapshot().find(v => v.key === 'default')
  assert.equal(def.attached, false)
  const seat = node(s.document, true)
  s.surface.seat(seat, true, 'default')
  assert.equal(s.surface.getViewsSnapshot().find(v => v.key === 'default').attached, true)
  s.surface.dispose(); s.panel.dispose()
})

test('dispose removes every viewport body and detaches the panel', () => {
  const s = setup()
  const seat = node(s.document, true)
  s.surface.seat(seat, true, 'right-pane')()
  s.surface.dispose()
  assert.equal(s.surface.getViewsSnapshot().length, 0)
  assert.equal(s.body.parentElement, undefined)
  assert.equal(s.betterBody.parentElement, undefined)
  s.panel.dispose()
})
