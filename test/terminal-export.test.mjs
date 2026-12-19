import assert from 'node:assert/strict'
import test from 'node:test'
import { downloadTextFile, serializeTerminalBuffer, terminalExportFileName } from '../src/client/terminal-export.ts'

test('serializeTerminalBuffer joins lines and trims trailing blank lines', () => {
  const lines = ['$ uptime', ' 10:00 up 3 days', '', '', '']
  const buffer = { length: lines.length, getLine: index => index < lines.length ? { translateToString: (trimRight = false) => trimRight ? lines[index].replace(/\s+$/, '') : lines[index] } : undefined }
  assert.equal(serializeTerminalBuffer(buffer), '$ uptime\n 10:00 up 3 days')
  assert.equal(serializeTerminalBuffer(undefined), '')
  assert.equal(serializeTerminalBuffer({ length: 3, getLine: () => undefined }), '')
  assert.equal(serializeTerminalBuffer({ length: 2, getLine: () => ({ translateToString: () => '   ' }) }), '')
})

test('terminalExportFileName sanitizes the terminal name and stamps to the minute', () => {
  assert.equal(terminalExportFileName('prod / redis:1', new Date(2026, 11, 18, 7, 5)), 'terminal-prod-redis-1-20261218-0705.txt')
  assert.equal(terminalExportFileName('  ', new Date(2026, 0, 2, 3, 4)), 'terminal-terminal-20260102-0304.txt')
})

test('downloadTextFile reports failure without throwing outside a browser document', () => {
  assert.equal(downloadTextFile('terminal.txt', 'hello'), false)
})