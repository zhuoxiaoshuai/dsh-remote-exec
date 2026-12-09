import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {
  CARD_TITLE_GAP, CONTROL_HEIGHT_CARD,
  DIALOG_FADE_HEIGHT_FLOATING, DIALOG_FOOTER_HEIGHT, DIALOG_FOOTER_HEIGHT_FLOATING, DIALOG_TITLE_HEIGHT,
  DIALOG_TITLE_HEIGHT_FLOATING, FIELD_LABEL_GAP_CARD, FIELD_ROW_GAP_CARD, FieldGroup, GROUP_GAP, GROUP_RULE_GAP,
  dialogCss, dialogFitHeight, dialogMaxHeight, scrollEdges, submitOnEnter,
} from '../src/client/dialog-kit.ts'
import {SshSessionPicker} from '../src/client/session-picker.ts'
import {DockerSessionPicker} from '../src/client/docker-picker.ts'
import {ConnectionDialog} from '../src/client/connection-dialog.ts'
import {ConnectionFrame} from '../src/client/connection-frame.ts'
import {ConnectionRepair} from '../src/client/connection-repair.ts'
import {CloseTerminalDialog, DeleteConnectionDialog} from '../src/client/terminal-chrome.ts'
import {FolderDeleteDialog} from '../src/client/connection-tree-delete.ts'
import {UserGuide} from '../src/client/user-guide.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const CLIENT = path.join(ROOT, 'src', 'client')

const props = {
  busy: false, connected: true, result: {kind: 'idle'},
  onClose() {}, onTest() {}, onCreate() {}, onEdit() {}, request: async () => ({}),
}

