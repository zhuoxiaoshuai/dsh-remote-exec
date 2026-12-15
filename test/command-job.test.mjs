import test from 'node:test'
import assert from 'node:assert/strict'
import { startCommandJob } from '../src/command-job.ts'

function capture() {
  let spec
  const jobs = { start(value) { spec = value; return 'job-1' } }
  return { jobs, take: () => spec }
}

const call = { owner: 'agent', callId: 'c1', rootCallId: 'r1' }
const target = { serviceId: 's1', taskId: 't1' }

function run(jobs, work) {
  const handle = startCommandJob({ jobs, call }, target, work)
  assert.equal(handle.jobId, 'job-1')
  assert.equal(handle.state, 'running')
  return handle
}

test('unknown outcome stays failed but says the result is unknown, not a confirmed failure', async () => {
  const { jobs, take } = capture()
  run(jobs, async () => ({ ok: false, outcome: 'unknown', runId: 'run-9', sent: true }))
  const { done } = take().run({ id: 'job-1', updateProgress() {} })
  const status = await done
  assert.equal(status.status, 'failed')
  assert.match(status.detail, /未知/)
  const result = JSON.parse(status.result)
  assert.equal(result.outcome, 'unknown')
  assert.equal(result.runId, 'run-9')
})

test('a throwing exec with unknown outcome keeps the same detail', async () => {
  const { jobs, take } = capture()
  run(jobs, async () => { throw Object.assign(new Error('lost'), { runId: 'run-10', outcome: 'unknown' }) })
  const status = await take().run({ id: 'job-1', updateProgress() {} }).done
  assert.equal(status.status, 'failed')
  assert.match(status.detail, /未知/)
  assert.equal(JSON.parse(status.result).outcome, 'unknown')
})

test('a clean receipt completes and a non-zero exit stays a plain failure', async () => {
  const ok = capture()
  run(ok.jobs, async () => ({ ok: true, outcome: 'succeeded', runId: 'run-1', exitCode: 0 }))
  const completed = await ok.take().run({ id: 'job-1', updateProgress() {} }).done
  assert.equal(completed.status, 'completed')

  const bad = capture()
  run(bad.jobs, async () => ({ ok: false, outcome: 'failed', runId: 'run-2', exitCode: 2 }))
  const failed = await bad.take().run({ id: 'job-1', updateProgress() {} }).done
  assert.equal(failed.status, 'failed')
  assert.match(failed.detail, /退出码/)
})