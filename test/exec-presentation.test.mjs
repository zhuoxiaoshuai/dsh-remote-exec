import test from 'node:test'
import assert from 'node:assert/strict'
import { execCallView, execMeta, execResultView } from '../src/exec-presentation.ts'

test('execCallView titles a terminal card with the command and describes the purpose', () => {
  const view = execCallView({ command: 'systemctl status nginx', purpose: '查 nginx 状态' })
  assert.equal(view.card, 'terminal')
  assert.equal(view.title, 'systemctl status nginx')
  assert.equal(view.description, '查 nginx 状态')
  assert.equal(view.cwd, undefined)
})

test('execCallView keeps heredocs to one title line', () => {
  const view = execCallView({ command: 'cat <<EOF\nline one\nline two\nEOF', purpose: '写配置' })
  assert.equal(view.title, 'cat <<EOF')
})

test('execCallView falls back to text for interactive input, and declines without a command', () => {
  assert.equal(execCallView({ text: 'y' }).title, 'y')
  assert.equal(execCallView({ command: 'y'.repeat(400) }).title.length, 160)
  assert.equal(execCallView({ service: 'current' }), undefined)
  assert.equal(execCallView(null), undefined)
})

test('execMeta keeps only the four fields a card needs', () => {
  const meta = execMeta({}, JSON.stringify({ ok: true, sent: true, layer: 'run', exitCode: 0, output: 'done' }))
  assert.deepEqual(meta, { ok: true, output: 'done', exitCode: 0 })
})

test('execMeta records a non-zero exit code and truncation without the error text', () => {
  const meta = execMeta({}, JSON.stringify({ ok: false, exitCode: 2, output: 'boom', truncated: true, error: 'long stack', instruction: 'retry' }))
  assert.equal(meta.ok, false)
  assert.equal(meta.exitCode, 2)
  assert.equal(meta.truncated, true)
  assert.equal('error' in meta, false)
  assert.equal('instruction' in meta, false)
})

test('execMeta caps the retained output and degrades to an empty projection', () => {
  const meta = execMeta({}, JSON.stringify({ ok: true, output: 'x'.repeat(5000) }))
  assert.equal(meta.output.length, 2000)
  // presentationMeta 契约不允许 undefined：拿不到回执时给空对象，卡片退回通用样式。
  assert.deepEqual(execMeta({}, 'not json'), {})
  assert.deepEqual(execMeta({}, '[1,2,3]'), {})
  assert.deepEqual(execMeta({}, { ok: true }), {})
})

test('execResultView reads its own projection and declines when the call never ran', () => {
  const view = execResultView({}, { content: [], isError: false, meta: { ok: true, output: 'active', exitCode: 0 } })
  assert.equal(view.card, 'terminal')
  assert.equal(view.output, 'active')
  assert.equal(view.exitCode, 0)
  // 未下发 / 被策略拒 / 需人接管：没有 meta，交给通用卡片呈现错误文本。
  assert.equal(execResultView({}, { content: [], isError: true }), undefined)
  assert.equal(execResultView({}, { content: [], isError: false, meta: { ok: true } }), undefined)
})

test('presentation projections are pure: identical input yields identical output', () => {
  const args = { command: 'ls -la', purpose: '看目录' }
  const value = JSON.stringify({ ok: true, exitCode: 0, output: 'total 0' })
  assert.deepEqual(execCallView(args), execCallView(args))
  assert.deepEqual(execMeta(args, value), execMeta(args, value))
  assert.deepEqual(
    execResultView(args, { content: [], isError: false, meta: { ok: true, exitCode: 0 } }),
    execResultView(args, { content: [], isError: false, meta: { ok: true, exitCode: 0 } }),
  )
})
