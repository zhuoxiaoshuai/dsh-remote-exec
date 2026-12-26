import test from 'node:test'
import assert from 'node:assert/strict'
const FINOS_CONTROL_DEFINITIONS = [
  {method:'provider.finos-login',legacyType:'finos-login',responseType:'finos-login-result',progressTypes:['finos-login-started'],validate(){}},
  {method:'provider.finos-resources',legacyType:'finos-resources',responseType:'finos-resources-response',validate(){}},
]
import { ClientRequests } from '../src/client/client-requests.ts'
import { ConversationControl, CONTROL_SNAPSHOT_TIMEOUT_MS } from '../src/client/conversation-control.ts'
import { createBackoff } from '../src/client/reconnect.ts'
class ConversationControlPool {
  channels = new Map()
  constructor(create, streams, definitions, options = {}) { Object.assign(this, { create, streams, definitions, options }) }
  channel(id) { if (!this.channels.has(id)) this.channels.set(id, new ConversationControl(() => this.create(id), values => this.streams(id, values), this.definitions, this.options)); return this.channels.get(id) }
  retainOnly(ids) { for (const [id, channel] of this.channels) if (!ids.includes(id)) { channel.dispose(); this.channels.delete(id) } }
  dispose() { for (const channel of this.channels.values()) channel.dispose(); this.channels.clear() }
}

function fixture(definitions = [], options = {}) {
  const sockets = [], retained = []
  const pool = new ConversationControlPool(id => {
    const socket = { id, readyState: 0, sent: [], close() { this.closed = true }, send(text) { this.sent.push(JSON.parse(text)) } }
    sockets.push(socket)
    return socket
  }, (id, ids) => retained.push({ id, ids }), definitions, options)
  const open = socket => { socket.readyState = 1; socket.onopen() }
  const frame = (socket, message) => socket.onmessage({ data: JSON.stringify(message) })
  const flush = () => new Promise(resolve => setTimeout(resolve, 20))
  return { pool, sockets, retained, open, frame, flush }
}

test('control requests wait for negotiation before falling back to an old Host', () => {
  const f = fixture(), channel = f.pool.channel('a'), release = channel.retain()
  f.sockets[0].url = 'ws://localhost/?controlVersion=2'
  f.open(f.sockets[0])
  const request = { meta: { method: 'files.request', requestId: 'save', wireVersion: 2 }, params: { serviceId: 'one', action: 'save', version: 'file-v1', target: { kind: 'Deployment' } } }
  assert.notEqual(channel.getSnapshot().hostLink, 'up')
  assert.throws(() => channel.sendRequest(request), /确认宿主控制协议/)
  assert.equal(f.sockets[0].sent.length, 1)
  f.frame(f.sockets[0], { type: 'hello', services: [] })
  assert.equal(channel.getSnapshot().hostLink, 'up')
  channel.sendRequest(request)
  assert.equal(f.sockets[0].sent.at(-1).type, 'files-request')
  assert.equal(f.sockets[0].sent.at(-1).version, 'file-v1')
  assert.deepEqual(f.sockets[0].sent.at(-1).target, { kind: 'Deployment' })
  let receipt
  channel.receiveControl(reply => { receipt = reply })
  f.frame(f.sockets[0], { type: 'files-result', requestId: 'save', kind: 'snapshot', version: 'file-v2', result: {} })
  assert.equal(receipt.data.kind, 'snapshot', 'legacy business kind must not select the snapshot decoder')
  assert.equal(receipt.data.version, 'file-v2')
  release(); f.pool.dispose()
})

test('degraded notices survive a roster update that carries no degraded field', () => {
  const f = fixture(), channel = f.pool.channel('a'), release = channel.retain()
  f.open(f.sockets[0])
  const degraded = ['操作记录：operations.json 被其他进程占用']
  f.frame(f.sockets[0], { type: 'hello', services: [{ id: 'one', status: 'online' }], degraded })
  assert.match(channel.getSnapshot().notice, /被其他进程占用/)
  // 开关一次终端会广播 roster-update，它不带 degraded；提示不能在此时消失。
  f.frame(f.sockets[0], { type: 'roster-update', services: [{ id: 'one', status: 'online' }, { id: 'two', status: 'offline' }] })
  assert.match(channel.getSnapshot().notice, /被其他进程占用/)
  assert.deepEqual(channel.getSnapshot().degraded, degraded)
  // 新的 hello 未带 degraded 表示降级恢复，此时才清除。
  f.frame(f.sockets[0], { type: 'hello', services: [] })
  assert.equal(channel.getSnapshot().notice, '')
  assert.deepEqual(channel.getSnapshot().degraded, [])
  release(); f.pool.dispose()
})

