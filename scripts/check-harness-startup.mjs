/** Real installed Harness, isolated profiles and ports; no live DSH restart. */
import { mkdir, mkdtemp, symlink, writeFile, readFile, cp } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { generateKeyPairSync } from 'node:crypto'
import ssh2 from 'ssh2'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const playwrightPath = process.env.DSH_ACCEPT_PLAYWRIGHT
const chromium = playwrightPath ? (await import(pathToFileURL(resolve(playwrightPath)).href)).chromium : undefined
const source = resolve('.')
const hasOverlay = existsSync(resolve('private/host.ts'))
const desktop = process.env.DSH_DESKTOP_APP || 'D:/install/DSH/DSH Desktop/resources/app'
const betterPath = process.env.DSH_ACCEPT_BETTER_SIDEBAR
const output = resolve('artifacts/harness-startup')
await mkdir(output, { recursive: true })
const run = await mkdtemp(join(output, 'run-'))
const report = { liveDesktopRestart: 'NOT_RUN', betterSidebarVersion: betterPath ? JSON.parse(await readFile(join(betterPath,'package.json'),'utf8')).version : undefined, checks: [] }
let shells = 0
const peers = new Set()
const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
const ssh = new ssh2.Server({ hostKeys: [key] }, peer => {
  peers.add(peer); peer.on('close', () => peers.delete(peer)); peer.on('error', () => {})
  peer.on('authentication', auth => auth.method === 'password' && auth.password === 'restart-fixture' ? auth.accept() : auth.reject())
  peer.on('ready', () => peer.on('session', accept => {
    const session = accept(); session.on('pty', accept => accept())
    session.on('shell', accept => { shells++; const ch = accept(); ch.write('Restart fixture ready\r\n$ '); ch.on('data', data => ch.write(data)) })
  }))
})
await new Promise(r => ssh.listen(0, '127.0.0.1', r))
const overlayMenu = hasOverlay
  ? (await readFile(resolve('private/client.ts'), 'utf8')).match(/menuLabel:\s*'([^']+)'/)?.[1]
  : undefined
