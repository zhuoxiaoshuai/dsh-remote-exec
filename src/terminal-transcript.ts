/**
 * Bounded rolling terminal transcript.
 *
 * A plain `string` append + `slice(-cap)` copies the whole buffer on every PTY
 * chunk: under a log flood that turns every small write into ~200 KB of
 * allocation and GC churn. Chunked storage makes append amortized O(1) while
 * `tail`/`slice` only touch the requested window.
 */
export const TERMINAL_TRANSCRIPT_CAP = 200_000

export class TerminalTranscript {
  private readonly cap: number
  private chunks: string[] = []
  private head = 0
  private total = 0

  constructor(cap: number = TERMINAL_TRANSCRIPT_CAP) {
    this.cap = cap
  }

  get length(): number {
    return this.total
  }

  append(text: string): void {
    if (!text) return
    if (text.length >= this.cap) {
      this.chunks = [text.slice(text.length - this.cap)]
      this.head = 0
      this.total = this.cap
      return
    }
    this.chunks.push(text)
    this.total += text.length
    let excess = this.total - this.cap
    while (excess > 0) {
      const first = this.chunks[this.head]
      if (first.length <= excess) {
        excess -= first.length
        this.total -= first.length
        this.chunks[this.head] = ''
        this.head++
      } else {
        this.chunks[this.head] = first.slice(excess)
        this.total -= excess
        excess = 0
      }
    }
    // Reclaim consumed head entries without walking the whole buffer per chunk.
    if (this.head > 1024 && this.head * 2 > this.chunks.length) {
      this.chunks = this.chunks.slice(this.head)
      this.head = 0
    }
  }

  /** Slice with offsets relative to the oldest retained character. */
  slice(start: number, end?: number): string {
    const length = this.total
    const from = Math.max(0, Math.floor(start))
    const to = end === undefined ? length : Math.min(length, Math.floor(end))
    if (to <= from) return ''
    let offset = 0
    let out = ''
    for (let index = this.head; index < this.chunks.length && offset < to; index++) {
      const chunk = this.chunks[index]
      const next = offset + chunk.length
      if (next <= from) {
        offset = next
        continue
      }
      const a = Math.max(0, from - offset)
      const b = Math.min(chunk.length, to - offset)
      if (b > a) out += chunk.slice(a, b)
      offset = next
    }
    return out
  }

  tail(maxChars: number): string {
    if (!(maxChars > 0) || this.total === 0) return ''
    if (!Number.isFinite(maxChars) || maxChars >= this.total) return this.slice(0, this.total)
    const count = Math.floor(maxChars)
    return this.slice(this.total - count, this.total)
  }

  toString(): string {
    return this.slice(0, this.total)
  }
}