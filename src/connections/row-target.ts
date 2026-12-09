import type { RemoteExecConnectOptions } from '../adapter.ts'
import type { SavedDockerSsh, SavedSsh } from '../connection-store.ts'
import type { SshTarget } from '../contracts.ts'
import type { SshJumpInput } from '../ssh-config.ts'

/**
 * 把保存的连接记录还原成连接目标。
 * `options` 只补充内存中的口令；记录本身永远不含明文密码。
 */
export function targetFrom(row: SavedSsh | SavedDockerSsh, options?: RemoteExecConnectOptions): SshTarget {
  const jumpOptions = options?.jump?.options
  return {
    host: row.host, port: row.port, user: row.user,
    authKind: row.authKind ?? (row.passwordAuth && !row.jump ? 'password' : undefined),
    identityFile: row.identityFile,
    password: options?.authKind === 'password' ? options.password : undefined,
    passphrase: options?.passphrase,
    keyboardInteractive: options?.keyboardInteractive,
    jump: row.jump ? { ...row.jump, password: jumpOptions?.password, passphrase: jumpOptions?.passphrase, keyboardInteractive: jumpOptions?.keyboardInteractive } : undefined,
    skipConfig: true,
  }
}

/** 连接目标里是否带有可保存的口令类信息。 */
export function keepsSecret(input: { password?: string; passphrase?: string; keyboardInteractive?: string; jump?: SshJumpInput }): boolean {
  return input.password !== undefined || input.passphrase !== undefined || input.keyboardInteractive !== undefined
    || input.jump?.password !== undefined || input.jump?.passphrase !== undefined || input.jump?.keyboardInteractive !== undefined
}

export function secretValues(options?: RemoteExecConnectOptions): string[] {
  if (!options) return []
  return [options.password, options.passphrase, options.keyboardInteractive, options.jump?.options.password, options.jump?.options.passphrase, options.jump?.options.keyboardInteractive].filter((value): value is string => !!value)
}

/** 错误文本落库前抹掉内存中的口令，避免把密码写进诊断。 */
export function redactSecrets(text: string, secrets: string[]): string {
  return secrets.reduce((next, secret) => next.split(secret).join('[已隐藏]'), text)
}
