import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {ConnectionRepair,connectionRepairCredentials} from '../src/client/connection-repair.ts'

test('jump-only repair leaves the target credential untouched and presents both hop inputs',()=>{
  assert.deepEqual(connectionRepairCredentials('','jump-secret'),{jumpCredential:'jump-secret'})
  assert.deepEqual(connectionRepairCredentials('target-secret','jump-secret'),{password:'target-secret',jumpCredential:'jump-secret'})
  const html=renderToStaticMarkup(React.createElement(ConnectionRepair,{row:{id:'ssh',type:'ssh',authKind:'publickey',jump:{host:'jump.test',user:'admin',authKind:'keyboard-interactive'}},connected:true,close(){},request:async()=>({})}))
  assert.match(html,/目标服务器私钥口令/)
  assert.match(html,/跳板 admin@jump.test:22 交互口令/)
  assert.match(html,/跳板恢复连接口令/)
})
