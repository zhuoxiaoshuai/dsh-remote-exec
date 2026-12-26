import http from 'node:http'
import net from 'node:net'
import { PassThrough } from 'node:stream'
import { platform } from 'node:os'
import { abortError, type RemoteExecSession } from './adapter.ts'
import type { DockerContainer } from './docker-adapter.ts'
import { attachPtyStream } from './pty-stream.ts'
import type { FileExecChannel } from './files/docker.ts'

/** Same POSIX shell the SSH `docker exec` path starts. Names never appear here. */
export const DOCKER_SHELL_ARGV = ['sh', '-c', 'if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi']

const PING_MS = 5_000
const REQUEST_MS = 15_000
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024

export function engineSockets(): string[] {
  if (platform() === 'win32') return ['\\\\.\\pipe\\dockerDesktopLinuxEngine', '\\\\.\\pipe\\docker_engine']
  return ['/var/run/docker.sock']
}

function assertLocalSocket(path: string): void {
  if (/^(?:tcp|http|https):/i.test(path)) throw new Error('DOCKER_UNAVAILABLE: 不连接 Engine 的 TCP 端口')
}

function classifySocket(error: unknown): Error {
  if (error instanceof Error && error.name === 'AbortError') return error
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'EACCES' || code === 'EPERM' || code === 'ENOTFOUND') {
    return new Error('DOCKER_UNAVAILABLE: 这台机器上没有可用的 docker，或当前用户无权访问')
  }
  const message = error instanceof Error ? error.message : String(error)
  return new Error(`DOCKER_UNAVAILABLE: ${message}`.slice(0, 240))
}

function classifyHttp(status: number, body: string): Error {
  if (status === 404 || status === 409 || /no such container|is not running|no such object/.test(body.toLowerCase())) {
    return new Error('CONTAINER_NOT_RUNNING: 容器不存在或未运行，请重新选择')
  }
  const detail = body.trim().slice(0, 200)
  return new Error(detail ? `DOCKER_UNAVAILABLE: ${detail}` : `DOCKER_UNAVAILABLE: Docker Engine HTTP ${status}`)
}

function engineRequest(socketPath: string, method: string, path: string, body: string | undefined, signal: AbortSignal | undefined, timeoutMs: number): Promise<{ status: number; body: string }> {
  assertLocalSocket(socketPath)
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return }
    let settled = false
    let response: import('node:http').IncomingMessage | undefined
    const chunks: Buffer[] = []
    let length = 0
    const cleanup = () => {
      signal?.removeEventListener('abort', abort)
      response?.off('data', take)
      response?.off('end', end)
      response?.off('aborted', aborted)
      response?.off('error', responseError)
      response?.off('close', aborted)
    }
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      cleanup()
      response?.destroy()
      req.destroy()
      reject(error)
    }
    const take = (chunk: Buffer) => {
      if (settled) return
      length += chunk.length
      if (length > MAX_RESPONSE_BYTES) { fail(new Error(`DOCKER_UNAVAILABLE: Docker Engine response exceeds ${MAX_RESPONSE_BYTES} bytes`)); return }
      chunks.push(chunk)
    }
    const end = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve({ status: response?.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') })
    }
    const aborted = () => fail(new Error('CONNECTION_LOST: Docker Engine response aborted'))
    const responseError = (error: Error) => fail(classifySocket(error))
    const req = http.request({
      socketPath,
      method,
      path,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      if (settled) { res.destroy(); return }
      response = res
      res.on('data', take)
      res.on('end', end)
      res.on('aborted', aborted)
      res.on('error', responseError)
      res.on('close', aborted)
    })
    const abort = () => fail(abortError())
    signal?.addEventListener('abort', abort, { once: true })
    req.setTimeout(timeoutMs, () => fail(new Error('CONNECTION_TIMEOUT: Docker Engine 无响应')))
    req.on('error', error => fail(classifySocket(error)))
    try { req.end(body) } catch (error) { fail(classifySocket(error)) }
  })
}

async function discover(signal?: AbortSignal, sockets = engineSockets()): Promise<string> {
  let last: Error | undefined
  for (const path of sockets) {
    try {
      assertLocalSocket(path)
      const reply = await engineRequest(path, 'GET', '/_ping', undefined, signal, PING_MS)
      if (reply.status === 200 && reply.body.includes('OK')) return path
      last = classifyHttp(reply.status, reply.body)
    } catch (error) {
      last = error instanceof Error ? error : new Error(String(error))
    }
  }
  throw last ?? new Error('DOCKER_UNAVAILABLE: 这台机器上没有可用的 docker，或当前用户无权访问')
}

export async function pingLocalEngine(signal?: AbortSignal, sockets?: string[]): Promise<void> {
  await discover(signal, sockets ?? engineSockets())
}

