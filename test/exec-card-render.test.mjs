import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ExecToolCard } from '../src/client/exec-card.ts'

const render = block => renderToStaticMarkup(React.createElement(ExecToolCard, { block }))

test('renders the command, target, duration, status and output of a settled call', () => {
  const html = render({
    phase: 'result',
    args: { command: 'ls -la /', purpose: '查看测试终端根目录文件' },
    meta: { ok: true, exitCode: 0, output: 'total 80\ndrwxr-xr-x 1 root root', target: '测试终端 · root@127.0.0.1', durationMs: 1240 },
  })
  assert.match(html, /\$ /)
  assert.match(html, /ls -la \//)
  assert.match(html, /1\.2s/)
  assert.match(html, /退出 0/)
  assert.match(html, /total 80/)
  assert.match(html, /root@127\.0\.0\.1/)
})

test('renders when the settled node carries args only as raw JSON', () => {
  // 宿主可能把解析后的 args 留成空对象，参数在 call.argsRaw 里。
  const html = render({
    phase: 'result',
    args: {},
    call: { argsRaw: '{"command":"df -h","purpose":"看磁盘"}' },
    meta: { ok: false, exitCode: 1, output: '/dev/root 100%' },
  })
  assert.match(html, /df -h/)
  assert.match(html, /退出 1/)
  assert.match(html, /\/dev\/root 100%/)
})

test('never renders an empty row when arguments cannot be parsed', () => {
  // keyed slot 命中即替换宿主通用行，返回空等于把这一行删掉。
  const html = render({ phase: 'result', meta: { ok: true, exitCode: 0 } })
  assert.match(html, /remote_exec/)
  assert.notEqual(html.replace(/<[^>]*>/g, '').trim(), '')
})

test('a failed call opens its output by default instead of hiding it behind 6 lines', () => {
  const lines = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join('\n')
  const html = render({
    phase: 'result',
    args: { command: 'nonexistent-cmd-abc' },
    meta: { ok: false, exitCode: 127, output: lines },
  })
  assert.match(html, /line 12/)
  assert.match(html, /收起/)
  assert.doesNotMatch(html, /展开其余/)
})

test('a successful long output stays folded with a count', () => {
  const lines = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join('\n')
  const html = render({
    phase: 'result',
    args: { command: 'seq 1 12' },
    meta: { ok: true, exitCode: 0, output: lines },
  })
  assert.match(html, /展开其余 6 行/)
  assert.doesNotMatch(html, /line 12/)
})