for (const configured of hasOverlay ? [false, true] : [false]) {
  const name = configured ? 'overlay-configured' : 'overlay-omitted'
  const home = join(run, name), profile = join(home, 'profiles/web'), work = join(home, 'work')
  await mkdir(join(profile, 'node_modules'), { recursive: true }); await mkdir(work)
  // The composer entry is available after selecting a workspace/session.
  // Seed only this disposable profile, using the installed workspace domain v2 format.
  await mkdir(join(home, 'storages'), { recursive: true })
  const timestamp = new Date().toISOString()
  await writeFile(join(home, 'storages/workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: ['acceptance'], archivedSessionIds: [] },
    tables: { workspaces: { acceptance: { path: work, title: 'Remote Shell 验证', sessionIds: [], createdAt: timestamp, updatedAt: timestamp } } },
  }))
  await symlink(source, join(profile, 'node_modules/dsh-remote-exec'), 'junction')
  if (betterPath) {
    const target = join(profile, 'node_modules/dsh-better-sidebar')
    await mkdir(target)
    for (const file of ['lib','package.json','cordis.patch.yml']) await cp(join(betterPath,file), join(target,file), { recursive:true })
    // Resolve the tested plugin against the installed Harness, not the user's profile.
    for (const dependency of ['@deepseek-ai','ws','schemastery']) await symlink(join(desktop,'node_modules',dependency),join(profile,'node_modules',dependency),'junction')
  }
  await writeFile(join(profile, 'package.json'), JSON.stringify({ name: 'dsh-profile-web', private: true, dependencies: { 'dsh-remote-exec': `link:${source.replaceAll('\\', '/')}`, ...(betterPath ? { 'dsh-better-sidebar': `link:${resolve(betterPath).replaceAll('\\','/')}` } : {}) }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', ...(betterPath ? ['dsh-better-sidebar'] : []), 'dsh-remote-exec'] } } }))
  await writeFile(join(profile, 'cordis.patch.yml'), configured && hasOverlay
    ? (await readFile(resolve('private/cordis.patch.yml'), 'utf8')).replace(/https?:\/\/[^'\s]+/g, 'http://127.0.0.1:1')
    : '- id: remote-exec\n  config: {}\n')
  const socket = createServer()
  await new Promise(r => socket.listen(0, '127.0.0.1', r))
  const port = socket.address().port
  await new Promise(r => socket.close(r))
  const launch = () => spawn(join(desktop, 'node_modules/node/bin/node.exe'), [join(desktop, 'node_modules/@deepseek-ai/dsh/lib/bin.js'), 'web', '--no-open', '--host', '127.0.0.1', '--port', String(port)], { cwd: work, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1' } })
  let log = '', failure
  let child = launch()
  const listen = () => {
  child.stdout.on('data', chunk => { log += chunk })
  child.stderr.on('data', chunk => { log += chunk })
  child.on('error', error => { failure = error })
  }
  listen()
  try {
    const deadline = Date.now() + 60000
    let url
    while (Date.now() < deadline) {
      assert.equal(child.exitCode, null, 'Harness exited during startup')
      if (failure) throw failure
      url = log.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/)?.[1]
      if (url) break
      await delay(250)
    }
    assert.ok(url, 'Harness startup URL missing')
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10000) })
    const cookies = response.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    const page = response.status >= 300 && response.status < 400
      ? await fetch(new URL(response.headers.get('location'), url), { headers: { Cookie: cookies }, signal: AbortSignal.timeout(10000) }) : response
    assert.equal(page.status, 200)
    await page.text()
    if (chromium) {
      const browser = await chromium.launch({ channel: 'msedge', headless: true })
      try {
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
        await context.addCookies(response.headers.getSetCookie().map(raw => {
          const pair = raw.split(';')[0], split = pair.indexOf('=')
          return { name: pair.slice(0, split), value: pair.slice(split + 1), url: new URL(url).origin }
        }))
        const view = await context.newPage(), errors = []
        view.on('pageerror', error => errors.push(error.message))
        await view.goto(new URL('/?dsh-desktop-titlebar-inset=32', url).href)
        try {
          // Hero and composer each expose the shared chip in the current client.
          const entries = view.getByRole('button', { name: '打开 Remote Shell', exact: true })
          const entry = entries.last()
          await view.getByText('内测声明', { exact: true }).waitFor()
          await view.getByRole('button', { name: '继续', exact: true }).click()
          await view.getByRole('button', { name: '稍后配置', exact: true }).click()
          await view.getByRole('button', { name: '选择工作区', exact: true }).click()
          await view.getByText('Remote Shell 验证', { exact: true }).last().click()
          await entry.waitFor({ timeout: 20000 })
          assert.equal(await entries.count(), 2)
          // 0.1.6 起原生 dock 与 conversation.view tab 均已移除：唯一可见视口是 better-sidebar 的 seat
          const seat = view.locator('[data-remote-shell-seat]')
          if (!betterPath) {
            report.checks.push({ name: `${name}-no-visible-viewport`, status: 'SKIP', reason: '0.1.6 起需要 dsh-better-sidebar 提供可见视口' })
          } else {
          assert.equal(await seat.count(), 0)
          await entry.click()
          await seat.waitFor()
          const panel = seat
          await panel.getByRole('button', {name:'SSH 连接',exact:true}).waitFor()
          if (overlayMenu) assert.equal(await panel.getByRole('button', {name: overlayMenu, exact:true}).count(), configured ? 1 : 0)
          report.checks.push({name:`${name}-conversation-entry`,status:'PASS'})
          assert.ok((await seat.boundingBox()).y >= 32)
          await view.screenshot({ path: join(run, `${name}-better-panel.png`) })
          if (!configured) {
            await panel.getByRole('button', {name:'SSH 连接',exact:true}).click()
            const form = view.getByRole('dialog', {name:'SSH 连接',exact:true})
            await form.getByLabel('主机地址',{exact:true}).fill('127.0.0.1')
            await form.getByLabel('端口',{exact:true}).fill(String(ssh.address().port))
            await form.getByLabel('密码（可选）',{exact:true}).fill('restart-fixture')
            const repairPassword = process.env.DSH_ACCEPT_REPAIR_PASSWORD === '1'
            if (!repairPassword) await form.getByLabel('记住密码',{exact:true}).check()
            await form.getByRole('button',{name:'连接并打开',exact:true}).click()
            await form.waitFor({state:'hidden'})
            await panel.getByText('已连接 · 空闲', {exact:false}).first().waitFor()
            assert.equal(shells, 1)
            for (const cycle of repairPassword ? [1,2] : [1]) {
            const location = view.url()
            await view.goto('about:blank')
            const exited = new Promise(r => child.once('exit', r)); child.kill(); await exited
            log = ''; failure = undefined; child = launch(); listen()
            let restartUrl
            const limit = Date.now() + 60000
            while (Date.now() < limit) {
              if (failure) throw failure
              assert.equal(child.exitCode, null)
              restartUrl = log.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/)?.[1]
              if (restartUrl) break
              await delay(250)
            }
            assert.ok(restartUrl, 'restarted Harness startup URL missing')
            await view.goto(restartUrl)
            await view.goto(location)
            const later = view.getByRole('button',{name:'稍后配置',exact:true})
            // An unconfigured provider prompts again on a fresh Harness process.
            await later.waitFor({timeout:10000})
            await later.click()
            await entry.waitFor({timeout:20000})
            await entry.click()
            if (repairPassword && cycle === 1) {
              await panel.getByRole('button',{name:/^重新连接 /}).first().click()
              const repair = view.getByRole('dialog',{name:'恢复连接',exact:true})
              await repair.waitFor()
              assert.equal(await repair.getByRole('checkbox',{name:'记住密码',exact:false}).isChecked(),false)
              await repair.getByLabel('恢复连接密码',{exact:true}).fill('restart-fixture')
              await repair.getByRole('checkbox',{name:'记住密码',exact:false}).check()
              await view.screenshot({path:join(run,'repair-remember-password.png')})
              await repair.getByRole('button',{name:'连接',exact:true}).click()
              await repair.waitFor({state:'hidden'})
              await panel.getByText(/密码已加密保存/).waitFor()
            }
            await panel.getByText('已连接 · 空闲', {exact:false}).first().waitFor({timeout:30000})
            assert.equal(shells, cycle + 1, 'only the saved connection opens a new Shell after restart')
            await delay(500)
            assert.equal(shells, cycle + 1, 'delay preserves the restored Shell')
            await view.screenshot({path:join(run,'restart-restored.png')})
            report.checks.push({name:'actual-harness-restart-restores-visible-conversation',status:'PASS',shells,repairPassword,cycle})
            }
          }
          await view.screenshot({ path: join(run, `${name}-better-entry.png`) })
          assert.deepEqual(errors, [])
          report.checks.push({ name: `${name}-browser`, status: 'PASS', betterSidebarInstalled: !!betterPath })
          }
        } catch (error) {
          await view.screenshot({ path: join(run, `${name}-browser-failure.png`) })
          await writeFile(join(run, `${name}-browser-failure.txt`), JSON.stringify({ error: error.message, pageErrors: errors, text: await view.locator('body').innerText() }, null, 2))
          throw error
        }
      } finally { await browser.close() }
    }
    await delay(5000)
    assert.equal(child.exitCode, null)
    assert.equal((log.match(/\[remote-exec\] host half mounted/g) || []).length, 1)
    assert.ok(!/plugin tree failed|Invalid URL|UnhandledPromiseRejection|ERR_MODULE_/i.test(log))
    report.checks.push({ name, status: 'PASS', authenticatedPage: 200, pluginMountCount: 1 })
    console.log(`${name}: real Harness mounted plugin once; authenticated page HTTP 200`)
  } catch (error) {
    report.checks.push({ name, status: 'FAIL', reason: error.message }); process.exitCode = 1
  } finally {
    child.kill()
    await Promise.race([new Promise(r => child.once('exit', r)), delay(5000)])
    await writeFile(join(run, `${name}.log`), log.replace(/(token=)[^\s"<>]+/g, '$1[REDACTED]'))
  }
}
for (const peer of peers) peer.destroy()
await new Promise(r => ssh.close(r))
await writeFile(join(run, 'report.json'), JSON.stringify(report, null, 2))
console.log(`Evidence: ${join(run, 'report.json')}`)
