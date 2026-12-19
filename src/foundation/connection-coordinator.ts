import { abortError, type RemoteExecSession, type RemoteExecRuntime } from '../adapter.ts'

export type ConnectionStatus = 'offline' | 'connecting' | 'online' | 'error'

/** The service keeps this object; only the coordinator mutates connection fields. */
export interface ConnectionRuntime {
  spec: { id: string; adapter?: string }
  status: ConnectionStatus
  error?: string
  session?: RemoteExecSession
  connectPromise?: Promise<void>
  connectAbort?: AbortController
  generation: number
  shellGeneration: number
  queueGeneration: number
  lifetime: AbortController
}

export interface ConnectionHooks {
  open(signal: AbortSignal): Promise<RemoteExecSession>
  ready(session: RemoteExecSession, replaced: boolean): Promise<void>
  output(session: RemoteExecSession, chunk: { stream: 'stdout' | 'stderr'; text: string }): void
  lost(): Promise<void>
}

/** One implementation for connection attempts, stale callbacks and resource ownership. */
export class ConnectionCoordinator {
  private readonly publish: (state: ConnectionRuntime, status: ConnectionStatus, error?: string) => void
  constructor(publish: (state: ConnectionRuntime, status: ConnectionStatus, error?: string) => void) {
    this.publish = publish
  }

  setStatus(state: ConnectionRuntime, status: ConnectionStatus, error?: string): void {
    state.status = status
    state.error = error
    this.publish(state, status, error)
  }

  connect(state: ConnectionRuntime, hooks: ConnectionHooks, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(signal.reason ?? abortError())
    if (state.status === 'online' && state.session) return Promise.resolve()
    if (state.connectPromise) return this.waitForCaller(state.connectPromise, signal)
    const generation = ++state.generation
    const controller = new AbortController()
    const combined = AbortSignal.any([controller.signal, state.lifetime.signal])
    state.connectAbort = controller
    this.setStatus(state, 'connecting')
    // Defer open until the single-flight promise is assigned, including synchronous hooks.
    const task = Promise.resolve().then(async () => {
      let opened: RemoteExecSession | undefined
      try {
        combined.throwIfAborted()
        opened = await hooks.open(combined)
        if (state.generation !== generation || combined.aborted) throw abortError()
        const replaced = state.shellGeneration > 0
        state.session = opened
        if (!(opened as Partial<RemoteExecRuntime>).ensureTerminal || (opened as RemoteExecRuntime).terminalReady) state.shellGeneration++
        const session = opened
        session.setOutputHandler?.(chunk => {
          if (state.session === session) hooks.output(session, chunk)
        })
        session.setLifecycleHandler?.(event => {
          if (state.session !== session) return
          state.session = undefined
          state.queueGeneration++
          void hooks.lost().catch(() => undefined)
          this.setStatus(state, event.type === 'error' ? 'error' : 'offline', event.error?.message)
        })
        if (state.session !== session) throw new Error('CONNECTION_LOST: Shell 在完成连接前已断开')
        this.setStatus(state, 'online')
        await hooks.ready(session, replaced)
        if (state.session !== session || state.generation !== generation || combined.aborted) throw abortError()
      } catch (error) {
        if (opened && state.session === opened) state.session = undefined
        await opened?.close().catch(() => undefined)
        if (state.generation === generation) {
          await hooks.lost().catch(() => undefined)
          this.setStatus(state, combined.aborted ? 'offline' : 'error', error instanceof Error ? error.message : String(error))
        }
        throw error
      } finally {
        if (state.connectPromise === task) state.connectPromise = undefined
        if (state.connectAbort === controller) state.connectAbort = undefined
      }
    })
    state.connectPromise = task
    return this.waitForCaller(task, signal)
  }

  private waitForCaller(task: Promise<void>, signal?: AbortSignal): Promise<void> {
    if (!signal) return task
    let abort: () => void = () => undefined
    const waiting = new Promise<never>((_resolve, reject) => {
      abort = () => reject(signal.reason ?? abortError())
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    })
    return Promise.race([task, waiting]).finally(() => signal.removeEventListener('abort', abort))
  }

  async close(state: ConnectionRuntime, release: () => Promise<void>): Promise<void> {
    state.generation++
    state.queueGeneration++
    state.connectPromise = undefined
    state.connectAbort?.abort(abortError())
    state.connectAbort = undefined
    const session = state.session
    state.session = undefined
    this.setStatus(state, 'offline')
    // Start transport teardown immediately: a stuck tunnel/file release must
    // not prevent the owned session from being closed.
    const work: Array<Promise<unknown>> = [Promise.resolve().then(release)]
    if (session) work.push(Promise.resolve().then(() => session.close()))
    const results = await Promise.allSettled(work)
    const failure = results.find(result => result.status === 'rejected')
    if (failure && failure.status === 'rejected') throw failure.reason
  }

  async invalidate(state: ConnectionRuntime, session: RemoteExecSession, reason: string, release: () => Promise<void>): Promise<void> {
    if (state.session !== session) return
    state.session = undefined
    state.queueGeneration++
    this.setStatus(state, 'error', reason)
    try { await release() } finally { await session.close().catch(() => undefined) }
  }
}