test('should anchor the unified create dialog to the top and leave others centered', () => {
  // 统一新建弹窗（带类型单选行）：overlay 顶部锚定，切类型时上边缘固定、高度只向下变化。
  const anchored = renderToStaticMarkup(React.createElement(SshSessionPicker, { ...props, leading: React.createElement('div', {}) }))
  assert.match(anchored, /class="re-dialog-overlay" style="place-items:start center;padding-top:40px"/)
  // 编辑/独立弹窗不带 leading：保持垂直居中，不得带锚定覆盖。
  const centered = renderToStaticMarkup(React.createElement(SshSessionPicker, props))
  assert.doesNotMatch(centered, /re-dialog-overlay" style=/)
  const docker = renderToStaticMarkup(React.createElement(DockerSessionPicker, props))
  assert.doesNotMatch(docker, /re-dialog-overlay" style=/)
})

test('should render one fixed shell with a stable header and two slots', () => {
  const html = renderToStaticMarkup(React.createElement(ConnectionFrame, {
    title: '新建连接',
    header: React.createElement('div', { 'data-type-row': 'true' }, 'SSH / Docker / 云平台'),
    onClose() {},
  }))
  assert.equal((html.match(/data-shell="floating"/g) || []).length, 1, '统一弹窗只能有一个外框')
  assert.match(html, /<strong[^>]*class="re-dialog-title"[^>]*>新建连接<\/strong>/, '标题固定为「新建连接」')
  assert.doesNotMatch(html, /re-dialog-meta/, '不再渲染右上角 9px 小字 meta')
  assert.equal((html.match(/class="re-frame-slot"/g) || []).length, 2, '表单槽与底栏槽各一个')
  assert.match(html, /data-type-row="true"/, '类型单选行由外框持有，切类型时不卸载')
})

test('should let a framed picker skip its own shell and title', () => {
  // 统一外框内的内页不得再渲染第二层弹窗；SSR 阶段槽位未挂载，输出应为空。
  assert.equal(renderToStaticMarkup(React.createElement(SshSessionPicker, { ...props, framed: true })), '')
  assert.equal(renderToStaticMarkup(React.createElement(DockerSessionPicker, { ...props, framed: true })), '')
  assert.match(renderToStaticMarkup(React.createElement(ConnectionDialog, {
    title: 'SSH 连接', titleId: 't', busy: false, framed: true, onClose() {},
  })), /^$/, 'framed 模式不渲染独立 DialogShell')
})

test('should mount every create type inside the single connection frame', async () => {
  const { readFile } = await import('node:fs/promises')
  const index = await readFile(new URL('../src/client/index.ts', import.meta.url), 'utf8')
  assert.match(index, /h\(ConnectionFrame, \{\s*title: '新建连接'/, '新建流使用唯一外框且标题固定')
  assert.equal((index.match(/framed: true/g) || []).length, 2, 'SSH / Docker 内页都以 framed 模式挂进外框')
  assert.doesNotMatch(index, /leading: typeRow/, '类型单选行不再由内页重复渲染')
  for (const file of ['src/client/session-picker.ts', 'src/client/docker-picker.ts', 'private/client/finos-picker.ts']) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8').catch(() => '')
    if (!source) continue
    assert.doesNotMatch(source, /meta: '(ssh|docker|docker exec|finos)'/, `${file} 不应再传标题右侧 meta`)
  }
  assert.match(dialogCss, /\.re-frame-slot\{display:contents\}/, '槽位不得改变内页原有的布局层级')
})

test('should skip submit when Enter is used to pick an IME candidate', () => {
  let runs = 0
  const enter = overrides => ({ key: 'Enter', keyCode: 13, nativeEvent: { isComposing: false }, preventDefault() {}, ...overrides })
  const submit = () => { runs++ }
  assert.equal(submitOnEnter(enter(), true, submit), true)
  assert.equal(runs, 1)
  assert.equal(submitOnEnter(enter({ nativeEvent: { isComposing: true } }), true, submit), false)
  assert.equal(submitOnEnter(enter({ keyCode: 229 }), true, submit), false)
  assert.equal(submitOnEnter(enter({ key: 'a' }), true, submit), false)
  assert.equal(submitOnEnter(enter(), false, submit), false)
  assert.equal(runs, 1, '输入法组词中的回车不得触发连接/测试')
})

test('should keep title and footer heights when the dialog scrolls', () => {
  assert.equal(DIALOG_TITLE_HEIGHT, 38)
  assert.equal(DIALOG_FOOTER_HEIGHT, 40)
  assert.match(dialogCss, /\.re-dialog-body-wrap\{position:relative;flex:1 1 auto/)
  assert.match(dialogCss, /\.re-dialog-head\{[^}]*height:38px;flex:none/)
  assert.match(dialogCss, /\.re-dialog-foot\{[^}]*height:40px;flex:none/)
})

test('should cap the dialog at 80% of a tall viewport when preference is 560', () => {
  assert.equal(dialogMaxHeight(900, 560), 720)
  assert.equal(dialogMaxHeight(1200, 560), 960)
})

test('should keep the 560 preference on a mid viewport when 80% is smaller', () => {
  assert.equal(dialogMaxHeight(650, 560), 560)
})

test('should shrink to the available height when the viewport is short', () => {
  assert.equal(dialogMaxHeight(500, 560), 476)
  assert.equal(dialogMaxHeight(300, 560), 276)
})

test('should fall back to the preference when the viewport height is unknown', () => {
  assert.equal(dialogMaxHeight(0, 560), 560)
  assert.equal(dialogMaxHeight(Number.NaN, 560), 560)
})

test('should only subtract the 24px viewport margin when height is content driven', () => {
  // 700 - 12 * 2 = 676：内容不足 676 时弹窗按内容高，超过才滚。
  assert.equal(dialogFitHeight(700, 560), 676)
  // 480 - 24 = 456：矮视口仍然可滚，但要留出上下各 12px 的遮罩留白。
  assert.equal(dialogFitHeight(480, 560), 456)
})

test('should fall back to the preference when the fit viewport height is unknown', () => {
  assert.equal(dialogFitHeight(0, 560), 560)
  assert.equal(dialogFitHeight(Number.NaN, 560), 560)
})

test('should hide both fades when content fits without scrolling', () => {
  assert.deepEqual(scrollEdges(0, 400, 400), {top: false, bottom: false})
})

test('should show only the bottom fade when scrolled to the top of a long body', () => {
  assert.deepEqual(scrollEdges(0, 900, 400), {top: false, bottom: true})
})

test('should show both fades in the middle and only the top fade at the end', () => {
  assert.deepEqual(scrollEdges(200, 900, 400), {top: true, bottom: true})
  assert.deepEqual(scrollEdges(500, 900, 400), {top: true, bottom: false})
})

test('should separate groups with one 1px rule and no trailing rule', () => {
  assert.equal(GROUP_GAP, 16)
  assert.equal(GROUP_RULE_GAP, 12)
  // 颜色必须带字面量兜底：旧内核拿不到 --re-group-line 时线仍然画得出来。
  assert.match(dialogCss, /\.re-group\+\.re-group\{margin-top:16px;padding-top:12px;border-top:1px solid var\(--re-group-line,#d3dae3\)\}/)
  assert.doesNotMatch(dialogCss, /--re-group-line:/, '线令牌由 theme.ts 输出纯色，弹窗样式不得再派生')
  assert.doesNotMatch(dialogCss, /\.re-group-head::after/)
})

test('should never derive the four connector lines with color-mix', () => {
  // 旧内核对 color-mix 的计算值无效会让整条 border 简写变 unset（1px 与 solid 一起丢）。
  for (const token of ['line', 'group-line', 'field-line', 'border-soft']) {
    const declared = new RegExp(`--re-${token}:[^;}]*`, 'g')
    const hits = dialogCss.match(declared) || []
    assert.ok(hits.every(hit => !hit.includes('color-mix')), `--re-${token} 不得用 color-mix 派生`)
  }
})

test('should paint a visible focus ring on the fill select and choice inputs', () => {
  // 自绘下拉的触发器 outline 为 0，焦点框画在外层容器：边框换 accent 色，不叠加内描边。
  assert.match(dialogCss, /\.re-fill:has\(\.re-select-trigger:focus-visible\)\{border-color:var\(--re-accent\)\}/)
  // 单选/复选用 2px accent 外描边，未选与选中都有落点。
  assert.match(dialogCss, /\.re-choice input:focus-visible\{outline:2px solid var\(--re-accent\);outline-offset:2px\}/)
  // 焦点样式不得引入动画。
  for (const rule of ['.re-fill', '.re-choice input']) {
    const escaped = rule.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    assert.doesNotMatch(dialogCss, new RegExp(`${escaped}[^{]*:focus-visible[^{]*\\{[^}]*(?:animation|transition)`))
  }
})

test('should render a themed listbox instead of a native select', () => {
  const ssh = renderToStaticMarkup(React.createElement(SshSessionPicker, props))
  // 历史连接换成了自绘触发器；跳板机下拉在「高级选项」里，默认收起时不应渲染。
  assert.doesNotMatch(ssh, /<select/)
  assert.equal((ssh.match(/class="re-select-trigger"/g) || []).length, 1)
  assert.match(ssh, /aria-haspopup="listbox"/)
  // 浮层几何复用 .re-menu，圆角与阴影向浮动壳看齐，选中项用 accent 浅底 + 左墨条。
  assert.match(dialogCss, /\.re-select-menu\{border-radius:8px;box-shadow:var\(--re-dialog-shadow\)\}/)
  assert.match(dialogCss, /\.re-menu-item\[aria-selected=true\]\{background:color-mix\(in srgb,var\(--re-accent\) 10%,var\(--re-panel\)\)\}/)
  assert.match(dialogCss, /\.re-menu-item\[aria-selected=true\]::before\{[^}]*background:var\(--re-ink\)\}/)
})

test('should collapse advanced options by default and only render jump fields when open', () => {
  const ssh = renderToStaticMarkup(React.createElement(SshSessionPicker, props))
  assert.match(ssh, /class="re-group-toggle" aria-expanded="false"/)
  assert.match(ssh, /高级选项/)
  assert.doesNotMatch(ssh, /通过跳板机/, '收起时不应渲染跳板机选择')
  assert.doesNotMatch(ssh, /跳板地址/, '收起时不应渲染跳板字段')
  // 收起时组头不再留 8px 下间距；箭头用旋转表达朝向，不新增动画。
  assert.match(dialogCss, /\.re-group\[data-collapsed=true\] \.re-group-head\{margin-bottom:0\}/)
  assert.match(dialogCss, /\.re-group-chevron svg\{width:10px;height:10px;transform:rotate\(-90deg\)\}/)
  assert.match(dialogCss, /\.re-group-toggle\[aria-expanded=true\] \.re-group-chevron svg\{transform:none\}/)
  assert.doesNotMatch(dialogCss, /\.re-group-(?:chevron|toggle)[^{]*\{[^}]*(?:animation|transition)/)
})

test('should drop the inline question icon and keep the hint as aux text', async () => {
  assert.doesNotMatch(dialogCss, /re-field-tip/, '问号图标的样式应彻底删除')
  const ssh = renderToStaticMarkup(React.createElement(SshSessionPicker, props))
  assert.doesNotMatch(ssh, /re-field-tip/)
  assert.doesNotMatch(ssh, />\?</, '弹窗里不应再有行内问号')
  const source = await import('node:fs/promises').then(fs => fs.readFile(new URL('../src/client/session-picker.ts', import.meta.url), 'utf8'))
  assert.doesNotMatch(source, /\btip:/, 'Field 的 tip 属性应移除')
  assert.match(source, /help: '密钥口令，不是登录密码'/, '私钥口令的说明改为字段下方辅助文字')
})

test('should cap every DialogShell call site with a viewport-aware max height', async t => {
  const { existsSync } = await import('node:fs')
  const { readFile } = await import('node:fs/promises')
  // 三个连接弹窗已并入 ConnectionDialog，外壳只剩 ConnectionShell 一处必须传 maxHeight。
  const shared = await readFile(new URL('../src/client/connection-dialog.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(shared, /h\(DialogShell, \{/, 'ConnectionDialog 不应绕过共享外壳')
  assert.match(shared, /h\(ConnectionShell, \{/, 'ConnectionDialog 应使用共享 ConnectionShell')
  // 统一「新建连接」外框同样必须带上视窗感知的高度上限。
  const frame = await readFile(new URL('../src/client/connection-frame.ts', import.meta.url), 'utf8')
  const frameCalls = frame.split('h(DialogShell, {').slice(1)
  assert.equal(frameCalls.length, 1, 'ConnectionShell 应恰好有一处 DialogShell 调用')
  assert.match(frameCalls[0].slice(0, 400), /maxHeight/, 'ConnectionShell 的 DialogShell 必须传 maxHeight')
  assert.match(frame, /useDialogMaxHeight\(DIALOG_MAX_HEIGHT, p\.fitContent\)/)
  // 连接类弹窗不得绕过共享外壳；恢复弹窗仍可直接用 DialogShell。
  const merged = ['src/client/session-picker.ts', 'src/client/docker-picker.ts', 'private/client/finos-picker.ts']
  for (const file of merged) {
    const path = new URL(`../${file}`, import.meta.url)
    if (!existsSync(path)) {
      t.diagnostic(`跳过 ${file}：当前副本不含 private/ 源码（公开包）`)
      continue
    }
    const source = await readFile(path, 'utf8')
    assert.doesNotMatch(source, /h\(DialogShell, \{/, `${file} 应改用 ConnectionDialog`)
    assert.match(source, /h\(ConnectionDialog, \{/, `${file} 应使用共享 ConnectionDialog`)
    // 只有 FinOS 走内容驱动高度；SSH / Docker 保持 560 / 80% 策略。
    assert.equal(/fitContent: true/.test(source), file === 'private/client/finos-picker.ts', `${file} 的 fitContent 开关与预期不符`)
  }
  for (const file of ['src/client/connection-repair.ts', 'private/client/pod-repair.ts']) {
    const path = new URL(`../${file}`, import.meta.url)
    if (!existsSync(path)) {
      t.diagnostic(`跳过 ${file}：当前副本不含 private/ 源码（公开包）`)
      continue
    }
    const source = await readFile(path, 'utf8')
    const calls = source.split('h(DialogShell, {').slice(1)
    assert.equal(calls.length, 1, `${file} 应恰好有一处 DialogShell 调用`)
    assert.match(calls[0].slice(0, 400), /maxHeight/, `${file} 的 DialogShell 必须传 maxHeight`)
  }
})

test('should render auth mode and username as separate full-width rows when the dialog opens', () => {
  const html = renderToStaticMarkup(React.createElement(SshSessionPicker, props))
  const identity = html.match(/身份认证<\/div>(.*?)<\/section>/s)
  assert.ok(identity, '身份认证 group should render')
  assert.match(identity[1], /认证方式/)
  assert.match(identity[1], /用户名/)
  assert.doesNotMatch(identity[1], /re-row/, '认证方式与用户名不再并排')
  assert.match(html, /class="re-dialog-body-wrap"/)
  assert.doesNotMatch(html, /re-dialog-fade/, '内容未溢出时不应出现渐隐')
})

test('should apply the floating shell tokens without touching the old shell', () => {
  assert.doesNotMatch(dialogCss, /--re-border-soft:/, '外框色由 theme.ts 给纯色，弹窗样式不得再派生')
  assert.match(dialogCss, /--re-dialog-shadow:0 1px 2px rgba\(16,24,40,\.05\),0 18px 40px -10px rgba\(16,24,40,\.26\)/)
  assert.match(dialogCss, /--re-dialog-shadow:0 1px 2px rgba\(0,0,0,\.50\),0 18px 40px -10px rgba\(0,0,0,\.65\)/)
  assert.match(dialogCss, /--re-scrim-floating:color-mix\(in srgb,var\(--re-text\) 30%,transparent\)/)
  assert.match(dialogCss, /--re-scrim-floating:rgba\(3,6,11,\.55\)/)
  // 旧壳（396px）的 20% 遮罩不能被浮动壳的 30% 顶掉。
  assert.match(dialogCss, /\.re-dialog-overlay\{--re-scrim-floating:color-mix\(in srgb,var\(--re-text\) 20%,transparent\)/)
  assert.match(dialogCss, /\.re-dialog-overlay:has\(>\.re-dialog\[data-shell=floating\]\)\{--re-scrim-floating:color-mix\(in srgb,var\(--re-text\) 30%,transparent\)\}/)
  assert.match(dialogCss, /body\[data-ds-dark-theme\] \.re-dialog-overlay:has\(>\.re-dialog\[data-shell=floating\]\)\{--re-scrim-floating:rgba\(3,6,11,\.55\)\}/)
  assert.match(dialogCss, /\.re-dialog\[data-shell=floating\]\{border-color:var\(--re-border-soft,#e9edf2\);border-radius:12px;box-shadow:var\(--re-dialog-shadow\)\}/)
  assert.match(dialogCss, /\.re-dialog\[data-shell=floating\] \.re-dialog-head\{height:44px;padding:0 8px 0 14px;border-bottom:0\}/)
  assert.match(dialogCss, /\.re-dialog\[data-shell=floating\] \.re-dialog-foot\{height:46px;border-top:0\}/)
  // 默认壳（396px 弹窗）必须保持原样：8px 圆角与上下分割线都不能被顺手改掉。
  assert.match(dialogCss, /\.re-dialog\{[^}]*border-radius:8px/)
  assert.match(dialogCss, /\.re-dialog-head\{[^}]*border-bottom:1px solid var\(--re-line,#e6eaef\)/)
  assert.match(dialogCss, /\.re-dialog-foot\{[^}]*border-top:1px solid var\(--re-line,#e6eaef\)/)
})

test('should mark every dialog with the floating shell', () => {
  const ssh = renderToStaticMarkup(React.createElement(SshSessionPicker, props))
  assert.equal((ssh.match(/data-shell="floating"/g) || []).length, 1, 'SSH 弹窗应挂一次 floating 外壳')
  const docker = renderToStaticMarkup(React.createElement(DockerSessionPicker, props))
  assert.equal((docker.match(/data-shell="floating"/g) || []).length, 1, 'Docker 弹窗应挂一次 floating 外壳')
  const repair = renderToStaticMarkup(React.createElement(ConnectionRepair, {
    row: {id: 'r1', name: '恢复连接', type: 'ssh', recovery: 'credentials', authKind: 'password'},
    connected: true, close() {}, request: async () => ({}),
  }))
  assert.match(repair, /data-shell="floating"/, '恢复弹窗也必须使用浮动壳')
})

test('should render every confirmation dialog on the floating shell with danger and visible cancel', () => {
  const folder = {name: '生产', impact: {folders: 1, connections: 2}, onCancel() {}, onOnly() {}, onAll() {}, onConfirmAll() {}}
  const dialogs = {
    delete: renderToStaticMarkup(React.createElement(DeleteConnectionDialog, {names: ['生产'], busy: false, cancel() {}, confirm() {}})),
    close: renderToStaticMarkup(React.createElement(CloseTerminalDialog, {rows: [{id: 'a', name: 'alpha', type: 'ssh'}], busy: false, cancel() {}, confirm() {}})),
    folderChoose: renderToStaticMarkup(React.createElement(FolderDeleteDialog, {...folder, stage: 'choose'})),
    folderConfirm: renderToStaticMarkup(React.createElement(FolderDeleteDialog, {...folder, stage: 'confirm'})),
    guide: renderToStaticMarkup(React.createElement(UserGuide, {close() {}})),
  }
  for (const [name, html] of Object.entries(dialogs)) {
    assert.equal((html.match(/class="(?:[^"]*\s)?re-dialog(?:\s[^"]*)?"/g) || []).length, 1, `${name} 只应渲染一个弹窗面板`)
    assert.equal((html.match(/data-shell="floating"/g) || []).length, 1, `${name} 必须挂 floating 外壳`)
    assert.doesNotMatch(html, /#030914b8|rgba\(15, ?23, ?42/, `${name} 不得再出现旧壳遮罩`)
  }
  // 危险动作保持危险色，取消保留可见的 tonal/文字按钮。
  for (const name of ['delete', 'close', 'folderConfirm']) {
    assert.match(dialogs[name], /re-btn-solid re-btn-danger/, `${name} 的危险按钮必须是危险色`)
  }
  for (const name of ['delete', 'close', 'folderChoose', 'folderConfirm']) {
    assert.match(dialogs[name], /re-btn re-btn-tonal/, `${name} 的取消/返回必须可见`)
  }
  assert.match(dialogCss, /\.re-btn-danger\{background:var\(--re-danger-bg\);color:var\(--re-danger-text\)\}/)
  assert.match(dialogCss, /\.re-btn-danger:disabled\{background:var\(--re-danger-bg\);color:var\(--re-danger-text\);opacity:\.55/)
})

test('should have zero legacy-shell dialogs left in the client sources', () => {
  // 旧壳特征：终端确认的 #030914b8、分组删除/使用说明的 rgba(15,23,42,.38) 遮罩。
  const legacyScrim = /#030914b8|rgba\(15,\s*23,\s*42,\s*(?:0?\.38|\.38)\)/
  const dialogSources = ['terminal-chrome.ts', 'connection-tree-delete.ts', 'connection-repair.ts', 'user-guide.ts', 'dialog-kit.ts', 'connection-frame.ts']
  const sources = new Map(readdirSync(CLIENT).filter(name => name.endsWith('.ts')).map(name => [name, readFileSync(path.join(CLIENT, name), 'utf8')]))
  for (const [name, text] of sources) {
    assert.doesNotMatch(text, legacyScrim, `${name} 不应再保留旧壳遮罩`)
  }
  for (const name of dialogSources) {
    const text = sources.get(name)
    assert.ok(text, `${name} 应存在`)
    assert.match(text, /DialogShell|data-shell/, `${name} 的弹窗必须走浮动壳`)
  }
  // 唯一保留的 role="dialog" 例外是 terminal-drawer 的锚定菜单（新建终端），它没有遮罩面板。
  for (const [name, text] of sources) {
    if (!/role: 'dialog'/.test(text) || name === 'terminal-drawer.ts') continue
    assert.match(text, /DialogShell|data-shell/, `${name} 的 dialog 不得落回旧壳`)
  }
})

test('should keep the floating shell metrics scoped to the floating shell', () => {
  assert.equal(CARD_TITLE_GAP, 8)
  assert.equal(CONTROL_HEIGHT_CARD, 30)
  assert.equal(FIELD_LABEL_GAP_CARD, 6)
  assert.equal(FIELD_ROW_GAP_CARD, 14)
  assert.equal(DIALOG_TITLE_HEIGHT_FLOATING, 44)
  assert.equal(DIALOG_FOOTER_HEIGHT_FLOATING, 46)
  assert.equal(DIALOG_FADE_HEIGHT_FLOATING, 16)
  // 标题 14/600/20、组标题 13/600/18、标签 12/500/16、控件 12、按钮 11、辅助 11。
  assert.match(dialogCss, /\.re-dialog\[data-shell=floating\] \.re-dialog-title\{font-size:14px;font-weight:600;line-height:20px/)
  assert.match(dialogCss, /\.re-dialog\[data-shell=floating\] \.re-group-head\{height:18px;margin:0 0 8px;font-size:13px;line-height:18px;font-weight:600/)
  assert.match(dialogCss, /\.re-dialog\[data-shell=floating\] \.re-field-label\{height:16px;margin-bottom:6px;font-size:12px;line-height:16px;font-weight:500/)
  assert.match(dialogCss, /\.re-dialog\[data-shell=floating\] \.re-ctl\{height:30px;line-height:16px;font-size:12px\}/)
  assert.match(dialogCss, /\.re-dialog\[data-shell=floating\] \.re-aux\{height:15px;margin-top:6px;font-size:11px;line-height:15px\}/)
  // 分组靠 1px 通栏线，不再有卡片：浮动壳不得残留卡片底色/边框/内边距，也不得覆盖组间距。
  assert.doesNotMatch(dialogCss, /\.re-dialog\[data-shell=floating\] \.re-group\{/, '浮动壳不能再有卡片样式')
  assert.doesNotMatch(dialogCss, /\.re-dialog\[data-shell=floating\] \.re-group\+\.re-group\{/, '浮动壳应回落 16/12 的基础分界线')
  assert.match(dialogCss, /\.re-dialog\[data-shell=floating\] \.re-dialog-body\{padding:14px 14px 20px\}/)
  // 底部渐隐 16px，向上 32% 实色后淡出；横向避开 6px 滚动条。
  assert.match(dialogCss, /\.re-dialog\[data-shell=floating\] \.re-dialog-fade\{height:16px\}/)
  assert.match(dialogCss, /\.re-dialog\[data-shell=floating\] \.re-dialog-fade\[data-edge=bottom\]\{background:linear-gradient\(to top,var\(--re-panel\) 32%,transparent\)\}/)
  assert.match(dialogCss, /\.re-dialog-fade\{position:absolute;left:0;right:6px;/)
})

test('should give inputs and selects a full 1px border instead of a bottom line', () => {
  // 输入框：完整边框 + 圆角，hover/focus/invalid/disabled 只换 border-color，不再只画底线。
  assert.match(dialogCss, /\.re-ctl\{[^}]*border:1px solid var\(--re-field-line,#dfe5ec\);border-radius:5px/)
  assert.match(dialogCss, /\.re-ctl:hover\{border-color:var\(--re-border\)\}/)
  assert.match(dialogCss, /\.re-ctl:focus-within\{border-color:var\(--re-accent\);box-shadow:inset 0 0 0 1px var\(--re-accent\)\}/)
  assert.match(dialogCss, /\.re-ctl\[data-invalid\]\{border-color:[^}]*\}/)
  assert.match(dialogCss, /\.re-dialog\[data-shell=floating\] \.re-ctl\[data-disabled\]\{border-color:var\(--re-border-soft,#e9edf2\)\}/)
  assert.doesNotMatch(dialogCss, /\.re-ctl\{[^}]*border-bottom:/, '输入框不得退回底线外观')
  // 自绘下拉同样有完整边框；焦点换 accent 色而不是叠加内描边。
  assert.match(dialogCss, /\.re-fill\{[^}]*border:1px solid var\(--re-field-line,#dfe5ec\)/)
  assert.match(dialogCss, /\.re-fill:has\(\.re-select-trigger:focus-visible\)\{border-color:var\(--re-accent\)\}/)
  assert.doesNotMatch(dialogCss, /\.re-fill:has\(\.re-select-trigger:focus-visible\)\{box-shadow:/)
  // 类型单选行存在，图标固定 14px。
  assert.match(dialogCss, /\.re-type-row\{display:flex;align-items:center;gap:18px;height:27px;min-width:0;margin-bottom:2px\}/)
  assert.match(dialogCss, /\.re-type-row \.re-choice svg\{width:14px;height:14px;flex:none/)
})

test('should give four button kinds one 6px radius and a tonal test button', () => {
  assert.match(dialogCss, /\.re-dialog\[data-shell=floating\] \.re-btn,\.re-dialog\[data-shell=floating\] \.re-btn-solid\{border-radius:6px;line-height:16px\}/)
  // 浅色 tonal 底：accent 8% 起，hover 13%，active 18%；深色单独一套 14/20/26%。
  assert.match(dialogCss, /--re-tonal-bg:color-mix\(in srgb,var\(--re-accent\) 8%,var\(--re-panel\)\)/)
  assert.match(dialogCss, /--re-tonal-hover:color-mix\(in srgb,var\(--re-accent\) 13%,var\(--re-panel\)\)/)
  assert.match(dialogCss, /--re-tonal-active:color-mix\(in srgb,var\(--re-accent\) 18%,var\(--re-panel\)\)/)
  assert.match(dialogCss, /body\[data-ds-dark-theme\][^{]*\{[^}]*--re-tonal-bg:color-mix\(in srgb,var\(--re-accent\) 14%,var\(--re-panel\)\)/)
  assert.match(dialogCss, /body\[data-ds-dark-theme\][^{]*\{[^}]*--re-tonal-hover:color-mix\(in srgb,var\(--re-accent\) 20%,var\(--re-panel\)\)/)
  assert.match(dialogCss, /body\[data-ds-dark-theme\][^{]*\{[^}]*--re-tonal-active:color-mix\(in srgb,var\(--re-accent\) 26%,var\(--re-panel\)\)/)
  assert.match(dialogCss, /\.re-btn-tonal:hover:not\(:disabled\)\{background:var\(--re-tonal-hover\);color:var\(--re-text\)\}/)
  const ssh = renderToStaticMarkup(React.createElement(SshSessionPicker, props))
  const docker = renderToStaticMarkup(React.createElement(DockerSessionPicker, props))
  assert.equal((ssh.match(/re-btn re-btn-tonal/g) || []).length, 1)
  assert.equal((docker.match(/re-btn re-btn-tonal/g) || []).length, 1)
})

test('should keep zero resident notes and move explanations into tooltip or placeholder', () => {
  const ssh = renderToStaticMarkup(React.createElement(SshSessionPicker, props))
  const docker = renderToStaticMarkup(React.createElement(DockerSessionPicker, props))
  assert.doesNotMatch(ssh, /re-dialog-note/, 'SSH 默认态不应再有常驻说明')
  assert.doesNotMatch(docker, /re-dialog-note/, 'Docker 默认态不应再有常驻说明')
  assert.doesNotMatch(ssh, /首次连接自动保存指纹/)
  assert.doesNotMatch(ssh, /密码留空时使用默认 SSH 私钥/)
  assert.doesNotMatch(ssh, /经堡垒机时选择/)
  assert.doesNotMatch(docker, /未选择容器时不能进入/)
  // 保留的说明改走控件内 placeholder / tooltip。
  assert.match(ssh, /placeholder="留空使用默认私钥"/)
  assert.match(ssh, /title="(仅存本机密钥库|暂不支持保存)：/)
  assert.match(docker, /title="关闭终端只结束这次 exec，容器继续运行。"/)
  // 三张卡：目标 / 身份认证 / 高级选项，跳板并入高级选项，不再单独成组。
  assert.equal((ssh.match(/class="re-group"/g) || []).length, 3)
  assert.match(ssh, /高级选项/)
  assert.doesNotMatch(ssh, /class="re-group-head">跳板</)
})

test('should render a card-head action on the right of the group title', () => {
  const html = renderToStaticMarkup(React.createElement(FieldGroup, {
    name: '连接',
    action: React.createElement('button', { className: 're-card-action' }, '修改浏览器'),
  }, 'body'))
  assert.match(html, /<div class="re-group-head">连接<div class="re-group-action"><button class="re-card-action">修改浏览器<\/button><\/div><\/div>/)
  assert.match(dialogCss, /\.re-group-head\{display:flex;align-items:center;gap:8px;/)
  assert.match(dialogCss, /\.re-group-action\{margin-left:auto;display:flex;align-items:center;flex:none\}/)
})

test('should keep the FinOS status bar at 20px with three text-backed states', async t => {
  // 几何：20 高 + 10 下距；点 6/8；身份 180 截断；动作右端。
  assert.match(dialogCss, /\.re-status-bar\{[^}]*height:20px;[^}]*margin-bottom:10px/)
  assert.match(dialogCss, /\.re-status-dot\{width:6px;height:6px;flex:none;box-sizing:border-box;border-radius:50%;background:var\(--re-muted\)\}/)
  assert.match(dialogCss, /\.re-status-bar\[data-state=pending\] \.re-status-dot\{width:8px;height:8px;background:transparent;border:2px solid var\(--re-warn\)\}/)
  assert.match(dialogCss, /\.re-status-bar\[data-state=ok\] \.re-status-dot\{background:var\(--re-ok\)\}/)
  assert.match(dialogCss, /\.re-status-who\{[^}]*max-width:180px;[^}]*text-overflow:ellipsis;[^}]*white-space:nowrap/)
  assert.match(dialogCss, /\.re-status-actions\{margin-left:auto;display:flex;align-items:center;gap:10px;flex:none\}/)
  assert.match(dialogCss, /\.re-status-action\[data-tone=danger\]\{color:var\(--re-danger-text\)\}/)
  // 等待授权只有静态空心环：状态条整段不得出现动画或过渡。
  const statusCss = dialogCss.slice(dialogCss.indexOf('.re-status-bar{'), dialogCss.indexOf('.re-card-action{'))
  assert.doesNotMatch(statusCss, /animation|transition|@keyframes/)

  const path = new URL('../private/client/finos-picker.ts', import.meta.url)
  const { existsSync } = await import('node:fs')
  if (!existsSync(path)) {
    t.diagnostic('跳过 FinOS 源码断言：当前副本不含 private/（公开包）')
    return
  }
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(path, 'utf8')
  // 三态文字与身份；颜色不是唯一表达。
  assert.match(source, /className: 're-status-bar', 'data-state'/)
  assert.match(source, /'等待授权'/)
  assert.match(source, /'请在浏览器完成'/)
  assert.match(source, /'已登录'/)
  assert.match(source, /'未登录'/)
  assert.match(source, /identity\?: string/)
  assert.match(source, /className: 're-status-who', title: props\.identity\.trim\(\)/)
  // 三个动作全部在状态条右端；底栏固定取消 + 打开终端。
  assert.match(source, /'重新授权'/)
  assert.match(source, /loggedIn \? '退出' : '登录'/)
  assert.match(source, /cancel: props\.waiting/)
  assert.match(source, /label: editing \? \(creating \? '保存中…' : '保存'\) : \(creating \? '正在连接…' : '打开终端'\)/)
  assert.doesNotMatch(source, /退出登录/)
  // 旧的品牌块 / 三行 KV / 常驻提示已移除。
  assert.doesNotMatch(source, /className: 're-brand'/)
  assert.doesNotMatch(source, /className: 're-kv'/)
  assert.doesNotMatch(source, /stateText|waited/)
  // 未登录仍渲染字段，占位「登录后可选」；最近卡只在已登录时出现。
  assert.match(source, /placeholder: props\.loginState === 'ok' \? undefined : '登录后可选'/)
  assert.match(source, /loggedIn && recent\.length > 0 \? h\(FieldGroup, \{ name: '最近' \}/)
  // 等待授权时「重新授权」要能真的重开登录：reset 允许打断进行中的登录。
  const overlay = await readFile(new URL('../private/client/overlay-panel.ts', import.meta.url), 'utf8')
  assert.match(overlay, /if \(working\.current && !reset\) return/)
})