test('two native views share one connection and one coalesced snapshot notification', async () => {
  const f = fixture(), channel = f.pool.channel('conversation-a')
  const releaseWake = channel.retain(), releaseA = channel.retain(), releaseB = channel.retain()
  assert.equal(f.pool.channel('conversation-a'), channel)
  assert.equal(f.sockets.length, 1)
  f.open(f.sockets[0])
  assert.equal(f.sockets[0].sent.filter(row => row.type === 'activate-conversation').length, 1)
  f.frame(f.sockets[0], { type: 'hello', terminalInput: true, services: [{ id: 'ssh-a', type: 'ssh', status: 'offline' }] })
  let a, b, callsA = 0, callsB = 0
  const stopA = channel.subscribe(() => { callsA++; a = channel.getSnapshot() })
  const stopB = channel.subscribe(() => { callsB++; b = channel.getSnapshot() })
  f.frame(f.sockets[0], { type: 'status', serviceId: 'ssh-a', status: 'online' })
  f.frame(f.sockets[0], { type: 'control', serviceId: 'ssh-a', control: { mode: 'human', version: 2, needsRead: false } })
  // 快照同步更新；订阅者合帧只通知一次。
  assert.equal(channel.getSnapshot().services[0].status, 'online')
  await f.flush()
  assert.equal(callsA, 1)
  assert.equal(callsB, 1)
  assert.equal(a, b)
  assert.equal(a.services[0].status, 'online')
  assert.equal(a.services[0].control.mode, 'human')
  channel.upsert({ id: 'ssh-a', status: 'offline' })
  assert.equal(channel.getSnapshot().services[0].status, 'online', 'late creation reply cannot overwrite current host state')
  releaseWake(); releaseA()
  assert.equal(f.sockets[0].closed, undefined)
  // AI 执行事件不再驱动界面打开/聚焦（open-request 已删除），也不应触发订阅通知。
  f.frame(f.sockets[0], { version: 2, kind: 'event', epoch: 'host', sequence: 1, change: { type: 'open-request', serviceId: 'ssh-a' } })
  await f.flush()
  assert.equal(callsA, 1)
  stopA(); stopB(); releaseB()
  assert.equal(f.sockets[0].closed, true)
  f.pool.dispose()
})

test('late views replay current hello; malformed and stale frames cannot replace it', () => {
  const f = fixture(), channel = f.pool.channel('a'), release = channel.retain()
  f.open(f.sockets[0])
  f.frame(f.sockets[0], { type: 'hello', services: [{ id: 'one', status: 'online' }], terminalInput: false, platformField: 'available' })
  f.frame(f.sockets[0], { type: 'status', serviceId: 'one', status: 'error', error: 'lost transport' })
  let hello
  const stop = channel.receive(message => { hello = message })
  assert.equal(hello.services[0].error, 'lost transport')
  assert.equal(hello.platformField, 'available')
  assert.equal(hello.terminalInput, false)
  const before = channel.getSnapshot().services
  f.frame(f.sockets[0], { type: 'roster-update', services: [null] })
  assert.equal(channel.getSnapshot().services, before)
  f.frame(f.sockets[0], { type: 'roster-update', services: [{ id: 'one', status: 'invented' }] })
  assert.equal(channel.getSnapshot().services, before)
  f.frame(f.sockets[0], { type: 'roster-update', services: [] })
  assert.deepEqual(f.retained.at(-1), { id: 'a', ids: [] })
  f.frame(f.sockets[0], { type: 'status', serviceId: 'one', status: 'online' })
  assert.deepEqual(channel.getSnapshot().services, [])
  stop(); release(); f.pool.dispose()
})

