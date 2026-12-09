import assert from 'node:assert/strict'
import test from 'node:test'
import net from 'node:net'
import {once} from 'node:events'
import {PassThrough} from 'node:stream'
import {TunnelService} from '../src/foundation/tunnel-service.ts'
import {bindLocalForward,closeServer} from '../src/ssh-transport.ts'
import {RemoteExecService} from '../src/service.ts'
import {fakeSession} from './helpers/session.mjs'
import {createContext} from './helpers/context.mjs'
const spec={localPort:49152,targetHost:'internal.test',targetPort:8080}
const defer=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}}
const tick=()=>new Promise(resolve=>setImmediate(resolve))
async function ephemeralPort(){const server=net.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port}
// 假 server 需要真实 net.Server 的事件接口，但 id 仍是唯一可枚举字段以保持既有 deepEqual 断言。
function fakeServer(id){
  const server={id}
  for(const method of ['on','off']) Object.defineProperty(server,method,{value(){},writable:true})
  return server
}
function controlled(){
  let session={async openForward(){return new PassThrough()}},generation=1
  const binds=[],closed=[],changes=[]
  const manager=new TunnelService({session:()=>session,generation:()=>generation,changed(){changes.push(manager.snapshot())},bind(_open,requested,signal){const pending=defer();binds.push({requested,signal,...pending});return pending.promise},async close(server){closed.push(server)}})
  return {manager,binds,closed,changes,replace(){generation++;session={async openForward(){return new PassThrough()}}}}
}

test('concurrent starts share one bind and stop closes a late listener without restoring the row',async()=>{
  const {manager,binds,closed,changes}=controlled()
  const first=manager.start(spec),second=manager.start(spec)
  const settled=Promise.allSettled([first,second])
  await tick();assert.equal(binds.length,1)
  const stopping=manager.stop(spec.localPort)
  assert.equal(binds[0].signal.aborted,true)
  assert.deepEqual(manager.snapshot(),[])
  const late={id:'late'};binds[0].resolve(late)
  await stopping
  assert.ok((await settled).every(row=>row.status==='rejected'&&row.reason.name==='AbortError'))
  assert.deepEqual(closed,[late]);assert.deepEqual(changes,[[]])
})

test('session replacement rejects the old bind and only the new generation becomes live',async()=>{
  const {manager,binds,closed,replace}=controlled()
  const original=manager.start(spec),failed=assert.rejects(original,{name:'AbortError'})
  await tick()
  const releasing=manager.release()
  replace()
  const reopening=manager.rebind()
  await tick();assert.equal(binds.length,2)
  binds[0].resolve(fakeServer('old'));binds[1].resolve(fakeServer('new'))
  await Promise.all([failed,releasing,reopening])
  assert.deepEqual(closed,[{id:'old'}])
  assert.deepEqual(manager.snapshot(),[spec])
  await manager.stop(spec.localPort)
  assert.deepEqual(closed,[{id:'old'},{id:'new'}])
})

test('fixed port rejects a changed remote target and failures can retry the same target',async()=>{
  const {manager,binds}=controlled()
  const first=manager.start(spec),failed=assert.rejects(first,/occupied/)
  await tick()
  await assert.rejects(manager.start({...spec,targetHost:'other.test'}),/先停止/)
  binds[0].reject(new Error('occupied'));await failed
  assert.equal(manager.snapshot()[0].error,'occupied')
  const retry=manager.start(spec);await tick()
  binds[1].resolve(fakeServer('retry'));await retry
  assert.deepEqual(manager.snapshot(),[spec])
  await manager.stop(spec.localPort)
})

test('invalid forward targets are rejected before any bind is attempted',async()=>{
  let binds=0
  const manager=new TunnelService({session:()=>({async openForward(){return new PassThrough()}}),generation:()=>1,changed(){},bind:async()=>{binds++;throw new Error('validation bypassed')},close:async()=>{}})
  for(const targetHost of ['','   ','has space','line\nbreak','user@host','path/host']){
    await assert.rejects(manager.start({...spec,targetHost}),/Invalid forward host/)
  }
  for(const targetPort of [0,70000,3.5]){
    await assert.rejects(manager.start({...spec,targetPort}),/Invalid forward port/)
  }
  assert.equal(binds,0)
})

