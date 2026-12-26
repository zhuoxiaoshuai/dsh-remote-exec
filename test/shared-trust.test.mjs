import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve, relative} from 'node:path'
import {apply, inject} from '../src/index.ts'
import {RemoteExecService} from '../src/service.ts'
import {createContext} from './helpers/context.mjs'

test('the host can mount with the connection, web server and tools services', () => {
  // connection.authentication 不能硬注入：dsh 0.2.2-rc.5 的 connection 服务已没有该子服务，
  // 声明不存在的依赖会让 cordis 永远不加载宿主半。需要 connection 时用 ctx.get 读取。
  // approval 由 AI 文件传输审批直接读 ctx 属性；命令与终端输入不再经过审批。
  assert.deepEqual([...inject].sort(), ['approval', 'connection', 'tools', 'webServer'])
})

test('production conversation services share one host trust store',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'dsh-shared-trust-')), oldHome=process.env.DSH_HOME
  process.env.DSH_HOME=directory
  const stores=[], tools=new Map(), cleanups=[], ctx=createContext()
  const original=RemoteExecService.prototype.registerAdapter
  t.mock.method(RemoteExecService.prototype,'registerAdapter',function(adapter){stores.push(this.sshTrust);return original.call(this,adapter)})
  ctx.get=()=>undefined
  ctx.tools={register:tool=>{tools.set(tool.name,tool);return ()=>tools.delete(tool.name)},definitions:()=>[...tools.values()]}
  ctx.inject=()=>{}
  ctx.effect=fn=>cleanups.push(fn())
  t.after(async()=>{
    for(const fn of cleanups)await fn()
    if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome
    const path=resolve(directory), inside=relative(resolve(tmpdir()),path)
    assert.ok(inside && !inside.startsWith('..'))
    rmSync(path,{recursive:true,force:true})
  })
  apply(ctx,{})
  for(const id of ['a','b'])await tools.get('remote_services').execute({}, {agent:{session:{id}}})
  assert.equal(stores.length,2);assert.ok(stores.every(store=>store===stores[0]))
  stores[0].verify('host-a','SHA256:first');stores[1].verify('host-b','SHA256:second')
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(directory,'remote-exec/ssh-hosts.json'),'utf8')).hosts),['host-a','host-b'])
  assert.equal(stores[1].verify('host-a','SHA256:changed'),false)
})
