/**
 * 目标解析：批量工具要能写名称片段或目录路径，`remote_services` 要能直接看到
 * 连接树里的层级。这里同时覆盖纯函数解析与工具层的展开结果 —— 解析规则与
 * 「展开后到底跑了几台」是两件事，只测其中一半会漏掉工具层的去重与上限。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers } from '../src/tools.ts'
import { compileCommandPolicy } from '../src/command-policy.ts'
import { connectionFolders, folderSummaries, resolveSelectors, searchServices } from '../src/service-search.ts'

const rows = [
  { id: 'a', name: 'web-api', status: 'online', host: '10.0.0.1' },
  { id: 'b', name: 'web-admin', status: 'online', host: '10.0.0.2' },
  { id: 'c', name: 'db-primary', status: 'online', host: '10.0.0.3' },
  { id: 'd', name: 'standalone', status: 'online', host: '10.0.0.4' },
]
const tree = [
  {
    kind: 'folder', id: 'f1', name: '生产', children: [
      {
        kind: 'folder', id: 'f2', name: '北京', children: [
          { kind: 'connection', serviceId: 'a' },
          { kind: 'connection', serviceId: 'b' },
        ],
      },
      { kind: 'connection', serviceId: 'c' },
    ],
  },
  { kind: 'connection', serviceId: 'd' },
]

test('连接树层级映射成目录路径与目录清单', () => {
  const folders = connectionFolders(tree)
  assert.equal(folders.get('a'), '生产/北京')
  assert.equal(folders.get('c'), '生产')
  assert.equal(folders.get('d'), '')
  assert.deepEqual(folderSummaries(tree), [
    { path: '生产', connections: 3 },
    { path: '生产/北京', connections: 2 },
  ])
})

test('摘要带 folder，query 与 folder 都能按层级过滤', () => {
  const folders = connectionFolders(tree)
  const all = searchServices(rows, undefined, 20, { folders })
  assert.equal(all.total, 4)
  assert.equal(all.services[0].folder, '生产/北京')
  // 根目录连接不带 folder 字段，保持旧回执形状不变。
  assert.equal('folder' in all.services[3], false)

  const under = searchServices(rows, undefined, 20, { folders, folder: '生产' })
  assert.deepEqual(under.services.map(row => row.id), ['a', 'b', 'c'])

  const query = searchServices(rows, '北京', 20, { folders })
  assert.deepEqual(query.services.map(row => row.id), ['a', 'b'])
})

test('选择器按 id → 目录 → 模糊的顺序解析', () => {
  const folders = connectionFolders(tree)
  const byId = resolveSelectors(rows, ['d'], folders)
  assert.deepEqual(byId.resolved[0], { selector: 'd', kind: 'service', ids: ['d'] })

  const byPath = resolveSelectors(rows, ['生产/北京'], folders)
  assert.deepEqual(byPath.ids, ['a', 'b'])
  assert.equal(byPath.resolved[0].kind, 'folder')

  // 只写末级目录名也认，包括反斜杠写法。
  assert.deepEqual(resolveSelectors(rows, ['北京'], folders).ids, ['a', 'b'])
  assert.deepEqual(resolveSelectors(rows, ['生产\\北京'], folders).ids, ['a', 'b'])

  const fuzzy = resolveSelectors(rows, ['web'], folders)
  assert.deepEqual(fuzzy.ids, ['a', 'b'])
  assert.equal(fuzzy.resolved[0].kind, 'fuzzy')

  // 多个选择器共用一批终端时只展开一次。
  assert.deepEqual(resolveSelectors(rows, ['生产', '北京', 'a'], folders).ids, ['a', 'b', 'c'])
})

test('未命中的选择器带候选，不静默跳过', () => {
  const miss = resolveSelectors(rows, ['不存在的机器'], connectionFolders(tree))
  assert.deepEqual(miss.resolved, [])
  assert.equal(miss.missed.length, 1)
  assert.equal(miss.missed[0].selector, '不存在的机器')
  assert.ok(miss.missed[0].candidates.length > 0)
})

const policy = compileCommandPolicy()
function fixture(t) {
  const calls = [], agent = {}
  const ctx = { emit() {}, get() { return undefined } }
  const service = new RemoteExecService(ctx, {
    adapters: [{
      kind: 'ssh', async connect(id) {
        return {
          async exec(command) { calls.push({ id, command }); return { output: 'ok', exitCode: 0 } },
          input() {}, resize() {}, async close() {},
        }
      },
    }],
  })
  // 工具层只通过 treeSnapshot 读层级：这里直接给根节点，不引入连接树的文件持久化。
  service.treeSnapshot = () => ({ tree: { version: 1, revision: 1, roots: tree }, writable: true })
  t.after(() => service.dispose())
  return { service, calls, agent, tools: createToolHandlers(ctx, service, policy) }
}
const NAMES = { a: 'web-api', b: 'web-admin', c: 'db-primary', d: 'standalone' }
async function connectAll(service) {
  for (const id of ['a', 'b', 'c', 'd']) {
    service.ensureState({ id, adapter: 'ssh', endpoint: id, name: NAMES[id] })
    await service.connect(id)
  }
}

test('remote_services 回目录路径与目录清单', async t => {
  const f = fixture(t)
  await connectAll(f.service)
  const found = await f.tools.remote_services({ folder: '生产/北京' })
  assert.deepEqual(found.services.map(row => row.id), ['a', 'b'])
  assert.equal(found.services[0].folder, '生产/北京')
  assert.deepEqual(found.folders, folderSummaries(tree))
  const empty = await f.tools.remote_services({ folder: '生产/上海' })
  assert.equal(empty.total, 0)
  assert.match(empty.hint, /完整路径/)
})

test('批量按目录展开到子树里的全部终端', async t => {
  const f = fixture(t)
  await connectAll(f.service)
  const result = await f.tools.remote_exec_many({ folders: ['生产/北京'], command: 'uptime', purpose: '查负载' }, { agent: f.agent })
  assert.deepEqual(result.map(row => row.serviceId), ['a', 'b'])
  assert.deepEqual(f.calls.map(call => call.id), ['a', 'b'])
  assert.ok(result.every(row => row.ok === true))
})

test('批量按名称片段展开，并回退到目录名', async t => {
  const f = fixture(t)
  await connectAll(f.service)
  const byName = await f.tools.remote_exec_many({ serviceIds: ['web'], command: 'uptime', purpose: '查负载' }, { agent: f.agent })
  assert.deepEqual(byName.map(row => row.serviceId), ['a', 'b'])

  const byFolder = await f.tools.remote_exec_many({ serviceIds: ['北京', 'db'], command: 'uptime', purpose: '查负载' }, { agent: f.agent })
  assert.deepEqual(byFolder.map(row => row.serviceId), ['a', 'b', 'c'])
})

test('批量里选不中时只留一条未执行记录', async t => {
  const f = fixture(t)
  await connectAll(f.service)
  const result = await f.tools.remote_exec_many({ serviceIds: ['不存在的机器'], command: 'uptime', purpose: '查负载' }, { agent: f.agent })
  assert.equal(result.length, 1)
  assert.equal(result[0].code, 'BATCH_TARGET_UNKNOWN')
  assert.equal(result[0].sent, false)
  assert.equal(result[0].serviceId, '不存在的机器')
  assert.equal(f.calls.length, 0)
})

test('单目标工具只在唯一命中时接受名称片段', async t => {
  const f = fixture(t)
  await connectAll(f.service)
  // 唯一命中：名称片段可直接当目标。
  const history = await f.tools.remote_history({ service: 'standalone' }, { agent: f.agent })
  assert.ok(history)
  // 多命中：必须按歧义拒绝，不替用户挑机器。
  await assert.rejects(f.tools.remote_history({ service: 'web' }, { agent: f.agent }), /TARGET_AMBIGUOUS/)
  // 完全没命中仍然回旧文案，测试与提示都依赖这句前缀。
  await assert.rejects(f.tools.remote_history({ service: 'missing' }, { agent: f.agent }), /Unknown service/)
})