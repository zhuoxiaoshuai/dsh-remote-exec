import test from 'node:test'
import assert from 'node:assert/strict'
import {ClientRequests} from '../src/client/client-requests.ts'
test('closing a form cannot cancel terminal or batch requests; late reply is ignored',async()=>{
  const requests=new ClientRequests(), frames=[]
  const send=text=>frames.push(text)
  const form=requests.request(send,'test-ssh-connection',{},{scope:'form'})
  const batch=requests.request(send,'batch-start')
  const terminal=requests.request(send,'reconnect',{},{scope:'terminal'})
  requests.clear('closed','form')
  assert.equal((await form).error,'closed')
  assert.equal(requests.receive({meta:frames[0].meta,kind:'response',data:{type:'ssh-test-result'}}),false)
  requests.receive({meta:frames[1].meta,kind:'response',data:{type:'batch-result'}})
  requests.receive({meta:frames[2].meta,kind:'response',data:{type:'reconnected',newSession:true}})
  assert.equal((await batch).type,'batch-result');assert.equal((await terminal).newSession,true)
})
test('request broker redacts SSH passwords and preserves server confirmation requirement',async()=>{
  const requests=new ClientRequests();let frame
  const form=requests.request(text=>frame=text,'test-ssh-connection',{},{scope:'form',secret:'private-password'})
  requests.receive({meta:frame.meta,kind:'response',data:{type:'request-error'},error:{code:'FAILED',message:'failure private-password'}})
  assert.equal((await form).error,'failure [已隐藏]')
  const batch=requests.request(text=>frame=text,'batch-start')
  requests.receive({meta:frame.meta,kind:'response',data:{type:'request-error',confirmationRequired:true},error:{code:'FAILED',message:'confirm'}})
  assert.equal((await batch).confirmationRequired,true)
})


test('business metadata stays in params and progress never settles the request',async()=>{
  const requests=new ClientRequests();let invocation
  const pending=requests.request(value=>invocation=value,'files.request',{serviceId:'one',action:'saveText',version:'file-revision',requestId:'business-id',kind:'Deployment'})
  assert.equal(invocation.meta.method,'files.request')
  assert.equal(invocation.params.version,'file-revision')
  assert.equal(invocation.params.requestId,'business-id')
  let settled=false;pending.then(()=>settled=true)
  assert.equal(requests.receive({meta:{...invocation.meta,method:'ssh.test'},kind:'response',data:{}}),false)
  requests.receive({meta:invocation.meta,kind:'progress',data:{message:'writing'}})
  await Promise.resolve();assert.equal(settled,false)
  requests.receive({meta:invocation.meta,kind:'response',data:{type:'files-result',version:'next'}})
  assert.deepEqual(await pending,{type:'files-result',version:'next'})
  assert.equal(requests.receive({meta:invocation.meta,kind:'response',data:{}}),false)
})


test('native directory picker waits past the normal file request timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests = new ClientRequests()
  let frame, result
  const pending = requests.request(text => frame = text, 'local-files-request', { action: 'pickDirectory' })
  pending.then(value => { result = value })
  assert.equal(frame.params.action, 'pickDirectory')
  t.mock.timers.tick(300000)
  await Promise.resolve()
  assert.equal(result, undefined, '选择目录窗口未关闭前不应提前超时')
  t.mock.timers.tick(10000)
  assert.match((await pending).error, /请求等待超时/)
})

test('business validation can settle a malformed progress receipt immediately',async()=>{
  const definition={method:'provider.login',legacyType:'login',responseType:'login-result',progressTypes:['login-started'],validate(){}}
  const requests=new ClientRequests({controlOperations:[definition],interceptReply(reply){reply.error='missing operation id';return 'finish'}})
  let invocation;const pending=requests.request(value=>invocation=value,'provider.login')
  requests.receive({meta:invocation.meta,kind:'progress',data:{type:'login-started'}})
  assert.equal((await pending).error,'missing operation id')
})
