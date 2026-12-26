import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createFileZip, assertDistinctPaths, localFilePath } from '../src/client/file-zip.ts'
import { collectDirectory, completeDirectory, directorySink, transferFile, FILE_CHUNK } from '../src/client/file-transfer.ts'
import { editorSaveText, fileName, requireSuccessfulSave, fileErrorSummary, rejectTicketQuietly, abandonUpload, mergeTaskPage, releaseTaskRefs, discardTaskRefs, trimSettledTasks, taskLabel, modeText, canAccess, canModify, nameColor, displaySize, visibleRows, visibleEntry, reconcileDirectoryState, SETTLED_TASK_LIMIT } from '../src/client/files-panel.ts'
import { FilesWorkspace } from '../src/client/files-workspace.ts'
import { colors } from '../src/client/theme.ts'
import { errorSummary, Feedback } from '../src/client/ui.ts'
import { fileKind } from '../src/client/file-kind.ts'
import { DEFAULT_FILE_SORT, nextSort, sortEntries } from '../src/client/file-sort.ts'
import { shellQuote, terminalCdCommand } from '../src/client/file-terminal.ts'
import { FileKindIcon, iconMask } from '../src/client/icons/index.ts'
import { ICON_DEFAULT_MASK, ICON_MASKS } from '../src/client/icons/generated.ts'
import { FileEntryRow } from '../src/client/file-row.ts'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
globalThis.__DSH_TRANSPORT__ = { streamBaseUrl: 'http://localhost:1234' }

test('bounded stored ZIP preserves UTF8 names, binary bytes, empty files and directories', async () => {
  const entries = [{ path: '中文/empty', data: new Uint8Array(), directory: true }, { path: '中文/a.bin', data: new Uint8Array([0, 255, 1]) }, { path: 'zero', data: new Uint8Array() }]
  const bytes = new Uint8Array(await createFileZip(entries).arrayBuffer()), view = new DataView(bytes.buffer)
  assert.equal(view.getUint32(0, true), 0x04034b50)
  assert.equal(view.getUint16(6, true), 0x800)
  const length = view.getUint16(26, true)
  assert.equal(new TextDecoder().decode(bytes.slice(30, 30 + length)), '中文/empty/')
  const second = 30 + length
  assert.deepEqual(bytes.slice(second + 30 + view.getUint16(second + 26, true), second + 30 + view.getUint16(second + 26, true) + 3), new Uint8Array([0, 255, 1]))
  assert.equal(view.getUint32(bytes.length - 22, true), 0x06054b50)
  assert.equal(view.getUint16(bytes.length - 12, true), 3)
  assert.throws(() => createFileZip(entries, 20), /64 MiB/)
})

test('local destination rejects traversal, reserved names and case collisions', () => {
  for (const path of ['../escape', '/root', 'a\\b', 'x/CON.txt', 'trailing.', 'x/a:b', 'x//y']) assert.throws(() => localFilePath(path))
  assert.throws(() => assertDistinctPaths(['a/FILE', 'a/file']), /冲突/)
  assert.equal(localFilePath("正常/space and 'quote'"), "正常/space and 'quote'")
})

test('directory selection preserves an empty directory and relative file structure', async () => {
  const empty = { kind: 'directory', name: 'empty', async *values() {} }
  const root = { kind: 'directory', name: 'root', async *values() { yield empty; yield { kind: 'file', name: '零.txt', getFile: async () => new File([], '零.txt') } } }
  assert.deepEqual((await collectDirectory(root)).map(({ file, ...row }) => row), [{ path: 'root', type: 'directory', size: 0 }, { path: 'root/empty', type: 'directory', size: 0 }, { path: 'root/零.txt', type: 'file', size: 0 }])
})

test('empty directory task acknowledgement follows creation and reports creation failure', async () => {
  const calls = []
  await completeDirectory(async () => { calls.push('created') }, async status => { calls.push(status) })
  assert.deepEqual(calls, ['created', 'succeeded'])
  await assert.rejects(completeDirectory(async () => { throw new Error('permission denied') }, async (status, error) => { calls.push([status, error]) }), /permission denied/)
  assert.deepEqual(calls[2], ['failed', 'permission denied'])
})