function mapContainer(row: { Id?: unknown; Names?: unknown; Image?: unknown; Status?: unknown; State?: unknown }): DockerContainer | undefined {
  const id = String(row.Id || '').toLowerCase()
  if (!/^[a-f0-9]{12,64}$/.test(id)) return
  const names = Array.isArray(row.Names) ? row.Names : []
  const name = String(names[0] || '').replace(/^\//, '') || id.slice(0, 12)
  return { id, name, image: String(row.Image || ''), status: String(row.Status || row.State || 'running') }
}

export async function listLocalEngine(signal?: AbortSignal, sockets?: string[]): Promise<DockerContainer[]> {
  const socketPath = await discover(signal, sockets ?? engineSockets())
  const path = `/containers/json?filters=${encodeURIComponent(JSON.stringify({ status: ['running'] }))}`
  const reply = await engineRequest(socketPath, 'GET', path, undefined, signal, REQUEST_MS)
  if (reply.status !== 200) throw classifyHttp(reply.status, reply.body)
  let rows: unknown
  try { rows = JSON.parse(reply.body) }
  catch { throw new Error('DOCKER_UNAVAILABLE: docker 列表无法解析') }
  if (!Array.isArray(rows)) throw new Error('DOCKER_UNAVAILABLE: docker 列表无法解析')
  return rows.flatMap(row => {
    const mapped = row && typeof row === 'object' ? mapContainer(row as { Id?: unknown }) : undefined
    return mapped ? [mapped] : []
  })
}

function hijack(socketPath: string, execId: string, signal?: AbortSignal, tty = true): Promise<net.Socket> {
  const body = JSON.stringify({ Detach: false, Tty: tty })
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return }
    let settled = false
    let response: import('node:http').IncomingMessage | undefined
    const chunks: Buffer[] = []
    let length = 0
    const cleanup = () => {
      signal?.removeEventListener('abort', abort)
      response?.off('data', take)
      response?.off('end', end)
      response?.off('aborted', aborted)
      response?.off('error', responseError)
      response?.off('close', aborted)
    }
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      cleanup()
      response?.destroy()
      req.destroy()
      reject(error)
    }
    const take = (chunk: Buffer) => {
      if (settled) return
      length += chunk.length
      if (length > MAX_RESPONSE_BYTES) { fail(new Error(`DOCKER_UNAVAILABLE: Docker Engine response exceeds ${MAX_RESPONSE_BYTES} bytes`)); return }
      chunks.push(chunk)
    }
    const end = () => {
      if (settled) return
      fail(classifyHttp(response?.statusCode || 0, Buffer.concat(chunks).toString('utf8')))
    }
    const aborted = () => fail(new Error('CONNECTION_LOST: Docker Engine upgrade response aborted'))
    const responseError = (error: Error) => fail(classifySocket(error))
    const req = http.request({
      socketPath,
      method: 'POST',
      path: `/exec/${execId}/start`,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        Connection: 'Upgrade',
        Upgrade: 'tcp',
      },
    })
    const abort = () => fail(abortError())
    signal?.addEventListener('abort', abort, { once: true })
    req.setTimeout(REQUEST_MS, () => fail(new Error('CONNECTION_TIMEOUT: Docker Engine 无响应')))
    req.on('upgrade', (_res, socket, head) => {
      if (settled || signal?.aborted) { socket.destroy(); fail(abortError()); return }
      settled = true
      cleanup()
      if (head.length) socket.unshift(head)
      resolve(socket)
    })
    req.on('response', res => {
      if (settled) { res.destroy(); return }
      response = res
      res.on('data', take)
      res.on('end', end)
      res.on('aborted', aborted)
      res.on('error', responseError)
      res.on('close', aborted)
    })
    req.on('error', error => fail(classifySocket(error)))
    try { req.end(body) } catch (error) { fail(classifySocket(error)) }
  })
}

