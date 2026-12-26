/**
 * Bounded, time-sliced writer for one xterm viewport.
 *
 * WebSocket frames arrive as fast as the remote PTY produces them. Feeding
 * every frame straight into xterm grows its internal write queue without
 * bound and blocks the main thread, making input and close buttons unusable.
 * This pump keeps at most one slice in xterm at a time, yields between slices,
 * and drops the backlog when it exceeds the cap so the owner can ask the
 * stream for a fresh snapshot.
 */
export const TERMINAL_WRITE_BACKLOG_LIMIT = 512 * 1024
export const TERMINAL_WRITE_SLICE_CHARS = 16 * 1024
export const TERMINAL_WRITE_FRAME_BUDGET_MS = 8

interface FrameTask { run: () => void; cancelled: boolean }
const frameTasks: FrameTask[] = []
let frameHandle: number | undefined
let frameRunning = false
let frameStart = 0
const nowMs = (): number => typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()

function scheduleFrame(): void {
  if (frameHandle !== undefined) return
  frameHandle = requestAnimationFrame(runFrame)
}

function runFrame(timestamp: number): void {
  frameHandle = undefined
  frameRunning = true
  frameStart = typeof timestamp === 'number' ? timestamp : nowMs()
  let task: FrameTask | undefined
  while ((task = frameTasks.shift())) {
    if (task.cancelled) continue
    try { task.run() } catch { /* pump reports sink errors itself */ }
    if (nowMs() - frameStart >= TERMINAL_WRITE_FRAME_BUDGET_MS) break
  }
  frameRunning = false
  if (frameTasks.some(item => !item.cancelled)) scheduleFrame()
}

function scheduleTerminalFrame(run: () => void): unknown {
  const task: FrameTask = { run, cancelled: false }
  frameTasks.push(task)
  if (!frameRunning) scheduleFrame()
  return task
}

function cancelTerminalFrame(handle: unknown): void {
  if (handle && typeof handle === 'object') (handle as FrameTask).cancelled = true
}

export interface TerminalWriteSink {
  write(data: string, callback?: () => void): void
  reset(): void
}

export interface TerminalWritePumpOptions {
  maxBacklogChars?: number
  sliceChars?: number
  schedule?: (run: () => void) => unknown
  cancel?: (handle: unknown) => void
  onOverflow?: () => void
  onError?: (error: unknown) => void
}

export class TerminalWritePump {
  private readonly sink: TerminalWriteSink
  private readonly options: TerminalWritePumpOptions
  private chunks: string[] = []
  private head = 0
  private headOffset = 0
  private queuedChars = 0
  private inFlight = false
  private generation = 0
  private disposed = false
  private overflowed = false
  private pendingReplay?: string
  private timer: unknown
  private readonly maxBacklog: number
  private readonly sliceChars: number
  private readonly schedule: (run: () => void) => unknown
  private readonly cancel: (handle: unknown) => void

  constructor(sink: TerminalWriteSink, options: TerminalWritePumpOptions = {}) {
    this.sink = sink
    this.options = options
    this.maxBacklog = options.maxBacklogChars ?? TERMINAL_WRITE_BACKLOG_LIMIT
    this.sliceChars = options.sliceChars ?? TERMINAL_WRITE_SLICE_CHARS
    const hasAnimationFrame = typeof requestAnimationFrame === 'function'
    this.schedule = options.schedule ?? (hasAnimationFrame ? scheduleTerminalFrame : (run => setTimeout(run, 0)))
    this.cancel = options.cancel ?? (hasAnimationFrame ? cancelTerminalFrame : (handle => clearTimeout(handle as ReturnType<typeof setTimeout>)))
  }

  /** Queue live output. Overflow drops the backlog and waits for replay(). */
  write(data: string): void {
    if (this.disposed || !data || this.overflowed) return
    if (this.queuedChars + data.length > this.maxBacklog) {
      this.overflow()
      return
    }
    this.chunks.push(data)
    this.queuedChars += data.length
    this.pump()
  }

  /** Replace terminal contents (initial attach, reconnect, stream-sync). */
  replay(text: string): void {
    if (this.disposed) return
    this.resetQueue()
    this.overflowed = false
    this.generation++
    if (this.inFlight) {
      this.pendingReplay = text
      return
    }
    this.startReplay(text)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.generation++
    this.resetQueue()
    this.pendingReplay = undefined
    this.cancelTimer()
  }

  private overflow(): void {
    this.resetQueue()
    if (this.overflowed) return
    this.overflowed = true
    // Invalidate any slice already handed to xterm so its callback does not
    // start draining again; the pending replay (if any) waits for that
    // callback before resetting the terminal.
    this.generation++
    try { this.options.onOverflow?.() } catch { /* owner reports its own errors */ }
  }

  private resetQueue(): void {
    this.chunks = []
    this.head = 0
    this.headOffset = 0
    this.queuedChars = 0
    this.cancelTimer()
  }

  private cancelTimer(): void {
    if (this.timer === undefined) return
    const handle = this.timer
    this.timer = undefined
    try { this.cancel(handle) } catch { /* scheduler already gone */ }
  }

  private startReplay(text: string): void {
    this.generation++
    try { this.sink.reset() } catch (error) { try { this.options.onError?.(error) } catch { /* ignore */ } }
    if (text) {
      this.chunks = [text]
      this.queuedChars = text.length
    }
    this.pump()
  }

  private takeSlice(): string {
    let remaining = this.sliceChars
    let out = ''
    while (remaining > 0 && this.head < this.chunks.length) {
      const chunk = this.chunks[this.head]
      const available = chunk.length - this.headOffset
      if (available <= remaining) {
        out += chunk.slice(this.headOffset)
        remaining -= available
        this.headOffset = 0
        this.head++
        this.chunks[this.head - 1] = ''
      } else {
        out += chunk.slice(this.headOffset, this.headOffset + remaining)
        this.headOffset += remaining
        remaining = 0
      }
    }
    if (this.head === this.chunks.length) {
      this.chunks = []
      this.head = 0
      this.headOffset = 0
    } else if (this.head > 256 && this.head * 2 > this.chunks.length) {
      this.chunks = this.chunks.slice(this.head)
      this.head = 0
    }
    this.queuedChars = Math.max(0, this.queuedChars - out.length)
    return out
  }

  private pump(): void {
    if (this.disposed || this.inFlight || this.overflowed) return
    if (this.head >= this.chunks.length) return
    const generation = this.generation
    const slice = this.takeSlice()
    if (!slice) return
    this.inFlight = true
    let finished = false
    const done = (): void => {
      if (finished) return
      finished = true
      if (this.disposed) return
      if (generation !== this.generation) {
        this.inFlight = false
        if (this.pendingReplay !== undefined) {
          const replay = this.pendingReplay
          this.pendingReplay = undefined
          this.startReplay(replay)
        }
        return
      }
      this.inFlight = false
      if (this.overflowed) return
      if (this.head >= this.chunks.length) return
      this.timer = this.schedule(() => {
        this.timer = undefined
        this.pump()
      })
    }
    try {
      this.sink.write(slice, done)
    } catch (error) {
      try { this.options.onError?.(error) } catch { /* ignore */ }
      done()
    }
  }
}