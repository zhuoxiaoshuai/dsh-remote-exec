/**
 * 0.2.38 真实宿主定向复验：重名分组行内提示、失败后编辑态保持、超长名称、浅/深色。
 * 用法：node scripts/real-host-038-verify.mjs --url <token url> [--out artifacts/real-host-acceptance]
 */
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const argv = process.argv.slice(2)
const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback }
const url = arg('--url')
if (!url) throw new Error('缺少 --url')
const out = resolve(arg('--out', 'artifacts/real-host-acceptance'))
await mkdir(out, { recursive: true })
const { chromium } = await import(pathToFileURL(resolve('node_modules/playwright/index.mjs')).href)

const report = { url: url.replace(/token=[^&]+/, 'token=[REDACTED]'), startedAt: new Date().toISOString(), checks: [], measurements: {}, notes: [], consoleErrors: [], pageErrors: [] }
const pass = (name, extra = {}) => { report.checks.push({ name, status: 'PASS', ...extra }); console.log(`PASS ${name}`) }
const fail = (name, reason) => { report.checks.push({ name, status: 'FAIL', reason }); console.log(`FAIL ${name}: ${reason}`) }
const shot = (page, name) => page.screenshot({ path: join(out, name) })
const delay = ms => new Promise(r => setTimeout(r, ms))
const waitFor = async (check, message, timeout = 15000) => {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const value = await check()
    if (value) return value
    await delay(100)
  }
  throw new Error(`等待超时：${message}`)
}