test('hidden sibling does not clear visible view; the last visible view relinquishes activity', () => {
  const f = fixture(), channel = f.pool.channel('a'), release = channel.retain()
  f.open(f.sockets[0])
  f.frame(f.sockets[0], { type: 'hello', services: [] })
  const viewA = Symbol(), viewB = Symbol()
  channel.setView(viewA, 'one', true)
  channel.setView(viewB, 'two', false)
  assert.equal(f.sockets[0].sent.at(-1).serviceId, 'one')
  channel.setView(viewB, 'two', true)
  assert.equal(f.sockets[0].sent.at(-1).serviceId, 'two')
  channel.removeView(viewB)
  assert.equal(f.sockets[0].sent.at(-1).serviceId, 'one')
  channel.removeView(viewA)
  assert.equal(f.sockets[0].sent.at(-1).serviceId, undefined)
  release(); f.pool.dispose()
})

test('one reconnect serves all owners and detached sockets cannot mutate entities', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(), channel = f.pool.channel('a'), release = channel.retain(), releaseView = channel.retain()
  f.open(f.sockets[0])
  f.frame(f.sockets[0], { type: 'hello', services: [{ id: 'one', status: 'online' }] })
  f.sockets[0].onclose()
  assert.equal(channel.getSnapshot().hostLink, 'retrying')
  t.mock.timers.tick(2000)
  assert.equal(f.sockets.length, 2)
  f.frame(f.sockets[0], { type: 'status', serviceId: 'one', status: 'error' })
  assert.equal(channel.getSnapshot().services[0].status, 'online')
  f.open(f.sockets[1])
  assert.equal(channel.getSnapshot().hostLink, 'retrying')
  f.frame(f.sockets[1], { type: 'hello', services: [{ id: 'one', status: 'online' }] })
  assert.equal(channel.getSnapshot().hostLink, 'up')
  release(); releaseView(); t.mock.timers.tick(30000)
  assert.equal(f.sockets.length, 2)
  f.pool.dispose()
})

test('conversation removal disposes its channel without affecting another conversation', () => {
  const f = fixture(), a = f.pool.channel('a'), b = f.pool.channel('b')
  const releaseA = a.retain(), releaseB = b.retain()
  f.pool.retainOnly(['b'])
  assert.equal(f.sockets[0].closed, true)
  assert.equal(f.sockets[1].closed, undefined)
  assert.deepEqual(f.retained.at(-1), { id: 'a', ids: [] })
  releaseA(); releaseB(); f.pool.dispose()
})

test('v2 event gap requests one new snapshot and never applies partial later events', () => {
  const f = fixture(), channel = f.pool.channel('a'), release = channel.retain()
  f.open(f.sockets[0])
  const snapshot = { type: 'hello', services: [{ id: 'one', status: 'online' }], operations: [], traces: {}, terminalInput: true }
  f.frame(f.sockets[0], { version: 2, kind: 'snapshot', epoch: 'epoch-one', sequence: 4, snapshot })
  f.frame(f.sockets[0], { version: 2, kind: 'event', epoch: 'epoch-one', sequence: 6, change: { type: 'status', serviceId: 'one', status: 'error' } })
  assert.equal(channel.getSnapshot().services[0].status, 'online')
  assert.equal(f.sockets[0].sent.at(-1).method, 'conversation.snapshot')
  const sent = f.sockets[0].sent.length
  f.frame(f.sockets[0], { version: 2, kind: 'event', epoch: 'epoch-one', sequence: 7, change: { type: 'status', serviceId: 'one', status: 'offline' } })
  assert.equal(f.sockets[0].sent.length, sent)
  f.frame(f.sockets[0], { version: 2, kind: 'snapshot', epoch: 'epoch-one', sequence: 7, snapshot: { ...snapshot, services: [{ id: 'one', status: 'error' }] } })
  assert.equal(channel.getSnapshot().services[0].status, 'error')
  f.frame(f.sockets[0], { version: 2, kind: 'event', epoch: 'epoch-one', sequence: 8, change: { type: 'status', serviceId: 'one', status: 'online' } })
  assert.equal(channel.getSnapshot().services[0].status, 'online')
  release(); f.pool.dispose()
})