test('loopback tunnels relay bytes, port conflicts cannot replace another owner, and service close releases the listener',async t=>{
  const port=await ephemeralPort(),sessions=[]
  const adapter={kind:'ssh',async connect(){const session=fakeSession();session.openForward=async(host,targetPort)=>{assert.equal(host,'internal.test');assert.equal(targetPort,8080);return new PassThrough()};sessions.push(session);return session}}
  const first=new RemoteExecService(createContext(),{adapters:[adapter]}),second=new RemoteExecService(createContext(),{adapters:[adapter]})
  t.after(async()=>{await first.dispose();await second.dispose()})
  const a=await first.createSsh({host:'127.0.0.1',user:'fixture'}),b=await second.createSsh({host:'127.0.0.1',user:'fixture'})
  const actual={...spec,localPort:port}
  await Promise.all([first.startSshForward(a.id,actual),first.startSshForward(a.id,actual)])
  await assert.rejects(second.startSshForward(b.id,actual),/EADDRINUSE/)
  const socket=net.connect(port,'127.0.0.1');t.after(()=>socket.destroy())
  await once(socket,'connect');const received=once(socket,'data');socket.write('fixture-echo')
  assert.equal(String((await received)[0]),'fixture-echo')
  const closed=once(socket,'close')
  await first.close(a.id);await closed
  assert.match(first.list()[0].forwards[0].error,/已停止/)
  await second.startSshForward(b.id,actual)
  await second.stopSshForward(b.id,port)
  const probe=net.createServer();probe.listen(port,'127.0.0.1');await once(probe,'listening');await new Promise(resolve=>probe.close(resolve))
})

test('aborted loopback bind releases its port and a late SSH channel is destroyed after listener stop',async()=>{
  const port=await ephemeralPort(),controller=new AbortController()
  const binding=bindLocalForward(async()=>new PassThrough(),{...spec,localPort:port},controller.signal)
  controller.abort()
  await assert.rejects(binding,{name:'AbortError'})
  const channel=defer(),server=await bindLocalForward(()=>channel.promise,{...spec,localPort:port})
  const socket=net.connect(port,'127.0.0.1');await once(socket,'connect')
  const closed=once(socket,'close');await closeServer(server);await closed
  const stream=new PassThrough();channel.resolve(stream);await tick()
  assert.equal(stream.destroyed,true)
})

test('a server error after a successful listen closes the listener instead of crashing',async()=>{
  const server=await bindLocalForward(async()=>new PassThrough(),{...spec,localPort:0})
  try{
    const closed=new Promise(resolve=>server.once('close',resolve))
    assert.doesNotThrow(()=>server.emit('error',new Error('ACCEPT_FAILED')))
    await closed
  }finally{await closeServer(server)}
})

test('a listener error after start marks the forward unavailable and start rebinds a fresh listener',async t=>{
  const port=await ephemeralPort(),session={async openForward(){return new PassThrough()}},servers=[],changes=[]
  const manager=new TunnelService({session:()=>session,generation:()=>1,changed(){changes.push(manager.snapshot())},bind:async(open,requested,signal)=>{const server=await bindLocalForward(open,requested,signal);servers.push(server);return server}})
  t.after(async()=>{for(const server of servers) await closeServer(server)})
  const actual={...spec,localPort:port}
  await manager.start(actual)
  const first=servers[0]
  assert.equal(first.listening,true)
  const closed=new Promise(resolve=>first.once('close',resolve))
  first.emit('error',new Error('ACCEPT_FAILED'))
  await closed
  assert.equal(first.listening,false)
  assert.equal(manager.entries.get(port).server,undefined)
  assert.match(manager.snapshot()[0].error,/ACCEPT_FAILED/)
  // 错误只允许记录一次；随后到达的 close 事件不能重复改写状态。
  assert.equal(changes.filter(rows=>rows.some(row=>row.error)).length,1)
  const rows=await manager.start(actual)
  assert.equal(rows.length,1)
  assert.equal(rows[0].error,undefined)
  assert.equal(servers.length,2)
  assert.notEqual(servers[1],first)
  assert.equal(servers[1].listening,true)
  await manager.stop(port)
  assert.equal(servers[1].listening,false)
})