test('editor preserves BOM and original CRLF including mixed separator positions', () => {
  assert.equal(editorSaveText('first\nsecond\n', '\ufefffirst\r\nsecond\r\n'), '\ufefffirst\r\nsecond\r\n')
  assert.equal(editorSaveText('a\nb\nc', 'a\r\nb\nc'), 'a\r\nb\nc')
})

test('editor refresh requires successful receipt so failed or unknown saves retain the buffer', () => {
  assert.doesNotThrow(() => requireSuccessfulSave({ outcome: 'succeeded', items: [] }))
  assert.throws(() => requireSuccessfulSave({ outcome: 'failed', items: [{ error: 'FILE_CONFLICT' }] }), /FILE_CONFLICT/)
  assert.throws(() => requireSuccessfulSave({ outcome: 'unknown', items: [] }), /编辑内容已保留/)
  assert.throws(() => requireSuccessfulSave(undefined), /编辑内容已保留/)
})

test('mkdir and rename prompts accept only a single basename', () => {
  for (const value of ['.', '..', 'a/b', 'a\\b', '\0']) assert.throws(() => fileName(value))
  assert.equal(fileName("正常 'file'"), "正常 'file'")
})

test('upload sends one bounded chunk and waits for its acknowledgement', async () => {
  let socket, sent = [], resolved = false
  const ticket = { id: 'ticket', taskId: 'task', path: '/a', direction: 'upload', size: FILE_CHUNK + 3, expiresAt: Date.now() + 10000 }
  const transfer = transferFile('conversation', ticket, { file: new Blob([new Uint8Array(FILE_CHUNK + 3)]), createSocket: url => {
    assert.equal(new URL(url).pathname, '/plugins/remote-exec/files')
    assert.equal(new URL(url).searchParams.get('ticket'), 'ticket')
    return socket = { send: data => sent.push(data), close() {} }
  } }).then(() => { resolved = true })
  socket.onmessage({ data: JSON.stringify({ type: 'ready' }) })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(sent.length, 1); assert.equal(sent[0].byteLength, FILE_CHUNK)
  socket.onmessage({ data: JSON.stringify({ type: 'ack' }) })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(sent.length, 2); assert.equal(sent[1].byteLength, 3)
  socket.onmessage({ data: JSON.stringify({ type: 'ack' }) })
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual(JSON.parse(sent[2]), { type: 'end' }); assert.equal(resolved, false)
  socket.onmessage({ data: JSON.stringify({ type: 'complete' }) }); await transfer
})

test('download acknowledgement follows completion of the sink write', async () => {
  let socket, release, sent = []
  const blocked = new Promise(resolve => { release = resolve })
  const transfer = transferFile('c', { id: 't', taskId: 'task', path: '/a', direction: 'download', size: 1, expiresAt: Date.now() + 10000 }, { write: () => blocked, createSocket: () => socket = { send: data => sent.push(JSON.parse(data)), close() {} } })
  socket.onmessage({ data: new Uint8Array([1]).buffer })
  await new Promise(resolve => setTimeout(resolve, 5)); assert.equal(sent.length, 0)
  release(); await new Promise(resolve => setTimeout(resolve, 5)); assert.deepEqual(sent, [{ type: 'ack' }])
  socket.onmessage({ data: JSON.stringify({ type: 'end' }) }); await transfer
  assert.deepEqual(sent[1], { type: 'complete' })
})

test('download completion waits for durable sink close and reports close failures', async () => {
  let socket, release, sent = []
  const blocked = new Promise(resolve => { release = resolve })
  const transfer = transferFile('c', { id: 't', taskId: 'task', path: '/zero', direction: 'download', size: 0, expiresAt: Date.now() + 10000 }, { write: async () => {}, complete: () => blocked.then(() => { throw new Error('disk full') }), createSocket: () => socket = { send: data => sent.push(JSON.parse(data)), close() {} } })
  socket.onmessage({ data: JSON.stringify({ type: 'end' }) })
  await new Promise(resolve => setTimeout(resolve, 5)); assert.equal(sent.length, 0)
  release(); await assert.rejects(transfer, /disk full/); assert.equal(sent.length, 0)
})