test('v2 snapshot requests time out with bounded retries and recover on a new socket', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(), channel = f.pool.channel('a'), release = channel.retain()
  const snapshot = { type: 'hello', services: [{ id: 'one', status: 'online' }], operations: [], traces: {}, terminalInput: true }
  f.open(f.sockets[0])
  f.frame(f.sockets[0], { version: 2, kind: 'snapshot', epoch: 'e', sequence: 4, snapshot })
  f.frame(f.sockets[0], { version: 2, kind: 'event', epoch: 'e', sequence: 6, change: { type: 'status', serviceId: 'one', status: 'error' } })
  const requests = () => f.sockets[0].sent.filter(frame => frame.method === 'conversation.snapshot')
  assert.equal(requests().length, 1)
  t.mock.timers.tick(CONTROL_SNAPSHOT_TIMEOUT_MS)
  assert.equal(requests().length, 2)
  t.mock.timers.tick(CONTROL_SNAPSHOT_TIMEOUT_MS)
  assert.equal(requests().length, 3)
  assert.equal(f.sockets[0].closed, undefined)
  t.mock.timers.tick(CONTROL_SNAPSHOT_TIMEOUT_MS)
  assert.equal(f.sockets[0].closed, true)
  assert.match(channel.getSnapshot().notice, /快照多次超时/)
  // 真实 WebSocket 的 close 会触发 onclose；这里补发该事件验证现有退避链。
  f.sockets[0].onclose({ code: 1006 })
  t.mock.timers.tick(2000)
  assert.equal(f.sockets.length, 2)
  f.open(f.sockets[1])
  f.frame(f.sockets[1], { version: 2, kind: 'snapshot', epoch: 'new', sequence: 0, snapshot: { ...snapshot, services: [{ id: 'one', status: 'offline' }] } })
  assert.equal(channel.getSnapshot().services[0].status, 'offline')
  release(); f.pool.dispose()
})

test('a recovered control snapshot cancels retries and applies the next event', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(), channel = f.pool.channel('a'), release = channel.retain()
  const snapshot = { type: 'hello', services: [{ id: 'one', status: 'online' }], operations: [], traces: {}, terminalInput: true }
  f.open(f.sockets[0])
  f.frame(f.sockets[0], { version: 2, kind: 'snapshot', epoch: 'e', sequence: 4, snapshot })
  f.frame(f.sockets[0], { version: 2, kind: 'event', epoch: 'e', sequence: 6, change: { type: 'status', serviceId: 'one', status: 'error' } })
  t.mock.timers.tick(CONTROL_SNAPSHOT_TIMEOUT_MS)
  f.frame(f.sockets[0], { version: 2, kind: 'snapshot', epoch: 'e', sequence: 7, snapshot: { ...snapshot, services: [{ id: 'one', status: 'error' }] } })
  f.frame(f.sockets[0], { version: 2, kind: 'event', epoch: 'e', sequence: 8, change: { type: 'status', serviceId: 'one', status: 'online' } })
  assert.equal(channel.getSnapshot().services[0].status, 'online')
  const sent = f.sockets[0].sent.length
  t.mock.timers.tick(CONTROL_SNAPSHOT_TIMEOUT_MS * 4)
  assert.equal(f.sockets[0].sent.length, sent)
  assert.equal(f.sockets[0].closed, undefined)
  release(); f.pool.dispose()
})

test('malformed status errors and creation rows cannot poison the projection', () => {
  const f = fixture(), channel = f.pool.channel('a'), release = channel.retain()
  f.open(f.sockets[0])
  f.frame(f.sockets[0], { type: 'hello', services: [{ id: 'one', status: 'error', error: 'safe message' }] })
  f.frame(f.sockets[0], { type: 'status', serviceId: 'one', status: 'online', error: { text: 'bad' } })
  assert.equal(channel.getSnapshot().services[0].status, 'error')
  assert.equal(channel.getSnapshot().services[0].error, 'safe message')
  channel.upsert({ id: 'bad', name: { text: 'bad' }, status: 'online' })
  assert.deepEqual(channel.getSnapshot().services.map(row => row.id), ['one'])
  release(); f.pool.dispose()
})

