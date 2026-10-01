import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {WebSocket} from 'ws'
import {createContext, listen} from './helpers/context.mjs'
import {RemoteExecService} from '../src/service.ts'
import {registerVisualization} from '../src/visualization.ts'
import {registerTools} from '../src/tools.ts'
import {compileCommandPolicy} from '../src/command-policy.ts'

const waitFor = async fn => { for (let i=0;i<100;i++) { if(fn()) return; await new Promise(r=>setTimeout(r,10)) } assert.fail('event missing') }
test('AI tools resolve scope from host agent identity, never a tool argument', async () => {
  const registered=new Map()
  registerTools({tools:{register(tool){registered.set(tool.name,tool)}}}, agent=>{
    const id=agent?.session?.id
    if(!['a','b'].includes(id))throw Error('missing conversation')
    return {list:()=>[{id:`ssh-${id}`,name:`server-${id}`}]}
  },compileCommandPolicy({policy:'auto'}))
  const tool=registered.get('remote_services')
  assert.deepEqual(JSON.parse(await tool.execute({conversationId:'b'}, {agent:{session:{id:'a'}}})).map(row=>row.id),['ssh-a'])
  assert.match(await tool.execute({}, {agent:{}}),/missing conversation/)
})
test('conversation sockets isolate roster, output and writes; deletion invalidates old socket', async t => {
  const ctx=createContext(), scopes=new Map(), sockets=[]
  for (const id of ['a','b']) {
    const service=new RemoteExecService({emit(name,payload){ctx.emit(name,{...payload,conversationId:id})}})
    service.ensureState({id:`ssh-${id}`,adapter:'ssh',endpoint:'unused'})
    scopes.set(id,service)
  }
  const dispose=registerVisualization(ctx,{serviceFor(id){if(!scopes.has(id)) throw Error('missing'); return scopes.get(id)}})
  const port=await listen(ctx.host)
  t.after(async()=>{sockets.forEach(ws=>ws.terminate());dispose();await Promise.all([...scopes.values()].map(s=>s.dispose()));await new Promise(r=>ctx.host.close(r))})
  const connect=async id=>{const ws=new WebSocket(`ws://127.0.0.1:${port}/plugins/remote-exec?conversationId=${id}`),messages=[];sockets.push(ws);ws.on('message',s=>messages.push(JSON.parse(String(s))));await once(ws,'open');await waitFor(()=>messages.length);return {ws,messages}}
  const a=await connect('a'), b=await connect('b')
  assert.deepEqual(a.messages[0].services.map(s=>s.id),['ssh-a'])
  assert.deepEqual(b.messages[0].services.map(s=>s.id),['ssh-b'])
  a.ws.send(JSON.stringify({type:'takeover',requestId:'cross',serviceId:'ssh-b'}))
  await waitFor(()=>a.messages.some(m=>m.requestId==='cross'))
  assert.equal(a.messages.find(m=>m.requestId==='cross').type,'request-error')
  assert.equal(scopes.get('b').controlOf('ssh-b').mode,'idle')
  ctx.emit('remote-exec/run-started',{conversationId:'a',serviceId:'ssh-a',source:'agent'})
  await waitFor(()=>a.messages.some(m=>m.type==='open-request'))
  assert.equal(b.messages.some(m=>m.type==='open-request'),false)
  const closed=once(a.ws,'close'); const old=scopes.get('a');scopes.delete('a');ctx.emit('api-session/removed','a');await old.dispose()
  assert.equal((await closed)[0],1008)
  assert.equal(scopes.get('b').list().length,1)
  const bad=await connect('unknown');await waitFor(()=>bad.ws.readyState===WebSocket.CLOSED)
  assert.equal(bad.messages[0].type,'error')
})
