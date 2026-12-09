import test from 'node:test'
import assert from 'node:assert/strict'
import { RemoteExecService } from '../src/service.ts'
import { createContext } from './helpers/context.mjs'
import { fakeSession } from './helpers/session.mjs'
test('repeated failed new SSH connections never persist and preserve existing terminals', async t => {
  let fail = false, saved = []
  const service = new RemoteExecService(createContext(), { store: { load:()=>[], save: rows=>{ saved=structuredClone(rows) } }, adapters:[{kind:'ssh',async connect(){if(fail)throw new Error('login failed');return fakeSession()}}] })
  t.after(()=>service.dispose())
  const existing=await service.createSsh({host:'fixture.test'})
  fail=true
  for(let i=0;i<3;i++){
    await assert.rejects(service.createSsh({host:'bad.test'}), error=>error.message==='login failed' && !error.serviceId)
    assert.deepEqual(service.list().map(row=>row.id),[existing.id])
    assert.deepEqual(saved.map(row=>row.id),[existing.id])
  }
  await service.close(existing.id)
  await assert.rejects(service.connect(existing.id))
  assert.equal(service.list().length,1)
})
