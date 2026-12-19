import type { OperationOutcome, OperationRecord } from './foundation/operation-store.ts'
import { HISTORY_REPLY_CHARS, fitText } from './context-budget.ts'

export interface HistoryEntry {
  cursor: number
  /** 最近一次写入/原地更新时分配的单调序号；续读用它识别「旧行变了」。 */
  revision: number
  time: string
  source: 'agent' | 'human'
  kind: 'command' | 'input'
  text?: string
  /** Human-language reason the AI supplied for this command. */
  purpose?: string
  textSource?: 'command' | 'visible-echo'
  runId?: string
  status: string
  exitCode?: number | null
  outcome?: OperationOutcome
  outputStart: number
  outputEnd: number
}

/** Bounded metadata journal; human plaintext is derived ONLY from PTY output. */
export class CommandHistory {
  private entries: HistoryEntry[] = []
  private sequence = 0
  private typing = false
  private pasting = false
  private redacted = false
  private echo = ''
  private column = 0
  private complex = false
  private start = 0
  private limit(): void {
    while (this.entries.length > 500 || (this.entries.length && JSON.stringify(this.entries).length > 200000)) this.entries.shift()
  }
  add(entry: Omit<HistoryEntry, 'cursor' | 'revision' | 'time'>): HistoryEntry {
    const row = { ...entry, text: entry.text?.slice(0, 40000), purpose: entry.purpose?.slice(0, 200), cursor: ++this.sequence, revision: this.sequence, time: new Date().toISOString() }
    this.entries.push(row)
    this.limit()
    return row
  }
  finish(row: HistoryEntry, status: string, outputEnd: number, exitCode?: number | null): void {
    // 原地收口：同一 runId 只保留一条记录，避免「执行中 + 完成」两行让 AI 看串。
    row.status = status
    row.outputEnd = outputEnd
    row.exitCode = exitCode
    // 原地更新也要推进 revision，否则增量读者拿着旧 cursor 永远看不到状态翻转。
    row.revision = ++this.sequence
  }
  project(record: OperationRecord): void {
    const row = [...this.entries].reverse().find(entry => entry.runId === record.id && entry.kind === 'command')
    if (!row || record.phase !== 'settled') return
    row.outcome = record.outcome
    row.exitCode = record.exitCode
    row.outputEnd = record.outputEnd ?? row.outputEnd
    row.revision = ++this.sequence
  }
  output(text: string, cursor: number): void {
    const last = this.entries.at(-1)
    if (last?.source === 'human') last.outputEnd = cursor
    if (!this.typing) return
    if (this.redacted) return
    // Batch contiguous printable runs: the old per-character rebuild copied up
    // to 40k characters for every byte of a log flood (O(n * cap) CPU + GC).
    let index = 0
    while (index < text.length) {
      const runStart = index
      while (index < text.length && text.charCodeAt(index) >= 32) index++
      if (index > runStart) this.appendEcho(text.slice(runStart, index))
      if (index >= text.length) break
      const char = text[index++]
      if (char === '\b') this.column = Math.max(0, this.column - 1)
      else if (char === '\r' || char === '\n' || char === '\x1b') this.complex = true
    }
  }
  private appendEcho(run: string): void {
    if (this.column >= 40000) return
    const room = 40000 - this.column
    const addition = run.length <= room ? run : run.slice(0, room)
    if (!addition) return
    // Same overwrite semantics as inserting character by character at `column`.
    this.echo = (this.echo.slice(0, this.column) + addition + this.echo.slice(this.column + addition.length)).slice(0, 40000)
    this.column = Math.min(this.column + addition.length, 40000)
  }
  input(data: string, cursor: number, source: 'agent' | 'human', runId?: string): void {
    let text = data
    for (;;) {
      const start = text.indexOf('\x1b[200~')
      const end = text.indexOf('\x1b[201~')
      if (start < 0 && end < 0) break
      if (start >= 0 && (end < 0 || start < end)) {
        if (!this.typing) { this.typing = true; this.start = cursor; this.echo = ''; this.column = 0; this.complex = false }
        this.pasting = true
        this.redacted = true
        this.echo = ''
        text = text.slice(start + 6)
        continue
      }
      this.pasting = false
      text = text.slice(end + 6)
    }
    if (this.pasting) return
    // Inspect control keys only. Never retain typed plaintext (including passwords).
    if (!this.typing) { this.typing = true; this.start = cursor; this.echo = ''; this.column = 0; this.complex = false; this.redacted = false }
    if (/[\x00-\x07\x0b\x0c\x0e-\x1f]/.test(text)) this.complex = true
    const submits = text.match(/\r\n|\r|\n/g)?.length || 0
    if (submits || this.complex) {
      this.add({ source, kind: 'input', text: this.redacted ? undefined : this.echo.trimEnd() || undefined, textSource: !this.redacted && this.echo ? 'visible-echo' : undefined,
        runId, status: 'unknown', outputStart: this.start, outputEnd: cursor })
      this.typing = false
      this.pasting = false
      this.redacted = false
      this.echo = ''
    }
  }
  read(since: { cursor?: number; revision?: number } = {}) {
    const sinceCursor = since.cursor ?? 0
    // 只传 cursor 时只按 cursor 过滤（旧语义），避免更新过的旧行每页重复返回；
    // 显式传 revision 才启用双游标。
    const dual = since.revision !== undefined
    const sinceRevision = since.revision ?? 0
    if (!Number.isSafeInteger(sinceCursor) || sinceCursor < 0 || sinceCursor > this.sequence) throw new Error('Invalid history cursor')
    if (dual && (!Number.isSafeInteger(sinceRevision) || sinceRevision < 0 || sinceRevision > this.sequence)) throw new Error('Invalid history cursor')
    const selected: HistoryEntry[] = []
    let size = 0
    let cursor = sinceCursor
    let revision = sinceRevision
    for (const row of this.entries) {
      // 双游标各管各的：新行看 cursor，原地更新过的旧行看 revision。
      if (dual ? row.cursor <= sinceCursor && row.revision <= sinceRevision : row.cursor <= sinceCursor) continue
      const length = JSON.stringify(row).length
      if (selected.length && size + length > HISTORY_REPLY_CHARS) break
      // 单条就可能超过预算（命令文本上限 40k）：首条也要收口，否则 12k 预算形同虚设。
      const fitted = length > HISTORY_REPLY_CHARS && typeof row.text === 'string'
        ? { ...row, text: fitText(row.text, HISTORY_REPLY_CHARS - 600).text }
        : row
      selected.push({ ...fitted }); size += JSON.stringify(fitted).length
      cursor = Math.max(cursor, row.cursor)
      revision = Math.max(revision, row.revision)
    }
    return { entries: selected, cursor, revision, gap: sinceCursor < (this.entries[0]?.cursor ?? this.sequence + 1) - 1,
      note: 'Human input is observed echo, not a proven shell command. Hidden or unconfirmed input is omitted. Use outputStart/outputEnd to read the actual terminal; statuses remain unknown unless verified.' }
  }
}
