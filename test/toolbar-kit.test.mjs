import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AddGlyph, IconFolder, IconFontDown, IconFontUp, IconTerminal, ToolbarButton, TOOLBAR_FONT_SIZE, TOOLBAR_HEIGHT, TOOLBAR_ICON_GAP, TOOLBAR_ICON_GROUP_GAP, TOOLBAR_ICON_SIZE, TOOLBAR_RADIUS, toolbarIconGroupStyle, toolbarRowStyle, toolbarTextGroupStyle } from '../src/client/toolbar-kit.ts'

const render = props => renderToStaticMarkup(React.createElement(ToolbarButton, props))

/** SSR 只保留内联样式；用它比较三处按钮的几何，避免只读源码常量。 */
const styleOf = html => html.match(/style="([^"]*)"/)?.[1] ?? ''

test('should render the same geometry for text and icon buttons when used in any toolbar', () => {
  const text = styleOf(render({ label: '新建', primary: true }))
  const icon = styleOf(render({ ariaLabel: '缩小字号', icon: IconFontDown }))
  for (const style of [text, icon]) {
    assert.match(style, new RegExp(`height:${TOOLBAR_HEIGHT}px`))
    assert.match(style, new RegExp(`border-radius:${TOOLBAR_RADIUS}px`))
    assert.match(style, new RegExp(`font-size:${TOOLBAR_FONT_SIZE}px`))
    assert.match(style, new RegExp(`gap:${TOOLBAR_ICON_GAP}px`))
  }
  // 纯图标按钮是正方形，文字按钮靠左右 8px 内边距撑开。
  assert.match(icon, new RegExp(`width:${TOOLBAR_HEIGHT}px`))
  assert.match(text, /padding:0 8px/)
})

test('should give icon-only buttons an aria-label, title and data action when no visible text exists', () => {
  const html = render({ ariaLabel: '缩小字号', dataAction: 'font-down', icon: IconFontDown })
  assert.match(html, /aria-label="缩小字号"/)
  assert.match(html, /title="缩小字号"/)
  assert.match(html, /data-toolbar-action="font-down"/)
  assert.match(html, new RegExp(`width="${TOOLBAR_ICON_SIZE}"`))
})

test('should keep icon groups at 2px and leave 8px between icon and text groups', () => {
  assert.equal(TOOLBAR_ICON_GROUP_GAP, 2)
  assert.equal(toolbarIconGroupStyle.gap, 2)
  assert.equal(toolbarTextGroupStyle.gap, TOOLBAR_ICON_GAP)
  assert.equal(toolbarRowStyle.gap, 8)
})

test('should derive tonal and hover from existing tokens without a hard-coded color', () => {
  const primary = styleOf(render({ label: '连接', primary: true }))
  const plain = styleOf(render({ label: '取消' }))
  assert.match(primary, /color-mix\(in srgb,\s*var\(--re-accent\) 8%,\s*var\(--re-panel\)\)/)
  assert.match(plain, /background:transparent/)
  // 危险色只在 hover / focus 时出现，默认仍是弱化色。
  const danger = styleOf(render({ label: '删除', danger: true }))
  assert.match(danger, /color:var\(--re-muted\)/)
  assert.doesNotMatch(danger, /background:var\(--re-danger-text\)/)
})

