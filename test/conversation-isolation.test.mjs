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
  assert.deepEqual(JSON.parse(await tool.execute({conversationId:'b'}, {agent:{session:{id:'a'}}})).services.map(row=>row.id),['ssh-a'])
  assert.match(await tool.execute({}, {agent:{}}),/missing conversation/)
})
test('workspace sockets share a roster and survive conversation deletion; legacy routes require refresh', async t => {
  const ctx=createContext(), service=new RemoteExecService(ctx), sockets=[]
  service.ensureState({id:'ssh-a', adapter:'ssh', endpoint:'unused'})
  const dispose=registerVisualization(ctx,{serviceFor:()=>service})
  const port=await listen(ctx.host)
  t.after(async()=>{sockets.forEach(ws=>ws.terminate());dispose();await service.dispose();await new Promise(r=>ctx.host.close(r))})
  const connect=async query=>{const ws=new WebSocket(`ws://127.0.0.1:${port}/plugins/remote-exec${query}`),messages=[];sockets.push(ws);ws.on('message',s=>messages.push(JSON.parse(String(s))));await once(ws,'open');await waitFor(()=>messages.length);return {ws,messages}}
  const a=await connect(''), b=await connect('')
  assert.deepEqual(a.messages[0].services,b.messages[0].services)
  ctx.emit('api-session/removed','a')
  assert.equal(a.ws.readyState,WebSocket.OPEN)
  ctx.emit('remote-exec/run-started',{serviceId:'ssh-a',source:'agent'})
  await new Promise(resolve=>setTimeout(resolve,30))
  assert.equal(a.messages.some(m=>m.type==='open-request'),false)
  assert.equal(b.messages.some(m=>m.type==='open-request'),false)
  const legacy=await connect('?conversationId=old')
  await waitFor(()=>legacy.ws.readyState===WebSocket.CLOSED)
  assert.match(legacy.messages[0].message,/refresh/)
})
