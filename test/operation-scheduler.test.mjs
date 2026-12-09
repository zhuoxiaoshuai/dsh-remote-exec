import test from 'node:test'
import assert from 'node:assert/strict'
import { OperationScheduler, hostOperationScheduler } from '../src/foundation/operation-scheduler.ts'
import { runBatch } from '../src/batch-execution.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))
test('separate batches share the same Host budget', async () => {
  let active = 0, maximum = 0
  const execute = async () => {
    active++
    maximum = Math.max(maximum, active)
    await tick()
    active--
  }
  await Promise.all(Array.from({ length: 6 }, () => runBatch([1, 2, 3, 4], execute)))
  await tick()
  assert.equal(maximum, 4)
  assert.deepEqual(hostOperationScheduler.snapshot(), { running: 0, queued: 0 })
})
test('same service serializes while other services use free slots', async () => {
  const scheduler = new OperationScheduler(2)
  let release
  const first = scheduler.schedule(() => new Promise(resolve => { release = resolve }), { key: 'service-a' })
  const order = []
  const second = scheduler.schedule(async () => { order.push('a2') }, { key: 'service-a' })
  const third = scheduler.schedule(async () => { order.push('b') }, { key: 'service-b' })
  await tick()
  assert.deepEqual(order, ['b'])
  release()
  await Promise.all([first, second, third])
  assert.deepEqual(order, ['b', 'a2'])
})
test('queued cancellation releases queue capacity and never dispatches', async () => {
  const scheduler = new OperationScheduler(1, 1)
  let release, calls = 0
  const first = scheduler.schedule(() => new Promise(resolve => { release = resolve }))
  await tick()
  const controller = new AbortController()
  const queued = scheduler.schedule(async () => { calls++ }, { signal: controller.signal })
  await assert.rejects(scheduler.schedule(async () => {}), /RESOURCE_LIMIT/)
  controller.abort()
  await queued
  assert.equal(scheduler.snapshot().queued, 0)
  let cancelled = false
  const local = scheduler.schedule(async () => { calls++ }, { isCancelled: () => cancelled })
  cancelled = true
  release()
  await Promise.all([first, local])
  assert.equal(calls, 0)
})
test('failed worker releases slot and permits subsequent work', async () => {
  const scheduler = new OperationScheduler(1)
  const failed = scheduler.schedule(async () => { throw new Error('worker failed') })
  const next = scheduler.schedule(async () => 42)
  await assert.rejects(failed, /worker failed/)
  assert.equal(await next, 42)
})
test('internal composed execution reuses an active permit without nested deadlock', async () => {
  const scheduler = new OperationScheduler(1)
  const result = await scheduler.schedule(async () => scheduler.schedule(async () => 42, { reuseCurrentSlot: true }))
  assert.equal(result, 42)
  await tick()
  assert.deepEqual(scheduler.snapshot(), { running: 0, queued: 0 })
})
test('handoff frees batch permit before awaiting earlier queued service work', async () => {
  const scheduler = new OperationScheduler(1)
  let earlier
  const result = scheduler.schedule(async () => {
    earlier = scheduler.schedule(async () => 1)
    scheduler.handoffCurrentSlot()
    await earlier
    return scheduler.schedule(async () => 2, { reuseCurrentSlot: true })
  })
  assert.equal(await result, 2)
  await tick()
  assert.deepEqual(scheduler.snapshot(), { running: 0, queued: 0 })
})