/** Non-PTY exec: Engine stdout frames are decoded without buffering the file. */
export async function openEngineFileExec(containerId: string, argv: string[], signal?: AbortSignal, sockets?: string[]): Promise<FileExecChannel> {
  const socketPath = await discover(signal, sockets ?? engineSockets())
  const create = await engineRequest(socketPath, 'POST', `/containers/${containerId}/exec`, JSON.stringify({ AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: false, Cmd: argv }), signal, REQUEST_MS)
  if (create.status !== 201 && create.status !== 200) throw classifyHttp(create.status, create.body)
  const execId = String(JSON.parse(create.body).Id || '')
  if (!execId) throw new Error('DOCKER_UNAVAILABLE: file exec unavailable')
  const socket = await hijack(socketPath, execId, signal, false)
  const stdout = new PassThrough({ highWaterMark: 256 * 1024 })
  stdout.on('error', () => {})
  let pending = Buffer.alloc(0)
  let stopped = false
  let ended = false
  let failCompletion: (error: Error) => void = () => {}
  const completion = new Promise<number>((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener('abort', abort)
    const finish = (code: number) => {
      if (stopped) return
      stopped = true
      cleanup()
      resolve(code)
    }
    const fail = (error: Error) => {
      if (stopped) return
      stopped = true
      cleanup()
      socket.destroy()
      stdout.destroy(error)
      reject(error)
    }
    failCompletion = fail
    socket.on('error', fail)
    socket.on('end', () => {
      if (stopped) return
      ended = true
      if (pending.length) { fail(new Error('FILE_PROTOCOL: incomplete Engine frame')); return }
      stdout.end()
      void (async () => {
        // Engine may close the stream just before it publishes the exit receipt.
        for (let attempt = 0; attempt < 8; attempt++) {
          const reply = await engineRequest(socketPath, 'GET', `/exec/${execId}/json`, undefined, signal, REQUEST_MS)
          if (reply.status !== 200) throw classifyHttp(reply.status, reply.body)
          const result = JSON.parse(reply.body)
          if (!result.Running && Number.isInteger(result.ExitCode)) { finish(result.ExitCode); return }
          await new Promise(done => setTimeout(done, Math.min(25 * 2 ** attempt, 250)))
        }
        throw new Error('FILE_UNKNOWN: file exec outcome unavailable')
      })().catch(fail)
    })
    socket.on('close', () => { if (!ended) fail(new Error('CONNECTION_LOST: file exec closed')) })
    stdout.on('close', () => { if (!ended) fail(new Error('CONNECTION_LOST: file exec output closed')) })
  })
  void completion.catch(() => {})
  function abort() { failCompletion(abortError()) }
  signal?.addEventListener('abort', abort, { once: true })
  stdout.on('drain', () => { if (drain()) socket.resume() })
  function drain() {
    if (stopped) return false
    while (pending.length >= 8) {
      const length = pending.readUInt32BE(4)
      if (length > 1024 * 1024 || ![1, 2].includes(pending[0])) {
        failCompletion(new Error('FILE_PROTOCOL: invalid Engine frame'))
        return false
      }
      if (pending.length < 8 + length) return true
      const stream = pending[0]
      const bytes = pending.subarray(8, 8 + length)
      pending = pending.subarray(8 + length)
      if (stream === 1 && !stdout.write(bytes)) { socket.pause(); return false }
    }
    return true
  }
  socket.on('data', (bytes: Buffer) => { if (!stopped) { pending = Buffer.concat([pending, bytes]); drain() } })
  if (signal?.aborted) abort()
  return { stdin: socket, stdout, completion, close() { if (!stopped) failCompletion(new Error('CONNECTION_LOST: file exec closed')); else socket.destroy() } }
}

function resizeExec(socketPath: string, execId: string, cols: number, rows: number): void {
  const path = `/exec/${encodeURIComponent(execId)}/resize?h=${rows}&w=${cols}`
  const req = http.request({ socketPath, method: 'POST', path })
  req.on('error', () => {})
  req.end()
}

export async function connectLocalEngine(containerId: string, signal?: AbortSignal, sockets?: string[], logging = true): Promise<RemoteExecSession> {
  const socketPath = await discover(signal, sockets ?? engineSockets())
  const create = await engineRequest(socketPath, 'POST', `/containers/${containerId}/exec`, JSON.stringify({
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    Tty: true,
    Env: ['TERM=xterm-256color'],
    Cmd: DOCKER_SHELL_ARGV,
  }), signal, REQUEST_MS)
  if (create.status !== 201 && create.status !== 200) throw classifyHttp(create.status, create.body)
  let execId = ''
  try { execId = String(JSON.parse(create.body).Id || '') }
  catch { throw new Error('DOCKER_UNAVAILABLE: 无法创建容器终端') }
  if (!execId) throw new Error('DOCKER_UNAVAILABLE: 无法创建容器终端')
  const socket = await hijack(socketPath, execId, signal)
  return attachPtyStream({
    write: data => { socket.write(data) },
    onStdout: listener => { socket.on('data', listener) },
    onEnd: listener => {
      socket.on('close', () => listener({ type: 'closed', error: new Error('CONNECTION_LOST: 容器终端已断开') }))
      socket.on('error', error => listener({ type: 'error', error: classifySocket(error) }))
    },
    resize: (cols, rows) => resizeExec(socketPath, execId, cols, rows),
    close: () => { socket.destroy() },
  }, { log: logging })
}
