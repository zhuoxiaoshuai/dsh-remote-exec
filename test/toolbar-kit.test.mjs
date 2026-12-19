import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AddGlyph, IconBatch, IconFiles, IconFolder, IconFontDown, IconFontUp, IconHosts, IconRecords, IconTerminal, IconTerminalNav, ToolbarButton, TOOLBAR_CTA_HEIGHT, TOOLBAR_FONT_SIZE, TOOLBAR_HEIGHT, TOOLBAR_ICON_GAP, TOOLBAR_ICON_GROUP_GAP, TOOLBAR_ICON_SIZE, TOOLBAR_NAV_HEIGHT, TOOLBAR_RADIUS, TOOLBAR_TOP_HEIGHT, TOOLBAR_UTILITY_SIZE, toolbarIconGroupStyle, toolbarNavGroupStyle, toolbarRowStyle, toolbarSeparatorStyle, toolbarTextGroupStyle, toolbarTopStyle, toolbarUtilityGroupStyle } from '../src/client/toolbar-kit.ts'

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

test('top bar uses grouped navigation and utility capsules without dropping narrow-screen wrapping', () => {
  assert.equal(TOOLBAR_TOP_HEIGHT, 44)
  assert.equal(TOOLBAR_CTA_HEIGHT, 30)
  assert.equal(TOOLBAR_NAV_HEIGHT, 26)
  assert.equal(TOOLBAR_UTILITY_SIZE, 24)
  assert.match(String(toolbarTopStyle.minHeight), /44/)
  assert.match(String(toolbarTopStyle.padding), /0 12px/)
  assert.equal(toolbarTopStyle.flexWrap, 'wrap')
  assert.match(String(toolbarTopStyle.background), /color-mix\(in srgb, var\(--re-panel\) 94%, var\(--re-bg\)\)/)
  assert.equal(toolbarNavGroupStyle.padding, 2)
  assert.equal(toolbarNavGroupStyle.borderRadius, 9)
  assert.match(String(toolbarNavGroupStyle.background), /color-mix/)
  assert.equal(toolbarUtilityGroupStyle.marginLeft, 'auto')
  assert.equal(toolbarUtilityGroupStyle.height, 30)
  assert.equal(toolbarSeparatorStyle.height, 14)

  const nav = styleOf(render({ label: '记录', variant: 'nav', icon: IconRecords }))
  assert.match(nav, /height:26px/)
  assert.match(nav, /border-radius:7px/)
  assert.match(nav, /padding:0 9px 0 8px/)
  assert.match(nav, /font-weight:500/)
  const pressed = render({ label: '终端', variant: 'nav', icon: IconTerminalNav, pressed: true })
  assert.match(styleOf(pressed), /background:var\(--re-panel\)/)
  assert.match(styleOf(pressed), /color:var\(--re-accent\)/)
  assert.match(styleOf(pressed), /font-weight:600/)
  assert.match(styleOf(pressed), /border:1px solid color-mix\(in srgb, var\(--re-accent\) 17%, transparent\)/)
  assert.match(pressed, /data-nav-icon="true"/)
  assert.match(pressed, /<svg width="12" height="12"/)

  const cta = styleOf(render({ label: '新建', primary: true, variant: 'cta', icon: React.createElement(AddGlyph) }))
  assert.match(cta, /height:30px/)
  assert.match(cta, /border-radius:8px/)
  assert.match(cta, /padding:0 11px 0 9px/)
  assert.match(cta, /font-weight:600/)
  assert.match(cta, /linear-gradient/)
  assert.match(cta, /color-mix\(in srgb, var\(--re-accent\) 23%, transparent\)/)
  const utility = render({ ariaLabel: '缩小字号', variant: 'utility', icon: IconFontDown })
  assert.match(styleOf(utility), /height:24px;width:24px/)
  assert.match(styleOf(utility), /border-radius:6px/)
  // 顶栏视图图标保持 12px 线性图标，不退回旧纯文字按钮。
  for (const icon of [IconBatch, IconTerminalNav, IconFiles, IconHosts]) {
    assert.match(renderToStaticMarkup(icon), /width="12" height="12"[^>]*stroke-width="1\.4"/)
  }
})

test('index wires every toolbar action into the new groups without changing order', () => {
  const index = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
  assert.match(index, /'data-toolbar-group': 'nav'/)
  assert.match(index, /'data-toolbar-group': 'utility'/)
  assert.match(index, /'data-toolbar-sep': ''/)
  assert.match(index, /\.\.\.css\.header, \.\.\.toolbarTopStyle/)
  assert.match(index, /variant: 'top-icon'[^\n]*dataAction: 'drawer-dock'/)
  const newLine = index.split('\n').find(line => line.includes("label: '新建'")) ?? ''
  assert.match(newLine, /variant: 'cta'/)
  const batchAt = index.indexOf("dataView: 'batch'")
  const recordsAt = index.indexOf("dataView: 'operations'")
  const terminalAt = index.indexOf("dataView: 'terminal'")
  const filesAt = index.indexOf("dataView: 'files'")
  const hostsAt = index.indexOf("dataView: 'hosts'")
  assert.ok(batchAt > 0 && batchAt < recordsAt && recordsAt < terminalAt && terminalAt < filesAt && filesAt < hostsAt, '批量 / 记录 / 终端 / 文件 / 主机顺序不变')
  for (const icon of ['IconBatch', 'IconRecords', 'IconTerminalNav', 'IconFiles', 'IconHosts']) assert.match(index, new RegExp(`icon: ${icon}[^\\n]*variant: 'nav'`))
  for (const action of ['open-window', 'return-dsh', 'font-down', 'font-up']) assert.match(index, new RegExp(`variant: 'utility'[^\\n]*dataAction: '${action}'|dataAction: '${action}'[^\\n]*variant: 'utility'|variant: 'utility',\\s*dataAction: '${action}'`))
  assert.match(index, /variant: 'utility', onClick: \(\) => \{ drawerController\.close\(\); onOpenGuide\?\.\(\) \}/)
})

test('should wire the top bar to the shared toolbar button and keep the tree head compact', () => {
  const root = new URL('../src/client/', import.meta.url)
  const index = readFileSync(new URL('index.ts', root), 'utf8')
  const drawer = readFileSync(new URL('connection-drawer.ts', root), 'utf8')
  // 顶栏入口全部走 ToolbarButton，不再各自写 button 样式。
  for (const label of ['新建', '批量', '记录', '终端', '文件', '主机', '使用说明', '缩小字号', '放大字号']) {
    assert.match(index, new RegExp(`ToolbarButton[^\\n]*${label}`), `顶栏缺少 ${label}`)
  }
  // 字号入口直接落在纯图标组，旧的三点「更多终端操作」不再存在。
  assert.match(index, /dataAction: 'font-down'/)
  assert.match(index, /dataAction: 'font-up'/)
  assert.match(index, /ariaLabel: '新建连接'[^\n]*icon: h\(AddGlyph/)
  assert.doesNotMatch(index, /IconMore|TerminalMore|更多终端操作/)
  // 树头 v4 收成单行：搜索/筛选/新建浮层自带紧凑控件，不再直接挂两个 ToolbarButton；显示模式下拉已删除。
  assert.doesNotMatch(drawer, /ToolbarButton|AddGlyph/)
  assert.match(drawer, /data-tree-search-toggle/)
  assert.match(drawer, /data-tree-filter-toggle/)
  assert.match(drawer, /data-tree-new-toggle/)
  assert.match(drawer, /新建连接/)
  assert.match(drawer, /新建文件夹/)
  assert.match(drawer, /全部展开/)
  assert.match(drawer, /全部收起/)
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