let browser
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => report.pageErrors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') report.consoleErrors.push(message.text().slice(0, 400)) })

  const scope = 'section[aria-label="连接分组"]'
  const panel = () => page.locator(`${scope}:visible`).last()
  const input = () => page.getByRole('textbox', { name: '文件夹名称' })
  const inlineError = () => panel().locator('[data-inline-edit-error]')
  const folderRows = () => page.locator(`${scope}:visible [data-tree-row^="folder:"]`)
  const folderByName = name => page.locator(`${scope}:visible [data-tree-row^="folder:"]`, { hasText: name }).first()
  const DUP_MESSAGE = '已有同名文件夹，请换一个名称'
  const LONG_MESSAGE = '文件夹名称不能超过 80 个字符'

  await page.goto(url)
  await waitFor(async () => (await page.getByRole('button', { name: '继续', exact: true }).count()) > 0 || (await page.getByRole('button', { name: '打开远程终端', exact: true }).count()) > 0, '首页')
  const notice = page.getByRole('button', { name: '继续', exact: true })
  if (await notice.count()) { await notice.first().click(); await delay(700) }
  const loginClose = page.getByRole('button', { name: '关闭', exact: true })
  if (await loginClose.count()) { await loginClose.last().click(); await delay(400) }
  await page.getByRole('button', { name: '打开远程终端', exact: true }).click()
  await page.getByRole('tab', { name: '远程终端' }).waitFor()
  if (!(await page.locator(`${scope}:visible`).count())) {
    await page.getByRole('button', { name: '切换终端列表' }).click()
  }
  await panel().waitFor()

  // 基准分组
  await page.getByRole('button', { name: '＋ 文件夹', exact: true }).click()
  await input().waitFor()
  await input().fill('复验分组')
  await input().press('Enter')
  await folderByName('复验分组').waitFor()
  const baseline = await folderRows().count()

  // ---- 1. 同层级重名：行内提示 ----
  await page.getByRole('button', { name: '＋ 文件夹', exact: true }).click()
  await input().waitFor()
  await input().fill('复验分组')
  await input().press('Enter')
  await inlineError().waitFor()
  const message = (await inlineError().innerText()).trim()
  assert.equal(message, DUP_MESSAGE)
  const panelText = await panel().innerText()
  assert.ok(!panelText.includes('Error:'), '面板仍出现 Error: 前缀')
  assert.ok(!panelText.includes('TREE_NAME_CONFLICT'), '面板仍出现 TREE_NAME_CONFLICT 原始码')
  assert.equal(panelText.split(DUP_MESSAGE).length - 1, 1, '提示应只出现一次')
  const geometry = await page.evaluate(sel => {
    const section = [...document.querySelectorAll(sel)].find(el => el.getBoundingClientRect().width > 0)
    const row = section.querySelector('[data-inline-edit="true"]')
    const error = section.querySelector('[data-inline-edit-error="true"]')
    if (!row || !error) return null
    const r = row.getBoundingClientRect(), e = error.getBoundingClientRect(), s = section.getBoundingClientRect()
    return {
      row: { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom },
      error: { x: e.x, y: e.y, w: e.width, h: e.height, bottom: e.bottom, text: error.textContent, color: getComputedStyle(error).color },
      panel: { x: s.x, y: s.y, w: s.width, h: s.height, bottom: s.bottom },
    }
  }, scope)
  assert.ok(geometry, '找不到编辑行或行内提示')
  assert.ok(geometry.error.y >= geometry.row.bottom - 1, '提示未位于编辑行下方')
  assert.ok(geometry.error.y - geometry.row.bottom <= 10, `提示与编辑行间距 ${geometry.error.y - geometry.row.bottom}px 过大`)
  assert.ok(geometry.error.x >= geometry.panel.x && geometry.error.x + geometry.error.w <= geometry.panel.x + geometry.panel.w + 1, '提示横向超出面板')
  assert.ok(geometry.error.bottom < geometry.panel.y + geometry.panel.h - 40, '提示仍贴在面板底部而非编辑行下')
  report.measurements.duplicateLight = geometry
  await shot(page, '038-01-duplicate-inline-error-light.png')
  pass('重名提示为中文且无 Error:/原始码，位置紧跟编辑行下方', { message, geometry })

  // ---- 2. 失败后保持编辑态、内容不丢、焦点与全选，改名可提交 ----
  const editState = await waitFor(async () => {
    const state = await input().evaluate(el => ({
      focused: document.activeElement === el,
      value: el.value,
      selection: [el.selectionStart, el.selectionEnd],
      invalid: el.getAttribute('aria-invalid'),
    }))
    return state.focused ? state : null
  }, '失败后焦点回到输入框')
  assert.equal(editState.value, '复验分组')
  assert.equal(editState.selection[0], 0)
  assert.equal(editState.selection[1], [...editState.value].length)
  assert.equal(editState.invalid, 'true')
  await page.locator('[data-inline-edit="true"]').screenshot({ path: join(out, '038-02-inline-error-closeup-2x.png'), scale: 'device' })
  pass('失败后仍停在编辑态、内容保留、焦点回落且全选', editState)

  await input().fill('复验分组-已改名')
  await input().press('Enter')
  await folderByName('复验分组-已改名').waitFor()
  assert.equal(await inlineError().count(), 0)
  assert.equal(await folderRows().count(), baseline + 1)
  await shot(page, '038-03-duplicate-retry-success.png')
  pass('改名后回车提交成功', { folders: baseline + 1 })

  // ---- 3. 超长名称（>80 码点） ----
  await page.getByRole('button', { name: '＋ 文件夹', exact: true }).click()
  await input().waitFor()
  const overlong = '超'.repeat(85)
  await input().fill(overlong)
  await delay(200)
  const typed = await input().evaluate(el => ({ value: el.value, points: [...el.value].length, maxLength: el.maxLength }))
  report.measurements.overlong = typed
  if (typed.points > 80) {
    await input().press('Enter')
    await inlineError().waitFor()
    const longMessage = (await inlineError().innerText()).trim()
    assert.equal(longMessage, LONG_MESSAGE)
    const geometryLong = await page.evaluate(sel => {
      const section = [...document.querySelectorAll(sel)].find(el => el.getBoundingClientRect().width > 0)
      const row = section.querySelector('[data-inline-edit="true"]')
      const error = section.querySelector('[data-inline-edit-error="true"]')
      const r = row.getBoundingClientRect(), e = error.getBoundingClientRect()
      return { gap: e.y - r.bottom, text: error.textContent, color: getComputedStyle(error).color }
    }, scope)
    assert.ok(geometryLong.gap <= 10, '超长提示未紧跟编辑行')
    report.measurements.overlongError = geometryLong
    await shot(page, '038-04-overlong-inline-error.png')
    pass('超长名称提示行内展示且文案正确', geometryLong)
    await page.keyboard.press('Escape')
  } else {
    report.notes.push(`超长名称无法触发提示：输入被截断为 ${typed.points} 码点（maxLength=${typed.maxLength}），${LONG_MESSAGE} 在当前 UI 不可达`)
    report.checks.push({ name: '超长名称提示', status: 'NOT-REACHABLE', reason: `输入即时截断到 ${typed.points} 码点` })
    await shot(page, '038-04-overlong-input-truncated.png')
    console.log(`INFO 超长输入被截断为 ${typed.points} 码点，未出现提示`)
    await page.keyboard.press('Escape')
  }

  // ---- 4. 深色主题下重名提示 ----
  await page.getByRole('button', { name: '＋ 文件夹', exact: true }).click()
  await input().waitFor()
  await input().fill('复验分组-已改名')
  await input().press('Enter')
  await inlineError().waitFor()
  const lightColor = await inlineError().evaluate(el => getComputedStyle(el).color)
  await page.evaluate(() => document.body.setAttribute('data-ds-dark-theme', ''))
  await delay(600)
  const dark = await page.evaluate(sel => {
    const section = [...document.querySelectorAll(sel)].find(el => el.getBoundingClientRect().width > 0)
    const row = section.querySelector('[data-inline-edit="true"]')
    const error = section.querySelector('[data-inline-edit-error="true"]')
    const r = row.getBoundingClientRect(), e = error.getBoundingClientRect()
    return { gap: e.y - r.bottom, color: getComputedStyle(error).color, text: error.textContent }
  }, scope)
  report.measurements.duplicateDark = { lightColor, ...dark }
  assert.ok(dark.gap <= 10, '深色下提示未紧跟编辑行')
  assert.equal(dark.text.trim(), DUP_MESSAGE)
  await shot(page, '038-05-duplicate-inline-error-dark.png')
  pass('深色主题下提示位置不变、文案正确', { lightColor, darkColor: dark.color })
  await page.evaluate(() => document.body.removeAttribute('data-ds-dark-theme'))
  await page.keyboard.press('Escape')

  report.finishedAt = new Date().toISOString()
  if (report.consoleErrors.length || report.pageErrors.length) {
    const reason = `consoleErrors=${report.consoleErrors.length}, pageErrors=${report.pageErrors.length}（无允许列表，均视为失败）`
    fail('浏览器无未允许错误', reason)
    if (report.consoleErrors.length) console.error('CONSOLE ERRORS', report.consoleErrors)
    if (report.pageErrors.length) console.error('PAGE ERRORS', report.pageErrors)
    process.exitCode = 1
  } else {
    console.log(`DONE passes=${report.checks.filter(c => c.status === 'PASS').length}`)
  }
  await writeFile(join(out, 'report-038.json'), JSON.stringify(report, null, 2))
} catch (error) {
  console.error('VERIFY FAILED:', error.message)
  try {
    const pages = browser?.contexts()[0]?.pages() ?? []
    if (pages[0]) {
      await pages[0].screenshot({ path: join(out, '038-failure.png') })
      report.failureBody = (await pages[0].locator('body').innerText()).slice(0, 3000)
    }
  } catch { /* 保留原始错误 */ }
  report.checks.push({ name: 'verify', status: 'FAIL', reason: error.message })
  await writeFile(join(out, 'report-038.json'), JSON.stringify(report, null, 2))
  process.exitCode = 1
} finally {
  await browser?.close()
}
