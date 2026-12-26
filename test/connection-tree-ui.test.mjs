import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ConnectionTreeRow, InlineFolderEditRow, TreeHoverStyle } from '../src/client/connection-tree-row.ts'
import { ConnectionDrawer } from '../src/client/connection-drawer.ts'
import { TreeContextMenu, buildRowMenu } from '../src/client/connection-tree-menu.ts'
import { SelectionToolbar } from '../src/client/connection-tree-selection.ts'
import { FolderDeleteDialog, folderDeleteImpact } from '../src/client/connection-tree-delete.ts'
import { popoverKeyDown } from '../src/client/connection-tree-popover.ts'
import { TerminalIdentity, connectionLabel } from '../src/client/terminal-chrome.ts'
import { DEFAULT_FOLDER_NAME, canCloneConnection, canEditConnection, folderIsOpen, moveTreeFocus } from '../src/client/connection-tree-model.ts'
import { MENU_HEAD_HEIGHT, MENU_ITEM_HEIGHT, MENU_PADDING_Y } from '../src/client/dialog-kit.ts'

const rowProps = overrides => ({
  rowKey: 'folder:aaa',
  parentKey: '',
  depth: 0,
  folder: false,
  name: 'kafka',
  fullPath: 'aaa/kafka',
  known: true,
  canDrag: true,
  dropKey: '',
  onActivate() {},
  onCheck() {},
  onPointerDown() {},
  onEdit() {},
  onDelete() {},
  canEdit: true,
  canDelete: true,
  ...overrides,
})

const renderRow = overrides => renderToStaticMarkup(React.createElement(ConnectionTreeRow, rowProps(overrides)))

test('folder rows expose tree keys and expand state', () => {
  const root = renderRow({ folder: true, rowKey: 'folder:aaa', name: 'aaa', open: true })
  assert.match(root, /data-tree-row="folder:aaa"/)
  assert.match(root, /aria-expanded="true"/)

  const child = renderRow({ folder: true, rowKey: 'folder:bbb', name: 'bbb', depth: 1 })
  assert.match(child, /aria-expanded="false"/)
})

test('folder rows show the direct child count and connection rows never do', () => {
  // 计数只由显式传入的 count 渲染：文件夹行显示数字，连接行即使误传也不显示。
  const folder = renderRow({ folder: true, rowKey: 'folder:aaa', name: 'aaa', count: 3 })
  assert.match(folder, /title="下一级 3 项（不含更深层级）"/)
  assert.match(folder, />3<\/span>/)
  const empty = renderRow({ folder: true, rowKey: 'folder:aaa', name: 'aaa', count: 0 })
  assert.match(empty, />0<\/span>/, '空文件夹也要显示 0，明示没有子级')
  const noCount = renderRow({ folder: true, rowKey: 'folder:aaa', name: 'aaa' })
  assert.doesNotMatch(noCount, /下一级/)
  const connection = renderRow({ row: { id: 'svc-1', name: 'kafka', type: 'ssh', status: 'online' }, name: 'kafka', rowKey: 'connection:svc-1', count: 5 })
  assert.doesNotMatch(connection, /下一级/)
  assert.doesNotMatch(connection, />5<\/span>/)
})

