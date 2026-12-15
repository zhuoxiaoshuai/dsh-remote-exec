import { resolveContainer, type DockerContainer } from '../docker-adapter.ts'
import { abortError, type RemoteExecConnectOptions } from '../adapter.ts'
import type { ConnectionCreation, ServiceSnapshot, SshTarget } from '../contracts.ts'
import type { SavedSsh } from '../connection-store.ts'
import type { SshJumpInput } from '../ssh-config.ts'
import { normalizeSshHost } from './validation.ts'
import { prepareSsh, type SshConnectPort } from '../ssh-connect.ts'

type DockerCreateTarget = (SshTarget & { engine?: false; containerId: string; containerName?: string })
  | { engine: true; name?: string; containerId: string; containerName?: string }

export interface CreationPort {
  connect: SshConnectPort
  listDockerContainers(target: SshTarget | { engine: true }, signal?: AbortSignal): Promise<DockerContainer[]>
  createConnection(input: ConnectionCreation): Promise<ServiceSnapshot>
  setCredentials(id: string, options: RemoteExecConnectOptions): void
  holdTrust(id: string, key: string): void
  changedError(keys: Array<{ hop: 'jump' | 'target'; key: string; host: string; port: number; user: string }>): Error | undefined
  dockerEndpoint(target: { engine?: boolean; host?: string; port?: number; user?: string; containerId: string }): string
}

/** 新建 SSH 终端：解析目标、记下凭据、登记记录；会话仍由 connect 建立。 */
export async function createSsh(port: CreationPort, target: SshTarget, signal?: AbortSignal, focus = false, passwordAuth = target.password !== undefined, requestKey?: string, actorKey?: string, parentId?: string): Promise<ServiceSnapshot> {
  if (signal?.aborted) throw abortError()
  const ssh = await prepareTarget(port, target, target.authKind ?? (passwordAuth ? 'password' : undefined), passwordAuth)
  const { host, port: portNumber, user, key, options, resolved } = ssh
  const baseName = target.name?.trim() || `${user}@${host}:${portNumber}`
  return port.createConnection({
    entrypoint: 'ssh.create', prefix: 'ssh', actorKey, requestKey, signal, focus, parentId,
    payload: jsonSafe({ host, port: portNumber, user, name: baseName, authKind: resolved.authKind, identityFile: resolved.identityFile, jump: sshJump(resolved) }),
    sequenceKey: key, baseName, endpoint: ssh.endpoint, adapter: 'ssh', spec: { host, port: portNumber, user },
    prepare: ssh.prepare,
    record: (id, name) => ({ id, name, baseName, type: 'ssh', host, port: portNumber, user, passwordAuth: ssh.secret, ...publicSshMeta(resolved, options) }),
    mapError: ssh.mapError,
  })
}

/** 新建容器终端：本机引擎与「经 SSH 进入」两条路径，区别只在目标解析与凭据。 */
export async function createDocker(port: CreationPort, target: DockerCreateTarget, signal?: AbortSignal, focus = false, passwordAuth?: boolean, requestKey?: string, actorKey?: string, parentId?: string): Promise<ServiceSnapshot> {
  if (signal?.aborted) throw abortError()
  if (target.engine) {
    const container = resolveContainer(await port.listDockerContainers({ engine: true }, signal), target.containerId)
    const baseName = target.name?.trim() || container.name
    return port.createConnection({
      entrypoint: 'docker.create', prefix: 'docker', actorKey, requestKey, signal, focus, parentId,
      payload: { engine: true, containerId: container.id, name: baseName },
      sequenceKey: `engine\u0000${container.id}`, baseName,
      endpoint: port.dockerEndpoint({ engine: true, containerId: container.id }), adapter: 'docker',
      spec: { engine: true, containerId: container.id, containerName: container.name },
      record: (id, name) => ({ id, name, baseName, type: 'docker', engine: true, containerId: container.id, containerName: container.name }),
    })
  }
  const hinted = passwordAuth ?? keepsSecret(target)
  const ssh = await prepareTarget(port, target, target.authKind ?? (hinted && target.password !== undefined ? 'password' : target.authKind), hinted)
  const container = resolveContainer(await port.listDockerContainers(target, signal), target.containerId)
  const { host, port: sshPort, user, key, options, resolved } = ssh
  const baseName = target.name?.trim() || container.name
  return port.createConnection({
    entrypoint: 'docker.create', prefix: 'docker', actorKey, requestKey, signal, focus, parentId,
    payload: jsonSafe({ host, port: sshPort, user, containerId: container.id, name: baseName, authKind: resolved.authKind, identityFile: resolved.identityFile, jump: sshJump(resolved) }),
    sequenceKey: `${key}\u0000${container.id}`, baseName,
    endpoint: port.dockerEndpoint({ host, port: sshPort, user, containerId: container.id }), adapter: 'docker',
    spec: { host, port: sshPort, user, containerId: container.id, containerName: container.name },
    prepare: ssh.prepare,
    record: (id, name) => ({ id, name, baseName, type: 'docker', host, port: sshPort, user, passwordAuth: ssh.secret, containerId: container.id, containerName: container.name, ...publicSshMeta(resolved, options) }),
    mapError: ssh.mapError,
  })
}

/** SSH 目标解析与凭据/信任登记的共用部分；createSsh 与 docker-over-SSH 只保留各自的落库字段。 */
async function prepareTarget(port: CreationPort, target: SshTarget, authKind: SshTarget['authKind'], secretHint: boolean) {
  const denied = { key: undefined as string | undefined }
  const prepared = prepareSsh(port.connect, { ...target, authKind }, denied)
  const { host, port: portNumber, user, key, endpoint, options, trustKeys, resolved } = prepared
  return {
    host, port: portNumber, user, key, endpoint, options, resolved,
    secret: secretHint || keepsSecret(resolved),
    prepare: (id: string) => { if (keepsSecret(resolved)) port.setCredentials(id, options) },
    mapError: (error: unknown, id: string): Error => {
      if (denied.key) port.holdTrust(id, denied.key)
      return port.changedError(trustKeys) ?? (error instanceof Error ? error : new Error(String(error)))
    },
  }
}

function sshJump(resolved: SshTarget) {
  return resolved.jump ? { host: resolved.jump.host, port: resolved.jump.port, user: resolved.jump.user, authKind: resolved.jump.authKind, identityFile: resolved.jump.identityFile } : undefined
}

function jsonSafe(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(jsonSafe)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, jsonSafe(item)]))
  return value
}

function publicSshMeta(resolved: SshTarget, options: RemoteExecConnectOptions): Pick<SavedSsh, 'authKind' | 'identityFile' | 'jump'> {
  const authKind = options.authKind === 'default-keys' ? undefined : options.authKind
  const jump = resolved.jump?.host ? {
    host: normalizeSshHost(resolved.jump.host),
    port: resolved.jump.port ?? 22,
    user: resolved.jump.user?.trim() || 'root',
    authKind: options.jump?.options.authKind === 'default-keys' ? undefined : options.jump?.options.authKind,
    identityFile: resolved.jump.identityFile,
  } : undefined
  return { ...(authKind ? { authKind } : {}), ...(resolved.identityFile ? { identityFile: resolved.identityFile } : {}), ...(jump ? { jump } : {}) }
}

function keepsSecret(input: { password?: string; passphrase?: string; keyboardInteractive?: string; jump?: SshJumpInput }): boolean {
  return input.password !== undefined || input.passphrase !== undefined || input.keyboardInteractive !== undefined
    || input.jump?.password !== undefined || input.jump?.passphrase !== undefined || input.jump?.keyboardInteractive !== undefined
}
