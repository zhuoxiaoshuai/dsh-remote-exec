import type { Server } from 'node:net'
import { abortError, type RemoteExecSession } from '../adapter.ts'
import { bindLocalForward, closeServer } from '../ssh-transport.ts'

export interface TunnelSpec { localPort: number; targetHost: string; targetPort: number }
export interface TunnelSnapshot extends TunnelSpec { error?: string }
interface TunnelEntry {
  spec: TunnelSpec
  attempt: number
  controller?: AbortController
  pending?: Promise<void>
  closing?: Promise<void>
  server?: Server
  session?: RemoteExecSession
  generation?: number
  error?: string
}
export interface TunnelPorts {
  session(): RemoteExecSession | undefined
  generation(): number
  changed(): void
  bind?: typeof bindLocalForward
  close?: typeof closeServer
}

/** One connection owns the definitions and every pending/listening tunnel handle. */
export class TunnelService {
  private readonly entries = new Map<number, TunnelEntry>()
  private readonly closingPorts = new Map<number, Promise<void>>()
  private readonly ports: TunnelPorts
  constructor(ports: TunnelPorts) { this.ports = ports }
  snapshot(): TunnelSnapshot[] {
    return [...this.entries.values()].map(entry => ({ ...entry.spec, ...(entry.error ? { error: entry.error } : {}) }))
  }
  async start(spec: TunnelSpec): Promise<TunnelSnapshot[]> {
    if (!Number.isInteger(spec.localPort) || spec.localPort < 0 || spec.localPort > 65535) throw new Error('Invalid local port')
    if (typeof spec.targetHost !== 'string' || !spec.targetHost.trim() || /[\s/@?#\x00-\x1f]/.test(spec.targetHost)) throw new Error('Invalid forward host')
    if (!Number.isInteger(spec.targetPort) || spec.targetPort < 1 || spec.targetPort > 65535) throw new Error('Invalid forward port')
    const session = this.ports.session()
    if (!session?.openForward) throw new Error('SSH 尚未连接')
    const normalized = { ...spec, targetHost: spec.targetHost.trim() }
    let entry = this.entries.get(spec.localPort)
    if (entry && (entry.spec.targetHost !== normalized.targetHost || entry.spec.targetPort !== normalized.targetPort)) throw new Error('本地端口已绑定其他目标，请先停止转发')
    if (!entry) {
      entry = { spec: normalized, attempt: 0 }
      this.entries.set(spec.localPort, entry)
    }
    if (entry.pending && !entry.controller?.signal.aborted) await entry.pending
    else if (!entry.server || entry.session !== session || entry.generation !== this.ports.generation()) await this.bind(entry, session)
    return this.snapshot()
  }
  async stop(localPort: number): Promise<TunnelSnapshot[]> {
    const entry = this.entries.get(localPort)
    if (!entry) { await this.closingPorts.get(localPort); return this.snapshot() }
    this.entries.delete(localPort)
    const pending = entry.pending
    const closing = Promise.all([this.cancel(entry), pending?.catch(() => undefined)]).then(() => undefined)
    this.closingPorts.set(localPort, closing)
    try { await closing }
    finally { if (this.closingPorts.get(localPort) === closing) this.closingPorts.delete(localPort) }
    this.ports.changed()
    return this.snapshot()
  }
  /** Keep requested targets for a subsequent connection generation. */
  async release(): Promise<void> {
    const work = [...this.entries.values()].map(entry => {
      entry.error = 'SSH 连接已断开，转发已停止'
      const pending = entry.pending
      return Promise.all([this.cancel(entry), pending?.catch(() => undefined)])
    })
    await Promise.all(work)
    if (work.length) this.ports.changed()
  }
  async rebind(): Promise<void> {
    const session = this.ports.session()
    if (!session?.openForward) return
    await Promise.all([...this.entries.values()].map(entry => this.bind(entry, session).catch(() => undefined)))
  }
  /** Accept 期错误或外部关闭后，这一条已不可用；清空句柄让下一次 start() 真正重新绑定。 */
  private watch(entry: TunnelEntry, server: Server): void {
    const detach = (): void => {
      server.off('error', onError)
      server.off('close', onClose)
    }
    const fail = (reason: string): void => {
      // 只处理当前仍挂着这个 server 的条目，避免 stop/重启后的旧事件覆盖新状态。
      if (entry.server !== server) return
      detach()
      entry.server = undefined
      entry.session = undefined
      entry.error = reason
      this.ports.changed()
    }
    const onError = (error: Error): void => fail(`本地转发不可用：${error.message}`)
    const onClose = (): void => fail('本地转发已关闭')
    server.on('error', onError)
    server.on('close', onClose)
  }
  private cancel(entry: TunnelEntry): Promise<void> {
    entry.attempt++
    entry.controller?.abort(abortError())
    const server = entry.server
    entry.server = undefined
    entry.session = undefined
    if (server) {
      const closing = (entry.closing ?? Promise.resolve()).then(() => (this.ports.close ?? closeServer)(server))
      entry.closing = closing
      void closing.finally(() => { if (entry.closing === closing) entry.closing = undefined }).catch(() => undefined)
    }
    return entry.closing ?? Promise.resolve()
  }
  private bind(entry: TunnelEntry, session: RemoteExecSession): Promise<void> {
    this.cancel(entry)
    const controller = new AbortController(), generation = this.ports.generation(), attempt = ++entry.attempt
    entry.controller = controller
    entry.error = undefined
    // Snapshot before publishing pending: a same-tick stop() waits on that pending and registers a closer,
    // so awaiting closingPorts from the task would form a cycle (start ⇄ stop deadlock).
    const closing = entry.closing
    const predecessor = this.closingPorts.get(entry.spec.localPort)
    const current = () => this.entries.get(entry.spec.localPort) === entry && entry.attempt === attempt && !controller.signal.aborted && this.ports.session() === session && this.ports.generation() === generation
    const task = Promise.resolve().then(async () => {
      try {
        await closing
        await predecessor
        if (!current()) throw abortError()
        const server = await (this.ports.bind ?? bindLocalForward)(async (host, port) => {
          if (!current() || host !== entry.spec.targetHost || port !== entry.spec.targetPort) throw abortError()
          const stream = await session.openForward!(host, port)
          if (!current()) { stream.destroy(); throw abortError() }
          return stream
        }, entry.spec, controller.signal)
        if (!current()) {
          await (this.ports.close ?? closeServer)(server)
          throw abortError()
        }
        if (entry.spec.localPort === 0) {
          const address = server.address()
          if (!address || typeof address === 'string' || this.entries.has(address.port)) {
            await (this.ports.close ?? closeServer)(server)
            throw new Error('自动分配的本地端口不可用，请重试')
          }
          this.entries.delete(0)
          entry.spec = { ...entry.spec, localPort: address.port }
          this.entries.set(address.port, entry)
        }
        entry.server = server
        entry.session = session
        entry.generation = generation
        this.watch(entry, server)
        this.ports.changed()
      } catch (error) {
        if (current()) {
          entry.error = error instanceof Error ? error.message : String(error)
          this.ports.changed()
        }
        throw error
      } finally {
        if (entry.pending === task) entry.pending = undefined
      }
    })
    entry.pending = task
    return task
  }
}
