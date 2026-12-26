import type { Client, ClientChannel } from 'ssh2'
import { abortError, openReadyRuntime, type RemoteExecAdapter, type RemoteExecConnectOptions, type RemoteExecSession, type RemoteExecRuntime } from './adapter.ts'
import { connectLocalEngine, listLocalEngine, pingLocalEngine, openEngineFileExec } from './docker-engine.ts'
import { captureSshCommand, requestExecPty, createConnectionRuntime, openSshClient, openSshTerminal } from './ssh-transport.ts'
import { openDockerFiles, shellQuote, type FileExecChannel } from './files/docker.ts'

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

const DOCKER_CONFIRM_TIMEOUT_MS = 10_000
const DOCKER_CONFIRM_TEXT_BYTES = 4096

/** Reject if the exec exits or closes; accept a live shell after output stays up or the channel stays quiet. */
export function confirmDockerExec(channel: ClientChannel, signal?: AbortSignal, timeoutMs = DOCKER_CONFIRM_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return }
    let text = ''
    let exited = false
    let settled = false
    let exitCode: number | null = null
    let timer = setTimeout(() => finish(), 1500)
    const totalTimer = setTimeout(() => finish(new Error('CONNECTION_TIMEOUT: Docker exec confirmation timed out')), timeoutMs)
    const arm = () => {
      if (settled || exited) return
      clearTimeout(timer)
      timer = setTimeout(() => { if (!exited) finish() }, 250)
    }
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(totalTimer)
      signal?.removeEventListener('abort', abort)
      // 收尾必须摘掉输出与生命周期监听并释放缓冲，否则会话输出的内存会按 1:1 永久累积。
      channel.off('data', take)
      channel.stderr?.off('data', take)
      channel.off('exit', onExit)
      channel.off('close', onClose)
      channel.off('error', onError)
      text = ''
      if (error) reject(error)
      else resolve()
    }
    const abort = () => finish(abortError())
    const fail = () => finish(classifyDockerFailure(text, exitCode))
    const take = (data: Buffer) => {
      if (settled) return
      const remaining = DOCKER_CONFIRM_TEXT_BYTES - Buffer.byteLength(text)
      if (remaining > 0) text += data.subarray(0, remaining).toString('utf8')
      arm()
    }
    const onExit = (code: number | null) => {
      if (settled) return
      exited = true
      exitCode = code
      clearTimeout(timer)
      timer = setTimeout(fail, 50)
    }
    const onClose = () => finish(exited ? classifyDockerFailure(text, exitCode) : new Error('CONTAINER_NOT_RUNNING: 容器终端在确认前关闭'))
    const onError = () => finish(new Error('CONNECTION_LOST: Docker exec channel error'))
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) { abort(); return }
    channel.on('data', take)
    channel.stderr?.on('data', take)
    channel.on('exit', onExit)
    channel.on('close', onClose)
    channel.on('error', onError)
  })
}

export class DockerAdapter implements RemoteExecAdapter {
  readonly kind = DOCKER_KIND
  readonly capabilities = ['terminal', 'command', 'discovery', 'files'] as const

  async openRuntime(endpoint: string, signal?: AbortSignal, options: RemoteExecConnectOptions = {}): Promise<RemoteExecRuntime> {
    const containerId = containerIdFromEndpoint(endpoint)
    if (containerId.length !== 64) throw new Error('CONTAINER_NOT_RUNNING: choose a complete container identity')
    if (isEngineEndpoint(endpoint)) {
      await pingLocalEngine(signal, endpointSockets(endpoint))
      return createConnectionRuntime(
        () => connectLocalEngine(containerId, signal, endpointSockets(endpoint)),
        () => openDockerFiles((argv, transferSignal) => openEngineFileExec(containerId, argv, transferSignal, endpointSockets(endpoint))),
        () => {},
        undefined,
        undefined,
        channelSignal => connectLocalEngine(containerId, channelSignal, endpointSockets(endpoint), false),
      )
    }
    const opened = await openSshClient(endpoint, signal, options)
    return createConnectionRuntime(
      () => openSshTerminal(opened.client, (client, done) => requestExecPty(client, dockerExecCommand(containerId), done), 'CONNECTION_LOST: container terminal closed', confirmDockerExec),
      () => openDockerFiles((argv, transferSignal) => openSshFileExec(opened.client, `docker exec -i -- ${containerId} ${argv.map(shellQuote).join(' ')}`, transferSignal)),
      opened.end,
      undefined,
      notify => {
        opened.client.on('error', error => notify({ type: 'error', error }))
        opened.client.on('close', () => notify({ type: 'closed', error: new Error('CONNECTION_LOST: SSH connection closed') }))
      },
      channelSignal => openSshTerminal(opened.client, (client, done) => requestExecPty(client, dockerExecCommand(containerId), done), 'CONNECTION_LOST: container terminal closed', confirmDockerExec, channelSignal, false),
    )
  }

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
    return openReadyRuntime(() => this.openRuntime(endpoint, signal, options), signal)
  }
}

/** Raw independent SSH exec channel: stdin and stdout never pass through PTY decoding. */
export function openSshFileExec(client: Client, command: string, signal?: AbortSignal): Promise<FileExecChannel> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return }
    client.exec(command, (error, channel) => {
      if (error || !channel) { reject(error ?? new Error('CONNECTION_LOST: file exec unavailable')); return }
      if (signal?.aborted) { channel.close(); reject(abortError()); return }
      let code: number | undefined
      let diagnostics = ''
      let rejectCompletion: (error: Error) => void = () => {}
      const abort = () => { channel.close(); rejectCompletion(abortError()) }
      const completion = new Promise<number>((done, fail) => {
        rejectCompletion = fail
        channel.on('exit', (value: number) => { code = value })
        channel.on('error', fail)
        channel.on('close', () => {
          signal?.removeEventListener('abort', abort)
          if (code === undefined) fail(new Error('CONNECTION_LOST: file exec acknowledgement lost'))
          else if (code !== 0 && /no such container|is not running|no such object/i.test(diagnostics)) fail(new Error('CONTAINER_NOT_RUNNING: selected container is no longer available'))
          else done(code)
        })
      })
      void completion.catch(() => {})
      channel.stderr.on('data', (bytes: Buffer) => { if (diagnostics.length < 4096) diagnostics += bytes.toString('utf8').slice(0, 4096 - diagnostics.length) })
      signal?.addEventListener('abort', abort, { once: true })
      resolve({ stdin: channel, stdout: channel, completion, close() { if (code === undefined) abort(); else channel.close() } })
    })
  })
}