test('directory writer refuses silent overwrites of existing local files', async () => {
  let created = false
  const root = { getFileHandle: async (name, options) => { if (options?.create) created = true; return { name } } }
  await assert.rejects(directorySink(root, 'existing'), /已存在/)
  assert.equal(created, false)
  await directorySink(root, 'existing', () => true)
  assert.equal(created, true)
})

test('download rejects an oversized binary frame before touching the sink', async () => {
  let socket, touched = false
  const transfer = transferFile('c', { id: 't', taskId: 'task', path: '/a', direction: 'download', size: FILE_CHUNK + 1, expiresAt: Date.now() + 10000 }, { write: async () => { touched = true }, createSocket: () => socket = { send() {}, close() {} } })
  socket.onmessage({ data: new Uint8Array(FILE_CHUNK + 1).buffer })
  await assert.rejects(transfer, /大小不匹配/); assert.equal(touched, false)
})

test('a truncated download is rejected and never acknowledged as complete', async () => {
  let socket, sent = []
  const transfer = transferFile('c', { id: 't', taskId: 'task', path: '/a', direction: 'download', size: 2, expiresAt: Date.now() + 10000 }, { write: async () => {}, createSocket: () => socket = { send: data => sent.push(JSON.parse(data)), close() {} } })
  socket.onmessage({ data: new Uint8Array([1]).buffer })
  await new Promise(resolve => setTimeout(resolve, 5))
  socket.onmessage({ data: JSON.stringify({ type: 'end' }) })
  await assert.rejects(transfer, /文件下载不完整/)
  assert.equal(sent.some(message => message.type === 'complete'), false)
})

test('file panel exposes local and remote panes with transfer-focused controls', () => {
  const markup = renderToStaticMarkup(React.createElement(FilesWorkspace, { services: [{ id: 's' }], activeServiceId: 's', visible: true, connected: true, request: async () => ({}) }))
  for (const label of ['本地文件', '远程路径', '新建目录', '刷新', '权限', '传输列表', '暂无传输任务']) assert.ok(markup.includes(label))
  for (const removed of ['上传文件', '上传目录', '文件任务']) assert.equal(markup.includes(removed), false, `不应再出现旧工具栏文案：${removed}`)
})

test('a partially failed delete reports how many entries were removed', () => {
  const task = { phase: 'settled', outcome: 'failed', request: { action: 'delete' }, totalItems: 3, items: [{ status: 'succeeded' }, { status: 'failed' }, { status: 'pending' }] }
  assert.equal(taskLabel(task), '部分失败（已删除 1/3）')
  assert.equal(taskLabel({ ...task, outcome: 'succeeded', items: task.items.map(item => ({ ...item, status: 'succeeded' })) }), '已完成')
  assert.equal(taskLabel({ ...task, request: { action: 'prepareUpload' } }), '失败')
})

test('expanded directories flatten into indented rows', () => {
  const rows = visibleRows([{ path: '/a', type: 'directory' }, { path: '/b', type: 'file' }], { '/a': [{ path: '/a/x', type: 'file' }] })
  assert.deepEqual(rows.map(row => [row.entry.path, row.depth]), [['/a', 0], ['/a/x', 1], ['/b', 0]])
  assert.deepEqual(visibleRows([{ path: '/a', type: 'directory' }], {}).map(row => row.depth), [0])
  assert.equal(visibleEntry([{ path: '/a', type: 'directory' }], { '/a': [{ path: '/a/x', type: 'file' }] }, '/a/x')?.path, '/a/x')
  assert.equal(visibleEntry([{ path: '/a', type: 'directory' }], {}, '/a/x'), undefined)
})