test('a normal stop records no error and the same port restarts cleanly',async t=>{
  const port=await ephemeralPort(),session={async openForward(){return new PassThrough()}},servers=[],changes=[]
  const manager=new TunnelService({session:()=>session,generation:()=>1,changed(){changes.push(manager.snapshot())},bind:async(open,requested,signal)=>{const server=await bindLocalForward(open,requested,signal);servers.push(server);return server}})
  t.after(async()=>{for(const server of servers) await closeServer(server)})
  const actual={...spec,localPort:port}
  const rows=await manager.start(actual)
  assert.equal('error' in rows[0],false)
  await manager.stop(port)
  assert.deepEqual(manager.snapshot(),[])
  assert.ok(changes.every(snapshot=>snapshot.every(row=>row.error===undefined)),'stop must not record an error')
  const again=await manager.start(actual)
  assert.equal('error' in again[0],false)
  assert.equal(servers.length,2)
  await manager.stop(port)
})

test('automatic loopback allocation returns the actual port and stop releases that address',async()=>{
  const session={async openForward(){return new PassThrough()}}
  const manager=new TunnelService({session:()=>session,generation:()=>1,changed(){}})
  const rows=await manager.start({...spec,localPort:0}),port=rows[0].localPort
  assert.ok(port>0)
  assert.deepEqual(manager.snapshot(),[{...spec,localPort:port}])
  await manager.stop(port)
  const probe=net.createServer();probe.listen(port,'127.0.0.1');await once(probe,'listening');await new Promise(resolve=>probe.close(resolve))
})

function realManager(t){
  const servers=[],session={async openForward(){return new PassThrough()}}
  const manager=new TunnelService({session:()=>session,generation:()=>1,changed(){},bind:async(open,requested,signal)=>{const server=await bindLocalForward(open,requested,signal);servers.push(server);return server}})
  t.after(async()=>{for(const server of servers) await closeServer(server)})
  return {manager,servers}
}

test('a same-tick start then stop settles instead of deadlocking',{timeout:5000},async t=>{
  const port=await ephemeralPort(),{manager}=realManager(t),actual={...spec,localPort:port}
  const starting=manager.start(actual).catch(error=>error)
  const stopping=manager.stop(port)
  await Promise.all([starting,stopping])
  assert.equal(manager.entries.has(port),false)
  assert.equal(manager.closingPorts.size,0)
})

test('a port is still usable after a same-tick start then stop',{timeout:5000},async t=>{
  const port=await ephemeralPort(),{manager,servers}=realManager(t),actual={...spec,localPort:port}
  const aborted=manager.start(actual).catch(error=>error)
  await manager.stop(port)
  await aborted
  assert.equal(manager.closingPorts.size,0)
  const rows=await manager.start(actual)
  assert.equal(rows.length,1)
  assert.equal(rows[0].error,undefined)
  assert.equal(servers.at(-1).listening,true)
  await manager.stop(port)
})

test('a same-tick stop then start waits for the close and binds a fresh listener',{timeout:5000},async t=>{
  const port=await ephemeralPort(),{manager,servers}=realManager(t),actual={...spec,localPort:port}
  await manager.start(actual)
  const stopping=manager.stop(port),starting=manager.start(actual)
  await stopping
  const rows=await starting
  assert.equal(rows.length,1)
  assert.equal(rows[0].error,undefined)
  assert.equal(servers.length,2)
  assert.notEqual(servers[1],servers[0])
  assert.equal(servers[1].listening,true)
  assert.equal(manager.closingPorts.size,0)
  await manager.stop(port)
})
