import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { OperationPanel } from '../src/client/operation-panel.ts'
import { CommandBlock, OutputBlock } from '../src/client/workspace-ui.ts'
import {
  connectionOptions, defaultRecordFilters, durationText, filterRecords, kindLabel, operatorCounts, outputText, recordMatchExcerpt,
  recordOperator, recordStats, recordStatus, recordTitle, serviceInfo, timeText,
} from '../src/client/operation-view.ts'

const base = {
  id: 'run-1', actorKey: 'host:agent:task-1', entrypoint: 'agent', requestKey: 'req-1', serviceId: 'ssh-a', generation: 2,
  targetRevision: 1, kind: 'exec', purpose: '检查磁盘', commandPreview: 'df -h /', id2: undefined, conversationId: 'c',
  parameterDigest: 'digest', revision: 4, phase: 'settled', dispatch: 'started', createdAt: '2026-10-05T00:00:00Z',
  settledAt: '2026-10-05T00:00:02Z', outcome: 'succeeded', exitCode: 0, outputPreview: 'server ok', persistence: 'saved',
}

test('operation view derives operator, status, title and output text', () => {
  assert.equal(recordOperator({ actorKey: 'user' }), 'human')
  assert.equal(recordOperator({ actorKey: 'host:user' }), 'human')
  assert.equal(recordOperator({ actorKey: 'host:agent:task-1' }), 'ai')
  assert.equal(recordOperator({ actorKey: undefined }), 'unknown')
  assert.deepEqual(recordStatus({ phase: 'settled', outcome: 'succeeded' }), { tone: 'ok', label: '成功', group: 'ok' })
  assert.deepEqual(recordStatus({ phase: 'settled', outcome: 'failed' }), { tone: 'bad', label: '失败', group: 'bad' })
  assert.deepEqual(recordStatus({ phase: 'settled', outcome: 'unknown' }), { tone: 'unknown', label: '结果未知', group: 'unknown' })
  assert.equal(recordStatus({ phase: 'running' }).tone, 'run')
  assert.equal(recordStatus({ phase: 'awaitingApproval' }).label, '等待审批')
  assert.equal(kindLabel('exec'), '终端命令')
  assert.equal(recordTitle({ purpose: '自定义', kind: 'exec' }), '自定义')
  assert.equal(recordTitle({ kind: 'file.upload' }), '上传文件')
  assert.equal(outputText({ outputPreview: 'preview', reason: 'fallback' }), 'preview')
  assert.equal(outputText({ reason: 'fallback' }), 'fallback')
  assert.equal(durationText({ createdAt: '2026-10-05T00:00:00Z', settledAt: '2026-10-05T00:00:02Z' }), '2.0s')
  assert.equal(timeText(undefined), '—')
})

test('operation view filters by operator, outcome, connection, range and query without losing counts', () => {
  const services = [
    { id: 'ssh-a', name: 'nacos', type: 'ssh', status: 'online', user: 'ops', host: '10.0.0.1', port: 22 },
    { id: 'docker-b', name: 'redis', type: 'docker', status: 'online', engine: true, containerName: 'redis-main' },
  ]
  const records = [
    base,
    { ...base, id: 'run-2', actorKey: 'user', serviceId: 'docker-b', purpose: '清理缓存', commandPreview: 'redis-cli flushdb', outcome: 'failed', exitCode: 1, outputPreview: 'denied', createdAt: '2026-10-06T00:00:00Z', settledAt: '2026-10-06T00:05:00Z' },
    { ...base, id: 'run-3', actorKey: 'user', serviceId: 'ssh-a', purpose: '等待审批', kind: 'file.upload', commandPreview: undefined, phase: 'awaitingApproval', outcome: undefined, outputPreview: undefined, createdAt: '2026-10-07T00:00:00Z', settledAt: undefined },
  ]
  const now = Date.parse('2026-10-07T12:00:00Z')
  assert.deepEqual(filterRecords(records, services, defaultRecordFilters, now).map(row => row.id), ['run-3', 'run-2', 'run-1'])
  assert.deepEqual(filterRecords(records, services, { ...defaultRecordFilters, operator: 'ai' }, now).map(row => row.id), ['run-1'])
  assert.deepEqual(filterRecords(records, services, { ...defaultRecordFilters, outcome: 'bad' }, now).map(row => row.id), ['run-2'])
  assert.deepEqual(filterRecords(records, services, { ...defaultRecordFilters, connection: 'docker-b' }, now).map(row => row.id), ['run-2'])
  assert.deepEqual(filterRecords(records, services, { ...defaultRecordFilters, range: '24h' }, now).map(row => row.id), ['run-3'])
  assert.deepEqual(filterRecords(records, services, { ...defaultRecordFilters, query: 'flushdb' }, now).map(row => row.id), ['run-2'])
  assert.deepEqual(operatorCounts(records, services, defaultRecordFilters, now), { all: 3, ai: 1, human: 2 })
  assert.deepEqual(recordStats(filterRecords(records, services, defaultRecordFilters, now)), { total: 3, ok: 1, bad: 1, unknown: 0 })
  assert.deepEqual(connectionOptions(records, services).map(option => option.label), ['nacos · SSH', 'redis · Docker'])
  assert.equal(serviceInfo('docker-b', services).meta, '本机 · redis-main')
  assert.equal(serviceInfo('ssh-a', services).meta, 'ops@10.0.0.1:22')
  assert.equal(serviceInfo('missing', services).name, 'missing')
})