test('directory refresh retains valid expansion and selection while dropping vanished paths', () => {
  const expanded = {
    '/a': [{ path: '/a/nested', type: 'directory', name: 'nested', size: 0 }],
    '/a/nested': [{ path: '/a/nested/child', type: 'file', name: 'child', size: 1 }],
    '/gone': [],
  }
  const selected = { path: '/a/nested/child', type: 'file', name: 'old', size: 1 }
  const kept = reconcileDirectoryState([
    { path: '/a', type: 'directory', name: 'a', size: 0 },
    { path: '/b', type: 'file', name: 'b', size: 1 },
  ], expanded, selected)
  assert.deepEqual(Object.keys(kept.expanded).sort(), ['/a', '/a/nested'])
  assert.equal(kept.selected?.path, '/a/nested/child')
  const removed = reconcileDirectoryState([{ path: '/b', type: 'file', name: 'b', size: 2 }], kept.expanded, kept.selected)
  assert.deepEqual(removed, { expanded: {}, selected: undefined })
  const updated = reconcileDirectoryState([{ path: '/a', type: 'file', name: 'a', size: 2 }], kept.expanded, { path: '/a', type: 'directory' })
  assert.equal(updated.selected?.size, 2)
  assert.deepEqual(updated.expanded, {})
})

test('permission text follows the POSIX mode and only denied entries are unclickable', () => {
  assert.equal(modeText({ type: 'directory', mode: 0o40755 }), 'drwxr-xr-x')
  assert.equal(modeText({ type: 'file', mode: 0o100644 }), '-rw-r--r--')
  assert.equal(modeText({ type: 'symlink', mode: 0o120777 }), 'lrwxrwxrwx')
  assert.equal(modeText({ type: 'file' }), '—')
  assert.equal(canAccess({ denied: true }), false)
  assert.equal(canAccess({}), true)
  assert.equal(canModify({ denied: true }), false)
  assert.equal(canModify({ locked: true }), false)
  assert.equal(canModify({}), true)
})

test('file names stay neutral while type distinction comes from icons', () => {
  const entries = [
    { name: 'bin', type: 'directory' },
    { name: 'link', type: 'symlink' },
    { name: 'run.sh', type: 'file', mode: 0o100755 },
    { name: 'app.tar.gz', type: 'file', mode: 0o100644 },
    { name: 'photo.png', type: 'file', mode: 0o100644 },
    { name: 'app.yaml', type: 'file', mode: 0o100644 },
    { name: 'hostname', path: '/etc/hostname', type: 'file', mode: 0o100644 },
    { name: '.env', type: 'file', mode: 0o100644 },
    { name: 'README', type: 'file', mode: 0o100644 },
  ]
  for (const entry of entries) assert.equal(nameColor(entry), colors.text, entry.name)
})

test('virtual proc and sys files do not report a misleading 0 B size', () => {
  assert.equal(displaySize({ type: 'file', size: 0, path: '/proc/cpuinfo' }), '—')
  assert.equal(displaySize({ type: 'file', size: 0, path: '/tmp/empty' }), '0 B')
  assert.equal(displaySize({ type: 'directory', size: 0, path: '/proc' }), '—')
})

