import { isSavedSsh, isSavedDocker, isSavedDockerEngine, type SavedConnection, type SavedSsh, type SavedDocker, type SavedDockerSsh } from '../connection-store.ts'
import type { OverlayServicePort, SshTarget, ServiceSnapshot } from '../contracts.ts'
/** 覆盖层桥接走 OverlayServicePort：foundation 不再以编排层为参数类型。 */
import type { HostOverlay, OverlayProgress } from '../overlay-api.ts'
import type { ConnectionCodec } from '../connection-store.ts'

export interface SourceSpec {
  id: string
  name?: string
  baseName?: string
  endpoint: string
  adapter?: string
  host?: string
  port?: number
  user?: string
  engine?: boolean
  containerId?: string
  containerName?: string
}
export type SourceSnapshot = Pick<ServiceSnapshot, 'type' | 'host' | 'port' | 'user' | 'engine' | 'containerId' | 'containerName' | 'namespace' | 'authKind'> & { jump?: SavedSsh['jump'] }
export interface SourceDefinition {
  kind: string
  persistence?: ConnectionCodec
  hydrate(row: SavedConnection): { spec: SourceSpec; nameKey: string } | undefined
  recover(row: SavedConnection, signal: AbortSignal): Promise<boolean>
  snapshot(row: SavedConnection | undefined, spec: SourceSpec): SourceSnapshot
  clone(row: SavedConnection, signal?: AbortSignal, progress?: (diagnostic: OverlayProgress) => void): Promise<ServiceSnapshot | undefined>
  supply(row: SavedConnection, values: Record<string, unknown>): boolean
  drop(id: string): void
}
type SshRecord = SavedSsh | SavedDockerSsh
export type DockerCreation = (SshTarget & { engine?: false; containerId: string; containerName?: string }) | { engine: true; name?: string; containerId: string; containerName?: string }
/** Ports cover existing source operations; they never own session state. */
export interface SourcePorts {
  prepareSshIdentity(row: SshRecord): { endpoint: string; key: string }
  ensureSshCredentials(row: SshRecord, signal: AbortSignal): Promise<void>
  targetFrom(row: SshRecord): SshTarget
  dockerEndpoint(row: SavedDocker): string
  revalidateDocker(row: SavedDocker, signal: AbortSignal): Promise<void>
  createSsh(target: SshTarget, signal?: AbortSignal, focus?: boolean, passwordAuth?: boolean): Promise<ServiceSnapshot>
  createDocker(target: DockerCreation, signal?: AbortSignal, focus?: boolean, passwordAuth?: boolean): Promise<ServiceSnapshot>
  supplySshCredentials(row: SshRecord, values: Record<string, unknown>): boolean
  supplyContainer(row: SavedDocker, values: Record<string, unknown>): boolean
}
function sshSnapshot(row: SshRecord): SourceSnapshot {
  return { host: row.host, port: row.port, user: row.user, authKind: row.authKind, ...(row.jump ? { jump: { host: row.jump.host, port: row.jump.port, user: row.jump.user, authKind: row.jump.authKind } } : {}) }
}
function common(row: SavedConnection, endpoint: string): SourceSpec {
  return { id: row.id, name: row.name, baseName: row.baseName, endpoint, adapter: row.type }
}
export function createSourceDefinitions(ports: SourcePorts): SourceDefinition[] {
  const ssh: SourceDefinition = {
    kind: 'ssh',
    hydrate(row) {
      if (!isSavedSsh(row)) return
      const target = ports.prepareSshIdentity(row)
      return { spec: { ...common(row, target.endpoint), host: row.host, port: row.port, user: row.user }, nameKey: target.key }
    },
    async recover(row, signal) {
      if (!isSavedSsh(row)) return false
      await ports.ensureSshCredentials(row, signal)
      return true
    },
    snapshot(row, spec) { return row && isSavedSsh(row) ? { type: 'ssh', ...sshSnapshot(row) } : { type: 'ssh', host: spec.host, port: spec.port, user: spec.user } },
    async clone(row, signal) {
      if (!isSavedSsh(row)) return
      return ports.createSsh({ ...ports.targetFrom(row), name: row.baseName }, signal, false, row.passwordAuth)
    },
    supply(row, values) { return isSavedSsh(row) && ports.supplySshCredentials(row, values) },
    drop() {},
  }
  const docker: SourceDefinition = {
    kind: 'docker',
    hydrate(row) {
      if (!isSavedDocker(row)) return
      const engine = isSavedDockerEngine(row)
      const nameKey = engine ? `engine\u0000${row.containerId}` : `${ports.prepareSshIdentity(row).key}\u0000${row.containerId}`
      return { spec: { ...common(row, ports.dockerEndpoint(row)), containerId: row.containerId, containerName: row.containerName, ...(engine ? { engine: true } : { host: row.host, port: row.port, user: row.user }) }, nameKey }
    },
    async recover(row, signal) {
      if (!isSavedDocker(row)) return false
      if (!isSavedDockerEngine(row)) await ports.ensureSshCredentials(row, signal)
      await ports.revalidateDocker(row, signal)
      return true
    },
    snapshot(row, spec) {
      if (!row || !isSavedDocker(row)) return { type: 'docker', host: spec.host, port: spec.port, user: spec.user, engine: spec.engine, containerId: spec.containerId, containerName: spec.containerName }
      return { type: 'docker', containerId: row.containerId, containerName: row.containerName, ...(isSavedDockerEngine(row) ? { engine: true } : sshSnapshot(row)) }
    },
    async clone(row, signal) {
      if (!isSavedDocker(row)) return
      const target = isSavedDockerEngine(row) ? { engine: true as const, name: row.baseName, containerId: row.containerId, containerName: row.containerName } : { ...ports.targetFrom(row), name: row.baseName, containerId: row.containerId, containerName: row.containerName }
      return ports.createDocker(target, signal, false, isSavedDockerEngine(row) ? undefined : row.passwordAuth)
    },
    supply(row, values) {
      if (!isSavedDocker(row)) return false
      if (typeof values.containerId === 'string') return ports.supplyContainer(row, values)
      return !isSavedDockerEngine(row) && ports.supplySshCredentials(row, values)
    },
    drop() {},
  }
  return [ssh, docker]
}

/** Temporary bridge: the private implementation stays behind its existing ABI. */
export function createOverlaySource(overlay: HostOverlay, service: OverlayServicePort): SourceDefinition {
  return {
    kind: overlay.kind,
    persistence: overlay.persistence,
    hydrate(row) {
      const result = overlay.hydrate(service, row)
      return result ? { spec: { ...common(row, result.endpoint), adapter: overlay.kind }, nameKey: result.nameKey } : undefined
    },
    recover: (row, signal) => overlay.prepareRecovery(service, row.id, signal),
    snapshot: (_row, spec) => overlay.snapshot(service, spec.id) ?? {},
    clone: (row, signal, progress) => overlay.clone(service, row.id, signal, progress),
    supply: (row, values) => overlay.supply(service, row.id, values),
    drop: id => overlay.drop(service, id),
  }
}
