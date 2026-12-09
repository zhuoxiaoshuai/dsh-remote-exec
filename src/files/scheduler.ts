interface Work { serviceId: string; write: boolean; signal?: AbortSignal; run: () => Promise<unknown>; resolve: (value: unknown) => void; reject: (error: unknown) => void; cleanup: () => void }
export class FileScheduler {
  private queue: Work[] = []
  private active = 0
  private services = new Map<string, number>()
  private writers = new Set<string>()
  readonly concurrency: number
  readonly perService: number
  constructor(concurrency = 4, perService = 2) { this.concurrency = concurrency; this.perService = perService }
  schedule<T>(serviceId: string, write: boolean, signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
    if (signal?.aborted) return Promise.reject(new Error('FILE_CANCELLED'))
    if (this.queue.length >= 512) return Promise.reject(new Error('FILE_QUEUE_FULL'))
    return new Promise((resolve, reject) => {
      const work: Work = { serviceId, write, signal, run, resolve: value => resolve(value as T), reject, cleanup: () => {} }
      const cancel = () => { const index = this.queue.indexOf(work); if (index >= 0) { this.queue.splice(index, 1); work.cleanup(); reject(new Error('FILE_CANCELLED')); this.drain() } }
      work.cleanup = () => signal?.removeEventListener('abort', cancel)
      signal?.addEventListener('abort', cancel, { once: true })
      this.queue.push(work); this.drain()
    })
  }
  private drain(): void {
    for (let i = 0; i < this.queue.length && this.active < this.concurrency;) {
      const work = this.queue[i]
      if ((this.services.get(work.serviceId) ?? 0) >= this.perService || (work.write && this.writers.has(work.serviceId))) { i++; continue }
      this.queue.splice(i, 1); work.cleanup(); this.active++
      this.services.set(work.serviceId, (this.services.get(work.serviceId) ?? 0) + 1)
      if (work.write) this.writers.add(work.serviceId)
      void Promise.resolve().then(work.run).then(work.resolve, work.reject).finally(() => {
        this.active--; this.services.set(work.serviceId, this.services.get(work.serviceId)! - 1)
        if (work.write) this.writers.delete(work.serviceId)
        this.drain()
      })
    }
  }
}
export const hostFileScheduler = new FileScheduler()
