import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  DRAG_MIME, EMPTY_LOCAL_SELECTION, compactCrumbs, goLocalBack, goLocalForward, isComputerPath, isWindowsPath,
  localBreadcrumbs, localFilesRequester, localSendBlockReason, moveLocalFocus, navigateLocalHistory, nextLocalSort,
  pruneLocalSelection, selectLocalAll, selectLocalRow, selectedLocalEntries, sortLocalEntries,
} from '../src/client/local-files.ts'
import { LocalFilesHost, localParent, normalizeLocalPath, parseDirectoryPickerOutput } from '../src/files/local.ts'
import { LocalTransferBroker } from '../src/files/local-transfer.ts'
import { LOCAL_COMPUTER_PATH } from '../src/files/local-contracts.ts'

const file = (name, size = 1, mtimeMs = 1000) => ({ name, path: `/local/${name}`, type: 'file', size, mtimeMs, typeLabel: '文件', ext: name.split('.').at(-1) })
const dir = (name, mtimeMs = 1000) => ({ name, path: `/local/${name}`, type: 'directory', size: 0, mtimeMs, typeLabel: '文件夹' })

test('local breadcrumbs cover drive, UNC, POSIX and computer locations', () => {
  assert.equal(DRAG_MIME, 'application/x-dsh-file-paths')
  assert.equal(isComputerPath(LOCAL_COMPUTER_PATH), true)
  assert.equal(isWindowsPath('C:\\Users\\demo'), true)
  assert.equal(isWindowsPath('\\\\server\\share\\x'), true)
  assert.equal(isWindowsPath('/home/demo'), false)
  assert.deepEqual(localBreadcrumbs(LOCAL_COMPUTER_PATH), [{ label: '此电脑', path: LOCAL_COMPUTER_PATH }])
  assert.deepEqual(localBreadcrumbs('C:\\Users\\demo'), [
    { label: '此电脑', path: LOCAL_COMPUTER_PATH }, { label: 'C:', path: 'C:\\' }, { label: 'Users', path: 'C:\\Users' }, { label: 'demo', path: 'C:\\Users\\demo' },
  ])
  assert.deepEqual(localBreadcrumbs('\\\\server\\share\\team\\docs'), [
    { label: '此电脑', path: LOCAL_COMPUTER_PATH }, { label: '\\\\server\\share', path: '\\\\server\\share\\' }, { label: 'team', path: '\\\\server\\share\\team' }, { label: 'docs', path: '\\\\server\\share\\team\\docs' },
  ])
  assert.deepEqual(localBreadcrumbs('/home/demo'), [
    { label: '此电脑', path: LOCAL_COMPUTER_PATH }, { label: '/', path: '/' }, { label: 'home', path: '/home' }, { label: 'demo', path: '/home/demo' },
  ])
  assert.equal(compactCrumbs(localBreadcrumbs('/home/demo'))?.label, 'demo')
})

test('local sorting keeps drives, directories and files grouped and toggles directions', () => {
  const entries = [file('b.txt', 2, 200), { name: 'C:', path: 'C:\\', type: 'drive', size: 0, mtimeMs: 0, typeLabel: '本地磁盘' }, dir('z-dir', 50), file('a.txt', 5, 100), dir('a-dir', 80)]
  assert.deepEqual(sortLocalEntries(entries).map(entry => entry.name), ['C:', 'a-dir', 'z-dir', 'a.txt', 'b.txt'])
  assert.deepEqual(sortLocalEntries(entries, { column: 'size', direction: 'desc' }).map(entry => entry.name), ['C:', 'a-dir', 'z-dir', 'a.txt', 'b.txt'])
  assert.deepEqual(sortLocalEntries(entries, { column: 'time', direction: 'asc' }).map(entry => entry.name), ['C:', 'z-dir', 'a-dir', 'a.txt', 'b.txt'])
  assert.deepEqual(nextLocalSort({ column: 'name', direction: 'asc' }, 'name'), { column: 'name', direction: 'desc' })
  assert.deepEqual(nextLocalSort({ column: 'name', direction: 'desc' }, 'time'), { column: 'time', direction: 'asc' })
})

