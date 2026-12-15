import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { applySshConfig, type SshJumpInput } from './ssh-config.ts'
import type { RemoteExecAdapter, RemoteExecConnectOptions, RemoteExecSession } from './adapter.ts'
import type { SshTarget } from './contracts.ts'
import type { SshHostTrust } from './ssh-host-trust.ts'
import { readPrivateKey } from './ssh-transport.ts'
import { assertSshAccount, normalizeSshHost, sshEndpoint, trustKey } from './connections/validation.ts'

export interface SshConnectPort {
  readonly trust?: SshHostTrust
  adapter(name: string): RemoteExecAdapter | undefined
}

type Denied = { key?: string; onDenied?: (key: string) => void }
type TrustKeyRef = { hop: 'jump' | 'target'; key: string; host: string; port: number; user: string }

/** 解析目标并生成连接选项；主机指纹校验在这里挂到选项上。 */
export function prepareSsh(port: SshConnectPort, target: SshTarget, denied?: Denied) {
  const resolved = target.skipConfig ? target : applySshConfig(target)
  const host = normalizeSshHost(resolved.host)
  const portNumber = resolved.port ?? 22
  const user = resolved.user?.trim() || 'root'
  assertSshAccount(portNumber, user)
  const key = trustKey(host, portNumber, user)
  const trustKeys: TrustKeyRef[] = []
  let jump: RemoteExecConnectOptions['jump']
  if (resolved.jump?.host) {
    const jumpHost = normalizeSshHost(resolved.jump.host)
    const jumpPort = resolved.jump.port ?? 22
    const jumpUser = resolved.jump.user?.trim() || 'root'
    assertSshAccount(jumpPort, jumpUser)
    const jumpKey = trustKey(jumpHost, jumpPort, jumpUser)
    trustKeys.push({ hop: 'jump', key: jumpKey, host: jumpHost, port: jumpPort, user: jumpUser })
    jump = { endpoint: sshEndpoint(jumpHost, jumpPort, jumpUser), options: hopOptions(port, resolved.jump, 'jump', jumpKey, denied) }
  }
  trustKeys.push({ hop: 'target', key, host, port: portNumber, user })
  const options = hopOptions(port, resolved, 'target', key, denied, resolved.verifyHostKey)
  options.jump = jump
  return { host, port: portNumber, user, key, endpoint: sshEndpoint(host, portNumber, user), options, trustKeys, resolved }
}

function hopOptions(port: SshConnectPort, input: SshTarget | SshJumpInput, hop: 'jump' | 'target', key: string, denied?: Denied, override?: (fingerprint: string, rawKey: Buffer) => boolean): RemoteExecConnectOptions {
  const trust = port.trust
  const authKind = input.authKind
  const options: RemoteExecConnectOptions = {
    hop,
    verifyHostKey: hop === 'target' && override ? override : trust ? fingerprint => {
      const accepted = trust.verify(key, fingerprint)
      if (!accepted && denied) { denied.key = key; denied.onDenied?.(key) }
      return accepted
    } : undefined,
  }
  if (authKind === 'keyboard-interactive') {
    options.authKind = 'keyboard-interactive'
    options.keyboardInteractive = input.keyboardInteractive ?? ''
    return options
  }
  if (authKind === 'publickey' || input.identityFile) {
    if (!input.identityFile) throw new Error(`KEY_UNREADABLE: ${hop === 'jump' ? 'Jump' : 'Target'} private key file cannot be read`)
    options.authKind = 'publickey'
    options.passphrase = input.passphrase
    options.privateKeys = [{ path: input.identityFile, value: readPrivateKey(input.identityFile, input.passphrase, hop) }]
    return options
  }
  if (input.password !== undefined) {
    options.authKind = 'password'
    options.password = input.password
    return options
  }
  options.authKind = 'default-keys'
  options.privateKeys = defaultSshKeys()
  return options
}

/**
 * 表单侧「测试连接」：只握手并立刻关闭，不创建记录。
 * 指纹确认与主机变更对比仍由调用方传入，保持与真实连接同一条判定。
 */
export async function testSsh(
  port: SshConnectPort,
  target: SshTarget,
  signal: AbortSignal | undefined,
  fingerprint: string | undefined,
  changedError: (keys: TrustKeyRef[]) => Error | undefined,
): Promise<void> {
  const denied: Denied = { key: undefined }
  const { key, endpoint, options, trustKeys } = prepareSsh(port, target, denied)
  const trust = port.trust
  if (fingerprint !== undefined) {
    if (!trust) throw new Error('SSH host trust is unavailable')
    const changed = trustKeys.find(item => trust.isChanged(item.key))
    trust.confirm(changed?.key ?? key, fingerprint)
  }
  const adapter = port.adapter('ssh')
  if (!adapter) throw new Error('SSH adapter is unavailable')
  let session: RemoteExecSession | undefined
  try { session = await adapter.connect(endpoint, signal, options) }
  catch (error) {
    const changed = changedError(trustKeys)
    if (changed) throw changed
    throw error
  } finally { await session?.close() }
}

function defaultSshKeys(): Array<{ path: string; value: Buffer }> {
  return ['id_ed25519', 'id_ecdsa', 'id_rsa']
    .map(name => join(homedir(), '.ssh', name))
    .filter(existsSync)
    .flatMap(path => {
      try { return [{ path, value: readFileSync(path) }] }
      catch { return [] }
    })
}
