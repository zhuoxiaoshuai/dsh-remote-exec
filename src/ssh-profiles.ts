import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export interface SshProfile { id: string; host: string; port: number; user: string; name: string; lastUsed: number; hasPassword: boolean }
export interface SshProfileInput { host: string; port?: number; user?: string; name?: string; password?: string; profileId?: string; useSavedPassword?: boolean; rememberPassword?: boolean }
interface StoredProfile extends Omit<SshProfile, 'hasPassword'> { protectedPassword?: string }
export interface PasswordProtector { available: boolean; protect(value: string): Promise<string>; unprotect(value: string): Promise<string> }

/** Windows DPAPI: secrets travel over stdin, never command-line arguments. */
export const windowsPasswordProtector: PasswordProtector = {
  available: process.platform === 'win32',
  protect: value => dpapi('Protect', Buffer.from(value, 'utf8').toString('base64')),
  unprotect: async value => Buffer.from(await dpapi('Unprotect', value), 'base64').toString('utf8'),
}
function dpapi(action: 'Protect' | 'Unprotect', value: string): Promise<string> {
  if (process.platform !== 'win32') return Promise.reject(new Error('当前平台不支持密码加密保存'))
  const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $r=[Security.Cryptography.ProtectedData]::${action}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($r))`
  return new Promise((resolve, reject) => {
    const child = execFile(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000, maxBuffer: 131072 }, (error, stdout) => {
      if (error || !stdout.trim()) reject(new Error('无法使用当前 Windows 账户保存或读取密码，请重新输入密码'))
      else resolve(stdout.trim())
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(value)
  })
}
function identity(input: SshProfileInput) {
  const host = input.host.trim().replace(/^\[|\]$/g, '').toLowerCase(), port = input.port ?? 22, user = input.user?.trim() || 'root'
  if (!host || /[\s/@?#\x00-\x1f]/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535 || /[\x00-\x1f\x7f/:@]/.test(user)) throw new Error('Invalid SSH target')
  const id = createHash('sha256').update(JSON.stringify([host, port, user])).digest('hex')
  return { id, host, port, user }
}

/** Host-only store. Public rows never include ciphertext or plaintext passwords. */
export class SshProfiles {
  private rows: StoredProfile[] = []
  private loadError = false
  private tail: Promise<unknown> = Promise.resolve()
  private path: string
  private protector: PasswordProtector
  constructor(path = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'remote-exec', 'ssh-profiles.json'), protector: PasswordProtector = windowsPasswordProtector) {
    this.path = path; this.protector = protector
    try {
      if (!existsSync(path)) return
      const file = JSON.parse(readFileSync(path, 'utf8'))
      if (file.version !== 1 || !Array.isArray(file.profiles) || file.profiles.length > 50) throw new Error('Invalid history')
      this.rows = file.profiles.map((row: StoredProfile) => {
        const key = identity(row)
        if (row.id !== key.id || typeof row.name !== 'string' || !Number.isFinite(row.lastUsed) || (row.protectedPassword !== undefined && typeof row.protectedPassword !== 'string')) throw new Error('Invalid history')
        return {...key, name:row.name, lastUsed:row.lastUsed, protectedPassword:row.protectedPassword}
      })
    } catch { this.loadError = true }
  }
  list() {
    return { sshProfiles:this.rows.map(({protectedPassword, ...row}) => ({...row, hasPassword:!!protectedPassword})), passwordStorage:this.protector.available,
      ...(this.loadError ? {warning:'无法读取 SSH 历史，原文件已保留'} : {}) }
  }
  async resolve(input: SshProfileInput): Promise<SshProfileInput> {
    if (!input.useSavedPassword || input.password !== undefined) return {...input}
    const key = identity(input), row = this.rows.find(row => row.id === input.profileId)
    if (!row || row.id !== key.id || !row.protectedPassword) throw new Error('已保存密码不可用，请重新输入密码')
    try {
      const secret = JSON.parse(await this.protector.unprotect(row.protectedPassword))
      if (secret.id !== key.id || typeof secret.password !== 'string') throw new Error('Invalid secret')
      return {...input, password:secret.password}
    } catch { throw new Error('无法读取已保存密码，请重新输入密码') }
  }
  save(input: SshProfileInput): Promise<string | undefined> {
    return this.serial(async () => {
      const key = identity(input)
      let protectedPassword: string | undefined, warning: string | undefined
      if (input.rememberPassword && input.password !== undefined) {
        try { protectedPassword = await this.protector.protect(JSON.stringify({id:key.id,password:input.password})) }
        catch { warning = '连接已成功，但密码无法加密保存；已只保存连接信息' }
      }
      this.write([{...key, name:input.name?.trim() || '', lastUsed:Date.now(), protectedPassword}, ...this.rows.filter(row => row.id !== key.id)].slice(0,50))
      return warning
    })
  }
  forget(id: string, passwordOnly = false): Promise<void> {
    return this.serial(async () => this.write(passwordOnly ? this.rows.map(row => row.id === id ? {...row,protectedPassword:undefined} : row) : this.rows.filter(row => row.id !== id)))
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn)
    this.tail = result.catch(() => {})
    return result
  }
  private write(rows: StoredProfile[]) {
    if (this.loadError) throw new Error('无法保存 SSH 历史，原文件已保留')
    mkdirSync(dirname(this.path),{recursive:true})
    const temp = `${this.path}.${randomUUID()}.tmp`
    try { writeFileSync(temp,JSON.stringify({version:1,profiles:rows}),{mode:0o600,flag:'wx'}); renameSync(temp,this.path); this.rows = rows }
    finally { rmSync(temp,{force:true}) }
  }
}