test('v2 request encoding and progress decoding preserve provider request correlation', () => {
  const f = fixture(FINOS_CONTROL_DEFINITIONS), channel = f.pool.channel('a'), release = channel.retain()
  f.open(f.sockets[0])
  f.frame(f.sockets[0], { version: 2, kind: 'snapshot', epoch: 'one', sequence: 0, snapshot: { type: 'hello', services: [], operations: [] } })
  channel.sendRequest({ meta: { method:'provider.finos-login',requestId:'login-one',wireVersion:2 },params:{force:true} })
  assert.deepEqual(f.sockets[0].sent.at(-1), { version: 2, kind: 'request', requestId: 'login-one', method: 'provider.finos-login', params: { force: true } })
  channel.sendRequest({ meta: { method:'provider.finos-resources',requestId:'pods-one',wireVersion:2 },params:{level:'pods',cluster:'c',namespace:'ns',kind:'Deployment',workload:'app'} })
  assert.deepEqual(f.sockets[0].sent.at(-1), { version: 2, kind: 'request', requestId: 'pods-one', method: 'provider.finos-resources', params: { level: 'pods', cluster: 'c', namespace: 'ns', kind: 'Deployment', workload: 'app' } })
  const replies = [], stop = channel.receiveControl(message => replies.push(message))
  f.frame(f.sockets[0], { version: 2, kind: 'progress', requestId: 'login-one', ok: true, result: { type: 'finos-login-started', operationId: 'op-one' } })
  f.frame(f.sockets[0], { version: 2, kind: 'response', requestId: 'login-one', ok: true, result: { type: 'finos-login-result', operationId: 'op-one' } })
  assert.equal(replies.at(-2).meta.requestId, 'login-one')
  assert.equal(replies.at(-1).data.type, 'finos-login-result')
  f.frame(f.sockets[0], { version: 2, kind: 'event', epoch: 'another-host', sequence: 1, change: { type: 'status', serviceId: 'one', status: 'online' } })
  assert.equal(f.sockets[0].sent.at(-1).method, 'conversation.snapshot')
  stop(); release(); f.pool.dispose()
})

test('v2 operation projection rejects older revisions and refresh responses share the same entity', () => {
  const f = fixture(), channel = f.pool.channel('a'), release = channel.retain()
  f.open(f.sockets[0])
  const record = { id: 'run-one', serviceId: 'one', revision: 2, phase: 'running', createdAt: '2026-10-05T00:00:00Z', kind: 'exec' }
  f.frame(f.sockets[0], { version: 2, kind: 'snapshot', epoch: 'host', sequence: 0, snapshot: { type: 'hello', services: [{ id: 'one' }], operations: [record] } })
  f.frame(f.sockets[0], { version: 2, kind: 'event', epoch: 'host', sequence: 1, change: { type: 'operation-update', record: { ...record, revision: 3, phase: 'settled', outcome: 'unknown' } } })
  channel.sendRequest({meta:{method:'operations.get',requestId:'query',wireVersion:2},params:{operationId:'run-one'}})
  f.frame(f.sockets[0], { version: 2, kind: 'response', requestId: 'query', ok: true, result: { type: 'operation-get-result', record } })
  assert.equal(channel.getSnapshot().operations['run-one'].outcome, 'unknown')
  assert.equal(channel.getSnapshot().operations['run-one'].revision, 3)
  release(); f.pool.dispose()
})


test('operation list merges valid newest records and publishes one complete projection', async () => {
  const f = fixture(), channel = f.pool.channel('a'), release = channel.retain()
  f.open(f.sockets[0])
  const record = (id, revision) => ({ id, serviceId: 'one', revision, phase: 'running', createdAt: '2026-10-05T00:00:00Z', kind: 'exec' })
  f.frame(f.sockets[0], { type: 'hello', services: [{ id: 'one' }] })
  f.frame(f.sockets[0], { type: 'operation-update', record: record('kept', 3) })
  let publishes = 0, observed
  const stop = channel.subscribe(() => { publishes++; observed = channel.getSnapshot().operations })
  f.frame(f.sockets[0], { type: 'operation-list-result', records: [record('new-a', 1), record('kept', 2), null, record('new-b', 1), record('new-a', 2)] })
  await f.flush()
  assert.equal(publishes, 1)
  assert.deepEqual(Object.keys(observed).sort(), ['kept', 'new-a', 'new-b'])
  assert.equal(observed.kept.revision, 3)
  assert.equal(observed['new-a'].revision, 2)
  assert.equal(channel.getSnapshot().operations, observed)
  stop(); release(); f.pool.dispose()
})

