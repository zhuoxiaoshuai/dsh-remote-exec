import { AsyncLocalStorage } from 'node:async_hooks'

export interface SchedulingOptions {
  signal?: AbortSignal
  /** Host-issued service identity; equal keys are dispatched serially. */
  key?: string
  /** Evaluated when a queued task can enter a slot. Cancelled tasks never dispatch. */
  isCancelled?: () => boolean
  /** Internal composition only: service execution may reuse the enclosing batch slot. */
  reuseCurrentSlot?: boolean
}
interface ScheduledTask {
  run: () => Promise<unknown>
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
  options: SchedulingOptions
  cleanup: () => void
}
export class OperationScheduler {
  private active = 0
  private keys = new Set<string>()
  private queue: ScheduledTask[] = []
  private context = new AsyncLocalStorage<{ active: boolean; key?: string }>()
  readonly concurrency: number
  readonly maxQueued: number
  constructor(concurrency = 4, maxQueued = 512) {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || !Number.isSafeInteger(maxQueued) || maxQueued < 1) throw new Error('RESOURCE_LIMIT: invalid scheduler budget')
    this.concurrency = concurrency
    this.maxQueued = maxQueued
  }
  snapshot(): { running: number, queued: number } { return { running: this.active, queued: this.queue.length } }
  /** Transfer a batch slot to its queued service execution before awaiting a service tail. */
  handoffCurrentSlot(): void {
    const permit = this.context.getStore()
    if (!permit?.active) return
    permit.active = false
    this.active--
    if (permit.key) this.keys.delete(permit.key)
    this.drain()
  }
  schedule<T>(run: () => Promise<T>, options: SchedulingOptions = {}): Promise<T | undefined> {
    if (options.signal?.aborted || options.isCancelled?.()) return Promise.resolve(undefined)
    if (options.reuseCurrentSlot && this.context.getStore()?.active) return Promise.resolve().then(run)
    if (this.queue.length >= this.maxQueued) return Promise.reject(new Error('RESOURCE_LIMIT: Host operation queue is full'))
    return new Promise<T | undefined>((resolve, reject) => {
      const task: ScheduledTask = { run, resolve: value => resolve(value as T | undefined), reject, options, cleanup: () => {} }
      const cancel = () => {
        const index = this.queue.indexOf(task)
        if (index < 0) return // Running work owns its separate interruption semantics.
        this.queue.splice(index, 1)
        task.cleanup()
        resolve(undefined)
        this.drain()
      }
      options.signal?.addEventListener('abort', cancel, { once: true })
      task.cleanup = () => options.signal?.removeEventListener('abort', cancel)
      this.queue.push(task)
      this.drain()
    })
  }
  private drain(): void {
    for (let index = 0; index < this.queue.length;) {
      const task = this.queue[index]
      let cancelled: boolean
      try { cancelled = !!task.options.signal?.aborted || !!task.options.isCancelled?.() } catch (error) {
        this.queue.splice(index, 1); task.cleanup(); task.reject(error); continue
      }
      if (cancelled) { this.queue.splice(index, 1); task.cleanup(); task.resolve(undefined); continue }
      if (this.active >= this.concurrency) return
      if (task.options.key && this.keys.has(task.options.key)) { index++; continue }
      this.queue.splice(index, 1)
      task.cleanup()
      this.active++
      if (task.options.key) this.keys.add(task.options.key)
      const permit = { active: true, key: task.options.key }
      void this.context.run(permit, () => Promise.resolve().then(task.run)).then(task.resolve, task.reject).finally(() => {
        if (permit.active) {
          permit.active = false
          this.active--
          if (task.options.key) this.keys.delete(task.options.key)
        }
        this.drain()
      })
    }
  }
}

/** All conversations and batch entry points in this Host share this budget. */
export const hostOperationScheduler = new OperationScheduler()
