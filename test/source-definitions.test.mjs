import assert from 'node:assert/strict'
import test from 'node:test'
import {createSourceDefinitions,createOverlaySource} from '../src/foundation/source-definitions.ts'
import {ProviderRegistry} from '../src/foundation/provider-registry.ts'

const ssh={id:'ssh',type:'ssh',host:'host.test',port:22,user:'admin',authKind:'publickey',identityFile:'/fixture/key',passwordAuth:true,name:'Host · 2',baseName:'Host',jump:{host:'jump.test',port:22,user:'jump',authKind:'password'}}
const remoteDocker={...ssh,id:'remote-docker',type:'docker',containerId:'a'.repeat(64),containerName:'app'}
const engine={id:'engine',type:'docker',engine:true,containerId:'b'.repeat(64),containerName:'app',name:'Local',baseName:'Local'}
function setup() {
  const calls=[]
  const ports={
    prepareSshIdentity(row){return {endpoint:`ssh://${row.host}`,key:`${row.host}\0${row.port}`}},
    async ensureSshCredentials(row,signal){signal.throwIfAborted();calls.push(['credentials',row.id])},
    targetFrom(row){return {host:row.host,port:row.port,user:row.user,authKind:row.authKind,identityFile:row.identityFile,jump:row.jump,skipConfig:true}},
    dockerEndpoint(row){return `docker://${row.containerId}`},
    async revalidateDocker(row,signal){signal.throwIfAborted();calls.push(['container',row.id])},
    async createSsh(target,...args){calls.push(['clone-ssh',target,...args]);return {id:'new-ssh',status:'offline'}},
    async createDocker(target,...args){calls.push(['clone-docker',target,...args]);return {id:'new-docker',status:'offline'}},
    supplySshCredentials(row,values){calls.push(['supply-auth',row.id,values]);return true},
    supplyContainer(row,values){calls.push(['supply-container',row.id,values]);return true},
  }
  return {calls,sources:new Map(createSourceDefinitions(ports).map(source=>[source.kind,source]))}
}
test('SSH and both Docker access paths share lifecycle dispatch while preserving source recovery and clone semantics',async()=>{
  const {calls,sources}=setup(), signal=new AbortController().signal
  for(const row of [ssh,remoteDocker,engine]) {
    const source=sources.get(row.type), hydrated=source.hydrate(row)
    assert.equal(hydrated.spec.id,row.id)
    assert.equal(hydrated.spec.adapter,row.type)
    assert.equal(await source.recover(row,signal),true)
    assert.equal(source.snapshot(row,hydrated.spec).type,row.type)
    await source.clone(row,signal)
  }
  assert.deepEqual(calls.filter(row=>['credentials','container'].includes(row[0])),[['credentials','ssh'],['credentials','remote-docker'],['container','remote-docker'],['container','engine']])
  const clones=calls.filter(row=>row[0].startsWith('clone'))
  assert.equal(clones[0][1].authKind,'publickey');assert.equal(clones[0][1].skipConfig,true)
  assert.equal(clones[1][1].jump.host,'jump.test')
  assert.deepEqual(clones[2][1],{engine:true,name:'Local',containerId:engine.containerId,containerName:'app'})
  assert.equal(sources.get('ssh').hydrate(engine),undefined)
  assert.equal(await sources.get('ssh').recover(engine,signal),false)
  assert.equal(sources.get('docker').supply(engine,{containerId:'c'.repeat(64)}),true)
  assert.deepEqual(calls.at(-1),['supply-container','engine',{containerId:'c'.repeat(64)}])
  assert.equal(sources.get('docker').supply(remoteDocker,{containerId:'c'.repeat(64)}),true)
  assert.deepEqual(calls.at(-1),['supply-container','remote-docker',{containerId:'c'.repeat(64)}])
  assert.equal(sources.get('docker').supply(engine,{password:'must-not-route'}),false)
  sources.get('docker').supply(remoteDocker,{jumpCredential:'jump'})
  assert.equal(calls.at(-1)[0],'supply-auth')
})

test('source recovery propagates cancellation before target lookup',async()=>{
  const {sources,calls}=setup(), controller=new AbortController()
  controller.abort(new Error('cancelled'))
  await assert.rejects(sources.get('docker').recover(remoteDocker,controller.signal),/cancelled/)
  assert.deepEqual(calls,[])
})

test('a third provider registers its lifecycle and capability contract without SSH or Docker branches',async()=>{
  const calls=[],registry=new ProviderRegistry(), row={id:'third',type:'fixture',name:'Fixture',target:{node:'node-1'}}
  const source={
    kind:'fixture',
    hydrate(record){return {spec:{id:record.id,name:record.name,endpoint:`fixture://${record.target.node}`,adapter:'fixture'},nameKey:record.target.node}},
    async recover(record){calls.push(['recover',record.id]);return true},
    snapshot(record){return {type:'fixture',namespace:record.target.node}},
    async clone(record){calls.push(['clone',record.id]);return {id:'cloned',status:'offline',type:'fixture'}},
    supply(record,values){calls.push(['supply',record.id,values]);return true},
    drop(id){calls.push(['drop',id])},
  }
  registry.register({kind:'fixture',apiVersion:1,capabilities:['terminal','command'],source,async connect(){throw new Error('fixture not dialing')}})
  const registered=registry.source(row.type), hydrated=registered.hydrate(row)
  assert.equal(hydrated.spec.endpoint,'fixture://node-1')
  assert.equal(await registered.recover(row,new AbortController().signal),true)
  assert.deepEqual(registered.snapshot(row,hydrated.spec),{type:'fixture',namespace:'node-1'})
  assert.equal((await registered.clone(row)).id,'cloned')
  assert.equal(registered.supply(row,{challengeAnswer:'fixture'}),true)
  registered.drop(row.id)
  assert.deepEqual(calls.map(call=>call[0]),['recover','clone','supply','drop'])
  assert.deepEqual(registry.list()[0].capabilities,['terminal','command'])
  assert.throws(()=>registry.registerSource(source),/already registered/)
  assert.throws(()=>new ProviderRegistry().register({...registry.get('fixture'),source:{...source,kind:'other'}}),/mismatch/)
})

test('private overlay bridge retains existing host ABI without exposing protocol and tool hooks in the source contract',async()=>{
  const calls=[],service={marker:'service'},overlay={kind:'platform',
    hydrate(received,row){assert.equal(received,service);return {endpoint:'platform://node',nameKey:'node'}},
    async prepareRecovery(received,id){calls.push(['recover',received,id]);return true},
    snapshot(received,id){calls.push(['snapshot',received,id]);return {type:'platform',namespace:'ns'}},
    supply(received,id,values){calls.push(['supply',received,id,values]);return true},
    async clone(received,id){calls.push(['clone',received,id]);return {id:'copy',status:'offline'}},
    drop(received,id){calls.push(['drop',received,id])},
  }
  const source=createOverlaySource(overlay,service),row={id:'node',name:'Node',type:'platform'}, hydrated=source.hydrate(row)
  assert.equal(hydrated.spec.adapter,'platform')
  await source.recover(row,new AbortController().signal)
  assert.equal(source.snapshot(row,hydrated.spec).namespace,'ns')
  source.supply(row,{target:{}});await source.clone(row);source.drop(row.id)
  assert.ok(calls.every(call=>call[1]===service))
  assert.equal(source.handleControl,undefined);assert.equal(source.registerTools,undefined)
})
