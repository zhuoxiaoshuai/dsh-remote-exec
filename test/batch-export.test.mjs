import assert from 'node:assert/strict'
import test from 'node:test'
import { downloadTextFile, exportFileName, formatRecordsExport } from '../src/client/batch-export.ts'

test('formatRecordsExport groups each record with status, exit code and output preview', () => {
  const text = formatRecordsExport([
    { name: 'redis', status: '成功', exitCode: 0, output: 'ok\n' },
    { name: 'nacos', status: '失败', exitCode: 2, output: 'boom' },
    { name: 'loose', status: '未执行', output: '' },
  ])
  assert.equal(text, [
    '== redis（成功 · exit 0） ==\nok\n',
    '== nacos（失败 · exit 2） ==\nboom',
    '== loose（未执行） ==\n（无输出）',
  ].join('\n\n'))
})

test('exportFileName uses local timestamp to the minute', () => {
  assert.equal(exportFileName(new Date(2026, 11, 18, 7, 5)), 'batch-20261218-0705.txt')
})

test('downloadTextFile reports failure without throwing outside a browser document', () => {
  assert.equal(downloadTextFile('batch.txt', 'hello'), false)
})