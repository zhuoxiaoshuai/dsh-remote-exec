import assert from 'node:assert/strict'
import test from 'node:test'
import { FIT_RETRY_LIMIT, fitWhenReady, retryFitWhenReady } from '../src/client/terminal-fit.ts'

function probe(steps) {
  const calls = { propose: 0, fit: 0 }
  return {
    calls,
    proposeDimensions() {
      const step = steps[Math.min(calls.propose, steps.length - 1)]
      calls.propose += 1
      return step
    },
    fit() { calls.fit += 1 },
  }
}

test('should not fit when xterm character geometry is not ready', () => {
  for (const step of [undefined, { cols: Number.NaN, rows: 24 }, { cols: 80, rows: 0 }, { cols: -1, rows: 24 }]) {
    const target = probe([step])
    assert.equal(fitWhenReady(target), false)
    assert.equal(target.calls.fit, 0)
  }
})

test('should retry the first fit until dimensions are available and report readiness once', () => {
  const target = probe([undefined, { cols: 100, rows: 30 }])
  const frames = []
  let ready = 0
  const handle = retryFitWhenReady(
    target,
    run => { frames.push(run); return frames.length },
    () => {},
    () => { ready += 1 },
  )
  assert.ok(handle, 'still waiting for layout must return a cancellable handle')
  assert.equal(target.calls.fit, 0)
  frames.shift()()
  assert.equal(target.calls.fit, 1)
  assert.equal(ready, 1)
  assert.equal(target.calls.propose, 2)
})

test('should stop retrying after the bounded budget instead of polling forever', () => {
  const target = probe([undefined])
  let scheduled = 0
  const handle = retryFitWhenReady(target, run => { scheduled += 1; run(); return scheduled }, () => {})
  assert.equal(handle, undefined, 'budget exhaustion must end the retry chain')
  assert.equal(scheduled, FIT_RETRY_LIMIT)
  assert.equal(target.calls.fit, 0)
  assert.equal(target.calls.propose, FIT_RETRY_LIMIT + 1)
})

test('should cancel a pending retry without fitting', () => {
  const target = probe([undefined, { cols: 90, rows: 25 }])
  const frames = []
  const handle = retryFitWhenReady(target, run => { frames.push(run); return frames.length }, () => {})
  handle.cancel()
  for (const run of frames) run()
  assert.equal(target.calls.fit, 0)
})
