import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ConnectionStore} from '../src/connection-store.ts'
import {RemoteExecService} from '../src/service.ts'
import {DockerAdapter} from '../src/docker-adapter.ts'
import {createContext} from './helpers/context.mjs'
import {fakeSession} from './helpers/session.mjs'

test('third source restores, recovers, repairs, clones, reconnects and drops through production service hooks',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'third-source-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const store=new ConnectionStore('fixture-conversation',dir)
  store.save([{id:'third',type:'fixture',name:'Fixture',baseName:'Fixture',target:{node:'one'}}])
  const events=[], sessions=[],snapshots=[], ctx=createContext()
  let service
  const source={kind:'fixture',
    hydrate(row){events.push(['hydrate',row.id]);return {spec:{id:row.id,name:row.name,baseName:row.baseName,endpoint:`fixture://${row.target.node}`,adapter:row.type},nameKey:row.target.node}},
    async recover(row,signal){signal.throwIfAborted();events.push(['recover',row.id]);return true},
    snapshot(row){snapshots.push(row.id);return {type:'fixture',namespace:row.target.node,status:'injected',id:'injected'}},
    supply(row,values){if(typeof values.target?.node!=='string')return false;row.target={node:values.target.node};service.setEndpoint(row.id,`fixture://${row.target.node}`);events.push(['supply',row.id]);return true},
    async clone(row){events.push(['clone',row.id]);const copy={...row,id:'copy',name:'Copy'};service.putConnection(copy);service.ensureState(source.hydrate(copy).spec);return service.list().find(entry=>entry.id==='copy')},
    drop(id){events.push(['drop',id])},
  }
  const provider={kind:'fixture',apiVersion:1,capabilities:['terminal','command'],source,
    async connect(endpoint){events.push(['connect',endpoint]);const session=fakeSession();sessions.push(session);return session},
  }
  service=new RemoteExecService(ctx,{store,providers:[provider]})
  t.after(()=>service.dispose())
  const restored=service.list()[0]
  assert.equal(restored.id,'third');assert.equal(restored.status,'offline');assert.equal(restored.namespace,'one')
  assert.deepEqual(events,[['hydrate','third']])
  service.supplyConnection('third',{target:{node:'two'}})
  await service.connect('third')
  assert.deepEqual(events.slice(1,4),[['supply','third'],['recover','third'],['connect','fixture://two']])
  assert.equal(service.list()[0].status,'online')
  const copy=await service.cloneService('third')
  assert.equal(copy.id,'copy');assert.equal(copy.namespace,'two')
  await service.connect('copy');assert.equal(sessions.length,2)
  await service.closeService('third')
  // 关闭只结束会话：third 的记录、树节点和一条新的离线占位都要保留。
  assert.deepEqual(service.list().map(row=>row.id).sort(),['copy','third'])
  assert.equal(service.statusOf('third'),'offline');assert.equal(service.statusOf('copy'),'online')
  assert.ok(events.some(event=>event[0]==='drop'&&event[1]==='third'))
  assert.deepEqual(store.load().map(row=>row.id).sort(),['copy','third'])
  assert.deepEqual(service.treeSnapshot().tree.roots.filter(node=>node.kind==='connection').map(node=>node.serviceId).sort(),['copy','third'])
  // 再次打开复用同一条记录与占位，不新增重复条目。
  const sessionsBeforeReopen=sessions.length
  await service.connect('third')
  assert.equal(sessions.length,sessionsBeforeReopen+1);assert.equal(service.statusOf('third'),'online')
  assert.deepEqual(service.list().map(row=>row.id).sort(),['copy','third'])
  assert.deepEqual(store.load().map(row=>row.id).sort(),['copy','third'])
  assert.deepEqual(service.treeSnapshot().tree.roots.filter(node=>node.kind==='connection').map(node=>node.serviceId).sort(),['copy','third'])
  assert.deepEqual(service.providerCapabilities().find(row=>row.kind==='fixture').capabilities,['terminal','command'])
})

test('restored SSH key metadata hydrates without reading missing key material or personal config',async t=>{
  const store={load:()=>[{id:'key',type:'ssh',name:'Key',host:'host.test',port:22,user:'admin',authKind:'publickey',identityFile:'missing-fixture-key',passwordAuth:false}],save(){}}
  const service=new RemoteExecService(createContext(),{store})
  t.after(()=>service.dispose())
  assert.equal(service.list()[0].id,'key')
  assert.equal(service.list()[0].authKind,'publickey')
  assert.equal(service.persistenceWarning,undefined)
})

test('Docker recovery never silently replaces the saved container with a same-name instance',async t=>{
  const previous='a'.repeat(64), replacement='b'.repeat(64)
  let connects=0
  class FixtureDocker extends DockerAdapter {
    async listContainers(){return [{id:replacement,name:'app',image:'fixture'}]}
    async connect(){connects++;return fakeSession()}
  }
  const store={load:()=>[{id:'docker',type:'docker',engine:true,name:'App',containerId:previous,containerName:'app'}],save(){}}
  const service=new RemoteExecService(createContext(),{store,adapters:[new FixtureDocker()]})
  t.after(()=>service.dispose())
  await assert.rejects(service.connect('docker'),/需要选择容器/)
  assert.equal(service.connectionOf('docker').containerId,previous)
  assert.equal(service.list()[0].containerId,previous)
  assert.equal(service.list()[0].recovery,'container')
  assert.equal(connects,0)
  service.supplyConnection('docker',{containerId:replacement,containerName:'app'})
  await service.connect('docker')
  assert.equal(connects,1)
  assert.equal(service.connectionOf('docker').containerId,replacement)
})
