import type { RemoteExecConnectOptions } from './adapter.ts'
import type { SshTarget } from './contracts.ts'
import type { DockerAdapter } from './docker-adapter.ts'
import { isSavedDocker, isSavedDockerEngine, type SavedConnection, type SavedDocker, type SavedDockerSsh, type SavedSsh } from './connection-store.ts'
import { normalizeSshHost, sshEndpoint } from './connections/validation.ts'

/** Docker 目标解析与列举；只读记录与凭据，不创建会话。 */
export interface DockerTargetsPort {
  adapter(): DockerAdapter
  readonly records: Map<string, SavedConnection>
  readonly credentials: Map<string, RemoteExecConnectOptions>
  prepareSsh(target: SshTarget): { endpoint: string; options: RemoteExecConnectOptions }
  loadCredentials(id: string, row: SavedSsh | SavedDockerSsh, signal: AbortSignal): Promise<void>
}

export function dockerEndpoint(target: { engine?: boolean; host?: string; port?: number; user?: string; containerId: string }): string {
  if (target.engine) return `docker-engine:local?container=${target.containerId}`
  const endpoint = new URL(sshEndpoint(normalizeSshHost(target.host || ''), target.port ?? 22, target.user?.trim() || 'root'))
  endpoint.protocol = 'docker:'
  endpoint.searchParams.set('container', target.containerId)
  return endpoint.toString()
}

export function pingDockerEngine(port: DockerTargetsPort, signal?: AbortSignal): Promise<void> {
  return port.adapter().ping(signal)
}

export async function listDockerContainers(port: DockerTargetsPort, target: (SshTarget & { engine?: false }) | { engine: true }, signal?: AbortSignal) {
  const adapter = port.adapter()
  if (target.engine) return adapter.listContainers('docker-engine:local', signal)
  const prepared = port.prepareSsh(target)
  return adapter.listContainers(prepared.endpoint, signal, prepared.options)
}

export async function listDockerFor(port: DockerTargetsPort, id: string, signal?: AbortSignal) {
  const row = port.records.get(id)
  if (!row || !isSavedDocker(row)) throw new Error('不是容器终端')
  if (isSavedDockerEngine(row)) return listDockerContainers(port, { engine: true }, signal)
  if (!port.credentials.has(id)) await port.loadCredentials(id, row, signal ?? new AbortController().signal)
  return port.adapter().listContainers(sshEndpoint(row.host, row.port, row.user), signal, port.credentials.get(id))
}
