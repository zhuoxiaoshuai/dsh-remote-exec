import type { ClientChannel } from 'ssh2'
import { abortError, type RemoteExecAdapter, type RemoteExecConnectOptions, type RemoteExecSession } from './adapter.ts'
import { connectLocalEngine, listLocalEngine, pingLocalEngine } from './docker-engine.ts'
import { captureSshCommand, connectPtySession, requestExecPty } from './ssh-transport.ts'

export const DOCKER_KIND = 'docker'
export const DOCKER_PS = `docker ps --filter status=running --no-trunc --format '{{json .}}'`

export interface DockerContainer {
  id: string
  name: string
  image: string
  status: string
}

export function isEngineEndpoint(endpoint: string): boolean {
  return endpoint.startsWith('docker-engine:')
}

export function engineEndpoint(containerId: string): string {
  return `docker-engine:local?container=${assertContainerId(containerId)}`
}

function endpointQuery(endpoint: string): URLSearchParams {
  const query = endpoint.includes('?') ? endpoint.slice(endpoint.indexOf('?') + 1) : ''
  return new URLSearchParams(query)
}

export function containerIdFromEndpoint(endpoint: string): string {
  return assertContainerId(endpointQuery(endpoint).get('container') || '')
}

/** Optional test socket. Production endpoints never set it, and TCP is rejected. */
function endpointSockets(endpoint: string): string[] | undefined {
  const socket = endpointQuery(endpoint).get('socket')
  return socket ? [socket] : undefined
}

export function assertContainerId(value: string): string {
  const id = value.trim().toLowerCase()
  if (!/^[a-f0-9]{12,64}$/.test(id)) throw new Error('CONTAINER_NOT_RUNNING: 容器标识无效，请重新选择')
  return id
}

/** Only a validated hex id is interpolated. Names never reach the remote shell. */
export function dockerExecCommand(containerId: string): string {
  const id = assertContainerId(containerId)
  return `docker exec -i -t -e TERM=xterm-256color -- ${id} sh -c 'if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi'`
}

export function parseDockerPs(stdout: string): DockerContainer[] {
  const rows: DockerContainer[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let value: { ID?: unknown; Id?: unknown; Names?: unknown; Image?: unknown; Status?: unknown; State?: unknown }
    try { value = JSON.parse(trimmed) }
    catch { throw new Error('DOCKER_UNAVAILABLE: docker ps 输出无法解析') }
    const id = String(value.ID || value.Id || '').toLowerCase()
    if (!/^[a-f0-9]{12,64}$/.test(id)) continue
    const name = String(value.Names || '').replace(/^\//, '').split(',')[0] || id.slice(0, 12)
    rows.push({ id, name, image: String(value.Image || ''), status: String(value.Status || value.State || 'running') })
  }
  return rows
}

export function classifyDockerFailure(text: string, code?: number | null): Error {
  const blob = `${text}`.toLowerCase()
  if (/no such container|is not running|no such object/.test(blob)) return new Error('CONTAINER_NOT_RUNNING: 容器不存在或未运行，请重新选择')
  if (/executable file not found|oci runtime/.test(blob)) return new Error('容器里没有可用的 POSIX shell')
  if (/cannot connect to the docker daemon|permission denied|docker: not found|command not found|is not recognized/.test(blob) || code === 127) {
    return new Error('DOCKER_UNAVAILABLE: 这台机器上没有可用的 docker，或当前用户无权访问')
  }
  const detail = text.trim().slice(0, 200)
  return new Error(detail ? `DOCKER_UNAVAILABLE: ${detail}` : 'DOCKER_UNAVAILABLE: 无法进入容器')
}

export function resolveContainer(rows: DockerContainer[], containerId: string): DockerContainer {
  const id = assertContainerId(containerId)
  const hits = rows.filter(row => row.id === id || row.id.startsWith(id))
  if (hits.length !== 1) throw new Error('CONTAINER_NOT_RUNNING: 容器不存在或未运行，请重新选择')
  return hits[0]
}

/** Reject if the exec exits; accept once output stays up or the channel stays quiet. */
export function confirmDockerExec(channel: ClientChannel, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let text = ''
    let exited = false
    let settled = false
    let exitCode: number | null = null
    let timer = setTimeout(() => finish(), 1500)
    const arm = () => {
      if (exited) return
      clearTimeout(timer)
      timer = setTimeout(() => { if (!exited) finish() }, 250)
    }
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve()
    }
    const abort = () => finish(abortError())
    const fail = () => finish(classifyDockerFailure(text, exitCode))
    signal?.addEventListener('abort', abort, { once: true })
    const take = (data: Buffer) => { text += data.toString('utf8'); arm() }
    channel.on('data', take)
    channel.stderr?.on('data', take)
    channel.on('exit', (code: number | null) => {
      exited = true
      exitCode = code
      clearTimeout(timer)
      timer = setTimeout(fail, 50)
    })
    channel.on('close', () => { if (exited) fail() })
  })
}

export class DockerAdapter implements RemoteExecAdapter {
  readonly kind = DOCKER_KIND

  ping(signal?: AbortSignal): Promise<void> {
    return pingLocalEngine(signal)
  }

  async listContainers(endpoint: string, signal?: AbortSignal, options: RemoteExecConnectOptions = {}): Promise<DockerContainer[]> {
    if (isEngineEndpoint(endpoint)) return listLocalEngine(signal, endpointSockets(endpoint))
    const result = await captureSshCommand(endpoint, signal, options, DOCKER_PS)
    if (result.code !== 0) throw classifyDockerFailure(`${result.stderr}\n${result.stdout}`, result.code)
    return parseDockerPs(result.stdout)
  }

  async connect(endpoint: string, signal?: AbortSignal, options: RemoteExecConnectOptions = {}): Promise<RemoteExecSession> {
    if (signal?.aborted) throw abortError()
    if (isEngineEndpoint(endpoint)) return connectLocalEngine(containerIdFromEndpoint(endpoint), signal, endpointSockets(endpoint))
    const url = new URL(endpoint)
    const containerId = url.searchParams.get('container') || ''
    const command = dockerExecCommand(containerId)
    return connectPtySession(
      endpoint,
      signal,
      options,
      (client, done) => requestExecPty(client, command, done),
      'CONNECTION_LOST: 容器终端已断开',
      confirmDockerExec,
    )
  }
}