test('v1 business kind and version survive encoding and do not select the envelope decoder', () => {
  const f=fixture(FINOS_CONTROL_DEFINITIONS),channel=f.pool.channel('a'),release=channel.retain()
  f.open(f.sockets[0])
  f.frame(f.sockets[0],{type:'hello',services:[],kind:'platform',version:'file-version'})
  channel.sendRequest({meta:{method:'provider.finos-resources',requestId:'pods',wireVersion:2},params:{level:'pods',kind:'Deployment',workload:'app'}})
  assert.deepEqual(f.sockets[0].sent.at(-1),{type:'finos-resources',requestId:'pods',level:'pods',kind:'Deployment',workload:'app'})
  const replies=[];const stop=channel.receiveControl(reply=>replies.push(reply))
  f.frame(f.sockets[0],{type:'finos-resources-response',requestId:'pods',kind:'Deployment',version:'file-version',rows:[]})
  assert.equal(replies[0].meta.wireVersion,1)
  assert.equal(replies[0].data.kind,'Deployment')
  assert.equal(replies[0].data.version,'file-version')
  assert.equal(replies[0].data.requestId,undefined)
  stop();release();f.pool.dispose()
})

test('v2 receipt correlation remains local and malformed or expired replies cannot alter the projection',()=>{
  const f=fixture(),channel=f.pool.channel('a'),release=channel.retain();f.open(f.sockets[0])
  f.frame(f.sockets[0],{version:2,kind:'snapshot',epoch:'host',sequence:0,snapshot:{type:'hello',services:[],operations:[]}})
  channel.sendRequest({meta:{method:'services.close',requestId:'close',wireVersion:2},params:{serviceId:'one'}})
  const replies=[],events=[];const stop=channel.receiveControl(reply=>replies.push(reply));const off=channel.receive(event=>events.push(event))
  f.frame(f.sockets[0],{version:2,kind:'response',requestId:'close',result:{type:'closed'}})
  assert.equal(replies.length,0)
  f.frame(f.sockets[0],{version:2,kind:'response',requestId:'foreign',ok:true,result:{type:'roster-update',services:[{id:'bad'}]}})
  assert.deepEqual(channel.getSnapshot().services,[])
  f.frame(f.sockets[0],{version:2,kind:'response',requestId:'close',ok:true,result:{type:'closed'}})
  assert.equal(replies.length,0,'a successful receipt must satisfy its operation result contract')
  f.frame(f.sockets[0],{version:2,kind:'response',requestId:'close',ok:true,result:{type:'roster-update',serviceId:'one',requestId:'spoof',version:'file-v',kind:'StatefulSet',services:[{id:'bad'}]}})
  assert.equal(replies[0].meta.requestId,'close')
  assert.equal(replies[0].data.requestId,undefined)
  assert.equal(replies[0].data.type,'closed')
  assert.equal(replies[0].data.kind,'StatefulSet')
  assert.deepEqual(channel.getSnapshot().services,[])
  f.frame(f.sockets[0],{version:2,kind:'response',requestId:'close',ok:true,result:{type:'closed'}})
  assert.equal(replies.length,1)
  assert.equal(events.length,1,'only replayed hello reaches event subscribers')
  stop();off();release();f.pool.dispose()
})


test('v2 error-only failure settles the originating request and retains protocol diagnostics',async()=>{
  const f=fixture(),channel=f.pool.channel('a'),release=channel.retain();f.open(f.sockets[0])
  f.frame(f.sockets[0],{version:2,kind:'snapshot',epoch:'host',sequence:0,snapshot:{type:'hello',services:[],operations:[]}})
  const requests=new ClientRequests();const stop=channel.receiveControl(reply=>requests.receive(reply))
  const pending=requests.request(channel.sendRequest,'profiles.list',{})
  const frame=f.sockets[0].sent.at(-1)
  f.frame(f.sockets[0],{version:2,kind:'response',requestId:frame.requestId,ok:false,error:{code:'PROTOCOL_INVALID',message:'invalid profile id'}})
  const reply=await pending
  assert.equal(reply.error,'invalid profile id')
  assert.equal(reply.type,'request-error')
  assert.equal(reply.requestId,undefined)
  stop();release();f.pool.dispose()
})

test('timed-out requests release channel correlation before a late result can change state',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const f=fixture(),channel=f.pool.channel('a'),release=channel.retain();f.open(f.sockets[0])
  f.frame(f.sockets[0],{type:'hello',services:[{id:'one',status:'online'}]})
  const requests=new ClientRequests();const stop=channel.receiveControl(reply=>requests.receive(reply))
  const pending=requests.request(channel.sendRequest,'terminal.takeover',{serviceId:'one'},{timeout:10})
  const frame=f.sockets[0].sent.at(-1)
  t.mock.timers.tick(10)
  assert.match((await pending).error,/超时/)
  f.frame(f.sockets[0],{type:'control',requestId:frame.requestId,serviceId:'one',control:{mode:'human',version:1,needsRead:false}})
  assert.equal(channel.getSnapshot().services[0].control,undefined)
  stop();release();f.pool.dispose()
})


