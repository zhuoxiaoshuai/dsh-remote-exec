import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve, relative} from 'node:path'
import {apply} from '../src/index.ts'
import {RemoteExecService} from '../src/service.ts'
import {createContext} from './helpers/context.mjs'

test('production conversation services share one host trust store',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'dsh-shared-trust-')), oldHome=process.env.DSH_HOME
  process.env.DSH_HOME=directory
  const stores=[], tools=new Map(), cleanups=[], ctx=createContext()
  const original=RemoteExecService.prototype.registerAdapter
  t.mock.method(RemoteExecService.prototype,'registerAdapter',function(adapter){stores.push(this.sshTrust);return original.call(this,adapter)})
  ctx.get=name=>name==='sessions'?{get:id=>['a','b'].includes(id)?{id}:undefined}:undefined
  ctx.tools={register:tool=>tools.set(tool.name,tool)}
  ctx.inject=()=>{}
  ctx.effect=fn=>cleanups.push(fn())
  t.after(()=>{
    cleanups.forEach(fn=>fn())
    if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome
    const path=resolve(directory), inside=relative(resolve(tmpdir()),path)
    assert.ok(inside && !inside.startsWith('..'))
    rmSync(path,{recursive:true,force:true})
  })
  apply(ctx,{})
  for(const id of ['a','b'])await tools.get('remote_services').execute({}, {agent:{session:{id}}})
  assert.equal(stores.length,4);assert.ok(stores.every(store=>store===stores[0]))
  stores[0].verify('host-a','SHA256:first');stores[1].verify('host-b','SHA256:second')
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(directory,'remote-exec/ssh-hosts.json'),'utf8')).hosts),['host-a','host-b'])
  assert.equal(stores[1].verify('host-a','SHA256:changed'),false)
})
