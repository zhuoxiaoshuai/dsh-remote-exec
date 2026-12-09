/**
 * remote_log 走真实工具入口：回执必须守住 2 KB 预算，且不能把 operation 这类执行记录展开。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'
import { fakeSession } from './helpers/session.mjs'

const agent = { id: 'host-agent' }

function fixture(t, { output, serviceId = 'a' } = {}) {
  const ctx = {
    emit() {},
    get() { return { async request() { return 'allowed-once' } } },
    tools: { register() {} },
  }
  const adapter = {
    kind: 'result',
    async connect() { return fakeSession(async () => ({ output, exitCode: 0 })) },
  }
  const service = new RemoteExecService(ctx, { adapters: [adapter] })
  service.ensureState({ id: serviceId, endpoint: serviceId, adapter: 'result' })
  t.after(() => service.dispose())
  return createToolHandlers(ctx, service, compileCommandPolicy())
}

test('should mark samplesTruncated and report the actual shown count when the budget drops samples', async t => {
  const serviceId = `svc-${'x'.repeat(896)}`
  const path = `/${'y'.repeat(177)}`
  const line = '数据库写入失败：连接中断，结果未知'.repeat(18).slice(0, 300)
  const output = ['__DSH_LOGMETA__5__', ...Array.from({ length: 5 }, () => line)].join('\r\n')
  const tools = fixture(t, { output, serviceId })

  const result = await tools.remote_log({ serviceId, path }, { agent })
  assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= 2_048)
  // 预算裁掉了样本，就必须标 truncated，否则调用方会以为「就这几条」。
  assert.equal(result.samplesTruncated, true)
  const shown = Number(/前 (\d+) 条/.exec(result.instruction)?.[1])
  assert.equal(shown, result.samples.length)
  assert.ok(result.samples.length < 5)
})

test('should clamp an oversized serviceId when dropping samples and hints is still not enough', async t => {
  const serviceId = 'z'.repeat(2_000)
  const path = `/${'y'.repeat(177)}`
  const line = '数据库写入失败：连接中断，结果未知'.repeat(18).slice(0, 300)
  const output = ['__DSH_LOGMETA__5__', ...Array.from({ length: 5 }, () => line)].join('\r\n')
  const tools = fixture(t, { output, serviceId })

  const result = await tools.remote_log({ serviceId, path }, { agent })
  // 只裁样本和提示挡不住 2000 字符的 serviceId，最终必须夹标识本身。
  assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= 2_048)
  assert.ok(Buffer.byteLength(String(result.serviceId), 'utf8') <= 200)
})

test('should keep the receipt under 2 KB with a long serviceId, a long path and a 200-char purpose', async t => {
  const serviceId = `svc-${'x'.repeat(96)}`
  const path = `/${'y'.repeat(177)}`
  const purpose = 'p'.repeat(200)
  // 5 条 300 个中文字符的样本：按字符裁剪时单是样本就 4.5 KB。
  const line = '数据库写入失败：连接中断，结果未知'.repeat(18).slice(0, 300)
  const output = ['__DSH_LOGMETA__5__', ...Array.from({ length: 5 }, () => line)].join('\r\n')
  const tools = fixture(t, { output, serviceId })

  const result = await tools.remote_log({ serviceId, path, purpose }, { agent })
  const bytes = Buffer.byteLength(JSON.stringify(result), 'utf8')
  assert.ok(bytes <= 2_048, `receipt ${bytes}`)
  // operation 一次就 700–900 字节，绝不能跟着回执一起进上下文。
  assert.equal('operation' in result, false)
  assert.equal(result.matches, 5)
  assert.ok(result.samples.length >= 1)
  for (const sample of result.samples) assert.ok(Buffer.byteLength(sample, 'utf8') <= 200)
})