test('operation records render collapsed overview cards without command or output until expanded', () => {
  const services = [
    { id: 'ssh-a', name: 'nacos', type: 'ssh', status: 'online', user: 'ops', host: '10.0.0.1', port: 22 },
    { id: 'docker-b', name: 'redis', type: 'docker', status: 'online', engine: true, containerName: 'redis-main' },
  ]
  const markup = renderToStaticMarkup(React.createElement(OperationPanel, {
    connected: true, services, request: async () => ({}), close() {}, records: {
      'run-1': base,
      'run-2': { ...base, id: 'run-2', actorKey: 'user', serviceId: 'docker-b', purpose: '清理缓存', commandPreview: 'redis-cli flushdb', outcome: 'failed', exitCode: 1, outputPreview: 'permission denied' },
      'run-3': { ...base, id: 'run-3', outcome: 'unknown', outputPreview: 'uncertain output' },
    },
  }))
  assert.match(markup, /执行记录/)
  assert.match(markup, /筛选结果 3 次执行/)
  assert.match(markup, /AI 执行/)
  assert.match(markup, /人工执行/)
  assert.match(markup, /data-operator-badge="ai"/)
  assert.match(markup, /data-operator-badge="human"/)
  assert.match(markup, /检查磁盘/)
  assert.match(markup, /清理缓存/)
  assert.match(markup, /请先核实远端状态/)
  assert.equal((markup.match(/data-record-card=/g) || []).length, 3)
  assert.equal((markup.match(/aria-expanded="false"/g) || []).length, 3)
  // 默认收起：不渲染命令块与输出块，也不泄露命令/输出正文。
  assert.doesNotMatch(markup, /data-output-block/)
  assert.doesNotMatch(markup, /class="re-ws-cmd"/)
  assert.doesNotMatch(markup, /df -h \//)
  assert.doesNotMatch(markup, /redis-cli flushdb/)
  assert.doesNotMatch(markup, /server ok/)
  assert.doesNotMatch(markup, /permission denied/)
  assert.doesNotMatch(markup, /重新执行/)
})

test('recordMatchExcerpt prioritizes command, output then reason with flattened context', () => {
  assert.equal(recordMatchExcerpt({ commandPreview: 'echo hit', outputPreview: 'hit', reason: 'hit' }, '  '), undefined)
  assert.deepEqual(recordMatchExcerpt({ commandPreview: 'echo hit', outputPreview: 'output hit', reason: 'why hit' }, 'hit'), {
    field: 'command', label: '命令', text: 'echo hit',
  })
  assert.deepEqual(recordMatchExcerpt({ commandPreview: 'echo no', outputPreview: 'output hit', reason: 'why hit' }, 'hit'), {
    field: 'output', label: '输出', text: 'output hit',
  })
  assert.deepEqual(recordMatchExcerpt({ commandPreview: 'echo no', outputPreview: 'output no', reason: 'why hit' }, 'hit'), {
    field: 'reason', label: '原因', text: 'why hit',
  })
  assert.equal(recordMatchExcerpt({ commandPreview: 'echo no', outputPreview: 'output no' }, 'hit'), undefined)

  const long = recordMatchExcerpt({ outputPreview: `prefix\n${'a'.repeat(40)}Needle${'b'.repeat(40)}` }, 'needle')
  assert.equal(long?.field, 'output')
  assert.ok(long.text.startsWith('…') && long.text.endsWith('…'), '截取上下文时两端加省略号')
  assert.ok(long.text.includes('Needle'))
  assert.ok(!long.text.includes('\n'), '摘要行折叠换行')
  assert.equal(long.text.length, 24 + 'Needle'.length + 24 + 2)
})

test('command and output blocks highlight matches without changing the copied text', () => {
  const command = renderToStaticMarkup(React.createElement(CommandBlock, { command: 'df -h /data', highlight: 'data' }))
  assert.match(command, /<mark data-search-hit="" style="[^"]*color:#f8fafc[^"]*">data<\/mark>/)
  assert.match(command, /title="复制"/)
  const output = renderToStaticMarkup(React.createElement(OutputBlock, { text: 'server ok\ndata ready', highlight: 'data' }))
  assert.match(output, /<mark data-search-hit=""[^>]*>data<\/mark> ready/)
  const plain = renderToStaticMarkup(React.createElement(OutputBlock, { text: 'server ok' }))
  assert.doesNotMatch(plain, /<mark/)
})