import type { RemoteExecConnectOptions } from '../adapter.ts'
import { isSavedDockerEngine, isSavedDockerSsh, isSavedSsh, type SavedConnection, type SavedDocker, type SavedDockerSsh, type SavedSsh } from '../connection-store.ts'
import type { SshTarget } from '../contracts.ts'
import type { SessionState } from '../foundation/session-registry.ts'
import type { SshProfiles } from '../ssh-profiles.ts'
import { keepsSecret, targetFrom } from './row-target.ts'

export interface SupplyValues { password?: string; jumpCredential?: string; target?: unknown; containerId?: string; containerName?: string; [key: string]: unknown }

export interface CredentialsPort {
  records: Map<string, SavedConnection>
  statusOf(id: string): string
  /** 内存里的连接选项；密码绝不落盘。 */
  credentials: Map<string, RemoteExecConnectOptions>
  profiles?: SshProfiles
  prepareOptions(target: SshTarget): RemoteExecConnectOptions
  dockerEndpoint(target: { host?: string; port?: number; user?: string; containerId: string }): string
  state(id: string): SessionState
  saveConnections(): void
  markRecovery(id: string): void
  supply(row: SavedConnection, values: SupplyValues): boolean
}

/** 记住密码：只接受当前会话里真实用过的口令，且必须已连上。 */
export async function rememberSshPassword(port: CredentialsPort, id: string): Promise<{ passwordSaved: boolean; warning?: string }> {
  const row = port.records.get(id)
  if (row && isSavedDockerEngine(row)) throw new Error('本机容器终端没有密码可记')
  if (!row || (!isSavedSsh(row) && !isSavedDockerSsh(row))) throw new Error('仅 SSH 连接支持记住密码')
  if (port.statusOf(id) !== 'online') throw new Error('请先成功连接，再记住密码')
  const material = targetFrom(row, port.credentials.get(id))
  if (!keepsSecret(material)) throw new Error('当前连接未使用可保存的口令，请在连接表单输入后再勾选记住')
  if (!port.profiles) return { passwordSaved: false, warning: '连接已成功，但密码存储不可用' }
  try {
    const warning = await port.profiles.save({ ...row, ...material, rememberPassword: true } as Parameters<SshProfiles['save']>[0])
    return { passwordSaved: !warning, ...(warning ? { warning } : {}) }
  } catch { return { passwordSaved: false, warning: '连接已成功，但密码保存失败，请检查本地存储' } }
}

/** 连接表单补录认证或容器目标；只在未连上时允许改。 */
export function supplyConnection(port: CredentialsPort, id: string, values: SupplyValues): void {
  const row = port.records.get(id)
  if (!row || port.statusOf(id) === 'online' || port.statusOf(id) === 'connecting') throw new Error('当前连接不允许修改认证或目标')
  if (!port.supply(row, values)) throw new Error('缺少连接认证或目标')
  port.saveConnections(); port.markRecovery(id)
}

export function supplySshCredentials(port: CredentialsPort, row: SavedSsh | SavedDockerSsh, values: Record<string, unknown>): boolean {
  const fields = ['password', 'jumpCredential', 'passphrase', 'keyboardInteractive', 'jumpPassphrase', 'jumpKeyboardInteractive']
  if (!fields.some(field => typeof values[field] === 'string')) return false
  const patch = targetFrom(row, port.credentials.get(row.id))
  if (typeof values.passphrase === 'string') patch.passphrase = values.passphrase
  if (typeof values.keyboardInteractive === 'string') patch.keyboardInteractive = values.keyboardInteractive
  if (typeof values.jumpPassphrase === 'string') {
    if (!patch.jump) throw new Error('当前连接没有跳板认证')
    patch.jump.passphrase = values.jumpPassphrase
  }
  if (typeof values.jumpKeyboardInteractive === 'string') {
    if (!patch.jump) throw new Error('当前连接没有跳板认证')
    patch.jump.keyboardInteractive = values.jumpKeyboardInteractive
  }
  if (typeof values.password === 'string') {
    const kind = row.authKind ?? 'password'
    if (kind === 'publickey') patch.passphrase = values.password
    else if (kind === 'keyboard-interactive') patch.keyboardInteractive = values.password
    else patch.password = values.password
    patch.authKind = kind
  }
  if (typeof values.jumpCredential === 'string') {
    if (!patch.jump) throw new Error('当前连接没有跳板认证')
    const kind = row.jump?.authKind ?? 'password'
    if (kind === 'publickey') patch.jump.passphrase = values.jumpCredential
    else if (kind === 'keyboard-interactive') patch.jump.keyboardInteractive = values.jumpCredential
    else patch.jump.password = values.jumpCredential
    patch.jump.authKind = kind
  }
  port.credentials.set(row.id, port.prepareOptions(patch))
  row.authKind = patch.authKind
  if (row.jump && patch.jump) row.jump.authKind = patch.jump.authKind
  row.passwordAuth = true
  return true
}

export function supplyContainer(port: CredentialsPort, row: SavedDocker, values: Record<string, unknown>): boolean {
  if (typeof values.containerId !== 'string') return false
  const containerId = values.containerId.trim().toLowerCase()
  if (!/^[a-f0-9]{12,64}$/.test(containerId)) throw new Error('CONTAINER_NOT_RUNNING: 容器标识无效，请重新选择')
  const endpoint = port.dockerEndpoint({ ...row, containerId })
  row.containerId = containerId
  if (typeof values.containerName === 'string' && values.containerName.trim()) row.containerName = values.containerName.trim()
  const st = port.state(row.id)
  st.spec.containerId = containerId
  st.spec.containerName = row.containerName
  st.spec.endpoint = endpoint
  return true
}
