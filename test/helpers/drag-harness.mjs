import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, normalize, resolve as resolvePath, sep } from 'node:path'
import ts from 'typescript'

/** 工程根目录（test/helpers 向上两级）。 */
const ROOT = resolvePath(import.meta.dirname, '..', '..')
const SOURCE_ROOT = join(ROOT, 'src')

/** 本机 Edge 安装位置；找不到时真实手势用例整体跳过。 */
export const EDGE_PATH = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find(existsSync)

/**
 * 页面只做一件事：用生产代码挂载 ConnectionDrawer。
 * TS 由服务端用 TypeScript 编译器即时转译，React 走 UMD 全局 + ESM 垫片，
 * 这样不用构建 lib/，也不会和并行任务的产物抢目录。
 */
const PAGE = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>connection-tree drag harness</title><style>html,body{margin:0;height:100%}</style></head>
<body><div id="root"></div>
<script src="/vendor/react.js"></script>
<script src="/vendor/react-dom.js"></script>
<script type="importmap">{"imports":{
  "react":"/shims/react.js",
  "react-dom":"/shims/react-dom.js",
  "react-dom/client":"/shims/react-dom-client.js",
  "#overlay/client":"/src/client/overlay.ts"
}}</script>
<script type="module" src="/harness.js"></script>
</body></html>`

const SHIM_REACT = `const R = globalThis.React
export default R
export const createElement = R.createElement
export const Fragment = R.Fragment
export const memo = R.memo
export const forwardRef = R.forwardRef
export const useState = R.useState
export const useEffect = R.useEffect
export const useLayoutEffect = R.useLayoutEffect
export const useMemo = R.useMemo
export const useRef = R.useRef
export const useCallback = R.useCallback
export const useId = R.useId
export const useReducer = R.useReducer
export const useContext = R.useContext
`

const SHIM_REACT_DOM = `export default globalThis.ReactDOM
export const createPortal = globalThis.ReactDOM.createPortal
`

const SHIM_REACT_DOM_CLIENT = `export const createRoot = (container, options) => globalThis.ReactDOM.createRoot(container, options)
`

const HARNESS = `import React from 'react'
import { createRoot } from 'react-dom/client'
import { ConnectionDrawer } from '/src/client/connection-drawer.ts'
import { ChromeStyle } from '/src/client/terminal-chrome.ts'

/** 查询参数：rows（连接行数）、folder=0（不建分组）、mode=docked|collapsed、open=0|1、dark=1。 */
const params = new URLSearchParams(location.search)
const count = Math.max(1, Math.min(40, Number(params.get('rows') ?? 6) || 6))
const withFolder = params.get('folder') !== '0'
const initialMode = params.get('mode') === 'collapsed' ? 'collapsed' : 'docked'
const initialOpen = params.get('open') !== '0'
if (params.get('dark') === '1') {
  document.body.setAttribute('data-ds-dark-theme', '')
  document.documentElement.style.colorScheme = 'dark'
}

const calls = globalThis.__calls = []
const mixed = params.get('mixed') === '1'
const connected = params.get('connected') !== '0'
const writable = params.get('writable') !== '0'
const ids = Array.from({ length: count }, (_, index) => 'c' + (index + 1))
const rows = ids.map((id, index) => ({ id, name: 'kafka-' + (index + 1), status: 'online', type: 'ssh', host: '10.0.0.' + (index + 1), user: 'root', port: 22, ...(mixed && index % 2 === 1 ? { mode: 'human' } : {}) }))
const node = serviceId => ({ kind: 'connection', serviceId })
const tree = { version: 1, revision: 1, roots: withFolder
  ? [{ kind: 'folder', id: 'folder-a', name: '分组 A', children: ['c1', 'c2'].slice(0, Math.max(0, count - 1)).map(node) }, ...ids.slice(2).map(node)]
  : ids.map(node) }
