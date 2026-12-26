import test from 'node:test'
import assert from 'node:assert/strict'
import {
  baseRetryBlockReason, canClearSettledTask, filterTransferRows, isTaskAbnormal, taskDirection,
  transferCounts, transferItemName,
} from '../src/client/file-transfer-list.ts'
import { fileErrorSummary, parseFileError } from '../src/client/file-errors.ts'

const task = (patch = {}) => ({
  id: 't', serviceId: 's', phase: 'running', bytes: 0, total: 10, items: [], ...patch,
})

test('transfer counts allow abnormal settled tasks to count as both done and failed', () => {
  const running = task({ id: 'run', phase: 'running' })
  const failed = task({
    id: 'failed', phase: 'settled', outcome: 'failed',
    items: [{ path: '/a', type: 'file', status: 'failed', error: 'FILES_DENIED' }],
  })
  const unknown = task({ id: 'unknown', phase: 'settled', outcome: 'unknown', items: [{ path: '/b', type: 'file', status: 'unknown' }] })
  const succeeded = task({ id: 'ok', phase: 'settled', outcome: 'succeeded', items: [{ path: '/c', type: 'file', status: 'succeeded' }] })
  const pending = [
    { key: 'p1', targetPath: '/', phase: 'preparing' },
    { key: 'p2', targetPath: '/', phase: 'failed', error: 'NOPE' },
  ]
  assert.equal(isTaskAbnormal(running), false)
  assert.equal(isTaskAbnormal(failed), true)
  assert.equal(isTaskAbnormal(unknown), true)
  assert.equal(isTaskAbnormal(succeeded), false)
  const tasks = [running, failed, unknown, succeeded]
  assert.deepEqual(transferCounts(tasks, pending), { all: 6, active: 2, failed: 3, done: 3 })
  assert.deepEqual(filterTransferRows(tasks, pending, 'active'), { tasks: [running], pending: [pending[0]] })
  assert.deepEqual(filterTransferRows(tasks, pending, 'failed').tasks.map(row => row.id), ['failed', 'unknown'])
  assert.deepEqual(filterTransferRows(tasks, pending, 'failed').pending.map(row => row.key), ['p2'])
  assert.deepEqual(filterTransferRows(tasks, pending, 'done'), { tasks: [failed, unknown, succeeded], pending: [] })
  assert.equal(canClearSettledTask(failed), false)
  assert.equal(canClearSettledTask(unknown), false)
  assert.equal(canClearSettledTask(succeeded), true)
  assert.equal(canClearSettledTask(running), false)
})

test('retry blocking follows the service retry constraints', () => {
  assert.equal(baseRetryBlockReason(task()), '任务尚未结束')
  assert.equal(baseRetryBlockReason(task({ phase: 'settled', outcome: 'succeeded', items: [{ path: '/a', status: 'succeeded' }] })), '任务没有可重试的失败项')
  assert.equal(baseRetryBlockReason(task({ phase: 'settled', outcome: 'failed', items: [{ path: '/a', status: 'unknown' }] })), '结果未知，不能直接重试')
  assert.equal(baseRetryBlockReason(task({ phase: 'settled', outcome: 'failed', itemsTruncated: true, items: [{ path: '/a', status: 'failed' }] })), '任务条目未完整返回，需要重新发起')
  assert.equal(baseRetryBlockReason(task({ phase: 'settled', outcome: 'failed', items: [{ path: '/a', status: 'succeeded' }] })), '没有可重试的失败项')
  assert.equal(baseRetryBlockReason(task({ phase: 'settled', outcome: 'failed', items: [{ path: '/a', status: 'failed' }] })), undefined)
})

test('transfer directions and item names derive from task metadata with request fallbacks', () => {
  assert.equal(taskDirection({ request: { action: 'prepareUpload' } }), 'upload')
  assert.equal(taskDirection({ request: { action: 'prepareDownload' } }), 'download')
  assert.equal(taskDirection({ request: { action: 'delete' } }), 'other')
  assert.equal(taskDirection({ request: { action: 'prepareUpload' } }, { direction: 'download' }), 'download')
  const upload = { request: { action: 'prepareUpload', path: '/var/log' }, items: [] }
  assert.equal(transferItemName(upload, { path: '/var/log/nginx/app.log' }, { direction: 'upload', target: '/var/log/nginx' }), 'app.log')
  assert.equal(transferItemName(upload, { path: '/elsewhere/app.log' }, { direction: 'upload', target: '/var/log/nginx' }), '/elsewhere/app.log')
  assert.equal(transferItemName({ request: { action: 'prepareDownload', path: '/etc/nginx/nginx.conf' }, items: [] }, { path: '/etc/nginx/nginx.conf' }), 'nginx.conf')
  assert.equal(transferItemName({ request: { action: 'delete' } }, { path: '/tmp/a' }), '/tmp/a')
})

test('error parser keeps raw text while separating an error code chip', () => {
  assert.equal(fileErrorSummary('FILES_DENIED: raw detail'), fileErrorSummary('FILES_DENIED: raw detail'))
  assert.notEqual(fileErrorSummary('FILES_DENIED: raw detail'), 'FILES_DENIED: raw detail')
  assert.equal(fileErrorSummary('本地中文错误'), '本地中文错误')
  assert.deepEqual(parseFileError('FILE_PERMISSION_DENIED: 没有权限访问该目录或文件'), { code: 'FILE_PERMISSION_DENIED', body: '没有权限访问该目录或文件' })
  assert.deepEqual(parseFileError('FILE_ABORTED'), { code: 'FILE_ABORTED', body: 'FILE_ABORTED' })
  assert.deepEqual(parseFileError('传输已取消'), { body: '传输已取消' })
  assert.deepEqual(parseFileError(undefined), { body: '未返回错误详情' })
})