test('login correlation ignores wrong operation results and accepts the later matching completion',async()=>{
  const f=fixture(FINOS_CONTROL_DEFINITIONS),channel=f.pool.channel('a'),release=channel.retain();f.open(f.sockets[0])
  f.frame(f.sockets[0],{version:2,kind:'snapshot',epoch:'host',sequence:0,snapshot:{type:'hello',services:[],operations:[]}})
  const overlay={controlOperations:FINOS_CONTROL_DEFINITIONS,isLogin:()=>true,interceptReply(reply,entry){
    if(reply.type==='finos-login-started')return 'started'
    if(reply.type==='finos-login-result'&&reply.operationId!==entry.operationId)return 'ignore'
  }}
  const requests=new ClientRequests(overlay);const stop=channel.receiveControl(reply=>requests.receive(reply))
  const pending=requests.request(channel.sendRequest,'provider.finos-login',{})
  const frame=f.sockets[0].sent.at(-1)
  f.frame(f.sockets[0],{version:2,kind:'progress',requestId:frame.requestId,ok:true,result:{type:'finos-login-started',operationId:'one'}})
  f.frame(f.sockets[0],{version:2,kind:'response',requestId:frame.requestId,ok:true,result:{type:'finos-login-result',operationId:'wrong'}})
  let settled=false;pending.then(()=>settled=true);await Promise.resolve();assert.equal(settled,false)
  f.frame(f.sockets[0],{version:2,kind:'response',requestId:frame.requestId,ok:true,result:{type:'finos-login-result',operationId:'one',success:true}})
  assert.equal((await pending).success,true)
  stop();release();f.pool.dispose()
})

test('should accept a lower tree revision after reconnect and drop stale frames on the same channel',t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const f=fixture(),channel=f.pool.channel('tree'),release=channel.retain();f.open(f.sockets[0])
  const tree=revision=>({version:1,revision,roots:[]})
  f.frame(f.sockets[0],{type:'hello',services:[],connectionTree:{tree:tree(9),writable:true}})
  assert.equal(channel.getSnapshot().connectionTree.tree.revision,9)
  // 同一连接内，晚到的旧回复不覆盖更新的树。
  f.frame(f.sockets[0],{type:'roster-update',services:[],connectionTree:{tree:tree(4),writable:true}})
  assert.equal(channel.getSnapshot().connectionTree.tree.revision,9)
  // 宿主重启或树文件回滚后 revision 变低：重连清空基线，首个快照无条件接受。
  f.sockets[0].onclose()
  t.mock.timers.tick(2_000)
  f.open(f.sockets[1])
  f.frame(f.sockets[1],{type:'hello',services:[],connectionTree:{tree:tree(4),writable:true}})
  assert.equal(channel.getSnapshot().connectionTree.tree.revision,4)
  release();f.pool.dispose()
})

test('backoff stops scheduling and reports exhaustion after the attempt limit', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let connects = 0, exhausted = 0
  const backoff = createBackoff(() => connects++, { maxAttempts: 2, onExhausted: () => exhausted++ })
  backoff.schedule(); backoff.schedule()
  t.mock.timers.tick(6000)
  assert.equal(connects, 2)
  backoff.schedule()
  assert.equal(exhausted, 1)
  assert.equal(backoff.attempts(), 2)
  backoff.reset()
  assert.equal(backoff.attempts(), 0)
})

test('control channel gives up after the retry limit and reports the last close', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture([], { maxRetries: 2 }), channel = f.pool.channel('a')
  channel.retain()
  f.open(f.sockets[0])
  f.sockets[0].onclose({ code: 1011, reason: 'Snapshot unavailable' })
  assert.equal(channel.getSnapshot().hostLink, 'retrying')
  t.mock.timers.tick(2000)
  f.open(f.sockets[1]); f.sockets[1].onclose({ code: 1011, reason: 'Snapshot unavailable' })
  t.mock.timers.tick(4000)
  f.open(f.sockets[2]); f.sockets[2].onclose({ code: 1011, reason: 'Snapshot unavailable' })
  const snapshot = channel.getSnapshot()
  assert.equal(snapshot.hostLink, 'failed')
  // detail 是排障现场（页面 → 宿主），只在真正放弃时补上，不参与其余字段比较。
  const { detail, ...rest } = snapshot.failure
  assert.deepEqual(rest, { attempts: 2, code: 1011, reason: 'Snapshot unavailable' })
  assert.match(detail, /→/)
  assert.equal(f.sockets.length, 3)
  t.mock.timers.tick(30000)
  assert.equal(f.sockets.length, 3, 'given up: no further automatic attempt')
  f.pool.dispose()
})

