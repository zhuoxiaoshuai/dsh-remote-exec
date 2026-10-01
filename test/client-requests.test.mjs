import test from 'node:test'
import assert from 'node:assert/strict'
import {ClientRequests} from '../src/client/client-requests.ts'
test('closing a form cannot cancel terminal or batch requests; late reply is ignored',async()=>{
  const requests=new ClientRequests(), frames=[]
  const send=text=>frames.push(JSON.parse(text))
  const form=requests.request(send,'test-ssh-connection',{},{scope:'form'})
  const batch=requests.request(send,'batch-start')
  const terminal=requests.request(send,'reconnect',{},{scope:'terminal'})
  requests.clear('closed','form')
  assert.equal((await form).error,'closed')
  assert.equal(requests.receive({type:'ssh-test-result',requestId:frames[0].requestId}),false)
  requests.receive({type:'batch-result',requestId:frames[1].requestId})
  requests.receive({type:'reconnected',requestId:frames[2].requestId,newSession:true})
  assert.equal((await batch).type,'batch-result');assert.equal((await terminal).newSession,true)
})
test('request broker redacts SSH passwords and preserves server confirmation requirement',async()=>{
  const requests=new ClientRequests();let frame
  const form=requests.request(text=>frame=JSON.parse(text),'test-ssh-connection',{},{scope:'form',secret:'private-password'})
  requests.receive({type:'request-error',requestId:frame.requestId,message:'failure private-password'})
  assert.equal((await form).error,'failure [已隐藏]')
  const batch=requests.request(text=>frame=JSON.parse(text),'batch-start')
  requests.receive({type:'request-error',requestId:frame.requestId,message:'confirm',confirmationRequired:true})
  assert.equal((await batch).confirmationRequired,true)
})