test('local selection follows clicks, ranges, arrows, pruning and send limits', () => {
  const entries = [dir('sub'), file('a.txt'), file('b.txt')]
  const first = selectLocalRow(EMPTY_LOCAL_SELECTION, '/local/a.txt', entries.map(entry => entry.path), 'replace')
  assert.deepEqual([...first.selected], ['/local/a.txt'])
  const range = selectLocalRow(first, '/local/b.txt', entries.map(entry => entry.path), 'range')
  assert.deepEqual([...range.selected].sort(), ['/local/a.txt', '/local/b.txt'])
  assert.equal(range.anchor, '/local/a.txt')
  const toggled = selectLocalRow(range, '/local/a.txt', entries.map(entry => entry.path), 'toggle')
  assert.deepEqual([...toggled.selected], ['/local/b.txt'])
  assert.deepEqual([...selectLocalAll(entries.map(entry => entry.path)).selected].sort(), ['/local/a.txt', '/local/b.txt', '/local/sub'])
  const moved = moveLocalFocus(range, entries.map(entry => entry.path), -1, false)
  assert.deepEqual([...moved.selected], ['/local/a.txt'])
  const extended = moveLocalFocus(first, entries.map(entry => entry.path), 1, true)
  assert.deepEqual([...extended.selected].sort(), ['/local/a.txt', '/local/b.txt'])
  const pruned = pruneLocalSelection(range, [entries[2]])
  assert.deepEqual([...pruned.selected], ['/local/b.txt'])
  assert.equal(pruned.anchor, undefined)
  assert.deepEqual(selectedLocalEntries(entries, range).map(entry => entry.name), ['a.txt', 'b.txt'])
  assert.equal(localSendBlockReason([]), '请先选择要发送的条目')
  assert.equal(localSendBlockReason([{ ...dir('C:'), type: 'drive' }]), '不能直接发送驱动器')
  assert.equal(localSendBlockReason([{ ...file('link'), type: 'symlink' }]), '不支持发送符号链接')
  assert.equal(localSendBlockReason([entries[1]]), undefined)
})

test('local history supports back, forward, replacement and bounded stacks', () => {
  const start = { back: [], forward: [], current: '/home/demo' }
  assert.equal(navigateLocalHistory(start, '/home/demo'), start)
  const pushed = navigateLocalHistory(start, '/home/demo/docs')
  assert.deepEqual(pushed, { back: ['/home/demo'], forward: [], current: '/home/demo/docs' })
  const replaced = navigateLocalHistory(pushed, '/home/demo/src', { replace: true })
  assert.deepEqual(replaced, { back: ['/home/demo'], forward: [], current: '/home/demo/src' })
  const back = goLocalBack(pushed)
  assert.deepEqual(back, { back: [], forward: ['/home/demo/docs'], current: '/home/demo' })
  assert.deepEqual(goLocalForward(back), pushed)
  assert.equal(goLocalBack(start), null)
  assert.equal(goLocalForward(start), null)
})

test('local requester normalizes replies and keeps raw error codes', async () => {
  const calls = []
  const api = localFilesRequester(async (type, values) => {
    calls.push([type, values])
    if (values.action === 'list') return { result: { path: '/x', entries: [] } }
    if (values.action === 'roots') return { error: 'FILE_PERMISSION_DENIED: no' }
    throw new Error('FILE_LOCAL_IO_FAILED: disk')
  })
  assert.deepEqual(await api('list', { path: '/' }), { path: '/x', entries: [] })
  assert.deepEqual(calls[0], ['local-files-request', { action: 'list', path: '/' }])
  await assert.rejects(api('roots'), /FILE_PERMISSION_DENIED: no/)
  await assert.rejects(api('open', { path: '/x' }), /FILE_LOCAL_IO_FAILED: disk/)
})

test('local paths normalize absolute roots and reject unsafe input', () => {
  assert.equal(normalizeLocalPath('C:\\Users\\demo\\..\\work\\', 'win32'), 'C:\\Users\\work')
  assert.equal(normalizeLocalPath('C:\\', 'win32'), 'C:\\')
  assert.equal(normalizeLocalPath('/home/a/../b/', 'linux'), '/home/b')
  assert.equal(normalizeLocalPath('/', 'linux'), '/')
  for (const bad of ['C:relative', '\\\\?\\C:\\x', '\\\\.\\pipe\\x', 'C:\\bad\0path', 'C:\\' + 'a'.repeat(5000)]) {
    assert.throws(() => normalizeLocalPath(bad, 'win32'), /FILE_INVALID_PATH/)
  }
  for (const bad of ['relative/path', '']) assert.throws(() => normalizeLocalPath(bad, 'linux'), /FILE_INVALID_PATH/)
  assert.equal(localParent(LOCAL_COMPUTER_PATH, 'win32'), null)
  assert.equal(localParent('C:\\', 'win32'), null)
  assert.equal(localParent('C:\\Users\\demo', 'win32'), 'C:\\Users')
  assert.equal(localParent('/', 'linux'), null)
  assert.equal(localParent('/home/demo', 'linux'), '/home')
})