/** 行高取自行内联样式，用于比较文件夹行与连接行的高度。 */
const rowHeightOf = html => html.match(/(?:^|[;"])height:(\d+px)/)?.[1]

test('should keep folder rows at 30px and connection rows at 38px when both render', () => {
  const folder = renderRow({ folder: true, rowKey: 'folder:aaa', name: 'aaa' })
  const connection = renderRow({ row: { id: 'svc-1', name: 'kafka', type: 'ssh', status: 'online' }, name: 'kafka', rowKey: 'connection:svc-1' })
  const editingFolder = renderToStaticMarkup(React.createElement(InlineFolderEditRow, { depth: 0, value: DEFAULT_FOLDER_NAME, busy: false, onChange() {}, onCommit() {}, onCancel() {} }))
  const editingConnection = renderToStaticMarkup(React.createElement(InlineFolderEditRow, { depth: 0, kind: 'connection', value: 'kafka', busy: false, onChange() {}, onCommit() {}, onCancel() {} }))
  assert.equal(rowHeightOf(folder), '30px')
  assert.equal(rowHeightOf(connection), '38px')
  assert.equal(rowHeightOf(editingFolder), '30px')
  assert.equal(rowHeightOf(editingConnection), '38px')
  // 两行高度校验：16（名称）+ 2（间距）+ 12（元信息）+ 3 × 2（内边距）+ 1 × 2（边框）= 38。
  assert.match(connection, /line-height:16px/)
  assert.match(connection, /line-height:12px/)
})

test('should disable native text selection when the row doubles as a drag handle', () => {
  // 整行是拖拽手柄：未禁用原生选择时，指针划过文本会出现蓝色选区。
  const folder = renderRow({ folder: true, rowKey: 'folder:aaa', name: 'aaa' })
  const connection = renderRow({ row: { id: 'svc-1', name: 'kafka', type: 'ssh', status: 'online' }, name: 'kafka', rowKey: 'connection:svc-1' })
  assert.match(folder, /user-select:none/, '文件夹行必须禁用原生文本选择')
  assert.match(connection, /user-select:none/, '连接行必须禁用原生文本选择')
})

test('whole row drag renders without a drag handle', () => {
  const html = renderRow({ folder: true, rowKey: 'folder:aaa', name: 'aaa' })
  assert.doesNotMatch(html, /拖动/)
})

test('folder and connection names share the same font size', () => {
  const folder = renderRow({ folder: true, name: 'aaa' })
  const connection = renderRow({ row: { id: 'svc-1', name: 'kafka', type: 'ssh', status: 'online' }, name: 'kafka', rowKey: 'connection:svc-1' })
  assert.match(folder, /font-size:13px/)
  assert.match(connection, /font-size:13px/)
})

test('search query highlights folder names and compact connection name, kind and meta only', () => {
  const folder = renderRow({ folder: true, rowKey: 'folder:prod', name: 'prod-group', highlight: 'prod' })
  assert.match(folder, /<mark data-search-hit=""[^>]*>prod<\/mark>-group/)

  const row = { id: 'svc-1', name: 'prod-api', type: 'ssh', status: 'online', host: '10.0.0.1', user: 'prod', port: 22 }
  const connection = renderRow({ row, name: 'prod-api', rowKey: 'connection:svc-1', highlight: 'prod' })
  assert.match(connection, />prod<\/mark>-api/)
  assert.equal((connection.match(/<mark data-search-hit=""/g) ?? []).length, 2)
  assert.match(connection, /title="prod-api"/)

  const kind = renderRow({ row, name: 'prod-api', rowKey: 'connection:svc-1', highlight: 'ssh' })
  assert.match(kind, /data-terminal-kind="SSH"[^>]*><mark data-search-hit=""/)

  const nonCompact = renderToStaticMarkup(React.createElement(TerminalIdentity, { id: 'svc-1', name: 'prod-api', type: 'ssh', highlight: 'prod' }))
  assert.doesNotMatch(nonCompact, /<mark/)
})

test('connection rows render name before the source tag and keep status on the dot', () => {
  const row = { id: 'svc-1', name: 'kafka', type: 'docker', status: 'online' }
  const html = renderRow({ row, name: 'kafka', rowKey: 'connection:svc-1' })
  assert.match(html, /data-terminal-choice="true"/)
  assert.ok(html.indexOf('kafka') < html.indexOf('Docker'))
  assert.match(html, /title="aaa\/kafka"/)
  assert.match(html, new RegExp(`title="${connectionLabel(row.status)}"`))
  assert.doesNotMatch(html, /<small/)
})

test('should tone connection icons by status and keep folders neutral when rows render', () => {
  const iconColor = html => html.match(/place-items:center;color:([^;"]+)/)?.[1]
  for (const type of ['ssh', 'docker', 'finos']) {
    const props = status => ({ row: { id: `svc-${type}-${status}`, name: 'n', type, status }, rowKey: `connection:${type}-${status}` })
    const online = renderRow(props('online'))
    const offline = renderRow(props('offline'))
    const connecting = renderRow(props('connecting'))
    assert.equal(iconColor(online), 'var(--re-ok)', `${type} 已连接应为成功色`)
    assert.equal(iconColor(offline), 'var(--re-muted)', `${type} 未连接应为灰色`)
    assert.equal(iconColor(connecting), '#e5a84b', `${type} 连接中应为单独一档`)
    // 颜色不是唯一表达：状态点 title 与文本状态仍在。
    assert.match(online, /title="已连接"/)
    assert.match(offline, /title="已断开"/)
    assert.match(connecting, /title="连接中"/)
  }
  // 文件夹行不受影响；来源缺失的连接同样保持中性灰，不冒充「连接中」。
  assert.equal(iconColor(renderRow({ folder: true, name: 'aaa', rowKey: 'folder:aaa' })), '#64748b')
  assert.equal(iconColor(renderRow({ name: 'ghost' })), '#64748b')
})

test('unknown and missing connections are marked without breaking the row', () => {
  const unsaved = renderRow({ row: { id: 'svc-2', name: 'n', type: 'ssh', status: 'offline' }, known: false })
  assert.match(unsaved, /未保存/)
  assert.match(unsaved, /disabled=""/)

  const missing = renderRow({ row: undefined, name: 'ghost' })
  assert.match(missing, /不可用/)
  assert.match(missing, /disabled=""/)
})

test('should keep the title-bar order when default and put the compact kind on the second line', () => {
  const leading = renderToStaticMarkup(React.createElement(TerminalIdentity, { id: 'a', name: 'kafka', type: 'ssh' }))
  assert.ok(leading.indexOf('SSH') < leading.indexOf('kafka'))

  const compact = renderToStaticMarkup(React.createElement(TerminalIdentity, { id: 'a', name: 'kafka', type: 'ssh', compact: true }))
  // 两行块：第一行名称在前，第二行才是类型词。
  assert.ok(compact.indexOf('kafka') < compact.indexOf('SSH'))
  assert.match(compact, /flex-direction:column/)
})

/** 取第二行元信息，避免断言被第一行名称干扰。 */
const metaOf = html => html.match(/data-terminal-meta="([^"]*)"/)?.[1]

test('should compose SSH address in the second line when the connection is an SSH host', () => {
  const html = renderRow({ row: { id: 'svc-1', name: 'kafka', type: 'ssh', status: 'online', user: 'ops', host: '10.0.2.7', port: 22 }, name: 'kafka', rowKey: 'connection:svc-1' })
  assert.match(html, /data-terminal-kind="SSH"/)
  assert.equal(metaOf(html), 'ops@10.0.2.7:22')
})

test('should prefer the container name in the second line when Docker runs over SSH', () => {
  const html = renderRow({ row: { id: 'svc-2', name: 'cache', type: 'docker', status: 'online', user: 'ops', host: '10.0.2.7', port: 22, containerName: 'redis-cache-01' }, name: 'cache', rowKey: 'connection:svc-2' })
  assert.match(html, /data-terminal-kind="Docker"/)
  assert.equal(metaOf(html), 'redis-cache-01')
})

test('should show 本机 before the container name when Docker uses the local engine', () => {
  const html = renderRow({ row: { id: 'svc-3', name: 'db', type: 'docker', status: 'online', engine: true, containerName: 'db01' }, name: 'db', rowKey: 'connection:svc-3' })
  assert.match(html, /data-terminal-kind="Docker"/)
  assert.equal(metaOf(html), '本机 · db01')

  const bare = renderRow({ row: { id: 'svc-4', name: 'db', type: 'docker', status: 'offline', engine: true }, name: 'db', rowKey: 'connection:svc-4' })
  assert.equal(metaOf(bare), '本机')
})

test('should fall back to user@host:port when a Docker row has no container name', () => {
  const html = renderRow({ row: { id: 'svc-5', name: 'cache', type: 'docker', status: 'online', user: 'ops', host: '10.0.2.7' }, name: 'cache', rowKey: 'connection:svc-5' })
  assert.equal(metaOf(html), 'ops@10.0.2.7:22')
})

test('should put the namespace on the weakened second line when an overlay connection renders', () => {
  const html = renderRow({ row: { id: 'svc-6', name: 'finos 验收环境', type: 'finos', status: 'online', namespace: 'npl-dev' }, name: 'finos 验收环境', rowKey: 'connection:svc-6' })
  assert.match(html, /data-terminal-namespace="npl-dev"/)
  assert.equal(metaOf(html), 'npl-dev')
  // 命名空间跟随第二行的弱化色（muted），不再使用强调色。
  assert.match(html, /color:var\(--re-muted\)"><span data-terminal-kind="终端"/)
})

test('should keep the kind word on the second line when the namespace is empty', () => {
  const html = renderRow({ row: { id: 'svc-7', name: '云平台测试', type: 'finos', status: 'connecting', namespace: '' }, name: '云平台测试', rowKey: 'connection:svc-7' })
  assert.match(html, /line-height:12px/)
  // 公共仓库没有 overlay，自定义类型回退为「终端」；有 overlay 时同一分支输出 FinOS。
  assert.match(html, /data-terminal-kind="终端"/)
  assert.equal(metaOf(html), undefined)
})

test('should truncate both lines and keep the full name in the title when the name is long', () => {
  const name = '生产订单查询服务（华东二区）'.repeat(4)
  const html = renderRow({ row: { id: 'svc-8', name, type: 'ssh', status: 'offline', user: 'ops', host: '10.0.0.12', port: 22 }, name, fullPath: `npl / ${name}`, rowKey: 'connection:svc-8' })
  assert.ok(html.includes(`title="${name}"`), '第一行 title 必须保留全名')
  assert.ok(html.includes(`title="npl / ${name}"`), '名称按钮 title 保留完整路径')
  // 两行都是单行截断，不允许撑破行宽。
  const ellipsis = (html.match(/text-overflow:ellipsis/g) || []).length
  assert.ok(ellipsis >= 2, `两行都要有末尾省略，实际 ${ellipsis} 处`)
  assert.match(html, /white-space:nowrap/)
})

test('should render hover-only edit and delete actions on connection rows when not dragging', () => {
  const folder = renderRow({ folder: true, name: 'aaa', rowKey: 'folder:aaa' })
  const connection = renderRow({ row: { id: 'svc-1', name: 'kafka', type: 'ssh', status: 'online' }, name: 'kafka', rowKey: 'connection:svc-1' })
  // 文件夹只剩删除（垃圾桶）；关闭/新建/重命名都在右键菜单。
  assert.match(folder, /data-row-action="delete"/)
  assert.match(folder, /aria-label="删除文件夹 aaa"/)
  assert.doesNotMatch(folder, /data-row-action="close"/)
  assert.doesNotMatch(folder, /✕/)
  // 连接行三个动作常驻 DOM，顺序固定为编辑、断开、删除；操作组脱离布局流，不预留右侧空槽。
  assert.match(connection, /style="position:relative;display:flex/)
  assert.match(connection, /class="tree-row-actions"/)
  assert.match(connection, /data-row-actions="true" style="position:absolute;top:3px;right:4px;z-index:2;width:76px;box-sizing:border-box;padding-left:12px;[^"]*display:flex/)
  assert.deepEqual((connection.match(/data-row-action="([^"]+)"/g) || []).map(item => item.slice('data-row-action="'.length, -1)), ['edit', 'disconnect', 'delete'])
  assert.match(connection, /aria-label="编辑连接 kafka"/)
  assert.match(connection, /aria-label="断开连接 kafka"/)
  assert.match(connection, /aria-label="删除连接 kafka"/)
  assert.doesNotMatch(connection, /data-row-action="split"/)
  assert.doesNotMatch(connection, /data-row-action="rename"/)
  assert.doesNotMatch(connection, /aria-haspopup="menu"/)
  const active = renderRow({ row: { id: 'svc-1', name: 'kafka', type: 'ssh', status: 'online' }, name: 'kafka', rowKey: 'connection:svc-1', active: true })
  assert.match(active, /data-active="true"/)
  const css = renderToStaticMarkup(React.createElement(TreeHoverStyle))
  assert.match(css, /\.tree-row-actions\{visibility:hidden;pointer-events:none;background:linear-gradient\(90deg,transparent,var\(--re-panel\) 26px\)\}/)
  assert.match(css, /\.tree-row-actions \.tree-row-action\{pointer-events:auto\}/)
  assert.match(css, /\[data-tree-row\]:hover \.tree-row-actions\{visibility:visible;background:linear-gradient\(90deg,transparent,color-mix\(/)
  assert.match(css, /\[data-tree-row\]:focus-within \.tree-row-actions\{visibility:visible\}/)
  assert.match(css, /\[data-tree-row\]\[data-active=&quot;true&quot;\] \.tree-row-actions\{background:linear-gradient\(90deg,transparent,color-mix\(/)
  assert.match(css, /tree-row-delete/)
  assert.doesNotMatch(css, /display:none/)
})

test('row prefix stacks a backgroundless operator mark under the type icon without changing tree geometry', () => {
  const base = { id: 'svc-ai', name: 'kafka', type: 'ssh', status: 'online' }
  const human = renderRow({ row: { ...base, mode: 'human' }, name: 'kafka', rowKey: 'connection:svc-ai' })
  assert.match(human, /data-row-operator="human"/)
  assert.match(human, /data-row-prefix="operator-slot"/)
  assert.match(human, /width:16px;height:24px;margin-top:2px/)
  assert.match(human, /data-operator-mark="human"/)
  // 无背景、无描边、无内边距；人工态是 8px 线框小人。
  assert.match(human, /background:transparent;padding:0;border:0;box-shadow:none;color:#0f6b63/)
  assert.match(human, /<svg width="8" height="8"[^>]*><circle cx="8" cy="5\.2"/)
  assert.doesNotMatch(human, /data-operator-badge/)
  assert.doesNotMatch(human, /data-ai-mark/)
  // 类型图标独立于操作方标识：SSH 连接始终保留 15px 类型图标。
  assert.match(human, /<svg width="15" height="15" viewBox="0 0 16 16"[^>]*><rect[^>]*x="2.1"[^>]*y="2.9"/)
  assert.match(human, /height:38px/)
  assert.match(human, /padding:3px 4px 3px 5px/)
  for (const mode of ['agent', 'idle', undefined]) {
    const html = renderRow({ row: { ...base, mode }, name: 'kafka', rowKey: 'connection:svc-ai' })
    assert.match(html, /data-row-operator="ai"/, `${mode} 应视为 AI 负责`)
    assert.match(html, /data-ai-mark="true"/, `${mode} 应显示无背景 AI 标识`)
    assert.match(html, /data-operator-mark="ai"/)
    assert.match(html, />AI</)
    assert.match(html, /font-size:7\.5px;font-weight:800/)
    assert.match(html, /color:#5b3fc4/)
    assert.doesNotMatch(html, /data-operator-badge/)
    assert.doesNotMatch(html, /data-operator-mark="human"/)
    assert.match(html, /height:38px/)
    assert.match(html, /<svg width="15" height="15" viewBox="0 0 16 16"[^>]*><rect[^>]*x="2.1"[^>]*y="2.9"/)
  }
  // 文件夹行保持原槽位，不出现操作方纵向前缀。
  const folder = renderRow({ folder: true, rowKey: 'folder:aaa', name: 'aaa', open: true })
  assert.doesNotMatch(folder, /data-row-prefix="operator-slot"|data-operator-mark/)
  const docker = renderRow({ row: { ...base, id: 'svc-docker', type: 'docker', mode: 'idle' }, name: 'kafka', rowKey: 'connection:svc-docker' })
  assert.match(docker, /viewBox="0 0 16 16"/)
  assert.match(docker, /M2\.2 7\.4h2\.1V5\.5/)
})

test('should render two-level auto folders as normal editable folders', () => {
  const folder = (id, name, path, children = []) => ({ kind: 'folder', id, name, group: { path }, children })
  const tree = {
    tree: { version: 1, revision: 1, roots: [folder('cl', '金融os / sy-main03', ['cl'], [folder('ns', 'npl / npl-dev', ['cl', 'ns'], [{ kind: 'connection', serviceId: 'f1' }])])] },
    writable: true,
  }
  const html = renderToStaticMarkup(React.createElement(ConnectionDrawer, {
    rows: [{ id: 'f1', name: 'tonggtp', type: 'finos', status: 'online', namespace: 'npl-dev' }],
    connected: true, busy: false, open: true, ready: true,
    tree, preferences: { mode: 'docked', expanded: ['cl', 'ns'] },
    select() {}, closeTerminals() {}, openConnections() {}, deleteConnections() {}, split() {}, create() {}, dismiss() {},
    request: async () => ({}), savePreferences: async () => {}, onDocked() {}, onInteract() {},
  }))
  // 两层目录各自独立成行，不再合并成一条「数据中心 / 集群 / 项目 / 命名空间」。
  assert.equal((html.match(/data-tree-row="folder:/g) || []).length, 2)
  assert.match(html, /data-tree-row="folder:cl"/)
  assert.match(html, /data-tree-row="folder:ns"/)
  assert.match(html, /data-tree-row="connection:f1"/)
  assert.ok(html.includes('aria-label="删除文件夹 金融os / sy-main03"'))
  assert.ok(html.includes('aria-label="删除文件夹 npl / npl-dev"'))
  // 文件夹行显示直接下一级计数（含子文件夹与连接，不递归）：cl 下 1 个子文件夹，ns 下 1 条连接。
  assert.equal((html.match(/下一级 1 项（不含更深层级）/g) || []).length, 2)
  // v4 树头默认单行：搜索/筛选/新建入口常驻，搜索框与浮层按需展开，不再占默认高度。
  assert.match(html, /data-tree-search-toggle="true"/)
  assert.match(html, /data-tree-filter-toggle="true"/)
  assert.match(html, /data-tree-new-toggle="true"/)
  assert.doesNotMatch(html, /data-fold-all/)
  assert.doesNotMatch(html, /data-tree-search="true"/)
})

test('folder open state: normal mode follows expanded, filter mode defaults open but folds manually', () => {
  // 普通态：只看持久化的展开记忆。
  assert.equal(folderIsOpen('a', false, ['a'], []), true)
  assert.equal(folderIsOpen('a', false, [], []), false)
  // 筛选态：默认全开（保证命中项可见），手动收起记录在 filterFolded。
  assert.equal(folderIsOpen('a', true, [], []), true, '筛选期间文件夹默认展开')
  assert.equal(folderIsOpen('a', true, [], ['a']), false, '筛选期间手动收起仍然生效')
  assert.equal(folderIsOpen('a', true, ['a'], ['a']), false, '收起优先于普通态的展开记忆')
})

test('tree head stays a single compact row with search, filter and new menu triggers', () => {
  const tree = { tree: { version: 1, revision: 1, roots: [{ kind: 'connection', serviceId: 'ai' }] }, writable: true }
  const html = renderToStaticMarkup(React.createElement(ConnectionDrawer, {
    rows: [{ id: 'ai', name: 'kafka', type: 'ssh', status: 'online', mode: 'agent' }],
    connected: true, busy: false, open: true, ready: true,
    tree, preferences: { mode: 'docked', expanded: [] },
    select() {}, closeTerminals() {}, openConnections() {}, deleteConnections() {}, split() {}, create() {}, dismiss() {},
    request: async () => ({}), savePreferences: async () => {}, onDocked() {}, onInteract() {},
  }))
  assert.match(html, /data-tree-head="true"/)
  const head = html.slice(html.indexOf('data-tree-head="true"'), html.indexOf('data-tree-scroller="true"'))
  assert.match(head, /data-tree-titlebar="true"/)
  assert.match(head, /data-tree-tools="true"/)
  assert.match(head, /data-tree-count="true"[^>]*>1</)
  assert.match(head, /aria-label="搜索连接"/)
  assert.match(head, /aria-label="筛选操作方"/)
  assert.match(head, /aria-label="新建菜单"/)
  assert.match(head, />新建</)
  // 默认不渲染搜索输入框或浮层菜单；旧独立工具按钮全部收进「新建」菜单。
  assert.doesNotMatch(head, /<input/)
  assert.doesNotMatch(head, /data-fold-all|data-operator-filter|data-tree-filter-menu|data-tree-new-menu/)
  assert.doesNotMatch(head, /aria-label="新建连接"|aria-label="新建文件夹"/)
  assert.doesNotMatch(html, /操作方<\/span>/, '操作方不再作为独立标签占一行')
})

test('operator filter trigger defaults to all with the popover closed', () => {
  const tree = { tree: { version: 1, revision: 1, roots: [{ kind: 'connection', serviceId: 'ai' }, { kind: 'connection', serviceId: 'human' }] }, writable: true }
  const html = renderToStaticMarkup(React.createElement(ConnectionDrawer, {
    rows: [
      { id: 'ai', name: 'kafka', type: 'ssh', status: 'online', mode: 'agent' },
      { id: 'human', name: 'redis', type: 'ssh', status: 'online', mode: 'human' },
    ],
    connected: true, busy: false, open: true, ready: true,
    tree, preferences: { mode: 'docked', expanded: [] },
    select() {}, closeTerminals() {}, openConnections() {}, deleteConnections() {}, split() {}, create() {}, dismiss() {},
    request: async () => ({}), savePreferences: async () => {}, onDocked() {}, onInteract() {},
  }))
  const filter = html.match(/<button[^>]*data-tree-filter-toggle="true"[^>]*>/)?.[0] ?? ''
  assert.match(filter, /aria-haspopup="menu"/)
  assert.match(filter, /aria-expanded="false"/)
  assert.doesNotMatch(html, /data-operator-filter=/, '筛选选项收进浮层，默认不渲染')
  assert.doesNotMatch(html, /data-tree-filter-menu/)
  // 默认「全部」时两类连接都渲染。
  assert.match(html, /data-tree-row="connection:ai"/)
  assert.match(html, /data-tree-row="connection:human"/)
})

test('should disconnect from the row action without touching delete', () => {
  const calls = []
  const element = ConnectionTreeRow(rowProps({
    row: { id: 'svc-1', name: 'kafka', type: 'ssh', status: 'online' },
    name: 'kafka', rowKey: 'connection:svc-1',
    onDisconnect() { calls.push('disconnect') },
    onDelete() { calls.push('delete') },
  }))
  const actions = element.props.children.find(child => child?.props?.['data-row-actions'])
  const disconnect = actions.props.children.find(child => child?.props?.['data-row-action'] === 'disconnect')
  assert.ok(disconnect, '缺少断开连接按钮')
  disconnect.props.onClick({ stopPropagation() {} })
  assert.deepEqual(calls, ['disconnect'])
})

test('should disable disconnect when the row has no live session', () => {
  const connection = status => renderRow({ row: { id: 'svc-1', name: 'kafka', type: 'ssh', status }, name: 'kafka', rowKey: 'connection:svc-1', canDisconnect: status === 'online' || status === 'connecting' })
  const offlineButton = connection('offline').match(/<button[^>]*data-row-action="disconnect"[^>]*>/)?.[0] || ''
  assert.match(offlineButton, /disabled=""/)
  assert.match(offlineButton, /title="连接未建立"/)
  const onlineButton = connection('online').match(/<button[^>]*data-row-action="disconnect"[^>]*>/)?.[0] || ''
  assert.doesNotMatch(onlineButton, /disabled=""/)
  assert.match(onlineButton, /title="断开连接"/)
})

test('should open a connection only on double click and keep folders single-click only', () => {
  const calls = []
  const element = ConnectionTreeRow(rowProps({
    row: { id: 'svc-1', name: 'kafka', type: 'ssh', status: 'offline' },
    name: 'kafka', rowKey: 'connection:svc-1',
    onActivate() { calls.push('activate') },
    onOpen() { calls.push('open') },
  }))
  const nameButton = element.props.children.find(child => child?.props?.['data-terminal-choice'])
  assert.ok(nameButton, '连接行缺少名称按钮')
  nameButton.props.onClick()
  assert.deepEqual(calls, ['activate'], '单击只切换视图')
  nameButton.props.onDoubleClick({ preventDefault() {}, stopPropagation() {} })
  assert.deepEqual(calls, ['activate', 'open'], '双击才发起连接')

  const folder = ConnectionTreeRow(rowProps({ folder: true, name: 'aaa', rowKey: 'folder:aaa', onOpen() { calls.push('folder-open') } }))
  const expand = folder.props.children.find(child => child?.props?.['aria-expanded'] !== undefined)
  assert.equal(expand.props.onDoubleClick, undefined, '文件夹不提供双击连接')
})

test('ctrl and shift clicks pick rows instead of activating the terminal', () => {
  const calls = []
  const element = ConnectionTreeRow(rowProps({
    row: { id: 'svc-1', name: 'kafka', type: 'ssh', status: 'online' },
    name: 'kafka', rowKey: 'connection:svc-1',
    onActivate() { calls.push('activate') },
    onOpen() { calls.push('open') },
    onCheck(event) { calls.push(['check', event.shiftKey, event.ctrlKey]) },
  }))
  const nameButton = element.props.children.find(child => child?.props?.['data-terminal-choice'])
  const click = overrides => ({ preventDefault() {}, stopPropagation() {}, shiftKey: false, ctrlKey: false, metaKey: false, ...overrides })
  nameButton.props.onClick(click({ ctrlKey: true }))
  nameButton.props.onClick(click({ shiftKey: true }))
  assert.deepEqual(calls, [['check', false, true], ['check', true, false]], '带修饰键时只勾选，不切换终端')
  nameButton.props.onClick(click({}))
  assert.equal(calls.at(-1), 'activate', '普通单击仍只切换视图')
  // 带修饰键的双击不触发首次连接。
  nameButton.props.onDoubleClick(click({ ctrlKey: true }))
  assert.equal(calls.at(-1), 'activate')

  const checkbox = element.props.children[0].props.children
  checkbox.props.onClick(click({ shiftKey: true }))
  assert.deepEqual(calls.at(-1), ['check', true, false], '复选框同样把修饰键交给批量选择')
  assert.equal(checkbox.props.readOnly, true)
  assert.match(checkbox.props.title, /Ctrl\/Cmd\+单击多选/)
})

test('hover style keeps checks hidden until hover or focus', () => {
  const css = renderToStaticMarkup(React.createElement(TreeHoverStyle))
  assert.match(css, /\[data-tree-row\]:hover \.tree-check/)
  assert.match(css, /\[data-checked=[^\]]+\] \.tree-check/)
  assert.match(css, /visibility:hidden;pointer-events:none/)
  assert.doesNotMatch(css, /tree-more/)
})

test('inline folder edit row keeps default name and inline hints', () => {
  const html = renderToStaticMarkup(React.createElement(InlineFolderEditRow, { depth: 1, value: DEFAULT_FOLDER_NAME, busy: false, onChange() {}, onCommit() {}, onCancel() {} }))
  assert.match(html, /data-inline-edit="true"/)
  assert.match(html, /aria-label="文件夹名称"/)
  assert.match(html, /value="新建文件夹"/)
  assert.doesNotMatch(html, /maxlength=/i)
  assert.match(html, /↵ 确认 · Esc 取消/)
  assert.doesNotMatch(html, /<button/)
  assert.match(html, /width:14px;height:20px/)
})

test('inline folder edit row locks the input while a request is pending', () => {
  const html = renderToStaticMarkup(React.createElement(InlineFolderEditRow, { depth: 0, value: '项目', busy: true, onChange() {}, onCommit() {}, onCancel() {} }))
  assert.match(html, /disabled=""/)
  assert.match(html, /保存中…/)
})

/** 取菜单项，未命中时给出可读失败信息。 */
const menuItem = (items, id) => {
  const found = items.find(item => item.id === id)
  assert.ok(found, `菜单缺少 ${id}，实际 ${items.map(item => item.id).join(',')}`)
  return found
}

test('should default folder deletion to promoting children and confirm subtree removal twice', () => {
  const node = {
    kind: 'folder', id: 'f', name: '生产', children: [
      { kind: 'folder', id: 'f2', name: '内层', children: [{ kind: 'connection', serviceId: 'a' }] },
      { kind: 'connection', serviceId: 'b' },
    ],
  }
  assert.deepEqual(folderDeleteImpact(node), { folders: 1, connections: 2 })
  const props = { name: '生产', impact: folderDeleteImpact(node), onCancel() {}, onOnly() {}, onAll() {}, onConfirmAll() {} }
  const choose = renderToStaticMarkup(React.createElement(FolderDeleteDialog, { ...props, stage: 'choose' }))
  assert.match(choose, /data-delete-stage="choose"/)
  assert.match(choose, /只删分组，子项移到上一级/)
  assert.match(choose, /子文件夹与连接记录都保留/)
  assert.match(choose, /连同子项一起删除/)
  assert.match(choose, /2 条连接记录也会删除/)
  assert.match(choose, /data-delete-action="only"/)
  assert.match(choose, /data-delete-action="all"/)
  // 两步共用浮壳，视觉一致；取消/返回保持可见的 tonal 按钮。
  assert.match(choose, /data-shell="floating"/)
  assert.match(choose, /re-btn re-btn-tonal/)
  assert.doesNotMatch(choose, /rgba\(15,\s*23,\s*42/)

  const confirm = renderToStaticMarkup(React.createElement(FolderDeleteDialog, { ...props, stage: 'confirm' }))
  assert.match(confirm, /data-delete-stage="confirm"/)
  assert.match(confirm, /再次确认：连同子项删除/)
  assert.match(confirm, /无法撤销/)
  assert.match(confirm, /data-delete-action="confirm-all"/)
  assert.match(confirm, /data-shell="floating"/)
  assert.match(confirm, /re-btn-solid re-btn-danger/)
  assert.match(confirm, /re-btn re-btn-tonal/)
})

test('should keep folder delete enabled even when the folder is not empty', () => {
  let removed = 0
  const base = {
    folder: true, writable: true, connected: true, depth: 0, terminalCount: 0,
    active: false, hasRow: false, editable: false, maxDepth: 3,
    actions: { createConnection() {}, createFolder() {}, rename() {}, close() {}, removeFolder() { removed++ }, split() {}, edit() {} },
  }
  const empty = menuItem(buildRowMenu({ ...base, childCount: 0 }), 'delete')
  assert.equal(empty.disabled, false)
  assert.equal(empty.title, undefined)

  const full = menuItem(buildRowMenu({ ...base, childCount: 2 }), 'delete')
  assert.equal(full.disabled, false)
  assert.match(full.title, /移到上一级/)
  full.run()
  assert.equal(removed, 1)
})

test('should keep folder and connection menus to their own actions', () => {
  const actions = { createConnection() {}, createFolder() {}, rename() {}, close() {}, removeFolder() {}, split() {}, edit() {}, clone() {} }
  const folder = buildRowMenu({ folder: true, writable: true, connected: true, depth: 3, childCount: 0, terminalCount: 0, active: false, hasRow: false, editable: false, maxDepth: 3, actions })
  assert.deepEqual(folder.map(item => item.id), ['newConnection', 'newFolder', 'rename', 'close', 'delete'])
  assert.equal(menuItem(folder, 'newConnection').disabled, false)
  assert.equal(menuItem(folder, 'newFolder').disabled, true)
  assert.match(menuItem(folder, 'newFolder').title, /4 层/)

  const connection = buildRowMenu({ folder: false, writable: true, connected: true, depth: 0, childCount: 0, terminalCount: 1, active: false, hasRow: true, editable: true, cloneable: true, maxDepth: 3, actions })
  assert.deepEqual(connection.map(item => item.id), ['split', 'edit', 'clone', 'rename', 'disconnect'])
  assert.equal(menuItem(connection, 'clone').label, '克隆连接')
  assert.doesNotMatch(connection.map(item => item.id).join(','), /delete|newConnection|newFolder/)
})

test('folder create entries stay visible with a reason when they cannot run', () => {
  const actions = { createConnection() {}, createFolder() {}, rename() {}, close() {}, removeFolder() {}, split() {}, edit() {} }
  const base = { folder: true, writable: true, connected: true, depth: 0, childCount: 0, terminalCount: 0, active: false, hasRow: false, editable: false, maxDepth: 3, actions }
  // 未连接只禁用「新建连接」，就地建文件夹仍可用。
  const offline = buildRowMenu({ ...base, connected: false })
  assert.equal(menuItem(offline, 'newConnection').disabled, true)
  assert.match(menuItem(offline, 'newConnection').title, /连接服务不可用/)
  assert.equal(menuItem(offline, 'newFolder').disabled, false)
  // 只读树禁用「新建文件夹」，新建连接仍可发起（落组由宿主另行校验）。
  const readonly = buildRowMenu({ ...base, writable: false })
  assert.equal(menuItem(readonly, 'newConnection').disabled, false)
  assert.equal(menuItem(readonly, 'newFolder').disabled, true)
  assert.match(menuItem(readonly, 'newFolder').title, /只读连接树/)
  // 两个入口都会真正触发各自的 action。
  let created = 0, folders = 0
  const runs = buildRowMenu({ ...base, actions: { ...actions, createConnection() { created++ }, createFolder() { folders++ } } })
  menuItem(runs, 'newConnection').run()
  menuItem(runs, 'newFolder').run()
  assert.equal(created, 1)
  assert.equal(folders, 1)
})

test('should disable edit for non-editable connections but keep it visible', () => {
  const actions = { createConnection() {}, createFolder() {}, rename() {}, close() {}, removeFolder() {}, split() {}, edit() {} }
  const items = buildRowMenu({ folder: false, writable: true, connected: true, depth: 0, childCount: 0, terminalCount: 1, active: false, hasRow: true, editable: false, maxDepth: 3, actions })
  const item = menuItem(items, 'edit')
  assert.equal(item.disabled, true)
  assert.match(item.title, /不支持编辑目标/)
  assert.equal(menuItem(items, 'rename').disabled, false)
})

test('should allow overlay connections and local Docker engine to edit their configuration', () => {
  assert.equal(canEditConnection({ type: 'ssh' }), true)
  assert.equal(canEditConnection({ type: 'docker' }), true)
  assert.equal(canEditConnection({ type: 'docker', engine: true }), true, '本机 Docker 连接也支持编辑名称与容器')
  assert.equal(canEditConnection({ type: 'finos' }, 'finos'), true, '宿主声明的覆盖层类型可以编辑目标')
  assert.equal(canEditConnection({ type: 'finos' }), false, '未声明覆盖层类型时不放开')
  assert.equal(canEditConnection(undefined, 'finos'), false)
})

test('clone support maps to saved SSH and Docker records only', () => {
  assert.equal(canCloneConnection({ type: 'ssh' }), true)
  assert.equal(canCloneConnection({ type: 'docker' }), true, '本机 Docker 同样支持克隆')
  assert.equal(canCloneConnection({ type: 'finos' }), false, '覆盖层类型不显示克隆入口')
  assert.equal(canCloneConnection(undefined), false)
})

test('should let overlay connections enter the editor only when the host declares their kind', () => {
  const tree = { tree: { version: 1, revision: 1, roots: [{ kind: 'connection', serviceId: 'cloud' }] }, writable: true }
  const props = editableKind => ({
    rows: [{ id: 'cloud', name: '云端', type: 'finos', status: 'offline' }], connected: true, busy: false, open: true, ready: true,
    tree, preferences: { mode: 'docked', expanded: [] }, editableKind,
    select() {}, closeTerminals() {}, openConnections() {}, deleteConnections() {}, split() {}, create() {}, dismiss() {},
    request: async () => ({}), savePreferences: async () => {}, onDocked() {}, onInteract() {},
  })
  const editButton = html => html.match(/<button[^>]*data-row-action="edit"[^>]*>/)?.[0] || ''
  const enabled = editButton(renderToStaticMarkup(React.createElement(ConnectionDrawer, props('finos'))))
  assert.match(enabled, /aria-label="编辑连接 云端"/)
  assert.doesNotMatch(enabled, /disabled=""/, '声明覆盖层类型后编辑按钮应可用')
  const disabled = editButton(renderToStaticMarkup(React.createElement(ConnectionDrawer, props(undefined))))
  assert.match(disabled, /disabled=""/, '未声明覆盖层类型时保持禁用')
})

test('row context menu opens on the row and keyboard, without starting a drag', () => {
  const calls = []
  const element = ConnectionTreeRow(rowProps({
    row: { id: 'svc-1', name: 'kafka', type: 'ssh', status: 'online' },
    name: 'kafka', rowKey: 'connection:svc-1',
    onPointerDown() { calls.push('drag') },
    onContextMenu(event) { calls.push(['context', event.clientX, event.clientY]) },
    onMenuKey(trigger) { calls.push(['key', trigger]) },
  }))
  const row = element
  const fakeEvent = { preventDefault() {}, stopPropagation() {}, clientX: 24, clientY: 36, currentTarget: { tagName: 'DIV' } }
  row.props.onContextMenu(fakeEvent)
  assert.deepEqual(calls.at(-1), ['context', 24, 36])
  row.props.onKeyDown({ key: 'F10', shiftKey: true, preventDefault() {}, stopPropagation() {}, currentTarget: { tagName: 'DIV' } })
  assert.equal(calls.at(-1)[0], 'key')
  row.props.onKeyDown({ key: 'ContextMenu', shiftKey: false, preventDefault() {}, stopPropagation() {}, currentTarget: { tagName: 'DIV' } })
  assert.equal(calls.at(-1)[0], 'key')
  // 右键按下不进入拖拽。
  row.props.onPointerDown({ button: 2 })
  assert.equal(calls.includes('drag'), false)
  row.props.onPointerDown({ button: 0 })
  assert.equal(calls.includes('drag'), true)
})

test('context menu renders per-row items with disabled reasons', () => {
  const items = buildRowMenu({
    folder: true, writable: true, connected: true, depth: 0, childCount: 2, terminalCount: 0,
    active: false, hasRow: false, editable: false, maxDepth: 3,
    actions: { createConnection() {}, createFolder() {}, rename() {}, close() {}, removeFolder() {}, split() {}, edit() {} },
  })
  const html = renderToStaticMarkup(React.createElement(TreeContextMenu, { state: { x: 20, y: 40, title: 'aaa', items }, onClose() {} }))
  assert.match(html, /role="menu"/)
  assert.match(html, /data-tree-menu="aaa"/)
  assert.match(html, /data-tree-menu-item="delete"/)
  assert.doesNotMatch(html, /data-tree-menu-item="delete"[^>]*disabled=""/)
  assert.match(html, /title="默认只删分组，子项移到上一级"/)
  assert.match(html, /data-tree-menu-item="newFolder"/)
})

test('should reuse the shared menu tokens when the row context menu renders', () => {
  // 与对话框内 .re-menu 对齐：容器 padding/圆角/阴影、组头高度与内边距、条目字号与行高。
  const items = buildRowMenu({
    folder: false, writable: true, connected: true, depth: 0, childCount: 0, terminalCount: 1,
    active: false, hasRow: true, editable: true, cloneable: true, maxDepth: 3,
    actions: { createConnection() {}, createFolder() {}, rename() {}, close() {}, removeFolder() {}, split() {}, edit() {}, clone() {} },
  })
  const html = renderToStaticMarkup(React.createElement(TreeContextMenu, { state: { x: 20, y: 40, title: 'kafka', items }, onClose() {} }))
  assert.match(html, new RegExp(`padding:${MENU_PADDING_Y}px 0`))
  assert.match(html, /border-radius:5px/)
  assert.match(html, /box-shadow:0 8px 20px rgba\(16,24,40,\.08\)/)
  assert.match(html, new RegExp(`height:${MENU_HEAD_HEIGHT}px;padding:0 10px`))
  assert.match(html, /font-size:11px/)
  assert.match(html, new RegExp(`height:${MENU_ITEM_HEIGHT}px;padding:0 10px`))
  assert.match(html, /font-size:12px;line-height:12px/)
  // 克隆连接与其他连接动作共用菜单。
  assert.match(html, /data-tree-menu-item="clone"/)
})

test('should disconnect rather than delete from the connection row menu', () => {
  let closes = 0, edits = 0
  const items = buildRowMenu({
    folder: false, writable: true, connected: true, depth: 0, childCount: 0, terminalCount: 1,
    active: false, hasRow: true, editable: true, cloneable: true, maxDepth: 3,
    actions: { createConnection() {}, createFolder() {}, rename() {}, close() { closes++ }, removeFolder() {}, split() {}, edit() { edits++ }, clone() {} },
  })
  const disconnect = menuItem(items, 'disconnect')
  assert.equal(disconnect.label, '断开连接')
  disconnect.run()
  assert.equal(closes, 1)
  assert.equal(edits, 0)
  // 连接行没有删除记录/新建入口；克隆连接保留在菜单里。
  assert.equal(items.some(item => item.id === 'delete' || item.id === 'newConnection' || item.id === 'newFolder'), false)
  assert.equal(items.some(item => item.id === 'clone'), true)
})

test('clone connection menu only appears for supported records and runs the clone action', () => {
  let cloned = 0
  const actions = { createConnection() {}, createFolder() {}, rename() {}, close() {}, removeFolder() {}, split() {}, edit() {}, clone() { cloned++ } }
  const base = { folder: false, writable: true, connected: true, depth: 0, childCount: 0, terminalCount: 1, active: false, hasRow: true, editable: true, maxDepth: 3, actions }
  const ssh = menuItem(buildRowMenu({ ...base, cloneable: true }), 'clone')
  assert.equal(ssh.label, '克隆连接')
  ssh.run()
  assert.equal(cloned, 1, '菜单项必须调用抽屉的克隆回调')
  assert.equal(buildRowMenu({ ...base, cloneable: false }).some(item => item.id === 'clone'), false, 'FinOS 等类型不显示克隆')
  const readonly = menuItem(buildRowMenu({ ...base, cloneable: true, writable: false }), 'clone')
  assert.equal(readonly.disabled, true)
  assert.match(readonly.title, /只读连接树/)
})

test('should still render an offline placeholder row when a connection is closed', () => {
  const tree = {
    tree: { version: 1, revision: 3, roots: [
      { kind: 'connection', serviceId: 'live' },
      { kind: 'connection', serviceId: 'closed' },
    ] },
    writable: true,
  }
  const rows = [
    { id: 'live', name: 'kafka', type: 'ssh', status: 'online', host: '10.0.0.1', user: 'ops', port: 22 },
    { id: 'closed', name: 'redis', type: 'ssh', status: 'offline', host: '10.0.0.2', user: 'ops', port: 6379 },
  ]
  const html = renderToStaticMarkup(React.createElement(ConnectionDrawer, {
    rows, connected: true, busy: false, open: true, ready: true,
    tree, preferences: { mode: 'docked', expanded: [] },
    select() {}, closeTerminals() {}, openConnections() {}, deleteConnections() {}, split() {}, create() {}, dismiss() {},
    request: async () => ({}), savePreferences: async () => {}, onDocked() {}, onInteract() {},
  }))
  // 树头默认单行：旧的两个独立新建按钮收进新建菜单，模式下拉已删除。
  assert.match(html, /data-tree-new-toggle="true"/)
  assert.doesNotMatch(html, /aria-label="新建文件夹"|aria-label="新建连接"/)
  assert.doesNotMatch(html, /连接列表显示模式/)
  assert.doesNotMatch(html, /跟随宽度|固定宽度|悬浮/)
  assert.doesNotMatch(html, /<select/)
  // 两态图标已移到顶栏：抽屉内部不再自带展开/收起按钮，也不再有收起浮标。
  assert.doesNotMatch(html, /data-toolbar-action="drawer-toggle"/)
  assert.doesNotMatch(html, /data-toolbar-action="drawer-dock"/)
  assert.doesNotMatch(html, /data-drawer-toggle/)
  assert.match(html, /data-drawer-state="docked"/)
  assert.match(html, /data-drawer-open="false"/)
  // 停靠态与主区共用外框：去掉自身背景/圆角/四边边框，只留右分隔线。
  assert.match(html, /data-drawer-panel="docked"/)
  assert.doesNotMatch(html, /class="re-dialog /)
  const pinnedStyle = html.match(/<section[^>]*style="([^"]*)"/)?.[1] ?? ''
  assert.doesNotMatch(pinnedStyle, /background:/)
  assert.doesNotMatch(pinnedStyle, /border-radius/)
  assert.match(pinnedStyle, /border-right:/)
  // 关闭的连接必须仍渲染成一行，而不是从树里消失。
  assert.equal((html.match(/data-tree-row="/g) || []).length, 2)
  assert.match(html, /data-tree-row="connection:closed"/)
  assert.match(html, /redis/)
  // 离线行带灰色状态点与「已断开」提示；在线行仍是「已连接」。
  assert.match(html, /title="已断开"/)
  assert.match(html, /title="已连接"/)
  assert.match(html, /background:var\(--re-muted\)/)
})

test('should frame the popover as a content-sized dialog when collapsed is opened', () => {
  const tree = {
    tree: { version: 1, revision: 1, roots: [{ kind: 'connection', serviceId: 'live' }] },
    writable: true,
  }
  const html = renderToStaticMarkup(React.createElement(ConnectionDrawer, {
    rows: [{ id: 'live', name: 'kafka', type: 'ssh', status: 'online' }], connected: true, busy: false, open: true, ready: true,
    tree, preferences: { mode: 'collapsed', expanded: [] },
    select() {}, closeTerminals() {}, openConnections() {}, deleteConnections() {}, split() {}, create() {}, dismiss() {},
    request: async () => ({}), savePreferences: async () => {}, onDocked() {}, onInteract() {},
  }))
  // 浮层只是收起态下的临时 open：模式仍是 collapsed，关闭后自然回到收起。
  assert.match(html, /data-drawer-state="collapsed"/)
  assert.match(html, /data-drawer-open="true"/)
  assert.match(html, /data-drawer-panel="floating"/)
  // 复用的正是 dialog-kit 的浮动壳与遮罩，而不是另画一套圆角/阴影。
  assert.match(html, /class="re-dialog remote-chrome"[^>]*data-shell="floating"/)
  assert.match(html, /class="re-dialog-overlay"[^>]*data-drawer-scrim="true"/)
  const style = html.match(/<section[^>]*style="([^"]*)"/)?.[1] ?? ''
  assert.match(style, /width:min\(320px, 100%\)/)
  // 高度由内容决定：不写死视口高度，只给上限。
  assert.match(style, /height:auto/)
  assert.match(style, /max-height:100%/)
  assert.doesNotMatch(style, /border-radius:10px/)
  assert.doesNotMatch(style, /box-shadow:0 12px/)
  // 浮层内部滚动容器不再用 flex:1 撑满，根投放区只在拖拽时渲染。
  const scrollerStyle = html.match(/<div[^>]*data-tree-scroller="true"[^>]*style="([^"]*)"/)?.[1] ?? ''
  assert.match(scrollerStyle, /flex:0 1 auto/)
  assert.doesNotMatch(html, /data-tree-root-drop/)
  // 打开浮层不会顺带把树钉回左侧。
  assert.doesNotMatch(html, /aria-label="收起连接树"/)
})

test('should not render any marker or toggle when the tree is collapsed', () => {
  const tree = {
    tree: { version: 1, revision: 1, roots: [{ kind: 'connection', serviceId: 'live' }] },
    writable: true,
  }
  const html = renderToStaticMarkup(React.createElement(ConnectionDrawer, {
    rows: [{ id: 'live', name: 'kafka', type: 'ssh', status: 'online' }], connected: true, busy: false, open: false, ready: true,
    tree, preferences: { mode: 'collapsed', expanded: [] },
    select() {}, closeTerminals() {}, openConnections() {}, deleteConnections() {}, split() {}, create() {}, dismiss() {},
    request: async () => ({}), savePreferences: async () => {}, onDocked() {}, onInteract() {},
  }))
  assert.match(html, /data-drawer-state="collapsed"/)
  assert.match(html, /data-drawer-open="false"/)
  assert.match(html, /data-drawer-panel="collapsed"/)
  // 收起后没有浮标，也没有面板内的按钮；整棵根节点不接收指针事件。
  assert.doesNotMatch(html, /data-drawer-toggle/)
  assert.doesNotMatch(html, /data-toolbar-action="drawer-toggle"/)
  assert.doesNotMatch(html, /data-drawer-scrim/)
  const rootStyle = html.match(/<div[^>]*data-drawer-state="collapsed"[^>]*style="([^"]*)"/)?.[1] ?? ''
  assert.match(rootStyle, /pointer-events:none/)
  // 面板仍在 DOM 中但 display:none，避免每次展开重建整棵树。
  const panelStyle = html.match(/<section[^>]*style="([^"]*)"/)?.[1] ?? ''
  assert.match(panelStyle, /display:none/)
})

test('folder context menu exposes both create entries with their disabled reasons', () => {
  const items = buildRowMenu({
    folder: true, writable: true, connected: false, depth: 0, childCount: 1, terminalCount: 0,
    active: false, hasRow: false, editable: false, maxDepth: 3,
    actions: { createConnection() {}, createFolder() {}, rename() {}, close() {}, removeFolder() {}, split() {}, edit() {} },
  })
  const html = renderToStaticMarkup(React.createElement(TreeContextMenu, { state: { x: 20, y: 40, title: '分组 A', items }, onClose() {} }))
  assert.match(html, /data-tree-menu-item="newConnection"/)
  assert.match(html, /data-tree-menu-item="newFolder"/)
  assert.match(html, /新建连接/)
  assert.match(html, /新建文件夹/)
  // 未连接时「新建连接」保留并说明原因，「新建文件夹」仍可用。
  assert.match(html, /data-tree-menu-item="newConnection"[^>]*disabled=""/)
  assert.match(html, /title="连接服务不可用"/)
  assert.doesNotMatch(html, /data-tree-menu-item="newFolder"[^>]*disabled=""/)
  // 二选一浮层已移除：菜单里不再出现 pop-item 一类的浮层条目。
  assert.doesNotMatch(html, /data-pop-item|tree-popover/)
})

test('inline connection edit row uses the connection icon and label', () => {
  const html = renderToStaticMarkup(React.createElement(InlineFolderEditRow, { depth: 0, kind: 'connection', value: 'kafka', busy: false, onChange() {}, onCommit() {}, onCancel() {} }))
  assert.match(html, /aria-label="连接名称"/)
  assert.doesNotMatch(html, /aria-label="文件夹名称"/)
  assert.doesNotMatch(html, /placeholder=/)
  assert.doesNotMatch(html, /#FBE3B4/)
  assert.match(html, /<rect/)
})

test('should keep folder delete and connection edit/delete on the row while the rest stays in the context menu', () => {
  const folder = renderRow({ folder: true, name: 'aaa', rowKey: 'folder:aaa' })
  const connection = renderRow({ row: { id: 'svc-1', name: 'kafka', type: 'ssh', status: 'online' }, name: 'kafka', rowKey: 'connection:svc-1' })
  assert.match(folder, /data-row-action="delete"/)
  assert.deepEqual((connection.match(/data-row-action="([^"]+)"/g) || []).map(item => item.slice('data-row-action="'.length, -1)), ['edit', 'disconnect', 'delete'])
  assert.doesNotMatch(connection, /data-row-action="split"|data-row-action="rename"/)
  assert.doesNotMatch(folder + connection, /class="tree-more"|aria-haspopup="menu"/)
  // 文件夹没有断开/编辑/克隆；连接没有新建入口/删除文件夹。
  const folderIds = buildRowMenu({
    folder: true, writable: true, connected: true, depth: 0, childCount: 0, terminalCount: 0,
    active: false, hasRow: false, editable: false, maxDepth: 3,
    actions: { createConnection() {}, createFolder() {}, rename() {}, close() {}, removeFolder() {}, split() {}, edit() {} },
  }).map(item => item.id)
  const connectionIds = buildRowMenu({
    folder: false, writable: true, connected: true, depth: 0, childCount: 0, terminalCount: 1,
    active: false, hasRow: true, editable: true, cloneable: true, maxDepth: 3,
    actions: { createConnection() {}, createFolder() {}, rename() {}, close() {}, removeFolder() {}, split() {}, edit() {}, clone() {} },
  }).map(item => item.id)
  assert.deepEqual(folderIds, ['newConnection', 'newFolder', 'rename', 'close', 'delete'])
  assert.deepEqual(connectionIds, ['split', 'edit', 'clone', 'rename', 'disconnect'])
  assert.equal(connectionIds.includes('clone'), true, '连接行保留克隆菜单项')
})

test('should move focus to the next tree choice when ArrowDown is pressed', () => {
  // 用真实 focus() 调用验证焦点落点；抽屉的方向键分支直接走这个函数。
  const focused = []
  const choices = ['connection:a', 'connection:b', 'folder:x'].map(name => ({ name, focus() { focused.push(this.name) } }))
  moveTreeFocus(choices, choices[0], 1)
  assert.deepEqual(focused, ['connection:b'])
  moveTreeFocus(choices, choices[2], 1)
  assert.equal(focused.at(-1), 'connection:a', '末项继续向下应回到首项')
  moveTreeFocus(choices, null, 1)
  assert.equal(focused.at(-1), 'connection:a', '无焦点项时 ArrowDown 落到首项')
  moveTreeFocus(choices, choices[0], -1)
  assert.equal(focused.at(-1), 'folder:x', '首项向上应回到末项')
  moveTreeFocus([], null, 1)
  assert.equal(focused.length, 4, '空列表不移动也不抛错')
})

test('should request close when Tab leaves the popover', () => {
  let closed = 0
  const buttons = [{ focus() { throw new Error('Tab 关闭时不应移动条目焦点') } }]
  const event = { key: 'Tab', prevented: false, preventDefault() { this.prevented = true }, stopPropagation() {} }
  popoverKeyDown(event, buttons, buttons[0], [false], () => { closed++ })
  assert.equal(closed, 1, 'Tab 必须调用 onClose 交还焦点并关闭浮层')
  assert.equal(event.prevented, true, '关闭时必须阻止默认的 Tab 焦点移动')
})

test('源码回归：删除确认绑定树 revision，浮层与停靠态共用实测 top', async () => {
  const { readFile } = await import('node:fs/promises')
  const drawer = await readFile(new URL('../src/client/connection-drawer.ts', import.meta.url), 'utf8')
  assert.match(drawer, /stage: 'choose' \| 'confirm'; revision: number/)
  assert.match(drawer, /setFolderDelete\(\{ node, stage: 'choose', revision: p\.tree\.tree\.revision \}\)/)
  assert.match(drawer, /current\.revision !== p\.tree\?\.tree\.revision \? undefined : current/)
  assert.match(drawer, /run\('deleteFolder', \{ id: target\.node\.id, withChildren \}\)/, '提交仍只按文件夹 id')
  assert.match(drawer, /useIsomorphicLayoutEffect\(\(\) => \{[\s\S]*?observer\.observe\(host\)[\s\S]*?observer\.observe\(panes\)/)
  assert.match(drawer, /return \(\) => observer\.disconnect\(\)/)
  assert.doesNotMatch(drawer, /inset: docked \?|'38px 0 0'/, '浮层不再使用固定 38px')
  assert.match(drawer, /inset: `\$\{top\}px 0 0`/, '两种展示态使用同一实测 top')
})

test('源码选择器快照：方向键只在终端项与文件夹展开控件之间移动', async () => {
  const { readFile } = await import('node:fs/promises')
  const drawer = await readFile(new URL('../src/client/connection-drawer.ts', import.meta.url), 'utf8')
  // 方向键不遍历行内动作；行内动作走 Tab，靠 focus-within 显隐。
  assert.match(drawer, /\[data-terminal-choice\],button\[aria-expanded\]/)
  assert.doesNotMatch(drawer, /tree-more|aria-haspopup="menu"/)
  // 行内编辑与右键菜单编辑共用同一个 p.onEdit，避免两套逻辑漂移。
  assert.match(drawer, /edit: \(\) => p\.onEdit\?\.\(serviceId\)/)
  assert.match(drawer, /onEdit: folder \? undefined : \(\) => p\.onEdit\?\.\(serviceId\)/)
  const folder = renderRow({ folder: true, name: 'aaa', rowKey: 'folder:aaa', open: false })
  assert.match(folder, /aria-expanded="false"/)
  // 文件夹行仍只有展开控件参与方向键遍历；连接行动作不进入该选择器。
  assert.doesNotMatch(folder, /class="tree-more"|aria-haspopup="menu"/)
})

test('selection toolbar splits actions over two rows and keeps move off the first row', () => {
  const html = renderToStaticMarkup(React.createElement(SelectionToolbar, {
    count: 3, canOpen: true, canClose: true, canDelete: true, canMove: true,
    onOpen() {}, onClose() {}, onDelete() {}, onMove() {}, onCancel() {},
  }))
  // 第一行只有打开/关闭/删除/取消；移动只出现在第二行。
  const [first, second] = html.split('data-selection-row="move"')
  assert.ok(second, '缺少移动行')
  assert.deepEqual([...first.matchAll(/data-selection-action="([^"]+)"/g)].map(match => match[1]), ['open', 'close', 'delete', 'cancel'])
  assert.match(second, /data-selection-action="move"/)
  assert.match(second, /移动选中 · 3/)
  assert.match(second, /title="移动选中的 3 个连接到分组"/)
  // 宽度约束：整体 100% + 不换行溢出；按钮等分且可收缩，文字省略。
  assert.match(first, /width:100%;min-width:0/)
  assert.match(first, /flex:1 1 0/)
  assert.match(second, /flex:1 1 100%/)
  assert.doesNotMatch(first, /data-selection-action="move"/)
})

test('selection toolbar reflects disabled states and keeps delete neutral until hover', () => {
  const html = renderToStaticMarkup(React.createElement(SelectionToolbar, {
    count: 1, canOpen: false, canClose: false, canDelete: false, canMove: false,
    onOpen() {}, onClose() {}, onDelete() {}, onMove() {}, onCancel() {},
  }))
  for (const id of ['open', 'close', 'delete', 'move']) assert.match(html, new RegExp(`data-selection-action="${id}"[^>]*disabled=""`))
  // 删除的危险色只在悬停/聚焦规则里，静止态仍是常规文字色。
  assert.match(html, /class="tree-selection-delete"/)
  assert.match(html, /\.tree-selection-delete:hover:not\(:disabled\)/)
  assert.doesNotMatch(html, /class="tree-selection-delete"[^>]*style="[^"]*color:var\(--re-danger/)
  // 取消保持最低权重：无边框、弱化文字。
  assert.match(html, /data-selection-action="cancel"[^>]*style="[^"]*border:1px solid transparent/)
})

test('selection toolbar keeps five actions and caps the count label with ellipsis', () => {
  const html = renderToStaticMarkup(React.createElement(SelectionToolbar, {
    count: 64, canOpen: true, canClose: true, canDelete: false, canMove: false,
    onOpen() {}, onClose() {}, onDelete() {}, onMove() {}, onCancel() {},
  }))
  assert.equal((html.match(/data-selection-action=/g) || []).length, 5)
  assert.match(html, /overflow:hidden;text-overflow:ellipsis;white-space:nowrap">移动选中 · 64</)
})

test('row styles use the real accent token and inherit only the font family', () => {
  const row = renderRow({ folder: true, name: 'aaa', rowKey: 'folder:aaa', active: true })
  // --remote-accent 全仓未定义，改用主题实际提供的 --re-accent。
  assert.doesNotMatch(row, /--remote-accent/)
  assert.match(row, /var\(--re-accent\)/)
  // font:inherit 会重置字号等全部字体属性；这里只继承字族。
  assert.match(row, /font-family:inherit/)
  assert.doesNotMatch(row, /font:inherit/)
})

test('should render a width resizer only when the tree is docked', () => {
  const tree = { tree: { version: 1, revision: 1, roots: [{ kind: 'connection', serviceId: 'live' }] }, writable: true }
  const rows = [{ id: 'live', name: 'kafka', type: 'ssh', status: 'online' }]
  const props = {
    rows, connected: true, busy: false, open: true, ready: true, tree,
    select() {}, closeTerminals() {}, openConnections() {}, deleteConnections() {}, split() {}, create() {}, dismiss() {},
    request: async () => ({}), savePreferences: async () => {}, onDocked() {}, onInteract() {},
  }
  const docked = renderToStaticMarkup(React.createElement(ConnectionDrawer, { ...props, preferences: { mode: 'docked', expanded: [], width: 360 } }))
  // 宽度只经一个 CSS 变量下发：抽屉与主区读同一个值，拖拽时不必重渲染。
  assert.match(docked, /width:var\(--re-tree-width, 240px\)/)
  assert.match(docked, /data-tree-resizer="true"/)
  assert.match(docked, /role="separator"/)
  assert.match(docked, /aria-orientation="vertical"/)
  assert.match(docked, /aria-valuenow="360"/)
  assert.match(docked, /aria-valuemin="200"/)
  assert.match(docked, /aria-valuemax="640"/)
  assert.match(docked, /tabindex="0"/)
  // 拖拽条是独立的 7px 热区，不吃面板内的行点击。
  assert.match(docked, /\[data-tree-resizer\]\{position:absolute;top:0;bottom:0;right:-3px;width:7px;z-index:2;cursor:col-resize;touch-action:none\}/)

  const collapsed = renderToStaticMarkup(React.createElement(ConnectionDrawer, { ...props, preferences: { mode: 'collapsed', expanded: [] } }))
  assert.doesNotMatch(collapsed, /data-tree-resizer/, '浮层态不提供宽度拖拽')
  const root = collapsed.match(/<div[^>]*data-drawer-state="collapsed"[^>]*style="([^"]*)"/)?.[1] ?? ''
  assert.doesNotMatch(root, /--re-tree-width/, '收起态不占宽度')
})

test('should fall back to the default width and ignore junk values', () => {
  const tree = { tree: { version: 1, revision: 1, roots: [] }, writable: true }
  const html = renderToStaticMarkup(React.createElement(ConnectionDrawer, {
    rows: [], connected: true, busy: false, open: true, ready: true, tree,
    preferences: { mode: 'docked', expanded: [], width: 9999 },
    select() {}, closeTerminals() {}, openConnections() {}, deleteConnections() {}, split() {}, create() {}, dismiss() {},
    request: async () => ({}), savePreferences: async () => {}, onDocked() {}, onInteract() {},
  }))
  // 越界值在渲染前就被钳到上限，不会把终端挤没。
  assert.match(html, /aria-valuenow="640"/)
})

test('should offset the main pane with the same width variable the drawer paints', async () => {
  const { readFile } = await import('node:fs/promises')
  const { TREE_WIDTH_DEFAULT, TREE_WIDTH_VAR } = await import('../src/list-preferences.ts')
  const source = await readFile(new URL('../src/client/index.ts', import.meta.url), 'utf8')
  // 主区左边距必须读抽屉写的同一个变量；写死 240px / min(240px,45%) 会让拖拽失效。
  assert.ok(source.includes(`marginLeft: listDocked ? \`var(\${TREE_WIDTH_VAR}, \${TREE_WIDTH_DEFAULT}px)\``), '主区左边距应跟随 TREE_WIDTH_VAR')
  assert.ok(!source.includes("marginLeft: listDocked ? 'min(240px,45%)'"), '不得退回写死的停靠宽度')
})