test('should wire the top bar and tree head to the shared toolbar button', () => {
  const root = new URL('../src/client/', import.meta.url)
  const index = readFileSync(new URL('index.ts', root), 'utf8')
  const drawer = readFileSync(new URL('connection-drawer.ts', root), 'utf8')
  // 顶栏入口全部走 ToolbarButton，不再各自写 button 样式。
  for (const label of ['新建', '批量', '记录', '终端', '文件', '使用说明', '缩小字号', '放大字号']) {
    assert.match(index, new RegExp(`ToolbarButton[^\\n]*${label}`), `顶栏缺少 ${label}`)
  }
  // 字号入口直接落在纯图标组，旧的三点「更多终端操作」不再存在。
  assert.match(index, /dataAction: 'font-down'/)
  assert.match(index, /dataAction: 'font-up'/)
  assert.match(index, /ariaLabel: '新建连接'[^\n]*icon: h\(AddGlyph/)
  assert.doesNotMatch(index, /IconMore|TerminalMore|更多终端操作/)
  // 树头两个新建按钮同样走共享按钮；显示模式下拉已删除，抽屉内也不再有树头切换或浮标。
  assert.match(drawer, /ToolbarButton[^\n]*新建文件夹/)
  assert.match(drawer, /ToolbarButton[^\n]*新建连接/)
  assert.doesNotMatch(drawer, /FillSelect|连接列表显示模式/)
  assert.doesNotMatch(drawer, /跟随宽度|固定宽度|悬浮/)
  assert.doesNotMatch(drawer, /<select[^>]*连接列表显示模式/)
  assert.doesNotMatch(drawer, /data-drawer-toggle|drawer-toggle|固定到左侧/)
  // 两态入口收进顶栏：「终端列表」按钮后面紧跟停靠图标，两者共用同一份可见状态。
  assert.match(index, /ariaLabel: '切换终端列表'/)
  assert.match(index, /dataAction: 'drawer-list'/)
  assert.match(index, /dataAction: 'drawer-dock'/)
  assert.match(index, /ariaLabel: listDocked \? '收起连接树' : '展开连接树'/)
  assert.match(index, /const treeShown = listDocked \|\| drawer/, '两枚按钮必须共用同一份派生状态')
  assert.match(index, /切换终端列表[\s\S]{0,800}?dataAction: 'drawer-dock'/, '停靠图标必须紧跟在「终端列表」按钮之后')
  assert.equal((index.match(/pressed: treeShown/g) ?? []).length, 2, '两枚按钮的按下态必须同源')
  // 入口按钮只在收起态渲染，展开态整枚卸载（无占位）；切换图标两态常驻。
  assert.match(index, /listDocked \? null : h\(ToolbarButton, \{ label: `终端列表 · \$\{services\.length\}`/, '展示态必须整枚卸载「终端列表」入口')
  assert.doesNotMatch(index, /hidden: listDocked/, '不得再用隐藏保留占位')
  const dockLine = index.split('\n').find(line => line.includes("ariaLabel: listDocked ? '收起连接树'")) ?? ''
  assert.match(dockLine, /dataAction: 'drawer-dock'/, '停靠图标两态常驻')
  assert.doesNotMatch(dockLine, /listDocked \? null/, '停靠图标不得条件卸载')
  // 树头两个新建按钮都带「+ 类型图标」的前缀。
  assert.match(drawer, /AddGlyph[^\n]*IconFolder/)
  assert.match(drawer, /AddGlyph[^\n]*IconTerminal/)
})

test('should render a visible plus before the type icon when AddGlyph is used', () => {
  const html = renderToStaticMarkup(React.createElement(AddGlyph, { icon: IconFolder }))
  assert.match(html, /data-add-icon="true"/)
  // 加号 + 文件夹，两个 14px SVG，避免把「+」塞进文案。
  assert.equal((html.match(/<svg/g) ?? []).length, 2)
  const plain = renderToStaticMarkup(React.createElement(AddGlyph, {}))
  assert.equal((plain.match(/<svg/g) ?? []).length, 1)
  assert.match(plain, /width="14"/)
})

test('should expose no three-dot menu when the client renders its menus', async () => {
  const drawer = await import('../src/client/terminal-drawer.ts')
  // 运行期导出层面：三点菜单与新建终端菜单都已删除，只留下终端行模型。
  assert.equal('TerminalMore' in drawer, false, 'TerminalMore 必须已删除')
  assert.equal('NewTerminalMenu' in drawer, false, 'NewTerminalMenu 已被统一新建弹窗取代')
  // 纯图标组按 aria-label / data 属性钉住：只有两个字号按钮，无三点入口。
  const down = render({ ariaLabel: '缩小字号', dataAction: 'font-down', icon: IconFontDown })
  const up = render({ ariaLabel: '放大字号', dataAction: 'font-up', icon: IconFontUp })
  for (const html of [down, up]) {
    assert.match(html, /data-toolbar-action="font-(down|up)"/)
    assert.doesNotMatch(html, /更多终端操作|aria-haspopup/)
  }
  // 补充检查：客户端文件不再保留任何旧入口字符串。
  const root = new URL('../src/client/', import.meta.url)
  for (const file of ['index.ts', 'terminal-drawer.ts', 'user-guide.ts', 'drawer-state.ts']) {
    assert.doesNotMatch(readFileSync(new URL(file, root), 'utf8'), /TerminalMore|IconMore|更多终端操作|NewTerminalMenu/, file)
  }
})