test('LocalFilesHost lists local directories, roots, icons and shell boundaries', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-local-files-'))
  try {
    await mkdir(path.join(root, 'folder'))
    await writeFile(path.join(root, 'note.txt'), 'hello')
    const host = new LocalFilesHost()
    const roots = host.roots()
    assert.equal(roots.computerPath, LOCAL_COMPUTER_PATH)
    assert.equal(roots.home, (await import('node:os')).homedir())
    const listing = await host.list(root)
    assert.equal(listing.path, root)
    assert.equal(listing.writable, true)
    assert.equal(listing.parent, path.dirname(root))
    assert.deepEqual(listing.entries.map(entry => [entry.name, entry.type]).sort(), [['folder', 'directory'], ['note.txt', 'file']])
    const note = listing.entries.find(entry => entry.name === 'note.txt')
    assert.equal(note.size, 5)
    assert.equal(note.ext, 'txt')
    assert.equal(note.typeLabel, '文本文档')
    const computer = await host.list(LOCAL_COMPUTER_PATH)
    assert.equal(computer.path, LOCAL_COMPUTER_PATH)
    assert.equal(computer.parent, null)
    assert.ok(computer.entries.length >= 1)
    await assert.rejects(host.list(path.join(root, 'missing')), /FILE_NOT_FOUND/)
    await assert.rejects(host.list(path.join(root, 'note.txt')), /FILE_NOT_DIRECTORY/)
    await assert.rejects(host.list('relative'), /FILE_INVALID_PATH/)
    await assert.rejects(host.open(LOCAL_COMPUTER_PATH), /FILE_INVALID_PATH/)
    const posixHost = new LocalFilesHost({ platform: 'linux', home: '/home/demo' })
    assert.equal(posixHost.roots().shellSupported, false)
    await assert.rejects(posixHost.open('/'), /FILE_UNSUPPORTED/)
    await assert.rejects(posixHost.reveal('/'), /FILE_UNSUPPORTED/)
    await assert.rejects(posixHost.properties('/'), /FILE_UNSUPPORTED/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('LocalFilesHost batches and caches icons within each host instance', async () => {
  const calls = []
  const host = new LocalFilesHost({
    platform: 'win32', home: 'C:\\Users\\demo',
    iconExtractor: async extensions => {
      calls.push(extensions)
      return Object.fromEntries(extensions.filter(ext => ext === 'txt' || ext === 'png').map(ext => [ext, Buffer.from([1, 2, 3]).toString('base64')]))
    },
  })
  const first = await host.icons(['txt', 'png', 'bin', 'TXT', '../x'])
  assert.deepEqual(calls, [['txt', 'png', 'bin']])
  assert.equal(first.icons.txt, `data:image/png;base64,${Buffer.from([1, 2, 3]).toString('base64')}`)
  assert.equal(first.icons.png, first.icons.txt)
  assert.equal(first.icons.bin, undefined)
  const second = await host.icons(['txt', 'bin'])
  assert.deepEqual(calls, [['txt', 'png', 'bin']])
  assert.equal(second.icons.txt, first.icons.txt)
  const other = new LocalFilesHost({ platform: 'win32', home: 'C:\\Users\\demo', iconExtractor: async extensions => { calls.push(extensions); return { txt: '' } } })
  assert.deepEqual((await other.icons(['txt'])).icons, {})
  const many = Array.from({ length: 40 }, (_, index) => `e${index}`)
  const limited = []
  const bounded = new LocalFilesHost({ platform: 'win32', iconExtractor: async extensions => { limited.push(extensions); return {} } })
  await bounded.icons(many)
  assert.equal(limited[0].length, 32)
  assert.deepEqual(limited[0], many.slice(0, 32))
})

test('directory picker output decodes UTF-8 paths and rejects malformed replies', () => {
  const pathValue = 'C:\\文档\\项目 A'
  const encoded = Buffer.from(pathValue, 'utf8').toString('base64')
  assert.equal(parseDirectoryPickerOutput(`\nPATH:${encoded}\n`), pathValue)
  assert.equal(parseDirectoryPickerOutput('CANCEL\n'), null)
  assert.equal(parseDirectoryPickerOutput('  \n'), null)
  for (const bad of ['UNKNOWN', 'PATH:', 'PATH:@@@', 'PATH:bm90LWJhc2U2NA===='])
    assert.throws(() => parseDirectoryPickerOutput(bad), /FILE_LOCAL_PICK_FAILED/)
})

test('pickDirectory requires the Windows shell and keeps one dialog active per host', async () => {
  let calls = 0
  const posix = new LocalFilesHost({ platform: 'linux', home: '/home/demo', directoryPicker: async () => { calls++; return '/' } })
  assert.equal(posix.roots().shellSupported, false)
  await assert.rejects(posix.pickDirectory('/home/demo'), /FILE_UNSUPPORTED/)
  const disabled = new LocalFilesHost({ platform: 'win32', home: 'C:\\Users\\demo', shellEnabled: false, directoryPicker: async () => { calls++; return null } })
  assert.equal(disabled.roots().shellSupported, false)
  await assert.rejects(disabled.pickDirectory('C:\\Users\\demo'), /FILE_UNSUPPORTED/)
  assert.equal(calls, 0)
})

test('pickDirectory validates the selected folder, falls back to home and releases busy on failure', { skip: process.platform !== 'win32' }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-local-pick-'))
  try {
    const current = path.join(root, 'current')
    const picked = path.join(root, 'picked folder')
    const note = path.join(root, 'note.txt')
    await mkdir(current)
    await mkdir(picked)
    await writeFile(note, 'x')
    const expectedRoot = normalizeLocalPath(root, 'win32')
    const expectedCurrent = normalizeLocalPath(current, 'win32')
    const expectedPicked = normalizeLocalPath(picked, 'win32')
    const calls = []
    let release
    let started
    const pickerStarted = new Promise(resolve => { started = resolve })
    const outcomes = [
      () => new Promise(resolve => { release = resolve }),
      async () => null,
      async () => note,
      async () => path.join(root, 'missing'),
      async () => { throw new Error('FILE_LOCAL_PICK_FAILED: helper failed') },
      async () => picked,
    ]
    let index = 0
    const host = new LocalFilesHost({
      platform: 'win32', home: root,
      directoryPicker: initial => { calls.push(initial); if (index === 0) started(); return outcomes[index++]() },
    })
    const first = host.pickDirectory(current)
    await pickerStarted
    assert.equal(calls[0], expectedCurrent)
    await assert.rejects(host.pickDirectory(current), /FILE_LOCAL_BUSY/)
    release(picked)
    assert.deepEqual(await first, { path: expectedPicked })
    assert.equal(calls.length, 1)

    assert.deepEqual(await host.pickDirectory(LOCAL_COMPUTER_PATH), { path: null })
    assert.equal(calls[1], expectedRoot)
    await assert.rejects(host.pickDirectory(path.join(root, 'missing')), /FILE_LOCAL_PICK_INVALID: 所选路径不是目录/)
    assert.equal(calls[2], expectedRoot)
    await assert.rejects(host.pickDirectory(current), /FILE_LOCAL_PICK_INVALID: 所选目录不存在或无法访问/)
    assert.equal(calls[3], expectedCurrent)
    await assert.rejects(host.pickDirectory(current), /FILE_LOCAL_PICK_FAILED: helper failed/)
    assert.deepEqual(await host.pickDirectory(current), { path: expectedPicked })
    assert.equal(calls.length, 6)
    assert.deepEqual(calls.slice(3), [expectedCurrent, expectedCurrent, expectedCurrent])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

function createTransferPort(options = {}) {
  const state = {
    requests: [], uploads: [], downloads: [], finished: [], skipped: [], signals: new Map(),
  }
  const uploadTask = (serviceId, request) => {
    const taskId = options.taskId ?? 'upload-task'
    const manifest = request.manifest ?? []
    const items = manifest.map(entry => ({ path: `/remote/${entry.path}`, type: entry.type, status: entry.type === 'file' ? 'pending' : 'succeeded', bytes: 0, total: entry.type === 'file' ? entry.size : 0 }))
    const tickets = manifest.filter(entry => entry.type === 'file').map((entry, index) => ({
      id: `u-${index}`, taskId, path: `/remote/${entry.path}`, direction: 'upload', size: entry.size, expiresAt: Date.now() + 60000,
    }))
    return { task: { id: taskId, serviceId, phase: 'running', bytes: 0, total: tickets.reduce((sum, ticket) => sum + ticket.size, 0), request: { action: 'prepareUpload', path: request.path, overwrite: request.overwrite }, items }, tickets }
  }
  const downloadPrepared = (serviceId, paths, target) => {
    const taskId = options.taskId ?? 'download-task'
    const entries = [
      { path: '/src/pkg', type: 'directory', size: 0, mtimeMs: 0, version: 'v1' },
      { path: '/src/pkg/a.txt', type: 'file', size: 3, mtimeMs: 0, version: 'v1' },
      { path: '/src/pkg/sub', type: 'directory', size: 0, mtimeMs: 0, version: 'v1' },
      { path: '/src/pkg/sub/b.txt', type: 'file', size: 2, mtimeMs: 0, version: 'v1' },
    ]
    if (target === 'relative-case') entries.push({ path: '/src/pkg/../escape.txt', type: 'file', size: 1, mtimeMs: 0, version: 'v1' })
    const files = entries.filter(entry => entry.type === 'file')
    const items = entries.map(entry => ({ path: entry.path, type: entry.type, status: entry.type === 'file' ? 'pending' : 'pending', bytes: 0, total: entry.size }))
    const tickets = files.map((entry, index) => ({ id: `d-${index}`, taskId, path: entry.path, direction: 'download', size: entry.size, expiresAt: Date.now() + 60000 }))
    return { task: { id: taskId, serviceId, phase: 'running', bytes: 0, total: files.reduce((sum, entry) => sum + entry.size, 0), request: { action: 'prepareDownloadSet', path: paths[0], overwrite: 'skip', acknowledgeDirectories: true }, items }, entries, tickets }
  }
  const port = {
    state,
    async fileRequest(serviceId, request, requestKey) {
      state.requests.push({ serviceId, request, requestKey })
      if (options.fileRequest) {
        const overridden = await options.fileRequest(serviceId, request, requestKey)
        if (overridden !== undefined) return overridden
      }
      if (request.action === 'prepareUpload') return uploadTask(serviceId, request)
      if (request.action === 'prepareDownloadSet') return downloadPrepared(serviceId, request.paths, options.downloadCase)
      if (request.action === 'retry') {
        const id = options.retryTaskId ?? 'retry-task'
        return { task: { id, serviceId, phase: 'running', bytes: 0, total: 0, request: { action: 'prepareUpload', path: '/remote' }, items: [] }, tickets: [] }
      }
      if (request.action === 'completeEntry' || request.action === 'rejectTransfer' || request.action === 'cancel') return { success: true }
      throw new Error(`unexpected action ${request.action}`)
    },
    async uploadFile(ticketId, chunks, serviceId) {
      const parts = []
      for await (const chunk of chunks) parts.push(Buffer.from(chunk))
      state.uploads.push({ ticketId, serviceId, bytes: Buffer.concat(parts).toString('utf8') })
    },
    async *downloadFile(ticketId, serviceId) {
      state.downloads.push({ ticketId, serviceId })
      const payload = options.downloadPayload?.[ticketId] ?? 'abc'
      yield Buffer.from(payload)
    },
    async finishDownload(ticketId, serviceId, success, error, skipped = false) {
      state.finished.push({ ticketId, serviceId, success, error, skipped })
    },
    async skipDownload(ticketId, serviceId) {
      state.skipped.push({ ticketId, serviceId })
    },
    async taskSignal(taskId) { return state.signals.get(taskId) },
  }
  return port
}

async function waitFor(check, label = 'condition', timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${label}`)
}

test('LocalTransferBroker uploads files and nested directories through the file service tickets', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-local-upload-'))
  try {
    const packageDir = path.join(root, 'pkg')
    await mkdir(path.join(packageDir, 'sub'), { recursive: true })
    await writeFile(path.join(packageDir, 'a.txt'), 'abc')
    await writeFile(path.join(packageDir, 'sub', 'b.txt'), '12345')
    const port = createTransferPort()
    const broker = new LocalTransferBroker(port)
    const result = await broker.upload({ serviceId: 'svc', paths: [packageDir], targetDir: '/remote' }, 'request-1')
    assert.equal(result.meta.direction, 'upload')
    assert.equal(result.meta.target, '/remote')
    assert.equal(result.meta.source, root)
    const prepare = port.state.requests.find(row => row.request.action === 'prepareUpload')
    assert.equal(prepare.requestKey, 'request-1')
    assert.equal(prepare.request.path, '/remote')
    assert.equal(prepare.request.overwrite, 'skip')
    assert.deepEqual(prepare.request.manifest, [
      { path: 'pkg', type: 'directory', size: 0 },
      { path: 'pkg/a.txt', type: 'file', size: 3 },
      { path: 'pkg/sub', type: 'directory', size: 0 },
      { path: 'pkg/sub/b.txt', type: 'file', size: 5 },
    ])
    await waitFor(() => port.state.uploads.length === 2, 'upload tickets')
    assert.deepEqual(port.state.uploads.sort((a, b) => a.ticketId.localeCompare(b.ticketId)).map(row => row.bytes), ['abc', '12345'])
    assert.deepEqual(await broker.retry({ serviceId: 'svc', taskId: result.task.id }, 'retry-key'), {
      task: { id: 'retry-task', serviceId: 'svc', phase: 'running', bytes: 0, total: 0, request: { action: 'prepareUpload', path: '/remote' }, items: [] },
      meta: { direction: 'upload', target: '/remote', source: root },
    })
    await assert.rejects(broker.retry({ serviceId: 'other', taskId: result.task.id }, 'bad-service'), /FILE_ACCESS_DENIED/)
    await assert.rejects(broker.retry({ serviceId: 'svc', taskId: 'missing' }, 'missing'), /FILE_RETRY_REQUIRES_NEW_CONFIRMATION/)
    const filePath = path.join(packageDir, 'a.txt')
    const deduped = await broker.upload({ serviceId: 'svc', paths: [filePath, filePath], targetDir: '/remote' }, 'dedupe')
    assert.equal(deduped.task.id, 'upload-task')
    const dedupeRequest = port.state.requests.find(row => row.requestKey === 'dedupe')
    assert.deepEqual(dedupeRequest.request.manifest, [{ path: 'a.txt', type: 'file', size: 3 }])
    await waitFor(() => port.state.uploads.length === 3, 'deduped upload')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('LocalTransferBroker rejects duplicate upload basenames and non-directory targets', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-local-upload-dup-'))
  try {
    await mkdir(path.join(root, 'left'))
    await mkdir(path.join(root, 'right'))
    await writeFile(path.join(root, 'left', 'same.txt'), '1')
    await writeFile(path.join(root, 'right', 'same.txt'), '2')
    const port = createTransferPort()
    const broker = new LocalTransferBroker(port)
    await assert.rejects(broker.upload({ serviceId: 'svc', paths: [path.join(root, 'left', 'same.txt'), path.join(root, 'right', 'same.txt')], targetDir: '/remote' }, 'dup'), /FILE_DUPLICATE_PATH/)
    assert.equal(port.state.requests.length, 0)
    await assert.rejects(broker.upload({ serviceId: 'svc', paths: ['relative.txt'], targetDir: '/remote' }, 'rel'), /FILE_INVALID_PATH/)
    const notDir = path.join(root, 'left', 'same.txt')
    await assert.rejects(broker.download({ serviceId: 'svc', paths: ['/x'], targetDir: notDir }, 'download-not-dir'), /FILE_NOT_DIRECTORY/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('LocalTransferBroker downloads directory sets, creates folders and skips existing files', async () => {
  const target = await mkdtemp(path.join(tmpdir(), 'dsh-local-download-'))
  try {
    await mkdir(path.join(target, 'pkg'), { recursive: true })
    await writeFile(path.join(target, 'pkg', 'a.txt'), 'old')
    const port = createTransferPort()
    const broker = new LocalTransferBroker(port)
    const result = await broker.download({ serviceId: 'svc', paths: ['/src/pkg'], targetDir: target, overwrite: 'skip' }, 'download-1')
    assert.deepEqual(result.meta, { direction: 'download', target, source: '/src/pkg' })
    const prepare = port.state.requests.find(row => row.request.action === 'prepareDownloadSet')
    assert.deepEqual(prepare.request, { action: 'prepareDownloadSet', paths: ['/src/pkg'], overwrite: 'skip', acknowledgeDirectories: true })
    await waitFor(() => port.state.skipped.length === 1 && port.state.finished.length === 1, 'download settle')
    assert.equal(port.state.skipped[0].ticketId, 'd-0')
    assert.equal(await readFile(path.join(target, 'pkg', 'a.txt'), 'utf8'), 'old')
    assert.equal(await readFile(path.join(target, 'pkg', 'sub', 'b.txt'), 'utf8'), 'abc')
    assert.equal(port.state.downloads.length, 1)
    const completed = port.state.requests.filter(row => row.request.action === 'completeEntry').map(row => [row.request.path, row.request.status])
    assert.deepEqual(completed.sort(), [['/src/pkg', 'succeeded'], ['/src/pkg/sub', 'succeeded']])
    assert.deepEqual(port.state.finished, [{ ticketId: 'd-1', serviceId: 'svc', success: true, error: undefined, skipped: false }])
  } finally {
    await rm(target, { recursive: true, force: true })
  }
})

test('LocalTransferBroker download replace overwrites existing files and rejects escaping ticket paths', async () => {
  const target = await mkdtemp(path.join(tmpdir(), 'dsh-local-download-replace-'))
  try {
    await mkdir(path.join(target, 'pkg'), { recursive: true })
    await writeFile(path.join(target, 'pkg', 'a.txt'), 'old')
    const port = createTransferPort({ downloadPayload: { 'd-0': 'new', 'd-1': 'bb' }, retryTaskId: 'download-retry' })
    port.state.requests.length = 0
    const broker = new LocalTransferBroker(port)
    await broker.download({ serviceId: 'svc', paths: ['/src/pkg'], targetDir: target, overwrite: 'replace' }, 'download-replace')
    await waitFor(() => port.state.finished.length === 2, 'replace settle')
    assert.equal(port.state.skipped.length, 0)
    assert.equal(await readFile(path.join(target, 'pkg', 'a.txt'), 'utf8'), 'new')
    assert.equal(await readFile(path.join(target, 'pkg', 'sub', 'b.txt'), 'utf8'), 'bb')
    const response = await broker.retry({ serviceId: 'svc', taskId: 'download-task' }, 'retry-download')
    assert.equal(response.task.id, 'download-retry')
    assert.equal(response.meta.direction, 'download')
    assert.equal(response.meta.target, target)
  } finally {
    await rm(target, { recursive: true, force: true })
  }
})

test('LocalTransferBroker rejects a ticket that escapes the selected download root', async () => {
  const target = await mkdtemp(path.join(tmpdir(), 'dsh-local-download-escape-'))
  try {
    const port = createTransferPort({ downloadCase: 'relative-case', fileRequest: async (serviceId, request) => {
      if (request.action === 'prepareDownloadSet') {
        return {
          task: { id: 'escape-task', serviceId, phase: 'running', bytes: 0, total: 1, request: request, items: [] },
          entries: [{ path: '/src/pkg', type: 'directory', size: 0, mtimeMs: 0 }, { path: '/src/pkg/../escape.txt', type: 'file', size: 1, mtimeMs: 0 }],
          tickets: [{ id: 'd-escape', taskId: 'escape-task', path: '/src/pkg/../escape.txt', direction: 'download', size: 1, expiresAt: Date.now() + 60000 }],
        }
      }
      if (request.action === 'rejectTransfer') return { success: true }
      return undefined
    } })
    const broker = new LocalTransferBroker(port)
    await broker.download({ serviceId: 'svc', paths: ['/src/pkg'], targetDir: target, overwrite: 'skip' }, 'escape')
    await waitFor(() => port.state.requests.some(row => row.request.action === 'rejectTransfer'), 'rejectTransfer')
    const rejected = port.state.requests.find(row => row.request.action === 'rejectTransfer')
    assert.match(rejected.request.error, /FILE_INVALID_PATH/)
    assert.equal(port.state.downloads.length, 0)
    assert.equal(port.state.finished.length, 0)
  } finally {
    await rm(target, { recursive: true, force: true })
  }
})