const base = {
  rows,
  connected,
  busy: false,
  ready: true,
  tree: { tree, writable },
  select: id => calls.push(['select', id]),
  closeTerminals: termIds => calls.push(['closeTerminals', termIds]),
  openConnections: termIds => calls.push(['openConnections', termIds]),
  deleteConnections: (termIds, names) => calls.push(['deleteConnections', termIds, names]),
  split: id => calls.push(['split', id]),
  onEdit: id => calls.push(['edit', id]),
  create: () => calls.push(['create']),
  request: (type, params) => { calls.push(['request', type, params]); return Promise.resolve({}) },
}
/** 外壳持有 open / preferences / 顶栏序号；两态由抽屉内的 mode 单一来源解释。 */
function Harness() {
  const [open, setOpen] = React.useState(initialOpen)
  const [snapshot, setSnapshot] = React.useState({ tree, rows })
  globalThis.__setDrawerTree = (nextTree, nextRows) => setSnapshot({ tree: nextTree, rows: nextRows })
  const [preferences, setPreferences] = React.useState({ mode: initialMode, expanded: withFolder ? ['folder-a'] : [] })
  const [docked, setDocked] = React.useState(initialMode === 'docked')
  const [toggleSeq, setToggleSeq] = React.useState(0)
  const [dockSeq, setDockSeq] = React.useState(0)
  const shown = docked || open
  const buttonStyle = { display: 'inline-flex', alignItems: 'center', height: 22, padding: '0 8px', fontFamily: 'inherit', fontSize: 11, border: '1px solid rgba(127,127,127,.45)', borderRadius: 6, background: 'transparent', color: 'inherit', cursor: 'pointer' }
  return React.createElement(React.Fragment, {},
    React.createElement('div', { 'data-test': 'topbar', style: { position: 'relative', zIndex: 40, display: 'flex', alignItems: 'center', gap: 6, height: 38, padding: '0 8px', boxSizing: 'border-box' } },
      // 与真实顶栏一致：展示态直接不渲染入口按钮，后续按钮接受整体左移。
      docked ? null : React.createElement('button', { type: 'button', 'data-test': 'list', 'aria-label': '切换终端列表', 'aria-pressed': shown ? 'true' : 'false', style: buttonStyle, onClick: () => { calls.push(['toggleSeq']); setToggleSeq(value => value + 1) } }, '终端列表 · ' + rows.length),
      React.createElement('button', { type: 'button', 'data-test': 'dock', 'aria-label': docked ? '收起连接树' : '展开连接树', 'aria-pressed': shown ? 'true' : 'false', 'aria-expanded': docked ? 'true' : 'false', style: buttonStyle, onClick: () => { calls.push(['dockSeq']); setDockSeq(value => value + 1) } }, docked ? '▤' : '▢'),
      React.createElement('button', { type: 'button', 'data-test': 'after', style: buttonStyle }, '批量')),
    React.createElement('div', { 'data-tree-panes': true, style: { position: 'absolute', top: 38, left: 0, right: 0, bottom: 0, padding: 24, boxSizing: 'border-box', color: 'var(--re-muted)', fontSize: 12 } }, '主区 · 终端内容占位'),
    React.createElement(ConnectionDrawer, {
      ...base,
      rows: snapshot.rows,
      tree: { tree: snapshot.tree, writable },
      open,
      preferences,
      dismiss: () => { calls.push(['dismiss']); setOpen(false) },
      show: () => { calls.push(['show']); setOpen(true) },
      savePreferences: value => { calls.push(['savePreferences', value]); setPreferences(value); return Promise.resolve() },
      onDocked: value => { calls.push(['onDocked', value]); setDocked(value) },
      toggleSeq,
      dockSeq,
      onInteract: () => {},
    }))
}
const root = document.getElementById('root')
root.className = 'remote-shell-root'
root.style.cssText = 'position:relative;height:100%;background:var(--re-bg);color:var(--re-text);font-family:"Segoe UI",system-ui,sans-serif'
createRoot(root).render(React.createElement(React.Fragment, {}, React.createElement(ChromeStyle), React.createElement(Harness)))
`

/** 服务端 TS 转译缓存：同一路由内多次请求只转译一次。 */
const transpiled = new Map()

function transpile(file) {
  const cached = transpiled.get(file)
  if (cached) return cached
  return readFile(file, 'utf8').then(source => {
    const output = ts.transpileModule(source, {
      fileName: file,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, isolatedModules: true },
    }).outputText
    transpiled.set(file, output)
    return output
  })
}

/** 只允许读取 src 下的 .ts，避免路径穿越。 */
function sourceFile(pathname) {
  const file = normalize(join(ROOT, decodeURIComponent(pathname)))
  if (!file.startsWith(SOURCE_ROOT + sep) || !file.endsWith('.ts')) throw new Error(`forbidden: ${pathname}`)
  return file
}

const VENDOR = {
  '/vendor/react.js': join(ROOT, 'node_modules/react/umd/react.development.js'),
  '/vendor/react-dom.js': join(ROOT, 'node_modules/react-dom/umd/react-dom.development.js'),
}

async function respond(pathname) {
  if (pathname === '/favicon.ico') return { body: '', type: 'image/x-icon' }
  if (pathname === '/' || pathname === '/index.html') return { body: PAGE, type: 'text/html; charset=utf-8' }
  if (pathname === '/harness.js') return { body: HARNESS, type: 'text/javascript; charset=utf-8' }
  if (pathname === '/shims/react.js') return { body: SHIM_REACT, type: 'text/javascript; charset=utf-8' }
  if (pathname === '/shims/react-dom.js') return { body: SHIM_REACT_DOM, type: 'text/javascript; charset=utf-8' }
  if (pathname === '/shims/react-dom-client.js') return { body: SHIM_REACT_DOM_CLIENT, type: 'text/javascript; charset=utf-8' }
  if (VENDOR[pathname]) return { body: await readFile(VENDOR[pathname], 'utf8'), type: 'text/javascript; charset=utf-8' }
  if (pathname.startsWith('/src/')) return { body: await transpile(sourceFile(pathname)), type: 'text/javascript; charset=utf-8' }
  return undefined
}

export async function startHarness() {
  const server = createServer(async (request, response) => {
    try {
      const result = await respond(new URL(request.url, 'http://127.0.0.1').pathname)
      if (!result) {
        response.writeHead(404)
        response.end('not found')
        return
      }
      response.writeHead(200, { 'content-type': result.type, 'cache-control': 'no-store' })
      response.end(result.body)
    } catch (error) {
      response.writeHead(500)
      response.end(String(error))
    }
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise(done => server.close(done)),
  }
}