test('file error codes render a Chinese summary while the raw code stays in technical details', () => {
  const summary = fileErrorSummary('FILE_QUEUE_FULL')
  assert.equal(summary, errorSummary('FILE_QUEUE_FULL'))
  assert.equal(summary.includes('FILE_'), false)
  const markup = renderToStaticMarkup(React.createElement(Feedback, { message: 'FILE_QUEUE_FULL', summary }))
  assert.equal(markup.split('<details')[0].includes('FILE_'), false)
  assert.match(markup, /技术详情/)
  assert.match(markup, /FILE_QUEUE_FULL/)
  assert.equal(fileErrorSummary('下载超过 64 MiB，请使用支持流式保存的浏览器'), '下载超过 64 MiB，请使用支持流式保存的浏览器')
  for (const code of ['LOCAL_FILE_FAILED: disk full', 'TRANSFER_INTERRUPTED: 文件传输已断开', 'TRANSFER_CLOSED', 'CONVERSATION_CHANGED', 'OPERATION_STORE_LOCKED: busy', 'OPERATION_STORE_NOT_LOADED', 'OPERATION_NOT_FOUND: missing', 'OPERATION_ALREADY_SETTLED', 'RESOURCE_LIMIT: deduplication ledger capacity reached', 'REQUEST_CONFLICT']) assert.equal(fileErrorSummary(code), errorSummary(code))
  assert.equal(fileErrorSummary('LOCAL_FILE_FAILED: disk full').includes('LOCAL_FILE_FAILED'), false)
  assert.equal(errorSummary('OPERATION_STORE_LOCKED: busy'), '操作存储被占用，请稍后重试')
  assert.equal(errorSummary('OPERATION_STORE_NOT_LOADED'), '操作存储尚未就绪')
  assert.equal(errorSummary('OPERATION_NOT_FOUND'), '操作回执不存在或已过期')
  assert.equal(errorSummary('REQUEST_CONFLICT'), '请求与已存在的操作冲突，请刷新后重试')
  assert.equal(fileErrorSummary('RESOURCE_LIMIT: full'), '操作回执存储已满，暂时无法开始新操作')
  assert.equal(fileErrorSummary('RESOURCE_LIMIT: full').includes('RESOURCE_LIMIT'), false)
})

test('a transfer failing before the handshake still releases the host ticket', async () => {
  const calls = []
  const request = async (action, values) => { calls.push([action, values]); return {} }
  let failure
  try {
    await transferFile('c', { id: 'ticket', taskId: 'task', path: '/a', direction: 'download', size: 1, expiresAt: Date.now() + 10000 }, { createSocket: () => { throw new Error('握手失败') } })
  } catch (error) { failure = error }
  assert.equal(failure.message, '握手失败')
  await rejectTicketQuietly(request, 'ticket', failure.message)
  assert.deepEqual(calls, [['rejectTransfer', { ticketId: 'ticket', error: '握手失败' }]])
  await rejectTicketQuietly(async () => { throw new Error('FILE_TRANSFER_ALREADY_CLAIMED') }, 'ticket', failure.message)
})

test('a missing local upload file releases its ticket then cancels the task', async () => {
  const calls = []
  const request = async (action, values) => { calls.push([action, values]); if (action === 'cancel') throw new Error('task already settled'); return {} }
  await assert.rejects(abandonUpload(request, 'ticket', 'task', '找不到上传文件：/a'), /找不到上传文件/)
  assert.deepEqual(calls, [['rejectTransfer', { ticketId: 'ticket', error: '找不到上传文件：/a' }], ['cancel', { taskId: 'task' }]])
})

test('task page merging keeps paged-in rows unless the caller appends', () => {
  const previous = { id: 't', items: Array.from({ length: 250 }, (_, index) => ({ path: `/f${index}` })), totalItems: 300 }
  const page = { id: 't', items: Array.from({ length: 200 }, (_, index) => ({ path: `/new${index}` })), totalItems: 300 }
  const merged = mergeTaskPage(previous, page, false)
  assert.equal(merged.items.length, 250)
  assert.equal(merged.items[199].path, '/new199')
  assert.equal(merged.items[200].path, '/f200')
  assert.equal(merged.totalItems, 300)
  const appended = mergeTaskPage(previous, { id: 't', items: Array.from({ length: 50 }, (_, index) => ({ path: `/f${250 + index}` })) }, true)
  assert.equal(appended.items.length, 300)
  assert.equal(appended.items[249].path, '/f249')
  assert.equal(appended.items[250].path, '/f250')
  assert.equal(appended.totalItems, 50)
  assert.deepEqual(mergeTaskPage(undefined, { id: 't', items: [{ path: '/a' }] }, false).items, [{ path: '/a' }])
})

