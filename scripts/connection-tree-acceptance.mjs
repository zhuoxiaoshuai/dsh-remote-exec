import { createServer } from 'node:http'
import { readFile, mkdir, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { createContext, listen } from '../test/helpers/context.mjs'
import { fakeSession } from '../test/helpers/session.mjs'
import { RemoteExecService } from '../src/service.ts'
import { ConnectionStore } from '../src/connection-store.ts'
import { ViewStateStore } from '../src/workspace/view-state.ts'
import { registerVisualization } from '../src/visualization.ts'
import { FINOS_CONTROL_DEFINITIONS } from '../private/control-contract.ts'
import { FLOATING_DIALOG_RADIUS, FLOATING_DIALOG_SCRIM, FLOATING_DIALOG_SHADOW } from '../src/client/dialog-kit.ts'
import { startHarness } from '../test/helpers/drag-harness.mjs'
const runtime = process.env.DSH_ACCEPT_PLAYWRIGHT
if (!runtime) throw new Error('Set DSH_ACCEPT_PLAYWRIGHT to playwright/index.mjs')
const { chromium } = await import(pathToFileURL(resolve(runtime)).href)
const dir = resolve('artifacts/connection-tree-acceptance'); await mkdir(dir, { recursive: true })
const store = new ConnectionStore('fixture', dir)
await rm(`${store.path}.tree.json`, { force: true })
store.save(['a','b','hidden'].map(id=>({id,name:id,type:'ssh',host:'fixture.test',port:22,user:'test',passwordAuth:false})))
await rm(join(dir, 'view-state.json'), { force: true })
const views = new ViewStateStore(join(dir, 'view-state.json'))
views.update('old-pane', {primary:'a',secondary:'b',focused:'b',ratio:60}, ['a','b','hidden'])
const html = `<!doctype html><html><head><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script src="/react.js"></script><script src="/react-dom.js"></script><script>
const entries=new Map(),root=ReactDOM.createRoot(document.getElementById('root'));const tab={id:'new-pane',signal:new AbortController().signal};const info=()=>({tab});
function render(){const overlay=entries.get('shell.overlay');const seat=entries.get('sidebar.right.pane.tab');root.render(React.createElement(React.Fragment,{},overlay?.({}),seat?.({useTabInfo:info,visible:true})));}
window.__ModuleLoader__={load({factory}){factory(name=>name==='react'?React:ReactDOM).apply({effect:fn=>fn(),sidebarRightTabs:{register:()=>()=>{}},sidebarRight:{openTab(){}},slots:{inject:(_,fn)=>fn(),register:(opts,component)=>{entries.set(opts.name,component);setTimeout(render,0);return()=>{};}}});}};
</script><script src="/client.js"></script></body></html>`
const server = createServer(async(req,res)=>{try{const files={'/react.js':'node_modules/react/umd/react.development.js','/react-dom.js':'node_modules/react-dom/umd/react-dom.development.js','/client.js':'lib/client.js'};res.setHeader('Content-Type',files[req.url]?'text/javascript; charset=utf-8':'text/html; charset=utf-8');res.end(files[req.url]?await readFile(resolve(files[req.url])):html)}catch{res.statusCode=500;res.end()}})
const ctx=createContext({server});let connects=[]
const service=new RemoteExecService(ctx,{store,viewState:views,adapters:[{kind:'ssh',async connect(endpoint){connects.push(endpoint);return fakeSession()}}]})
// 记录宿主实际收到的 workspace-tree-move 参数，用于验证「分组内新建连接」的落组目标。
const treeMoves = []
const treeCalls = []
const treeRequest = service.treeRequest.bind(service)
service.treeRequest = (action, params) => {
  treeCalls.push(action)
  if (action === 'move') treeMoves.push({ parentId: params.parentId, before: params.before ?? null, nodes: (params.nodes ?? []).map(node => ({ ...node })) })
  return treeRequest(action, params)
}
store.migrationWarnings = ['fixture-file：连接记录无效']
// 最小 FinOS 宿主浮层：让 hello 声明 finos 能力，并能在创建时落一条真实 service 行，
// 用于覆盖「分组内 FinOS 新建 → 落组」（平台数据全部来自本地固定值，不触网）。
const finosCalls = []
const finosOverlay = {
  kind: 'finos', available: true, scope: 'fixture',
  controlOperations: FINOS_CONTROL_DEFINITIONS,
  helloFields: () => ({ finos: true, finosScope: 'fixture' }),
  async handleControl(context, params) {
    const method = context.meta.method
    finosCalls.push(method)
    if (method === 'provider.finos-login-status') return { state: 'ok' }
    if (method === 'provider.finos-resources') {
      const diagnostic = { step: 'fixture', method, path: '/fixture', elapsedMs: 1 }
      if (params.level === 'navigation') return { navigation: [{ id: 'dc-a', name: '数据中心 A', clusters: [{ id: 'cluster-a', name: '集群 A', projects: [{ id: 'project-a', name: '项目 A', namespaces: ['shared'] }] }] }], diagnostic }
      if (params.level === 'workloads') return { workloads: [{ uid: 'deploy-a', name: 'web', kind: 'Deployment', state: 'Running' }], diagnostic }
      return { pods: [{ uid: 'pod-a', name: 'web-0', state: 'Running', containers: ['app'] }], diagnostic }
    }
    if (method === 'provider.create-finos-session') return { service: await context.service.createSsh({ host: 'finos-fixture.test', user: 'probe', port: 22 }) }
    throw new Error(`METHOD_UNAVAILABLE: fixture overlay 不支持 ${method}`)
  },
  dispose() {},
}
const dispose=registerVisualization(ctx,{serviceFor:()=>service, overlay:finosOverlay});const port=await listen(server)
const steps = []
let step = 0
const mark = name => { steps.push(name); console.log(`STEP ${String(++step).padStart(2, '0')}: ${name}`) }
const waitFor = async (check, message, timeout = 8000) => {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const value = await check()
    if (value) return value
    await new Promise(done => setTimeout(done, 50))
  }
  throw new Error(`等待超时：${message}`)
}
let browser
try {
  browser=await chromium.launch({channel:'msedge',headless:true});const page=await browser.newPage({viewport:{width:1200,height:900}})
  page.setDefaultTimeout(12000)
  const errors=[];page.on('pageerror',error=>(errors.push(error.message),console.log('PAGE ERROR',error.message)))
  page.on('console',message=>{ if (message.type()==='error'||message.type()==='warning') console.log('PAGE CONSOLE',message.type(),message.text()) })
  const scope = 'section[aria-label="连接分组"]'
  const tree = () => service.treeSnapshot().tree
  const rootFolder = () => tree().roots.find(node => node.kind === 'folder')
  const folderChildren = () => rootFolder()?.children ?? []
  const childIds = () => folderChildren().map(node => node.kind === 'folder' ? `folder:${node.id}` : `connection:${node.serviceId}`)
  const domFolderRows = parentId => page.locator(`${scope} [data-tree-row^="connection:"]`).evaluateAll((rows, id) => rows.filter(row => row.getAttribute('data-parent') === id).map(row => row.getAttribute('data-tree-row')), parentId)
  // 拖拽状态行：只认拖拽文案，避免和错误/警告行混在一起。
  const dragStatus = () => page.locator(`${scope} [role="status"]`).filter({ hasText: /^(移动 \d+ 项|移入 |放到 |移到根目录末尾|此处不能放置)/ })
  const statusText = async () => (await dragStatus().allTextContents()).join(' | ')
  const borderOf = key => page.evaluate(([selector, rowKey]) => {
    const row = document.querySelector(`${selector} [data-tree-row="${rowKey}"]`)
    return row ? getComputedStyle(row).borderTopColor : null
  }, [scope, key])
  // 当前被高亮（落点）的行；idle 颜色即未高亮时的透明边框。
  const highlightedRows = idle => page.locator(`${scope} [data-tree-row]`).evaluateAll((rows, idleColor) => rows.filter(row => getComputedStyle(row).borderTopColor !== idleColor).map(row => row.getAttribute('data-tree-row')), idle)
  const rowBox = async selector => {
    const row = page.locator(selector).first()
    await row.scrollIntoViewIfNeeded()
    return row.boundingBox()
  }
  const beginDrag = async selector => {
    const box = await rowBox(selector)
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    // 按下即拖：位移超过 4px 立即拿起，不等待任何长按门限。
    await page.mouse.move(x, y - 8, { steps: 3 })
  }
  // 拿起后源行卸载、其余行上移并跑 180ms 让位过渡。先把指针移出行区清掉落点，
  // 等布局回到「无空隙」稳定态再量；这样量到的中心与命中快照（同样无空隙）一致。
  const aimAfterLift = async selector => {
    const scroller = await page.locator('[data-tree-scroller]').boundingBox()
    await page.mouse.move(scroller.x + scroller.width / 2, scroller.y - 12, { steps: 4 })
    await page.waitForTimeout(260)
    return rowBox(selector)
  }
  // 行内操作已收进右键菜单：右键行节点打开菜单，再按文案选择条目。
  const openRowMenu = async row => {
    await row.scrollIntoViewIfNeeded()
    await row.click({ button: 'right' })
    const menu = page.getByRole('menu')
    await menu.waitFor()
    return menu
  }
  const chooseRowItem = async (row, label) => {
    const menu = await openRowMenu(row)
    await menu.getByRole('menuitem', { name: label, exact: true }).click()
  }
  // 两态由顶栏两枚按钮驱动：停靠图标负责展示 ↔ 收起，「终端列表」按钮在收起态下开合浮层。
  // 浮层不是第三种持久状态，点外部 / Esc / 再点按钮都回到收起。
  const drawerMark = () => page.locator('[data-drawer-state]').evaluate(el => ({ state: el.getAttribute('data-drawer-state'), open: el.getAttribute('data-drawer-open') }))
  const panelOf = name => page.locator(`[data-drawer-panel="${name}"]`)
  /** 收起态面板 display:none，等状态标记而不是等可见性。 */
  const waitDrawer = (state, open) => page.waitForFunction(([next, opened]) => {
    const el = document.querySelector('[data-drawer-state]')
    return !!el && el.getAttribute('data-drawer-state') === next && el.getAttribute('data-drawer-open') === opened
  }, [state, open])
  const dockToggle = () => page.locator('[data-toolbar-action="drawer-dock"]')
  const listToggle = () => page.locator('[data-toolbar-action="drawer-list"]')
  const ensureCollapsed = async () => {
    const { state, open } = await drawerMark()
    if (state === 'collapsed' && open === 'false') return
    // 收起由停靠图标完成；浮层态则用「终端列表」按钮关掉浮层。
    if (state === 'docked') await dockToggle().click()
    else await listToggle().click()
    await waitDrawer('collapsed', 'false')
  }
  const ensureDocked = async () => {
    if ((await drawerMark()).state === 'docked') return
    await dockToggle().click()
    await waitDrawer('docked', 'false')
  }
  const openFloating = async () => {
    await ensureCollapsed()
    await listToggle().click()
    await panelOf('floating').waitFor()
    await waitDrawer('collapsed', 'true')
  }
  /** 涉及树内按钮 / 行的步骤先确保抽屉可见；展示态最稳，浮层态同样可用。 */
  const ensureDrawer = async () => {
    if (await page.locator(scope).isVisible()) return
    await ensureDocked()
  }
  const clickRow = async key => {
    await page.locator(`[data-tree-row="connection:${key}"] [data-terminal-choice]`).click()
    await page.waitForFunction(id => document.activeElement?.closest('[data-terminal-content]')?.getAttribute('data-terminal-content') === id, key)
  }

  await service.connect('a');await service.connect('b')
  mark('启动：两条连接在线、hidden 离线，旧连接警告默认收起')
  await page.goto(`http://127.0.0.1:${port}`);await page.getByRole('button',{name:'终端',exact:true}).waitFor({timeout:5000}).catch(async error=>{console.log(await page.evaluate(()=>[...document.querySelectorAll('button')].map(e=>({text:e.textContent,aria:e.getAttribute('aria-label'),rect:e.getBoundingClientRect().toJSON()}))));await page.screenshot({path:join(dir,'debug.png')});throw error})
  await page.waitForFunction(()=>[...document.querySelectorAll('[data-terminal-content]')].filter(el=>el.getBoundingClientRect().height>0).length===2)
  assert.equal(service.statusOf('hidden'),'offline');assert.equal(service.statusOf('a'),'online');assert.equal(service.statusOf('b'),'online')
  await page.getByText('有 1 条旧连接未导入',{exact:false}).waitFor()
  assert.equal(await page.getByText('fixture-file：连接记录无效',{exact:true}).count(),0)
  await page.getByRole('button',{name:'查看详情',exact:true}).click();await page.getByText('fixture-file：连接记录无效',{exact:true}).waitFor()
  await page.getByRole('button',{name:'收起详情',exact:true}).click()

  mark('分栏比例：ArrowUp 后落盘 55，刷新后保持')
  await page.getByRole('separator',{name:'调整上下终端高度'}).press('ArrowUp');await page.waitForTimeout(400)
  assert.equal(JSON.parse(await readFile(join(dir,'view-state.json'),'utf8')).default.ratio,55)
  await page.reload();await page.waitForFunction(()=>[...document.querySelectorAll('[data-terminal-content]')].filter(el=>el.getBoundingClientRect().height>0).length===2)
  assert.equal(service.statusOf('hidden'),'offline');assert.deepEqual(errors,[])
  assert.equal(await page.getByRole('separator',{name:'调整上下终端高度'}).getAttribute('aria-valuenow'),'55')

  mark('Alt+Backquote 在可见终端间切换焦点')
  await page.waitForFunction(()=>document.activeElement?.closest('[data-terminal-content]')?.getAttribute('data-terminal-content')==='b')
  await page.keyboard.press('Alt+Backquote')
  await page.waitForFunction(()=>document.activeElement?.closest('[data-terminal-content]')?.getAttribute('data-terminal-content')==='hidden')
  await page.waitForTimeout(200)
  await page.keyboard.press('Alt+Shift+Backquote')
  await page.waitForFunction(()=>document.activeElement?.closest('[data-terminal-content]')?.getAttribute('data-terminal-content')==='b')

  mark('新建类按钮带视觉加号；新建终端浮层点外部可关闭')
  const addIconCount = name => page.getByRole('button', { name, exact: true }).locator('[data-add-icon]').count()
  assert.equal(await addIconCount('新增终端'), 1, '顶栏「新建」必须有视觉加号')
  assert.equal(await addIconCount('新建文件夹'), 1, '树头「文件夹」必须有视觉加号')
  assert.equal(await addIconCount('新建连接'), 1, '树头「连接」必须有视觉加号')
  // 顶栏入口：点浮层内部保持打开，点外部关闭。
  await page.getByRole('button', { name: '新增终端', exact: true }).click()
  const topMenu = page.getByRole('dialog', { name: '新建终端' })
  await topMenu.waitFor()
  await topMenu.getByText('新建终端', { exact: true }).click()
  assert.equal(await topMenu.isVisible(), true, '点击浮层内部不得关闭')
  await page.getByRole('button', { name: '终端', exact: true }).click()
  await topMenu.waitFor({ state: 'detached' })
  // 树头入口使用同一份浮层与关闭规则。
  await ensureDrawer()
  await page.getByRole('button', { name: '新建连接', exact: true }).click()
  const treeMenu = page.getByRole('dialog', { name: '新建终端' })
  await treeMenu.waitFor()
  await page.getByRole('button', { name: '终端', exact: true }).click()
  await treeMenu.waitFor({ state: 'detached' })

  mark('就地新建文件夹：Enter 提交，没有保存按钮')
  await ensureDrawer()
  await clickRow('a')
  await page.getByRole('button',{name:'新建文件夹',exact:true}).click()
  const nameInput=page.getByRole('textbox',{name:'文件夹名称'})
  await nameInput.waitFor()
  // 草稿行与落盘后的文件夹行必须在同一纵向位置：保存前后不允许跳动。
  const editBox = await page.locator('[data-inline-edit]').boundingBox()
  assert.ok(editBox, '新建草稿行必须可测量')
  await nameInput.fill('项目 A'); await nameInput.press('Enter')
  const folder = await waitFor(() => rootFolder(), '新建文件夹写入树')
  const folderKey = `folder:${folder.id}`
  const folderRow = page.locator(`[data-tree-row="${folderKey}"]`)
  await folderRow.waitFor()
  const savedBox = await folderRow.boundingBox()
  assert.ok(savedBox, '保存后的文件夹行必须可测量')
  assert.ok(Math.abs(savedBox.y - editBox.y) <= 1, `保存前后位置不得跳动：草稿行 ${editBox.y}px，保存后 ${savedBox.y}px`)
  assert.equal(await page.getByRole('button', { name: '保存', exact: true }).count(), 0)

  mark('文件夹行菜单：两个新建入口一步直达，条目与可用态固定')
  const folderMenu0 = await openRowMenu(folderRow)
  const folderItems0 = folderMenu0.getByRole('menuitem')
  assert.deepEqual(await folderItems0.evaluateAll(items => items.map(item => item.getAttribute('data-tree-menu-item'))), ['newConnection', 'newFolder', 'rename', 'close', 'delete'])
  assert.deepEqual(await folderItems0.evaluateAll(items => items.map(item => item.textContent)), ['新建连接', '新建文件夹', '重命名', '关闭分组终端', '删除文件夹'])
  // 分组刚建好、还没有终端：两个新建入口与重命名/删除可用，关闭分组终端保持禁用。
  assert.deepEqual(await folderItems0.evaluateAll(items => items.map(item => item.disabled)), [false, false, false, true, false])
  await page.keyboard.press('Escape')
  await folderMenu0.waitFor({state:'detached'})
  // 菜单已卸载、行本身不可聚焦；Esc 只需保证焦点不留在菜单里。
  assert.equal(await page.evaluate(()=>!!document.activeElement?.closest('[role="menu"]')), false)

  mark('行内重命名：输入法组合期 Enter 不提交，组合结束后 Enter 提交')
  await chooseRowItem(folderRow, '重命名')
  await nameInput.waitFor()
  const revisionBeforeIme = tree().revision
  await nameInput.fill('输入法分组')
  await nameInput.evaluate(el => el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })))
  await nameInput.press('Enter')
  await page.waitForTimeout(200)
  assert.equal(await page.locator('[data-inline-edit]').count(), 1)
  assert.equal(tree().revision, revisionBeforeIme, '组合期 Enter 不应提交')
  assert.equal(rootFolder().name, '项目 A')
  await nameInput.evaluate(el => el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
  await nameInput.fill('项目 B'); await nameInput.press('Enter')
  await page.locator(`[data-tree-row="${folderKey}"]`, { hasText: '项目 B' }).waitFor()

  mark('行内操作：文件夹保留垃圾桶；连接行默认隐藏编辑/删除，悬停才出现')
  await page.mouse.move(0, 0)
  await folderRow.hover()
  // 文件夹行保留一个删除入口；连接行改成悬停出现的编辑与删除。
  assert.equal(await page.locator(`${scope} [data-tree-row] .tree-row-delete`).count(), 1)
  assert.equal(await folderRow.getByRole('button',{name:'删除文件夹 项目 B',exact:true}).count(),1)
  assert.equal(await folderRow.getByRole('button',{name:'删除文件夹 项目 B',exact:true}).isEnabled(), true)
  assert.equal(await page.locator(`${scope} .tree-more`).count(), 0)

  // 连接行：三个图标常驻 DOM，默认 visibility:hidden，行 hover 后 visible；顺序固定为编辑、断开、删除。
  const connectionRow = page.locator('[data-tree-row="connection:a"]')
  const connectionActions = connectionRow.locator('[data-row-actions]')
  await page.mouse.move(0, 0)
  await page.waitForTimeout(120)
  assert.equal(await connectionActions.count(), 1, '三个图标常驻 DOM，不得条件渲染')
  assert.equal(await connectionActions.evaluate(el => getComputedStyle(el).visibility), 'hidden', '未悬停时必须隐藏')
  await connectionRow.hover()
  await page.waitForTimeout(160)
  assert.equal(await connectionActions.evaluate(el => getComputedStyle(el).visibility), 'visible', '悬停后必须可见')
  assert.deepEqual(await connectionActions.locator('button').evaluateAll(nodes => nodes.map(node => node.dataset.rowAction)), ['edit','disconnect','delete'], '顺序必须是编辑、断开连接、删除')
  assert.equal(await connectionRow.getByRole('button',{name:'编辑连接 a',exact:true}).isEnabled(), true)
  assert.equal(await connectionRow.getByRole('button',{name:'删除连接 a',exact:true}).isEnabled(), true)

  // 点编辑：打开连接编辑弹窗，关闭后抽屉重新打开。
  await connectionRow.getByRole('button',{name:'编辑连接 a',exact:true}).click()
  const editDialog = page.getByRole('dialog',{name:'编辑连接'})
  await editDialog.waitFor()
  await editDialog.getByRole('button',{name:'关闭',exact:true}).click()
  await editDialog.waitFor({state:'detached'})
  await ensureDrawer()

  // 点删除：先打开确认框，取消后连接记录必须保留。
  await connectionRow.hover()
  await connectionRow.getByRole('button',{name:'删除连接 a',exact:true}).click()
  const deleteDialog = page.getByRole('dialog',{name:'删除连接记录'})
  await deleteDialog.waitFor()
  assert.match(await deleteDialog.textContent(), /移除“a”的保存记录/, '确认框必须写明作用对象')
  await deleteDialog.getByRole('button',{name:'取消',exact:true}).click()
  await deleteDialog.waitFor({state:'detached'})
  assert.ok(service.list().some(row => row.id === 'a'), '取消删除后连接记录必须保留')
  await ensureDrawer()

  // 右键菜单仍保留断开、分屏打开、重命名、编辑连接与克隆连接。
  const connectionMenu = await openRowMenu(connectionRow)
  assert.deepEqual(await connectionMenu.getByRole('menuitem').evaluateAll(items => items.map(item => item.textContent)), ['分屏打开','编辑连接','克隆连接','重命名','断开连接'])
  const cloneItem = connectionMenu.getByRole('menuitem', { name: '克隆连接', exact: true })
  assert.equal(await cloneItem.isEnabled(), true)
  // 从菜单触发克隆：应生成一条相邻的离线副本记录。
  const beforeClone = new Set(service.list().map(row => row.id))
  await cloneItem.click()
  const cloned = await waitFor(() => service.list().find(row => !beforeClone.has(row.id)), '克隆连接记录')
  assert.match(cloned.name, / · 副本$/)
  assert.equal(treeCalls.includes('cloneConnection'), true, '必须调用 workspace-tree-cloneConnection')
  await service.treeRequest('removeConnection', { ids: [cloned.id] })
  await waitFor(() => !service.list().some(row => row.id === cloned.id), '清理克隆记录')

  // 同一份操作进了右键菜单：四项顺序与文案固定，删除仍可用。
  const folderMenu = await openRowMenu(folderRow)
  assert.deepEqual(await folderMenu.getByRole('menuitem').evaluateAll(items => items.map(item => item.textContent)), ['新建连接','新建文件夹','重命名','关闭分组终端','删除文件夹'])
  assert.equal(await folderMenu.getByRole('menuitem',{name:'删除文件夹',exact:true}).isEnabled(), true)
  // 克隆只在连接行菜单出现：行内不加按钮，文件夹菜单没有克隆项。
  assert.equal(await page.locator(scope).getByRole('button', { name: /克隆/ }).count(), 0, '连接树不得有行内克隆按钮')
  assert.equal(await page.locator('[data-tree-menu-item="clone"]').count(), 0, '文件夹菜单不得有克隆项')
  // 与对话框 .re-menu 同一套 token：容器 3px 0 / 圆角 5 / 阴影 8px 20px，组头 20px，条目 11.5px。
  const menuTokens = await folderMenu.evaluate(el => ({ radius: getComputedStyle(el).borderRadius, padding: getComputedStyle(el).padding, shadow: getComputedStyle(el).boxShadow }))
  assert.equal(menuTokens.radius, '5px')
  assert.equal(menuTokens.padding, '3px 0px')
  assert.match(menuTokens.shadow, /8px 20px/)
  assert.equal(await folderMenu.locator('div').first().evaluate(el => getComputedStyle(el).height), '20px', '组头高度必须与 .re-menu 一致')
  assert.equal(await folderMenu.getByRole('menuitem').first().evaluate(el => getComputedStyle(el).fontSize), '12px', '条目字号必须与 .re-menu 一致')
  await page.keyboard.press('Escape')
  await folderMenu.waitFor({state:'detached'})

  mark('快速拖动必须激活：按下后立刻移动越过 4px 即拿起，Esc 取消不改树')
  const fastIdle = await borderOf(folderKey)
  const fastRevision = tree().revision
  const fastMoves = treeMoves.length
  const fastConnects = connects.length
  const fastSource = await rowBox('[data-tree-row="connection:a"]')
  await page.mouse.move(fastSource.x + fastSource.width / 2, fastSource.y + fastSource.height / 2)
  await page.mouse.down()
  // 按下即拖：不等待任何长按门限，立刻移向分组行。若有人把 320ms 门槛加回来，
  // 拖拽不会开始，下面两条即时断言必须变红（后面为了量目标会绕行，不能只靠末尾状态）。
  await page.mouse.move(fastSource.x + fastSource.width / 2, fastSource.y + fastSource.height / 2 - 8, { steps: 3 })
  // 不等门限：1.5s 内拿不起来就算回归（轮询后再断言，失败时能给出实际值）。
  let lifted = 0
  for (let i = 0; i < 30 && !lifted; i++) {
    lifted = await dragStatus().count()
    if (!lifted) await page.waitForTimeout(50)
  }
  assert.equal(lifted, 1, '按下即拖 1.5s 内必须进入拖拽态')
  assert.equal(await page.locator('[data-drag-card="dragging"]').count(), 1, '快速拖动必须出现拖拽卡片')
  // 拖拽态必须禁用原生文本选择：行本身 user-select:none，且全局 body 也临时关闭。
  assert.equal(await page.locator('[data-tree-row="connection:b"]').evaluate(el => getComputedStyle(el).userSelect), 'none', '整行拖拽手柄必须禁用原生选择')
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).userSelect), 'none', '拖拽期间必须全局禁用文本选择')
  assert.equal(await page.evaluate(() => window.getSelection()?.toString() ?? ''), '', '拖拽期间不得出现文本选区')
  const fastTarget = await aimAfterLift(`[data-tree-row="${folderKey}"]`)
  await page.mouse.move(fastTarget.x + fastTarget.width / 2, fastTarget.y + fastTarget.height / 2, { steps: 2 })
  assert.equal(await dragStatus().count(), 1, '快速拖动必须进入拖拽态')
  assert.equal(await statusText(), '移入 项目 B', '快速拖动应命中分组行')
  assert.equal(await page.locator('[data-drag-card="dragging"]').count(), 1, '快速拖动必须出现拖拽卡片')
  assert.deepEqual(await highlightedRows(fastIdle), [folderKey], '快速拖动应点亮落点行')
  await page.keyboard.press('Escape')
  await waitFor(async () => (await dragStatus().count()) === 0, 'Esc 后清空状态行')
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.body).userSelect), 'none', '拖拽结束后必须恢复文本选择')
  // 与 Esc 取消路径一致：指针移回源行再松手，点击抑制必须生效，不能误激活 a。
  const fastSourceBack = await rowBox('[data-tree-row="connection:a"]')
  await page.mouse.move(fastSourceBack.x + fastSourceBack.width / 2, fastSourceBack.y + fastSourceBack.height / 2, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(150)
  assert.equal(tree().revision, fastRevision, '取消后不应移动节点')
  assert.equal(treeMoves.length, fastMoves, '取消后不应发出移动请求')
  assert.equal(connects.length, fastConnects, '拖拽不应触发连接')
  assert.deepEqual(childIds(), [], 'a 不应进入分组')

  mark('整行拖拽：a 进入分组且不触发连接')
  const connectsBeforeDrag=connects.length
  // 目标坐标在拿起并让位后量：与用户看到的布局、以及命中快照同源。
  await beginDrag('[data-tree-row="connection:a"]')
  const folderBox=await aimAfterLift(`[data-tree-row="${folderKey}"]`)
  await page.mouse.move(folderBox.x+folderBox.width/2,folderBox.y+folderBox.height/2,{steps:12})
  assert.equal(await statusText(), '移入 项目 B')
  await page.mouse.up()
  // 新建的分组默认未展开，拖入后需要展开才能看到子项。
  const toggle=page.getByRole('button',{name:'展开 项目 B',exact:true})
  if (await toggle.count()) await toggle.click()
  await page.locator('[data-tree-row="connection:a"]').waitFor()
  assert.equal(connects.length,connectsBeforeDrag)
  assert.deepEqual(childIds(), ['connection:a'])
  assert.equal(await page.locator('[data-tree-row="connection:a"]').getAttribute('data-parent'), folder.id)

  mark('多选批量移动：b 进入同一分组')
  await page.locator('[data-tree-row="connection:b"]').hover()
  await page.getByRole('checkbox',{name:'选择 b'}).check()
  await page.getByRole('button',{name:/移动选中/}).click()
  await page.getByRole('combobox',{name:'目标文件夹'}).selectOption(folder.id)
  await page.getByRole('button',{name:'移动',exact:true}).click()
  await waitFor(() => childIds().join(',') === 'connection:a,connection:b', '批量移动写入树')
  assert.deepEqual(await domFolderRows(folder.id), ['connection:a', 'connection:b'])
  await page.getByRole('button',{name:'取消',exact:true}).click()
  const idleBorder = await borderOf(folderKey)

  mark('拖到搜索框：先确认已进入拖拽态，松手后复位且不落点')
  await beginDrag('[data-tree-row="connection:b"]')
  const folderBox2=await aimAfterLift(`[data-tree-row="${folderKey}"]`)
  await page.mouse.move(folderBox2.x+folderBox2.width/2,folderBox2.y+folderBox2.height/2,{steps:12})
  await dragStatus().first().waitFor()
  assert.equal(await statusText(), '移入 项目 B')
  assert.deepEqual(await highlightedRows(idleBorder), [folderKey], '目标行应有高亮')
  const searchBox=await page.getByRole('searchbox',{name:'搜索终端'}).boundingBox()
  await page.mouse.move(searchBox.x+searchBox.width/2,searchBox.y+searchBox.height/2,{steps:12})
  assert.deepEqual(await highlightedRows(idleBorder), [], '离开行后高亮消失')
  assert.equal(await dragStatus().count(), 1, '离开行只清落点，保留状态行')
  const revisionBeforeCancel=tree().revision
  await page.mouse.up()
  await waitFor(async () => (await dragStatus().count()) === 0, '松手后清空状态行')
  assert.equal(await borderOf(folderKey), idleBorder)
  assert.equal(tree().revision,revisionBeforeCancel)
  await page.getByRole('searchbox',{name:'搜索终端'}).waitFor()
  await clickRow('a')

  mark('拖拽中按 Esc：状态复位、不落点、点击抑制复位')
  await beginDrag('[data-tree-row="connection:b"]')
  const folderBox3=await aimAfterLift(`[data-tree-row="${folderKey}"]`)
  await page.mouse.move(folderBox3.x+folderBox3.width/2,folderBox3.y+folderBox3.height/2,{steps:12})
  await dragStatus().first().waitFor()
  assert.equal(await statusText(), '移入 项目 B')
  assert.deepEqual(await highlightedRows(idleBorder), [folderKey])
  const revisionBeforeEsc=tree().revision
  await page.keyboard.press('Escape')
  await waitFor(async () => (await dragStatus().count()) === 0, 'Esc 后清空状态行')
  assert.deepEqual(await highlightedRows(idleBorder), [])
  // Esc 取消后把指针移回源行再松手：点击抑制必须仍然生效，不能误激活 b。
  const escSourceBox=await rowBox('[data-tree-row="connection:b"]')
  await page.mouse.move(escSourceBox.x+escSourceBox.width/2,escSourceBox.y+escSourceBox.height/2,{steps:12})
  await page.mouse.up()
  await page.waitForTimeout(200)
  assert.notEqual(await page.evaluate(()=>document.activeElement?.closest('[data-terminal-content]')?.getAttribute('data-terminal-content')),'b','Esc 取消后松手不应切到 b')
  assert.equal(tree().revision,revisionBeforeEsc)
  // 随后的点击必须恢复可用，证明抑制位已按同一延后逻辑放行。
  await clickRow('a')

  mark('落点语义：放到 a 前 / a 后 改变同级顺序')
  await beginDrag('[data-tree-row="connection:b"]')
  const aBox=await aimAfterLift('[data-tree-row="connection:a"]')
  await page.mouse.move(aBox.x+aBox.width/2,aBox.y+aBox.height*0.15,{steps:12})
  assert.equal(await statusText(), '放到 a 前')
  await page.mouse.up()
  await waitFor(() => childIds().join(',') === 'connection:b,connection:a', 'b 移到 a 前')
  await waitFor(async () => (await domFolderRows(folder.id)).join(',') === 'connection:b,connection:a', 'DOM 显示 b 在 a 前')
  await beginDrag('[data-tree-row="connection:b"]')
  const aBox2=await aimAfterLift('[data-tree-row="connection:a"]')
  await page.mouse.move(aBox2.x+aBox2.width/2,aBox2.y+aBox2.height*0.85,{steps:12})
  assert.equal(await statusText(), '放到 a 后')
  await page.mouse.up()
  await waitFor(() => childIds().join(',') === 'connection:a,connection:b', 'b 移到 a 后')
  await waitFor(async () => (await domFolderRows(folder.id)).join(',') === 'connection:a,connection:b', 'DOM 显示 b 在 a 后')
  mark('从行内按钮起手拖动：不触发删除，不移动、不打开终端')
  const revisionIcons = tree().revision
  const movesIcons = treeMoves.length
  const connectsIcons = connects.length
  // 行内动作有两类：文件夹垃圾桶、连接行悬停出现的编辑/删除。两者都不得起手拖拽。
  {
    await folderRow.hover()
    const iconBox = await folderRow.locator('.tree-row-delete').boundingBox()
    const bBox = await rowBox('[data-tree-row="connection:b"]')
    await page.mouse.move(iconBox.x + iconBox.width / 2, iconBox.y + iconBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(bBox.x + bBox.width / 2, bBox.y + bBox.height * 0.85, { steps: 12 })
    // 拖拽进行中就断言：行内按钮在 pointerdown 即停止冒泡，状态行必须始终为 0。
    // 放到松手之后采样恒为真，等于没有断言。
    assert.equal(await dragStatus().count(), 0, '按住行内删除拖动不应出现状态行')
    await page.mouse.up()
    await page.waitForTimeout(150)
    // 图标起手不参与拖拽，松手时 click 也不会回派到原图标。
    assert.equal(await page.getByRole('dialog', { name: /删除文件夹/ }).count(), 0, '拖动后松手不应打开删除确认')
    assert.equal(await page.locator('[data-inline-edit]').count(), 0, '拖动后松手不应进入编辑态')
    assert.equal(await page.locator('[data-tree-row="connection:a"]').count(), 1, '拖动后松手不应删除连接')

    const connectionRow = page.locator('[data-tree-row="connection:a"]')
    await connectionRow.hover()
    const editBox = await connectionRow.locator('[data-row-action="edit"]').boundingBox()
    const bBox2 = await rowBox('[data-tree-row="connection:b"]')
    await page.mouse.move(editBox.x + editBox.width / 2, editBox.y + editBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(bBox2.x + bBox2.width / 2, bBox2.y + bBox2.height * 0.85, { steps: 12 })
    assert.equal(await dragStatus().count(), 0, '按住连接行编辑图标拖动不应出现状态行')
    await page.mouse.up()
    await page.waitForTimeout(150)
    assert.equal(await page.getByRole('dialog', { name: '编辑连接' }).count(), 0, '图标起手拖动后松手不应打开编辑弹窗')
    assert.equal(await page.getByRole('dialog', { name: '删除连接记录' }).count(), 0, '图标起手拖动后松手不应打开删除确认')
  }
  assert.equal(tree().revision, revisionIcons, '从图标起手拖动不应移动')
  assert.equal(treeMoves.length, movesIcons)
  assert.equal(connects.length, connectsIcons, '不应打开终端')

  mark('根目录投放区：拖起后才出现，从分组拖回根目录末尾')
  const bBox=await rowBox('[data-tree-row="connection:b"]')
  await page.mouse.move(bBox.x+bBox.width/2,bBox.y+bBox.height/2)
  await page.mouse.down()
  // 与整行拖拽一致：按下即拖，不等长按门限。
  await page.mouse.move(bBox.x+bBox.width/2,bBox.y+bBox.height/2-8,{steps:3})
  // 非拖拽态不渲染投放区；拿起后才出现，避免收起 / 静止时占一大块空白。
  const rootZone=page.locator('[data-tree-root-drop]')
  await rootZone.waitFor()
  // 拿起后源行卸载，根投放区随内容上移（扁槽只补回 10px），必须按用户看到的位置量。
  const zoneBox=await rootZone.boundingBox()
  await page.mouse.move(zoneBox.x+zoneBox.width/2,zoneBox.y+zoneBox.height/2,{steps:12})
  assert.equal(await statusText(), '移到根目录末尾')
  assert.deepEqual(await highlightedRows(idleBorder), [], '根投放区不该点亮任何一行')
  await page.mouse.up()
  await waitFor(() => tree().roots.at(-1)?.kind === 'connection' && tree().roots.at(-1)?.serviceId === 'b', '连接回到根目录末尾')
  assert.deepEqual(folderChildren().map(node => node.serviceId), ['a'])
  await waitFor(async () => (await page.locator('[data-tree-row="connection:b"]').getAttribute('data-parent')) === '', '根级行 data-parent 为空')

  mark('拖到面板标题：先有落点再取消，复位且不改变树')
  const titleBox=await page.getByText(/^连接 · \d+$/).first().boundingBox()
  const revisionBeforeTitle=tree().revision
  const folderBox4=await rowBox(`[data-tree-row="${folderKey}"]`)
  await beginDrag('[data-tree-row="connection:b"]')
  await page.mouse.move(folderBox4.x+folderBox4.width/2,folderBox4.y+folderBox4.height/2,{steps:12})
  await dragStatus().first().waitFor()
  assert.equal(await statusText(), '移入 项目 B')
  assert.deepEqual(await highlightedRows(idleBorder), [folderKey])
  await page.mouse.move(titleBox.x+titleBox.width/2,titleBox.y+titleBox.height/2,{steps:12})
  assert.deepEqual(await highlightedRows(idleBorder), [])
  await page.mouse.up()
  await waitFor(async () => (await dragStatus().count()) === 0, '松手后清空状态行')
  assert.equal(tree().revision,revisionBeforeTitle)
  assert.deepEqual(folderChildren().map(node => node.serviceId), ['a'])
  assert.equal(tree().roots.at(-1).serviceId, 'b')
  await clickRow('a')

  mark('刷新后分组结构与根目录连接保持')
  await page.waitForTimeout(350)
  await page.reload()
  await page.waitForFunction(()=>[...document.querySelectorAll('[data-terminal-content]')].filter(el=>el.getBoundingClientRect().height>0).length>=2)
  await page.locator(`[data-tree-row="${folderKey}"]`).waitFor()
  assert.deepEqual(folderChildren().map(node => node.serviceId), ['a'])
  assert.equal(rootFolder().children[0].serviceId,'a')
  assert.equal(tree().roots.at(-1).serviceId, 'b')
  assert.equal(await page.locator('[data-tree-row="connection:b"]').getAttribute('data-parent'), '')
  await page.screenshot({path:join(dir,'wide.png')})
  await page.evaluate(()=>{document.documentElement.style.colorScheme='dark'})
  await page.waitForTimeout(200)
  await page.screenshot({path:join(dir,'wide-dark.png')})

  mark('两态 + 浮层：展示让出左边距，收起归零，浮层按内容定高并拍浅深色四图')
  const marginOf = () => page.locator('[data-tree-panes]').evaluate(el => getComputedStyle(el).marginLeft)
  await ensureDocked()
  await page.waitForTimeout(200)
  assert.equal(await marginOf(), '240px', '展示态主区必须让出 240px 左边距')
  // 两枚入口同源：展示态入口整枚卸载，按下态由常驻的停靠图标承担。
  assert.equal(await page.locator('[data-toolbar-action="drawer-list"]').count(), 0, '展示态不得渲染入口按钮')
  assert.equal(await page.locator('[data-toolbar-action="drawer-dock"]').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('[data-drawer-toggle]').count(), 0, '抽屉内不得再有贴边浮标')
  await page.evaluate(() => { document.body.removeAttribute('data-ds-dark-theme'); document.documentElement.style.colorScheme = 'light' })
  await page.waitForTimeout(200)
  await ensureCollapsed()
  assert.equal(await marginOf(), '0px', '收起后主区左边距必须归零')
  await page.waitForTimeout(200)
  await page.screenshot({ path: join(dir, 'collapsed-light.png') })
  await openFloating()
  await page.waitForTimeout(200)
  // 浮层几何：宽度按面板常规宽度，高度贴着内容，不铺满视口。
  const floatBox = await panelOf('floating').boundingBox()
  const viewportBox = page.viewportSize()
  assert.ok(floatBox.width <= 340, `浮层宽度必须 ≤340，实际 ${floatBox.width}px`)
  assert.ok(floatBox.y >= 38, `浮层不得盖住顶栏，实际 y=${floatBox.y}`)
  assert.ok(floatBox.height < viewportBox.height - 38 - 24, `浮层高度必须跟着内容走，实际 ${floatBox.height}px`)
  console.log(`FLOAT box=${JSON.stringify({ width: Math.round(floatBox.width), height: Math.round(floatBox.height), top: Math.round(floatBox.y) })}`)
  assert.equal(await page.locator('[data-tree-root-drop]').count(), 0, '非拖拽态不得渲染根投放区')
  // 圆角 / 双层阴影 / 30% 遮罩与 dialog-kit 的浮动壳逐字一致。
  const floatTokens = await panelOf('floating').evaluate((el, tokens) => {
    const overlay = el.closest('[data-drawer-scrim]')
    const probe = document.createElement('div')
    probe.style.cssText = `position:absolute;left:-9999px;border-radius:${tokens.radius}px;box-shadow:${tokens.shadow};background:${tokens.scrim}`
    el.appendChild(probe)
    const expected = getComputedStyle(probe)
    const result = {
      radius: getComputedStyle(el).borderTopLeftRadius,
      shadow: getComputedStyle(el).boxShadow,
      scrim: overlay ? getComputedStyle(overlay).backgroundColor : '',
      expectedRadius: expected.borderTopLeftRadius,
      expectedShadow: expected.boxShadow,
      expectedScrim: expected.backgroundColor,
    }
    probe.remove()
    return result
  }, { radius: FLOATING_DIALOG_RADIUS, shadow: FLOATING_DIALOG_SHADOW, scrim: FLOATING_DIALOG_SCRIM })
  assert.equal(floatTokens.radius, floatTokens.expectedRadius, '浮层圆角必须复用 dialog-kit')
  assert.equal(floatTokens.shadow, floatTokens.expectedShadow, '浮层双层阴影必须复用 dialog-kit')
  assert.equal(floatTokens.scrim, floatTokens.expectedScrim, '浮层遮罩必须复用 dialog-kit 的 30% 值')
  await page.screenshot({ path: join(dir, 'floating-light.png') })
  await page.evaluate(() => { document.documentElement.style.colorScheme = 'dark'; document.body.setAttribute('data-ds-dark-theme', '') })
  await page.waitForTimeout(250)
  await page.screenshot({ path: join(dir, 'floating-dark.png') })
  await ensureCollapsed()
  assert.equal(await marginOf(), '0px', '浮层关闭后主区左边距必须归零')
  await page.waitForTimeout(200)
  await page.screenshot({ path: join(dir, 'collapsed-dark.png') })
  await page.evaluate(() => { document.body.removeAttribute('data-ds-dark-theme'); document.documentElement.style.colorScheme = 'light' })
  await ensureDocked()
  await page.waitForTimeout(250)

  mark('顶栏可见性：终端列表只在收起态渲染，切换图标常驻，邻居接受左移')
  await ensureDocked()
  await page.waitForTimeout(200)
  const listEntry = page.locator('[data-toolbar-action="drawer-list"]')
  const dockEntry = page.locator('[data-toolbar-action="drawer-dock"]')
  const afterEntry = page.locator('[data-toolbar-action="drawer-dock"] + div')
  const topbarShot = name => page.screenshot({ path: join(dir, name), clip: { x: 0, y: 0, width: 1200, height: 40 } })
  assert.equal(await listEntry.count(), 0, '展示态必须整枚卸载入口按钮')
  assert.equal(await dockEntry.isVisible(), true, '切换图标两态常驻')
  const afterDocked = await afterEntry.boundingBox()
  await topbarShot('topbar-docked-light.png')
  await ensureCollapsed()
  assert.equal(await listEntry.count(), 1, '收起态必须渲染入口按钮')
  const afterCollapsed = await afterEntry.boundingBox()
  assert.ok(afterCollapsed.x > afterDocked.x, `收起态入口出现后其后按钮应右移：docked ${afterDocked.x} / collapsed ${afterCollapsed.x}`)
  await topbarShot('topbar-collapsed-light.png')
  await openFloating()
  assert.equal(await listEntry.getAttribute('aria-pressed'), 'true', '浮层打开时入口必须为按下态')
  await ensureCollapsed()
  // 深色两张：同一组状态再拍一遍。
  await page.evaluate(() => { document.body.setAttribute('data-ds-dark-theme', ''); document.documentElement.style.colorScheme = 'dark' })
  await page.waitForTimeout(200)
  await topbarShot('topbar-collapsed-dark.png')
  await ensureDocked()
  await page.waitForTimeout(200)
  await topbarShot('topbar-docked-dark.png')
  await page.evaluate(() => { document.body.removeAttribute('data-ds-dark-theme'); document.documentElement.style.colorScheme = 'light' })
  await page.waitForTimeout(200)

  mark('240px 窄栏：面板宽 240 且浮层不溢出')
  await ensureDocked()
  await page.waitForTimeout(300)
  const panel=page.locator(scope)
  const panelWidth=await panel.evaluate(el=>el.getBoundingClientRect().width)
  assert.equal(Math.round(panelWidth),240)
  const pinnedRow=page.locator('[data-tree-row^="folder:"]').first()
  const pinnedMenu=await openRowMenu(pinnedRow)
  const menuBox=await pinnedMenu.boundingBox()
  const menuViewport=await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
  assert.ok(menuBox, '窄栏必须能打开行菜单')
  assert.ok(menuBox.width<=236, `菜单宽度 ${menuBox.width} 超出行菜单规格 236`)
  assert.ok(menuBox.x>=0 && menuBox.x+menuBox.width<=menuViewport.width, '菜单不得超出视口宽度')
  assert.ok(menuBox.y>=0 && menuBox.y+menuBox.height<=menuViewport.height, '菜单不得超出视口高度')
  await page.screenshot({path:join(dir,'narrow-pinned.png')})

  mark('展示态面板外松手：只取消并复位，随后空白处拖动不产生移动请求')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(120)
  const panelBox = await panel.boundingBox()
  const movesBeforeOutside = treeMoves.length
  const revisionBeforeOutside = tree().revision
  const folderBoxOutside = await rowBox(`[data-tree-row="${folderKey}"]`)
  await beginDrag('[data-tree-row="connection:b"]')
  await page.mouse.move(folderBoxOutside.x + folderBoxOutside.width / 2, folderBoxOutside.y + folderBoxOutside.height / 2, { steps: 12 })
  await dragStatus().first().waitFor()
  assert.equal(await statusText(), '移入 项目 B')
  // 指针移到面板右侧的终端区（抽屉根节点之外）再松手：只取消，不提交落点。
  await page.mouse.move(panelBox.x + panelBox.width + 120, panelBox.y + 200, { steps: 12 })
  await page.mouse.up()
  await waitFor(async () => (await dragStatus().count()) === 0, '面板外松手后清空状态行')
  assert.equal(tree().revision, revisionBeforeOutside)
  assert.equal(treeMoves.length, movesBeforeOutside)
  // 空白处（标题）按下后拖到行再松手：没有拖拽会话，不应产生移动请求。
  const blankBox = await page.getByText(/^连接 · \d+$/).first().boundingBox()
  await page.mouse.move(blankBox.x + blankBox.width / 2, blankBox.y + blankBox.height / 2)
  await page.mouse.down()
  const folderBoxBlank = await rowBox(`[data-tree-row="${folderKey}"]`)
  await page.mouse.move(folderBoxBlank.x + folderBoxBlank.width / 2, folderBoxBlank.y + folderBoxBlank.height / 2, { steps: 12 })
  await page.mouse.up()
  await page.waitForTimeout(300)
  assert.equal(treeMoves.length, movesBeforeOutside, '空白处按下不应产生移动请求')
  assert.equal(await dragStatus().count(), 0)

  mark('落点复核：悬停后改窗口尺寸改变指针下的元素，松手不落点')
  const guardRevision = tree().revision
  const guardMoves = treeMoves.length
  // 指针命中的锚点：行键 / 根投放区 'root' / 空白与遮罩 null。
  const anchorAt = (x, y) => page.evaluate(([px, py]) => {
    const element = document.elementFromPoint(px, py)
    const row = element?.closest('[data-tree-row]')
    if (row) return row.getAttribute('data-tree-row')
    return element?.closest('[data-tree-root-drop]') ? 'root' : null
  }, [x, y])
  // 用分组内的 a：拖到根末尾是真实移动，缓存落点若被重放会改变 revision
  //（b 已在根末尾，重放是 no-op，被相同树抑制，测不出落点复核）。
  await beginDrag('[data-tree-row="connection:a"]')
  // 命中快照按拿起后布局：根投放区随源行卸载上移，指针要指向用户看到的位置。
  const guardZone = await rootZone.boundingBox()
  const guardX = guardZone.x + guardZone.width / 2, guardY = guardZone.y + guardZone.height / 2
  await page.mouse.move(guardX, guardY, { steps: 12 })
  assert.equal(await statusText(), '移到根目录末尾')
  assert.equal(await anchorAt(guardX, guardY), 'root', '悬停后指针下应是根投放区')
  // 不派发 pointermove，只缩小窗口：面板与滚动区一起收缩，指针下的根投放区被裁掉。
  // 树内容较短时，滚动区底边不随窗口收缩被裁到指针上方；
  // 直接把视窗缩到指针以下，让指针离开视口（elementFromPoint 变空）来验证松手复核。
  await page.setViewportSize({ width: 1200, height: Math.round(guardY - 120) })
  await page.waitForTimeout(150)
  assert.notEqual(await anchorAt(guardX, guardY), 'root', '收缩后指针下不应仍是根投放区')
  assert.equal(await statusText(), '移到根目录末尾', '容器收缩不派发 pointermove，状态行仍是悬停时的文案')
  await page.mouse.up()
  await waitFor(async () => (await dragStatus().count()) === 0, '松手后清空状态行')
  assert.equal(tree().revision, guardRevision, '指针下的元素已变，松手不应落点')
  assert.equal(treeMoves.length, guardMoves)
  await page.setViewportSize({ width: 1200, height: 900 })
  await page.waitForTimeout(200)

  mark('420px 浮层：拖到遮罩松手取消，抽屉不关')
  await page.setViewportSize({width:420,height:800})
  await openFloating()
  await page.waitForTimeout(300)
  assert.deepEqual(await drawerMark(), { state: 'collapsed', open: 'true' }, '浮层态仍是收起模式 + 临时 open')
  // 浮层态三件套：右键菜单、行内悬停图标、拖拽，与展示态一致。
  const floatingRow = page.locator(`${scope} [data-tree-row="connection:b"]`)
  await floatingRow.click({ button: 'right' })
  const floatingMenu = page.getByRole('menu')
  await floatingMenu.waitFor()
  await page.keyboard.press('Escape')
  await floatingMenu.waitFor({ state: 'detached' })
  await floatingRow.hover()
  await waitFor(async () => (await floatingRow.locator('[data-row-actions]').evaluate(el => getComputedStyle(el).visibility)) === 'visible', '浮层态悬停显示行内图标')
  assert.deepEqual(await floatingRow.locator('[data-row-action]').evaluateAll(nodes => nodes.map(node => node.dataset.rowAction)), ['edit', 'disconnect', 'delete'])
  assert.equal(await floatingRow.getByRole('button', { name: '编辑连接 b', exact: true }).isEnabled(), true)
  assert.equal(await floatingRow.getByRole('button', { name: '删除连接 b', exact: true }).isEnabled(), true)
  const revisionBeforeOverlay=tree().revision
  const folderBox5=await rowBox(`[data-tree-row="${folderKey}"]`)
  await beginDrag('[data-tree-row="connection:b"]')
  await page.mouse.move(folderBox5.x+folderBox5.width/2,folderBox5.y+folderBox5.height/2,{steps:12})
  await dragStatus().first().waitFor()
  assert.equal(await statusText(), '移入 项目 B')
  assert.deepEqual(await highlightedRows(idleBorder), [folderKey])
  await page.mouse.move(400,600,{steps:12})
  assert.deepEqual(await highlightedRows(idleBorder), [])
  await page.mouse.up()
  await waitFor(async () => (await dragStatus().count()) === 0, '遮罩松手后清空状态行')
  await page.waitForTimeout(500)
  assert.equal(tree().revision,revisionBeforeOverlay)
  await page.locator(scope).waitFor()
  await page.screenshot({path:join(dir,'narrow-floating.png')})

  // 落组链路放在最后：它是本轮改动的核心路径，失败时不挡住前面步骤的证据。
  mark('分组内新建连接：创建成功后 workspace-tree-move 落组')
  await page.setViewportSize({width:1200,height:900})
  await ensureDocked()
  await page.waitForTimeout(300)
  // 从某一行的右键菜单「新建连接」打开 SSH 对话框，返回对话框供调用方填写。
  const openFolderConnectionDialog = async row => {
    await row.scrollIntoViewIfNeeded()
    await chooseRowItem(row, '新建连接')
    const menu=page.getByRole('dialog',{name:'新建终端'})
    await menu.waitFor()
    await menu.getByRole('button',{name:'SSH 连接',exact:true}).click()
    const dialog=page.getByRole('dialog',{name:'SSH 连接'})
    await dialog.waitFor()
    return dialog
  }
  const fillSsh = async (dialog, host) => {
    await dialog.getByRole('textbox',{name:'主机地址'}).fill(host)
    await dialog.getByRole('textbox',{name:'用户名'}).fill('probe')
    await dialog.getByRole('button',{name:'连接并打开',exact:true}).click()
  }
  const expandFolder=page.getByRole('button',{name:'展开 项目 B',exact:true})
  if (await expandFolder.count()) await expandFolder.click()
  const sshDialog=await openFolderConnectionDialog(folderRow)
  await fillSsh(sshDialog,'folder-create.test')
  const created=await waitFor(() => folderChildren().find(node => node.kind === 'connection' && !['a','b'].includes(node.serviceId)), '新建连接落到分组', 20000).catch(async error => {
    console.log('DEBUG roster', JSON.stringify(service.list().map(row => ({ id: row.id, name: row.name, type: row.type, status: row.status }))))
    console.log('DEBUG tree', JSON.stringify(tree()))
    console.log('DEBUG moves', JSON.stringify(treeMoves))
    console.log('DEBUG treecalls', JSON.stringify(treeCalls.slice(-12)))
    console.log('DEBUG pageerrors', JSON.stringify(errors))
    console.log('DEBUG alerts', JSON.stringify(await page.locator('[role="alert"]').allTextContents()))
    throw error
  })
  const createdId=created.serviceId
  await sshDialog.waitFor({state:'detached'})
  const createdRow=page.locator(`[data-tree-row="connection:${createdId}"]`)
  await createdRow.waitFor()
  assert.equal(await createdRow.getAttribute('data-parent'), folder.id)
  assert.equal(tree().roots.some(node => node.kind === 'connection' && node.serviceId === createdId), false, '根目录不应再保留它')
  assert.deepEqual(folderChildren().map(node => node.serviceId), ['a', createdId])
  const landed=treeMoves.filter(move => move.nodes.some(node => node.serviceId === createdId))
  assert.equal(landed.length, 1, '新建连接应只发起一次落组移动')
  assert.equal(landed[0].parentId, folder.id, 'workspace-tree-move 应带上目标分组 ID')
  assert.equal(landed[0].before, null)
  assert.deepEqual(landed[0].nodes, [{ kind: 'connection', serviceId: createdId }])

  // 取消路径单独可测：pending 由分组菜单写入，按 Esc 关闭菜单后若清理失效，
  // 紧接着的根级新建会继承旧分组。此处没有创建发生，takePendingFolder 尚未参与，
  // 因此这条用例能单独卡住“清理路径”被破坏的回归。
  mark('分组菜单按 Esc 取消后 pending 已清：随后根级新建不进任何分组')
  await folderRow.scrollIntoViewIfNeeded()
  await chooseRowItem(folderRow, '新建连接')
  const cancelMenu=page.getByRole('dialog',{name:'新建终端'})
  await cancelMenu.waitFor()
  await page.keyboard.press('Escape')
  await cancelMenu.waitFor({state:'detached'})
  // pending 是组件内状态，用户可见的唯一后果是下一次根级新建的落点。
  await page.getByRole('button',{name:'新建连接',exact:true}).click()
  const escMenu=page.getByRole('dialog',{name:'新建终端'})
  await escMenu.waitFor()
  await escMenu.getByRole('button',{name:'SSH 连接',exact:true}).click()
  const escDialog=page.getByRole('dialog',{name:'SSH 连接'})
  await escDialog.waitFor()
  await fillSsh(escDialog,'esc-clear.test')
  const escCreated=await waitFor(() => service.list().find(row => row.name === 'probe@esc-clear.test:22'), '取消后根级新建连接创建成功', 20000)
  await escDialog.waitFor({state:'detached'})
  // 留出异步落组的时间，避免在误落组完成前抢跑。
  await page.waitForTimeout(200)
  assert.equal(folderChildren().some(node => node.serviceId === escCreated.id), false, 'Esc 取消后根级新建不应进入任何分组')
  assert.equal(tree().roots.some(node => node.kind === 'connection' && node.serviceId === escCreated.id), true, 'Esc 取消后根级新建应留在根目录')
  assert.equal(await page.locator(`[data-tree-row="connection:${escCreated.id}"]`).getAttribute('data-parent'), '')
  assert.equal(treeMoves.filter(move => move.nodes.some(node => node.serviceId === escCreated.id)).length, 0, '取消后根级新建不应触发落组移动')

  mark('根级「＋ 连接」新建：不继承旧分组，落在根目录')
  await page.getByRole('button',{name:'新建连接',exact:true}).click()
  const rootMenu=page.getByRole('dialog',{name:'新建终端'})
  await rootMenu.waitFor()
  await rootMenu.getByRole('button',{name:'SSH 连接',exact:true}).click()
  const rootDialog=page.getByRole('dialog',{name:'SSH 连接'})
  await rootDialog.waitFor()
  await fillSsh(rootDialog,'root-create.test')
  const rootCreated=await waitFor(() => service.list().find(row => row.name === 'probe@root-create.test:22'), '根级新建连接创建成功', 20000)
  await rootDialog.waitFor({state:'detached'})
  assert.equal(folderChildren().some(node => node.serviceId === rootCreated.id), false, '根级新建不应进入旧分组')
  assert.equal(tree().roots.some(node => node.kind === 'connection' && node.serviceId === rootCreated.id), true, '根级新建应留在根目录')
  assert.equal(await page.locator(`[data-tree-row="connection:${rootCreated.id}"]`).getAttribute('data-parent'), '')
  assert.equal(treeMoves.filter(move => move.nodes.some(node => node.serviceId === rootCreated.id)).length, 0, '根级新建不应触发落组移动')

  mark('连续第二次分组内新建连接：重新记录目标分组并落组')
  const secondDialog=await openFolderConnectionDialog(folderRow)
  await fillSsh(secondDialog,'folder-create-second.test')
  const second=await waitFor(() => folderChildren().find(node => node.kind === 'connection' && !['a',createdId].includes(node.serviceId)), '第二次新建连接落到分组', 20000)
  await secondDialog.waitFor({state:'detached'})
  assert.deepEqual(folderChildren().map(node => node.serviceId), ['a', createdId, second.serviceId])
  assert.equal(tree().roots.some(node => node.kind === 'connection' && node.serviceId === second.serviceId), false)
  assert.equal(await page.locator(`[data-tree-row="connection:${second.serviceId}"]`).getAttribute('data-parent'), folder.id)
  const secondLanded=treeMoves.filter(move => move.nodes.some(node => node.serviceId === second.serviceId))
  assert.equal(secondLanded.length, 1)
  assert.equal(secondLanded[0].parentId, folder.id)

  mark('分组内新建子文件夹：就地命名后挂到目标分组')
  await folderRow.scrollIntoViewIfNeeded()
  await chooseRowItem(folderRow, '新建文件夹')
  const subInput=page.getByRole('textbox',{name:'文件夹名称'})
  await subInput.waitFor()
  await subInput.fill('子分组'); await subInput.press('Enter')
  const subFolder=await waitFor(() => folderChildren().find(node => node.kind === 'folder'), '子文件夹写入目标分组')
  assert.equal(subFolder.name, '子分组')
  assert.equal(await page.locator(`[data-tree-row="folder:${subFolder.id}"]`).getAttribute('data-parent'), folder.id)

  mark('对话框打开期间分组被删除：连接落到根目录并提示')
  const subRow=page.locator(`[data-tree-row="folder:${subFolder.id}"]`)
  const orphanDialog=await openFolderConnectionDialog(subRow)
  service.treeRequest('deleteFolder', { id: subFolder.id, expectedRevision: tree().revision })
  await waitFor(() => !folderChildren().some(node => node.kind === 'folder' && node.id === subFolder.id), '分组在对话框打开期间被删除')
  await fillSsh(orphanDialog,'folder-deleted.test')
  const orphan=await waitFor(() => service.list().find(row => row.name === 'probe@folder-deleted.test:22'), '删除分组后连接仍创建成功', 20000)
  await page.getByText('连接已创建，但目标分组已不存在，可在列表中拖拽调整',{exact:true}).waitFor()
  assert.equal(tree().roots.some(node => node.kind === 'connection' && node.serviceId === orphan.id), true)

  mark('分组内 FinOS 新建：打开浮层不丢目标，创建成功落组')
  await folderRow.scrollIntoViewIfNeeded()
  await chooseRowItem(folderRow, '新建连接')
  const finosMenu=page.getByRole('dialog',{name:'新建终端'})
  await finosMenu.waitFor()
  await finosMenu.getByRole('button',{name:'云平台终端 (FinOS)',exact:true}).click()
  // 视觉改造后标题区拆成标题「新建云平台终端」+ meta「finos」，可见名以标题为准。
  const finosDialog=page.getByRole('dialog',{name:'新建云平台终端'})
  await finosDialog.waitFor()
  const finosOpen=finosDialog.getByRole('button',{name:'打开终端',exact:true})
  await waitFor(() => finosOpen.isEnabled(), 'FinOS 目标自动选择完成', 20000)
  await finosOpen.click()
  const finosCreated=await waitFor(() => folderChildren().find(node => node.kind === 'connection' && !['a',createdId,second.serviceId].includes(node.serviceId)), 'FinOS 连接落到分组', 20000)
  await finosDialog.waitFor({state:'detached'})
  assert.equal(tree().roots.some(node => node.kind === 'connection' && node.serviceId === finosCreated.serviceId), false, '根目录不应保留 FinOS 连接')
  assert.equal(await page.locator(`[data-tree-row="connection:${finosCreated.serviceId}"]`).getAttribute('data-parent'), folder.id)
  const finosLanded=treeMoves.filter(move => move.nodes.some(node => node.serviceId === finosCreated.serviceId))
  assert.equal(finosLanded.length, 1, 'FinOS 新建应只发起一次落组移动')
  assert.equal(finosLanded[0].parentId, folder.id)
  assert.ok(finosCalls.includes('provider.create-finos-session'), 'FinOS 创建应走宿主 control 通道')

  // 截图与宽度实测：构造一个 depth 2 的连接行，悬停展示编辑/删除后分别拍浅色、深色。
  await ensureDrawer()
  await folderRow.scrollIntoViewIfNeeded()
  await chooseRowItem(folderRow, '新建文件夹')
  const depthInput = page.getByRole('textbox',{name:'文件夹名称'})
  await depthInput.waitFor()
  await depthInput.fill('二级分组')
  await depthInput.press('Enter')
  const depthFolder = await waitFor(() => folderChildren().find(node => node.kind === 'folder' && node.name === '二级分组'), '二级分组写入目标分组')
  const depthFolderKey = `folder:${depthFolder.id}`
  await page.locator(`[data-tree-row="${depthFolderKey}"]`).waitFor()
  await beginDrag(`[data-tree-row="connection:${createdId}"]`)
  const depthFolderBox = await aimAfterLift(`[data-tree-row="${depthFolderKey}"]`)
  await page.mouse.move(depthFolderBox.x + depthFolderBox.width / 2, depthFolderBox.y + depthFolderBox.height / 2, { steps: 12 })
  await page.mouse.up()
  // 二级分组默认收起：先展开，否则移入的连接行不会渲染，读不到 data-parent。
  const expandDepth = page.getByRole('button',{name:'展开 二级分组',exact:true})
  if (await expandDepth.count()) await expandDepth.click()
  await waitFor(async () => (await page.locator(`[data-tree-row="connection:${createdId}"]`).getAttribute('data-parent')) === depthFolder.id, 'depth 2 连接落到二级分组')
  await page.locator(`[data-tree-row="connection:${createdId}"]`).waitFor()

  // 悬停态截图：动作组必须处于 visible，才能证明两种主题下图标都出现在行尾。
  const shotHover = async (key, name) => {
    await page.mouse.move(0, 0)
    const row = page.locator(`[data-tree-row="${key}"]`)
    await row.scrollIntoViewIfNeeded()
    await row.hover()
    await page.waitForTimeout(180)
    assert.equal(await row.locator('[data-row-actions]').evaluate(el => getComputedStyle(el).visibility), 'visible', `${name} 截图前动作组必须可见`)
    await page.screenshot({ path: join(dir, name) })
  }
  const depthZeroKey = 'connection:b'
  const depthTwoKey = `connection:${createdId}`
  await page.evaluate(() => { document.body.removeAttribute('data-ds-dark-theme'); document.documentElement.style.colorScheme = 'light' })
  await page.waitForTimeout(200)
  await shotHover(depthZeroKey, 'hover-depth0-light.png')
  await shotHover(depthTwoKey, 'hover-depth2-light.png')
  await page.evaluate(() => { document.documentElement.style.colorScheme = 'dark'; document.body.setAttribute('data-ds-dark-theme', '') })
  await page.waitForTimeout(250)
  await shotHover(depthZeroKey, 'hover-depth0-dark.png')
  await shotHover(depthTwoKey, 'hover-depth2-dark.png')
  await page.evaluate(() => { document.body.removeAttribute('data-ds-dark-theme'); document.documentElement.style.colorScheme = 'light' })
  await page.waitForTimeout(200)

  // 宽度实测：240px 面板下动作组 42（2×20+组内间距 2），名称可用宽度随缩进递减。
  const widths = await page.evaluate(id => {
    const measure = key => {
      const row = document.querySelector(`[data-tree-row="${key}"]`)
      const name = row?.querySelector('[data-terminal-choice]')
      const actions = row?.querySelector('[data-row-actions]')
      if (!row || !name || !actions) return null
      return { row: Math.round(row.getBoundingClientRect().width), name: Math.round(name.getBoundingClientRect().width), actions: Math.round(actions.getBoundingClientRect().width) }
    }
    return { depth0: measure('connection:b'), depth2: measure(`connection:${id}`) }
  }, createdId)
  console.log(`WIDTH depth0=${JSON.stringify(widths.depth0)} depth2=${JSON.stringify(widths.depth2)}`)
  assert.ok(widths.depth0 && widths.depth2, '宽度实测必须同时取到 depth 0/2')
  assert.equal(widths.depth0.actions, 64, '动作组宽度必须为 3×20+4=64')
  assert.ok(widths.depth0.name > widths.depth2.name, 'depth 2 缩进后名称可用宽度必须更窄')

  mark('浮层高度随行数：3 行 vs 20 行浅深色四图（同一套组件、同一套 token）')
  const shots = await startHarness()
  try {
    const shot = async (rows, dark, name) => {
      const probePage = await browser.newPage({ viewport: { width: 900, height: 800 } })
      await probePage.goto(`${shots.url}?rows=${rows}&folder=0&mode=collapsed&open=1${dark ? '&dark=1' : ''}`)
      await probePage.waitForSelector('[data-drawer-panel="floating"]')
      await probePage.waitForTimeout(250)
      const geo = await probePage.locator('[data-drawer-panel="floating"]').evaluate(el => {
        const box = el.getBoundingClientRect()
        const scroller = el.querySelector('[data-tree-scroller]')
        return { width: Math.round(box.width), height: Math.round(box.height), top: Math.round(box.top), rows: el.querySelectorAll('[data-tree-row]').length, scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight }
      })
      await probePage.screenshot({ path: join(dir, name) })
      await probePage.close()
      return geo
    }
    const threeLight = await shot(3, false, 'popover-rows3-light.png')
    const twentyLight = await shot(20, false, 'popover-rows20-light.png')
    const threeDark = await shot(3, true, 'popover-rows3-dark.png')
    const twentyDark = await shot(20, true, 'popover-rows20-dark.png')
    console.log(`POPOVER rows3=${JSON.stringify(threeLight)} rows20=${JSON.stringify(twentyLight)}`)
    // 同一宽度下，高度必须跟着行数走；20 行封顶到视口上限并转为内部滚动。
    for (const geo of [threeLight, twentyLight, threeDark, twentyDark]) assert.ok(geo.width <= 340, `浮层宽度必须 ≤340，实际 ${geo.width}`)
    assert.equal(threeLight.rows, 3)
    assert.equal(twentyLight.rows, 20)
    assert.ok(threeLight.height < twentyLight.height, `浅色高度必须随行数增长：${threeLight.height} vs ${twentyLight.height}`)
    assert.ok(threeDark.height < twentyDark.height, `深色高度必须随行数增长：${threeDark.height} vs ${twentyDark.height}`)
    assert.ok(twentyLight.height <= 800 - 38 - 24 + 1, `20 行不得超过视口上限，实际 ${twentyLight.height}`)
    assert.ok(twentyLight.scrollHeight > twentyLight.clientHeight, '20 行必须改为面板内部滚动')
    assert.ok(threeLight.scrollHeight <= threeLight.clientHeight + 1, '3 行不应出现内部滚动')
  } finally {
    await shots.close()
  }

  assert.deepEqual(errors,[])
  console.log(`PASS: ${steps.length} 个步骤全部通过`)
} catch (error) {
  console.log(`FAIL at STEP ${step}（${steps.at(-1) ?? '启动'}）：${error?.message ?? error}`)
  throw error
} finally {
  if (browser) await browser.close()
  dispose()
  await service.dispose()
  await new Promise(done => server.close(done))
}
