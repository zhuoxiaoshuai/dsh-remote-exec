import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withFileLock } from '../src/foundation/file-lock.ts'
import { ConnectionStore } from '../src/connection-store.ts'

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'file-lock-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'store.json')
  return { directory, path, lock: `${path}.lock` }
}

/** 伪造一份锁：owner.json 记录 pid/nonce，可选把锁目录时间提前。 */
function seedLock(lock, pid, nonce, ageMs) {
  mkdirSync(lock, { recursive: true })
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid, nonce }))
  if (ageMs) {
    const at = new Date(Date.now() - ageMs)
    utimesSync(lock, at, at)
  }
}

/** 取得一个确定已退出的进程 pid；极少数 pid 立即被复用时重试。 */
async function deadPid() {
  for (let attempt = 0; attempt < 5; attempt++) {
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true })
    await once(child, 'exit')
    try { process.kill(child.pid, 0) }
    catch (error) {
      if (error.code === 'ESRCH') return child.pid
      throw error
    }
  }
  throw new Error('无法获得已退出进程的 pid')
}

async function livePid(t) {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true })
  let exited = false
  child.on('exit', () => { exited = true })
  t.after(async () => { if (!exited) { child.kill(); await once(child, 'exit') } })
  const deadline = Date.now() + 5000
  while (!exited) {
    try { process.kill(child.pid, 0); return child }
    catch (error) { if (error.code !== 'ESRCH') throw error }
    if (Date.now() > deadline) throw new Error('子进程未能启动')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('子进程提前退出')
}

test('should reclaim the lock when the recorded owner process no longer exists', async t => {
  const { path, lock } = fixture(t)
  seedLock(lock, await deadPid(), 'crashed-owner')
  let owner
  const result = withFileLock(path, () => {
    owner = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8'))
    return 'ok'
  })
  assert.equal(result, 'ok')
  assert.equal(owner.pid, process.pid, '回收后锁必须归当前进程')
  assert.equal(existsSync(lock), false, '操作结束后不得留下锁目录')
})

test('should fail closed on a fresh unowned lock and reclaim it once it is old', t => {
  const { path, lock } = fixture(t)
  mkdirSync(lock)
  assert.throws(() => withFileLock(path, () => 'never'), /FILE_LOCKED/, '刚建立、尚未写入 owner 的锁不能被抢')
  const old = new Date(Date.now() - 60_000)
  utimesSync(lock, old, old)
  assert.equal(withFileLock(path, () => 'ok'), 'ok')
  assert.equal(existsSync(lock), false)
})

test('should keep failing closed while a live owner holds the lock and reclaim after it exits', async t => {
  const { path, lock } = fixture(t)
  const child = await livePid(t)
  seedLock(lock, child.pid, 'live-owner')
  assert.throws(() => withFileLock(path, () => 'never'), /FILE_LOCKED/, '持有者仍存活时不得抢占')
  assert.equal(existsSync(lock), true, 'fail closed 时不得删除他人的锁')
  child.kill()
  await once(child, 'exit')
  assert.equal(withFileLock(path, () => 'ok'), 'ok', '持有者退出后必须能自动回收')
})

test('should reclaim an abandoned lock even when its pid was recycled by a live process', async t => {
  const { path, lock } = fixture(t)
  const child = await livePid(t)
  seedLock(lock, child.pid, 'recycled-owner', 31 * 60_000)
  assert.equal(withFileLock(path, () => 'ok'), 'ok', '毫秒级临界区不可能合法持有半小时，陈旧锁必须可回收')
})

test('should release the lock when the action throws', t => {
  const { path, lock } = fixture(t)
  assert.throws(() => withFileLock(path, () => { throw new Error('boom') }), /boom/)
  assert.equal(existsSync(lock), false)
})

test('should load saved connections when a dead host left the store lock behind', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'file-lock-store-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const row = { id: 'ssh-one', name: 'one', type: 'ssh', host: 'host.test', port: 22, user: 'root', passwordAuth: false }
  const seed = new ConnectionStore('conversation', directory)
  seed.save([row])
  seedLock(`${seed.path}.lock`, await deadPid(), 'crashed-owner')
  const reader = new ConnectionStore('conversation', directory)
  assert.deepEqual(reader.load().map(item => item.id), ['ssh-one'], '崩溃残留锁不得让已保存连接消失')
  assert.equal(existsSync(`${seed.path}.lock`), false)
})