test('settled tasks release local transfer handles while failed ones stay retryable', () => {
  const maps = () => ({ controllers: new Map([['t', {}]]), files: new Map([['t', []]]), uploadRoots: new Map([['t', '/']]), downloads: new Map([['t', { path: '/a' }]]) })
  const succeeded = maps()
  releaseTaskRefs({ id: 't', phase: 'settled', outcome: 'succeeded' }, succeeded)
  for (const map of [succeeded.controllers, succeeded.files, succeeded.uploadRoots, succeeded.downloads]) assert.equal(map.size, 0)
  const failed = maps()
  releaseTaskRefs({ id: 't', phase: 'settled', outcome: 'failed' }, failed)
  assert.equal(failed.controllers.size, 0)
  assert.equal(failed.files.size + failed.uploadRoots.size + failed.downloads.size, 3)
  const running = maps()
  releaseTaskRefs({ id: 't', phase: 'running' }, running)
  assert.equal(running.files.size, 1)
})

test('every FILE_* code used by src resolves to a Chinese summary', async () => {
  const root = fileURLToPath(new URL('../src', import.meta.url))
  const codes = new Set()
  const walk = async directory => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (/\.(ts|tsx)$/.test(entry.name)) for (const match of (await readFile(path, 'utf8')).matchAll(/\bFILE_[A-Z0-9_]+\b/g)) codes.add(match[0])
    }
  }
  await walk(root)
  // Non-error identifiers that happen to share the prefix.
  const constants = new Set(['FILE_CHUNK', 'FILE_CHUNK_BYTES', 'FILE_ROUTE'])
  const fallback = '连接失败，请检查连接信息后重试'
  assert.deepEqual([...codes].filter(code => !constants.has(code) && errorSummary(code) === fallback), [])
  for (const code of ['FILE_PROTOCOL', 'FILE_SCOPE_MISMATCH', 'FILE_STAGE_CLOSED', 'FILE_WRITE_DISABLED', 'FILE_APPROVAL_REQUIRED']) assert.notEqual(errorSummary(code), fallback)
})

test('the file panel never relies on window.prompt', async () => {
  // Electron 不实现 prompt，改名和新建目录必须在面板内完成。
  const source = await readFile(fileURLToPath(new URL('../src/client/files-panel.ts', import.meta.url)), 'utf8')
  assert.doesNotMatch(source, /window\.prompt/)
})

test('settled task windows stay bounded and drop retained handles', () => {
  const settled = Array.from({ length: SETTLED_TASK_LIMIT + 2 }, (_, index) => ({ id: `t${index}`, phase: 'settled', outcome: 'failed' }))
  const { kept, dropped } = trimSettledTasks([...settled, { id: 'active', phase: 'running' }])
  assert.deepEqual(dropped.map(task => task.id), [`t${SETTLED_TASK_LIMIT}`, `t${SETTLED_TASK_LIMIT + 1}`])
  assert.equal(kept.length, SETTLED_TASK_LIMIT + 1)
  assert.ok(kept.some(task => task.id === 'active'))
  const maps = { controllers: new Map([['t10', {}]]), files: new Map([['t10', []]]), uploadRoots: new Map([['t10', '/']]), downloads: new Map([['t10', { path: '/a' }]]) }
  for (const task of dropped) discardTaskRefs(task.id, maps)
  for (const map of Object.values(maps)) assert.equal(map.size, 0)
})

test('should classify file kinds by type and extension when rows render icons', () => {
  // Arrange：覆盖目录、链接、可执行、压缩、图片、视频、音频、配置、other 与普通文件。
  const cases = [
    [{ name: 'dir', type: 'directory' }, 'directory'],
    [{ name: 'link', type: 'symlink' }, 'symlink'],
    [{ name: 'run', type: 'file', mode: 0o755 }, 'executable'],
    [{ name: 'bundle.tar.gz', type: 'file', mode: 0o644 }, 'archive'],
    [{ name: 'photo.png', type: 'file', mode: 0o644 }, 'image'],
    [{ name: 'clip.mp4', type: 'file', mode: 0o644 }, 'video'],
    [{ name: 'sound.flac', type: 'file', mode: 0o644 }, 'audio'],
    [{ name: 'app.yaml', type: 'file', mode: 0o644 }, 'config'],
    [{ name: 'hostname', type: 'file', mode: 0o644, path: '/etc/hostname' }, 'config'],
    [{ name: 'socket', type: 'other' }, 'other'],
    [{ name: 'README', type: 'file', mode: 0o644 }, 'file'],
  ]

  // Act + Assert
  for (const [entry, expected] of cases) assert.equal(fileKind(entry), expected, entry.name)
})

