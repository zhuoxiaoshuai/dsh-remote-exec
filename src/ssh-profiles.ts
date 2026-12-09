import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { remoteExecDir } from './dsh-home.ts'
import { dirname, join } from 'node:path'
import { applySshConfig, expandHome, type SshAuthKind, type SshJumpInput } from './ssh-config.ts'

export interface SshJumpProfile { host: string; port: number; user: string; authKind?: SshAuthKind; identityFile?: string }
export interface SshProfile { id: string; host: string; port: number; user: string; name: string; lastUsed: number; hasPassword: boolean; authKind?: SshAuthKind; identityFile?: string; jump?: SshJumpProfile }
export interface SshProfileInput { host: string; port?: number; user?: string; name?: string; password?: string; profileId?: string; useSavedPassword?: boolean; rememberPassword?: boolean; authKind?: SshAuthKind; identityFile?: string; passphrase?: string; keyboardInteractive?: string; jump?: SshJumpInput; skipConfig?: boolean }
interface StoredProfile extends Omit<SshProfile, 'hasPassword'> { protectedPassword?: string; legacySecretId?: string }
interface SecretPayload { password?: string; passphrase?: string; keyboardInteractive?: string; jump?: { password?: string; passphrase?: string; keyboardInteractive?: string } }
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
function authKindOf(value: unknown, invalid = 'Invalid history'): SshAuthKind | undefined {
  if (value === undefined) return
  if (value === 'password' || value === 'publickey' || value === 'keyboard-interactive') return value
  throw new Error(invalid)
}
function fileOf(value: unknown): string | undefined {
  if (value === undefined) return
  if (typeof value !== 'string' || !value.trim()) throw new Error('Invalid history')
  return value
}
function jumpOf(value: unknown): SshJumpProfile | undefined {
  if (value === undefined) return
  if (!value || typeof value !== 'object') throw new Error('Invalid history')
  const jump = value as Record<string, unknown>
  const key = identity({ host: typeof jump.host === 'string' ? jump.host : '', port: typeof jump.port === 'number' ? jump.port : undefined, user: typeof jump.user === 'string' ? jump.user : undefined })
  return { host: key.host, port: key.port, user: key.user, authKind: authKindOf(jump.authKind), identityFile: fileOf(jump.identityFile) }
}
function typedSecret(input: SshProfileInput): boolean {
  return input.password !== undefined || input.passphrase !== undefined || input.keyboardInteractive !== undefined
    || input.jump?.password !== undefined || input.jump?.passphrase !== undefined || input.jump?.keyboardInteractive !== undefined
}
function secretPayload(input: SshProfileInput): SecretPayload | undefined {
  const jump = input.jump && (input.jump.password !== undefined || input.jump.passphrase !== undefined || input.jump.keyboardInteractive !== undefined)
    ? { password: input.jump.password, passphrase: input.jump.passphrase, keyboardInteractive: input.jump.keyboardInteractive }
    : undefined
  if (input.password === undefined && input.passphrase === undefined && input.keyboardInteractive === undefined && !jump) return
  return { password: input.password, passphrase: input.passphrase, keyboardInteractive: input.keyboardInteractive, jump }
}
function textSecret(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}
function address(input: Pick<SshProfileInput, 'host' | 'port' | 'user'>) {
  const host = input.host.trim().replace(/^\[|\]$/g, '').toLowerCase(), port = input.port ?? 22, user = input.user?.trim() || 'root'
  if (!host || /[\s/@?#\x00-\x1f]/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535 || /[\x00-\x1f\x7f/:@]/.test(user)) throw new Error('Invalid SSH target')
  return { host, port, user }
}
function credentialKind(input: SshProfileInput | SshJumpInput): SshAuthKind | undefined {
  return input.authKind ?? (input.identityFile ? 'publickey' : input.password !== undefined ? 'password' : input.keyboardInteractive !== undefined ? 'keyboard-interactive' : undefined)
}
function credentialAddress(input: SshProfileInput | SshJumpInput) {
  const key = address(input)
  const authKind = credentialKind(input) ?? 'default-keys'
  return [key.host, key.port, key.user, authKind, authKind === 'publickey' ? expandHome(input.identityFile || '') : '']
}
/** Identity includes the credential kind and route; a jump secret cannot move to another hop. */
export function sshProfileIdentity(input: SshProfileInput) {
  const key = address(input)
  const id = createHash('sha256').update(JSON.stringify([credentialAddress(input), input.jump ? credentialAddress(input.jump) : null])).digest('hex')
  return { id, ...key }
}
const identity = sshProfileIdentity

/** Host-only store. Public rows never include ciphertext or plaintext passwords. */
export class SshProfiles {
  private rows: StoredProfile[] = []
  private loadError = false
  private tail: Promise<unknown> = Promise.resolve()
  private path: string
  private protector: PasswordProtector
  private resolveTarget: (input: SshProfileInput) => SshProfileInput
  constructor(path = remoteExecDir('ssh-profiles.json'), protector: PasswordProtector = windowsPasswordProtector, resolveTarget: (input: SshProfileInput) => SshProfileInput = applySshConfig) {
    this.path = path; this.protector = protector
    this.resolveTarget = resolveTarget
    try {
      if (!existsSync(path)) return
      const file = JSON.parse(readFileSync(path, 'utf8'))
      if ((file.version !== 1 && file.version !== 2) || !Array.isArray(file.profiles) || file.profiles.length > 50) throw new Error('Invalid history')
      this.rows = file.profiles.map((row: StoredProfile) => {
        if (file.version === 1 && row.protectedPassword && !row.authKind && !row.identityFile && !row.jump) row = { ...row, authKind: 'password' }
        const key = identity(row)
        const legacyId = createHash('sha256').update(JSON.stringify([key.host,key.port,key.user])).digest('hex')
        if (row.id !== (file.version === 1 ? legacyId : key.id) || typeof row.name !== 'string' || !Number.isFinite(row.lastUsed) || (row.protectedPassword !== undefined && typeof row.protectedPassword !== 'string')) throw new Error('Invalid history')
        if (file.version === 2 && row.legacySecretId !== undefined && row.legacySecretId !== legacyId) throw new Error('Invalid legacy credential binding')
        return {...key, name:row.name, lastUsed:row.lastUsed, authKind:authKindOf(row.authKind), identityFile:fileOf(row.identityFile), jump:jumpOf(row.jump), protectedPassword:row.protectedPassword, legacySecretId:file.version === 1 ? legacyId : row.legacySecretId}
      })
    } catch { this.loadError = true }
  }
  list() {
    return { sshProfiles:this.rows.map(({protectedPassword, legacySecretId, ...row}) => ({...row, hasPassword:!!protectedPassword})), passwordStorage:this.protector.available,
      ...(this.loadError ? {warning:'无法读取 SSH 历史，原文件已保留'} : {}) }
  }
  find(input: SshProfileInput): SshProfile | undefined {
    const key = identity(input.skipConfig ? input : this.resolveTarget(input))
    return this.list().sshProfiles.find(row => row.id === key.id)
  }
  async resolve(input: SshProfileInput): Promise<SshProfileInput> {
    input = input.skipConfig ? input : this.resolveTarget(input)
    if (!input.useSavedPassword || typedSecret(input)) return {...input}
    const row = this.rows.find(row => row.id === input.profileId)
    input = { ...input, authKind: input.authKind ?? row?.authKind, identityFile: input.identityFile ?? row?.identityFile }
    const key = identity(input)
    if (!row || row.id !== key.id || !row.protectedPassword) throw new Error('已保存密码不可用，请重新输入密码')
    try {
      const secret = JSON.parse(await this.protector.unprotect(row.protectedPassword)) as SecretPayload & { id?: string; password?: unknown }
      if (secret.id !== (row.legacySecretId ?? key.id)) throw new Error('Invalid secret')
      // Old envelopes only authenticated host/port/user. Preserve their data,
      // but require fresh credentials when auth or jump binding is ambiguous.
      if (row.legacySecretId && (input.jump || (input.authKind ?? 'password') !== 'password' || input.identityFile)) throw new Error('Legacy credential binding requires repair')
      const jumpSecret = secret.jump && typeof secret.jump === 'object' ? secret.jump : undefined
      const password = textSecret(secret.password), passphrase = textSecret(secret.passphrase), keyboardInteractive = textSecret(secret.keyboardInteractive)
      if (password === undefined && passphrase === undefined && keyboardInteractive === undefined && textSecret(jumpSecret?.password) === undefined && textSecret(jumpSecret?.passphrase) === undefined && textSecret(jumpSecret?.keyboardInteractive) === undefined) throw new Error('Invalid secret')
      return {
        ...input,
        password: password ?? input.password,
        passphrase: passphrase ?? input.passphrase,
        keyboardInteractive: keyboardInteractive ?? input.keyboardInteractive,
        jump: input.jump ? { ...input.jump, password: textSecret(jumpSecret?.password), passphrase: textSecret(jumpSecret?.passphrase), keyboardInteractive: textSecret(jumpSecret?.keyboardInteractive) } : input.jump,
      }
    } catch { throw new Error('无法读取已保存密码，请重新输入密码') }
  }
  save(input: SshProfileInput): Promise<string | undefined> {
    return this.serial(async () => {
      input = input.skipConfig ? input : this.resolveTarget(input)
      input = { ...input, authKind: credentialKind(input), jump: input.jump ? { ...input.jump, authKind: credentialKind(input.jump) } : undefined }
      const key = identity(input)
      const jump = input.jump ? jumpOf(input.jump) : undefined
      let protectedPassword: string | undefined, warning: string | undefined
      const secrets = secretPayload(input)
      if (input.rememberPassword && secrets) {
        try { protectedPassword = await this.protector.protect(JSON.stringify({id:key.id,...secrets})) }
        catch { warning = '连接已成功，但密码无法加密保存；已只保存连接信息' }
      }
      this.write([{...key, name:input.name?.trim() || '', lastUsed:Date.now(), authKind:input.authKind, identityFile:input.identityFile, jump, protectedPassword}, ...this.rows.filter(row => row.id !== key.id)].slice(0,50))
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
    try { writeFileSync(temp,JSON.stringify({version:2,profiles:rows}),{mode:0o600,flag:'wx'}); renameSync(temp,this.path); this.rows = rows }
    finally { rmSync(temp,{force:true}) }
  }
}

function optionalText(value: unknown, message: string): string | undefined {
  if (value === undefined) return
  if (typeof value !== 'string') throw new Error(message)
  return value
}

/** Extra SSH fields on a control frame. Secrets stay strings; nothing is logged here. */
export function readSshFields(message: object): Pick<SshProfileInput, 'authKind' | 'identityFile' | 'passphrase' | 'keyboardInteractive' | 'jump'> {
  const row = message as Record<string, unknown>
  const authKind = row.authKind === undefined ? undefined : authKindOf(row.authKind, 'Invalid SSH auth')
  const identityFile = optionalText(row.identityFile, 'Invalid SSH private key')
  const passphrase = optionalText(row.passphrase, 'Invalid SSH key passphrase')
  const keyboardInteractive = optionalText(row.keyboardInteractive, 'Invalid SSH keyboard credential')
  if (row.jump === undefined) return { authKind, identityFile, passphrase, keyboardInteractive }
  if (!row.jump || typeof row.jump !== 'object' || Array.isArray(row.jump)) throw new Error('Invalid SSH jump')
  const jump = row.jump as Record<string, unknown>
  if (typeof jump.host !== 'string') throw new Error('Invalid SSH jump')
  if (jump.port !== undefined && (typeof jump.port !== 'number' || !Number.isInteger(jump.port))) throw new Error('Invalid SSH jump')
  if (jump.user !== undefined && typeof jump.user !== 'string') throw new Error('Invalid SSH jump')
  return {
    authKind, identityFile, passphrase, keyboardInteractive,
    jump: {
      host: jump.host,
      port: typeof jump.port === 'number' ? jump.port : undefined,
      user: typeof jump.user === 'string' ? jump.user : undefined,
      authKind: jump.authKind === undefined ? undefined : authKindOf(jump.authKind, 'Invalid SSH jump'),
      password: optionalText(jump.password, 'Invalid SSH jump'),
      identityFile: optionalText(jump.identityFile, 'Invalid SSH jump'),
      passphrase: optionalText(jump.passphrase, 'Invalid SSH jump'),
      keyboardInteractive: optionalText(jump.keyboardInteractive, 'Invalid SSH jump'),
    },
  }
}
