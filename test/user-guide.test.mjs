import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { GUIDE_SECTIONS, GuideIcon, UserGuide } from '../src/client/user-guide.ts'

test('guide sections are unique, ordered and fully populated', () => {
  assert.equal(GUIDE_SECTIONS.length, 8)
  const ids = GUIDE_SECTIONS.map(section => section.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const section of GUIDE_SECTIONS) {
    assert.ok(section.title.trim().length > 0, section.id)
    const rows = (section.steps?.length ?? 0) + (section.pairs?.length ?? 0) + (section.notes?.length ?? 0)
    assert.ok(rows >= 4, section.id)
    for (const step of section.steps ?? []) assert.ok(step.trim().length >= 15, `${section.id}/step`)
    for (const note of section.notes ?? []) assert.ok(note.trim().length >= 15, `${section.id}/note`)
    for (const pair of section.pairs ?? []) {
      assert.ok(pair.key.trim().length >= 2, `${section.id}/key`)
      assert.ok(pair.text.trim().length >= 15, `${section.id}/${pair.key}`)
    }
  }
})

test('guide distinguishes switching away from closing a tab', () => {
  const panel = GUIDE_SECTIONS.find(section => section.id === 'panel')
  const text = [...(panel.steps ?? []), ...(panel.notes ?? [])].join('\n')
  assert.match(text, /界面进入保活/)
  assert.match(text, /卸掉该视口的界面/)
  assert.match(text, /关掉页签不会结束 Shell/)
  assert.doesNotMatch(text, /只隐藏界面/)
})

test('guide covers every feature area with SSH and Docker split out', () => {
  const titles = GUIDE_SECTIONS.map(section => section.title)
  for (const expected of ['打开面板', '新建 SSH 终端', '新建 Docker 容器终端', '管好手上的终端', '批量执行', '常见问题', '原理']) {
    assert.ok(titles.some(title => title.includes(expected)), expected)
  }
  assert.deepEqual(GUIDE_SECTIONS.map(section => section.id), ['panel', 'ssh', 'docker', 'files', 'manage', 'batch', 'trouble', 'details'])
  // Only the principle section is folded away on first render.
  assert.deepEqual(GUIDE_SECTIONS.filter(section => !section.open).map(section => section.id), ['details'])
})

test('every section other than the reference section lists concrete numbered steps', () => {
  for (const section of GUIDE_SECTIONS) {
    if (section.id === 'details') continue
    assert.ok((section.steps?.length ?? 0) >= 4, section.id)
  }
})

test('the AI keywords live inside the feature sections that own them', () => {
  // No standalone "drive the AI" section: each procedure carries its own sheet.
  for (const id of ['ssh', 'docker', 'manage', 'batch']) {
    const section = GUIDE_SECTIONS.find(item => item.id === id)
    assert.ok(section, id)
    assert.ok((section.pairs?.length ?? 0) >= 2, id)
    assert.ok((section.pairsTitle ?? '').includes('AI'), `${id}/title`)
  }
  const sshKeys = (GUIDE_SECTIONS.find(item => item.id === 'ssh')?.pairs ?? []).map(pair => pair.key).join(' ')
  for (const expected of ['连一下', 'deploy', 'nginx']) assert.ok(sshKeys.includes(expected), expected)
  const manageKeys = (GUIDE_SECTIONS.find(item => item.id === 'manage')?.pairs ?? []).map(pair => pair.key).join(' ')
  for (const expected of ['现在这台', '停一下', '接管']) assert.ok(manageKeys.includes(expected), expected)
})

test('guide explains how the AI builds both terminal kinds and names every agent tool', () => {
  const html = renderToStaticMarkup(React.createElement(UserGuide, { close() {} }))
  for (const tool of ['remote_help', 'remote_exec_help', 'remote_services', 'remote_connect', 'docker_list_containers', 'docker_create_terminal', 'remote_exec', 'remote_exec_many', 'remote_terminal', 'remote_trace_summary', 'remote_history', 'remote_exec_memory']) {
    assert.ok(html.includes(tool), tool)
  }
  for (const text of ['接管终端', '交还 AI', '审批', '批量', '指纹', 'serviceId', '常见问题', '也可以直接对 AI 说']) {
    assert.ok(html.includes(text), text)
  }
})

test('guide renders steps as an ordered list and folds the principle section', () => {
  const html = renderToStaticMarkup(React.createElement(UserGuide, { close() {} }))
  assert.match(html, /<ol/)
  assert.match(html, /<li/)
  assert.match(html, /aria-expanded="true"/)
  assert.match(html, /aria-expanded="false"/)
  // Folded content stays in the DOM but is hidden, so Tab never lands inside it.
  assert.match(html, /display:none/)
})

test('guide uses a light card with dark text for comfortable reading', () => {
  const html = renderToStaticMarkup(React.createElement(UserGuide, { close() {} }))
  assert.match(html, /#ffffff/)
  assert.match(html, /#111827/)
  assert.match(html, /#f8fafc/)
  // 与连接弹窗同一套浮壳：12px 圆角、双层阴影、30% 遮罩、无头尾分割线。
  assert.match(html, /class="remote-chrome re-dialog" data-shell="floating"/)
  assert.match(html, /class="re-dialog-overlay"/)
  assert.doesNotMatch(html, /max-width:660/)
  assert.doesNotMatch(html, /border-radius:14/)
})

test('guide dialog is an accessible overlay with an explicit close affordance', () => {
  const html = renderToStaticMarkup(React.createElement(UserGuide, { close() {} }))
  assert.match(html, /role="dialog"/)
  assert.match(html, /aria-modal="true"/)
  assert.match(html, /aria-labelledby="remote-guide-title"/)
  assert.match(html, /id="remote-guide-title"/)
  assert.match(html, /知道了/)
})

test('guide describes the native right-pane entry and not a docked floating panel', () => {
  const html = renderToStaticMarkup(React.createElement(UserGuide, { close() {} }))
  assert.match(html, /右侧栏/)
  assert.doesNotMatch(html, /四个位置/)
  assert.doesNotMatch(html, /重启 shell/)
  assert.match(html, /右键有选区时复制/)
})

test('guide icon draws the info glyph in currentColor at the requested size', () => {
  const html = renderToStaticMarkup(React.createElement(GuideIcon, {}))
  assert.match(html, /viewBox="0 0 24 24"/)
  assert.match(html, /width="16"/)
  assert.match(html, /currentColor/)
  assert.match(html, /stroke-width="3.2"/)
  assert.match(renderToStaticMarkup(React.createElement(GuideIcon, { size: 18 })), /width="18"/)
})