test('should render a fixed-size slot and svg mask when a type icon renders', () => {
  // Arrange + Act
  const html = renderToStaticMarkup(React.createElement(FileKindIcon, { kind: 'archive' }))

  // Assert
  assert.match(html, /data-file-icon="archive"/)
  assert.match(html, /data-file-icon-source="svg"/)
  assert.match(html, /width:20px;height:20px/)
  assert.match(html, /mask-size:contain/)
  assert.match(html, /mask-image:url/)
})

test('should generate a mask for every shipped svg kind and a default fallback', () => {
  // Arrange
  const kinds = ['directory', 'symlink', 'executable', 'archive', 'image', 'video', 'audio', 'config', 'other', 'file']

  // Act + Assert
  for (const kind of kinds) assert.ok(ICON_MASKS[kind]?.startsWith('data:image/svg+xml'), `${kind}.svg 未生成遮罩`)
  assert.ok(ICON_DEFAULT_MASK?.startsWith('data:image/svg+xml'), 'default.svg 未生成遮罩')
})

test('should fall back to the default mask when the kind svg is missing', () => {
  // Arrange
  const masks = { archive: 'data:image/svg+xml;charset=utf-8,archive' }

  // Act + Assert
  assert.equal(iconMask('archive', masks, 'data:image/svg+xml;charset=utf-8,default'), masks.archive)
  assert.equal(iconMask('image', masks, 'data:image/svg+xml;charset=utf-8,default'), 'data:image/svg+xml;charset=utf-8,default')
})

test('should keep tree indentation and expand control when a directory row renders', () => {
  // Arrange
  const entry = { name: 'demo-dir', path: '/demo-dir', type: 'directory', size: 0 }
  const props = {
    entry, depth: 2, selected: true, expanded: false, busy: false,
    sizeText: '0 B', timeText: '—', permissionText: 'drwxr-xr-x', denied: false,
    renameInputRef: React.createRef(),
    onSelect() {}, onOpen() {}, onToggle() {}, onRenameChange() {}, onRenameCommit() {}, onRenameKeyDown() {}, onContextMenu() {},
  }

  // Act
  const html = renderToStaticMarkup(React.createElement('table', {}, React.createElement('tbody', {}, React.createElement(FileEntryRow, props))))

  // Assert
  assert.match(html, /data-file-row="true"/)
  assert.match(html, /aria-selected="true"/)
  assert.match(html, /padding:0 6px 0 33px/, 'depth=2 应使用 5 + 14×2 的缩进')
  assert.match(html, /aria-label="展开 demo-dir"/)
  assert.match(html, /aria-expanded="false"/)
  assert.match(html, /data-file-icon="directory"/)
  assert.equal((html.match(/<td/g) || []).length, 4)
})

test('should omit the expand control and mark denied rows when a file row renders', () => {
  // Arrange
  const entry = { name: 'demo.txt', path: '/demo.txt', type: 'file', size: 12 }
  const props = {
    entry, depth: 0, selected: false, expanded: false, busy: false,
    sizeText: '12 B', timeText: '2023/11/15 06:13:20', permissionText: '-rw-r--r--', denied: true,
    renameInputRef: React.createRef(),
    onSelect() {}, onOpen() {}, onToggle() {}, onRenameChange() {}, onRenameCommit() {}, onRenameKeyDown() {}, onContextMenu() {},
  }

  // Act
  const html = renderToStaticMarkup(React.createElement('table', {}, React.createElement('tbody', {}, React.createElement(FileEntryRow, props))))

  // Assert
  assert.doesNotMatch(html, /aria-expanded/)
  assert.match(html, /data-file-icon="file"/)
  assert.match(html, /data-denied="true"/)
})

