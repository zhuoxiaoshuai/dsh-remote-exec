import test from 'node:test'
import assert from 'node:assert/strict'
import { connectionOptionTree } from '../src/workset-connection-options.ts'

const folder = (id, children = [], name = id) => ({ kind: 'folder', id, name, children })
const link = id => ({ kind: 'connection', serviceId: id })
const tree = roots => ({ version: 1, revision: 0, roots })
const choice = (id, status = 'online', name = id) => ({ id, status, name })

/** 前序展开，便于逐项断言 value/label/selectable。 */
function flatten(options) {
  const out = []
  const stack = [...options].reverse()
  while (stack.length > 0) {
    const node = stack.pop()
    const kids = node.children ?? []
    out.push({ value: node.value, label: node.label, selectable: node.selectable !== false })
    for (let index = kids.length - 1; index >= 0; index -= 1) stack.push(kids[index])
  }
  return out
}

test('文件夹是纯分组，连接叶子保留 service id 并带连接状态', () => {
  const options = connectionOptionTree({
    tree: tree([folder('f1', [folder('f2', [link('ssh-a')], '子目录')], '生产'), link('ssh-b')]),
    connections: [choice('ssh-a', 'online', '跳板机'), choice('ssh-b', 'offline', '测试机')],
  })
  assert.deepEqual(options, [
    {
      value: 'folder:f1',
      label: '生产',
      selectable: false,
      children: [
        {
          value: 'folder:f2',
          label: '子目录',
          selectable: false,
          children: [{ value: 'ssh-a', label: '跳板机（已连接）' }],
        },
      ],
    },
    { value: 'ssh-b', label: '测试机（已断开）' },
  ])
})

test('四种连接状态都有文案，未知状态不会出现（目录里残留的连接直接丢掉）', () => {
  const options = connectionOptionTree({
    tree: tree([link('ssh-a'), link('ssh-b'), link('ssh-c'), link('ssh-deleted')]),
    connections: [
      choice('ssh-a', 'online', 'A'),
      choice('ssh-b', 'connecting', 'B'),
      choice('ssh-c', 'error', 'C'),
    ],
  })
  assert.deepEqual(options.map(node => node.label), ['A（已连接）', 'B（连接中）', 'C（连接失败）'])
})

test('空文件夹保留，连接按目录层级摆放', () => {
  const options = connectionOptionTree({
    tree: tree([folder('empty', [], '空目录'), folder('df', [link('docker-a')], '容器')]),
    connections: [choice('docker-a', 'online', '容器终端')],
  })
  assert.deepEqual(flatten(options), [
    { value: 'folder:empty', label: '空目录', selectable: false },
    { value: 'folder:df', label: '容器', selectable: false },
    { value: 'docker-a', label: '容器终端（已连接）', selectable: true },
  ])
})

test('目录漏收录的连接补在根上，重复出现的连接只渲染一次', () => {
  const options = connectionOptionTree({
    tree: tree([folder('f', [link('ssh-b'), link('ssh-b')]), link('ssh-b')]),
    connections: [choice('ssh-b', 'online', 'B'), choice('ssh-c', 'offline', 'C')],
  })
  assert.deepEqual(options, [
    { value: 'folder:f', label: 'f', selectable: false, children: [{ value: 'ssh-b', label: 'B（已连接）' }] },
    { value: 'ssh-c', label: 'C（已断开）' },
  ])
})

test('没有目录快照时退化成平铺，已保存的终端照样能选', () => {
  const options = connectionOptionTree({
    tree: undefined,
    connections: [choice('ssh-a', 'online', 'A'), choice('ssh-b', 'offline', 'B')],
  })
  assert.deepEqual(flatten(options), [
    { value: 'ssh-a', label: 'A（已连接）', selectable: true },
    { value: 'ssh-b', label: 'B（已断开）', selectable: true },
  ])
})

test('连接没有名字时回退到 id，label 仍带状态', () => {
  const options = connectionOptionTree({
    tree: tree([link('ssh-a')]),
    connections: [{ id: 'ssh-a', status: 'offline' }],
  })
  assert.deepEqual(options, [{ value: 'ssh-a', label: 'ssh-a（已断开）' }])
})

test('全树 value 唯一：文件夹前缀不会和 service id 撞值', () => {
  const options = connectionOptionTree({
    tree: tree([folder('f', [link('ssh-a')]), link('folder-f')]),
    connections: [choice('ssh-a', 'online', 'A'), choice('folder-f', 'offline', 'F')],
  })
  const values = flatten(options).map(item => item.value)
  assert.equal(new Set(values).size, values.length)
})

test('空连接目录返回空数组（工作集按「该字段没有选项」渲染）', () => {
  assert.deepEqual(connectionOptionTree({ tree: tree([]), connections: [] }), [])
})