test('a host that moved to another port is retried once without spending the failure budget', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const previous = globalThis.__DSH_TRANSPORT__
  globalThis.__DSH_TRANSPORT__ = { streamBaseUrl: 'http://127.0.0.1:15511' }
  try {
    const f = fixture([], { maxRetries: 2 }), channel = f.pool.channel('a')
    channel.retain()
    // 页面拿的还是旧端口：第一次握手根本没打开就断了（Desktop 围栏就是这样表现的）。
    f.sockets[0].url = 'ws://127.0.0.1:1457/plugins/remote-exec?controlVersion=2'
    f.sockets[0].onclose({ code: 1006 })
    assert.equal(f.sockets.length, 2, '按新基址立刻重连，不等退避')
    assert.equal(channel.getSnapshot().hostLink, 'connecting', '自愈不算一次失败')
    // 自愈只给一次：新连接也打不开时回到常规退避与失败计数。
    f.sockets[1].onclose({ code: 1006 })
    assert.equal(f.sockets.length, 2)
    t.mock.timers.tick(2000)
    assert.equal(f.sockets.length, 3)
    f.open(f.sockets[2]); f.sockets[2].onclose({ code: 1006 })
    t.mock.timers.tick(4000)
    f.open(f.sockets[3]); f.sockets[3].onclose({ code: 1006 })
    assert.equal(channel.getSnapshot().hostLink, 'failed')
    f.pool.dispose()
  } finally {
    if (previous === undefined) delete globalThis.__DSH_TRANSPORT__
    else globalThis.__DSH_TRANSPORT__ = previous
  }
})

test('manual retry clears the failure count and keeps retrying', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture([], { maxRetries: 1 }), channel = f.pool.channel('a')
  channel.retain()
  f.open(f.sockets[0])
  f.sockets[0].onclose({ code: 1006 })
  t.mock.timers.tick(2000)
  f.open(f.sockets[1]); f.sockets[1].onclose({ code: 1006 })
  assert.equal(channel.getSnapshot().hostLink, 'failed')
  channel.retry()
  assert.equal(f.sockets.length, 3)
  assert.equal(channel.getSnapshot().hostLink, 'retrying')
  assert.equal(channel.getSnapshot().failure, undefined)
  // 计数已清零：再断一次仍然会排程，而不是点一下就立刻回到失败态。
  f.open(f.sockets[2]); f.sockets[2].onclose({ code: 1006 })
  t.mock.timers.tick(2000)
  assert.equal(f.sockets.length, 4)
  f.pool.dispose()
})

test('非法 roster 条目的原始数据出现在界面提示里而不是只留在控制台', () => {
  const f = fixture(), channel = f.pool.channel('a'), release = channel.retain()
  f.open(f.sockets[0])
  // version 2 快照走逐条降级：name 为 null 的那条被跳过，合规的那条保留。
  f.frame(f.sockets[0], {
    version: 2, kind: 'snapshot', epoch: 'e1', sequence: 0,
    snapshot: { type: 'hello', services: [{ id: 'good', status: 'online' }, { id: 'bad', name: null, password: 'do-not-display' }], operations: {} },
  })
  assert.equal(channel.getSnapshot().services.length, 1)
  assert.equal(channel.getSnapshot().services[0].id, 'good')
  const notice = channel.getSnapshot().notice
  assert.match(notice, /1 条连接数据不合规已跳过/)
  assert.match(notice, /可疑字段：name/)
  // 原始 JSON 要给到用户，上游才能照着实修。
  assert.match(notice, /"id":"bad"/)
  assert.match(notice, /"password":"\[已隐藏\]"/)
  assert.doesNotMatch(notice, /do-not-display/)
  release(); f.pool.dispose()
})