test('should keep folders before files and sort names when the default sort is used', () => {
  // Arrange
  const entries = [
    { name: 'b.txt', path: '/b.txt', type: 'file', size: 20, mtimeMs: 200 },
    { name: 'z-dir', path: '/z-dir', type: 'directory', size: 0, mtimeMs: 50 },
    { name: 'a.txt', path: '/a.txt', type: 'file', size: 10, mtimeMs: 300 },
    { name: 'a-dir', path: '/a-dir', type: 'directory', size: 0, mtimeMs: 100 },
  ]

  // Act + Assert
  assert.deepEqual(sortEntries(entries, DEFAULT_FILE_SORT).map(entry => entry.name), ['a-dir', 'z-dir', 'a.txt', 'b.txt'])
})

test('should sort sizes and times inside folder and file groups when a column is chosen', () => {
  // Arrange
  const entries = [
    { name: 'b.txt', path: '/b.txt', type: 'file', size: 20, mtimeMs: 200 },
    { name: 'z-dir', path: '/z-dir', type: 'directory', size: 0, mtimeMs: 50 },
    { name: 'a.txt', path: '/a.txt', type: 'file', size: 10, mtimeMs: 300 },
    { name: 'a-dir', path: '/a-dir', type: 'directory', size: 0, mtimeMs: 100 },
  ]

  // Act + Assert
  assert.deepEqual(sortEntries(entries, { column: 'size', direction: 'asc' }).map(entry => entry.name), ['a-dir', 'z-dir', 'a.txt', 'b.txt'])
  assert.deepEqual(sortEntries(entries, { column: 'size', direction: 'desc' }).map(entry => entry.name), ['a-dir', 'z-dir', 'b.txt', 'a.txt'])
  assert.deepEqual(sortEntries(entries, { column: 'time', direction: 'asc' }).map(entry => entry.name), ['z-dir', 'a-dir', 'b.txt', 'a.txt'])
  assert.deepEqual(sortEntries(entries, { column: 'time', direction: 'desc' }).map(entry => entry.name), ['a-dir', 'z-dir', 'a.txt', 'b.txt'])
})

test('should toggle the direction on the same column and reset to ascending on a new column', () => {
  assert.deepEqual(nextSort(DEFAULT_FILE_SORT, 'name'), { column: 'name', direction: 'desc' })
  assert.deepEqual(nextSort({ column: 'name', direction: 'desc' }, 'size'), { column: 'size', direction: 'asc' })
})

test('should apply the selected sort to expanded child directories when rows flatten', () => {
  // Arrange
  const entries = [
    { name: 'dir', path: '/dir', type: 'directory', size: 0, mtimeMs: 0 },
    { name: 'b', path: '/b', type: 'file', size: 2, mtimeMs: 0 },
  ]
  const expanded = {
    '/dir': [
      { name: 'z', path: '/dir/z', type: 'file', size: 1, mtimeMs: 0 },
      { name: 'a', path: '/dir/a', type: 'file', size: 1, mtimeMs: 0 },
    ],
  }

  // Act
  const rows = visibleRows(entries, expanded, 0, [], { column: 'name', direction: 'asc' })

  // Assert
  assert.deepEqual(rows.map(row => row.entry.path), ['/dir', '/dir/a', '/dir/z', '/b'])
})

test('should quote remote paths when generating the terminal cd command', () => {
  // Arrange + Act + Assert
  assert.equal(terminalCdCommand('/a b'), "cd '/a b'\n")
  assert.equal(terminalCdCommand("/a'b"), "cd '/a'\\''b'\n")
  assert.equal(shellQuote('/a"b'), `'/a"b'`)
  assert.equal(terminalCdCommand('/'), "cd '/'\n")
})
