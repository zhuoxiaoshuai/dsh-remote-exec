export interface HistoryEntry {
  cursor: number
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
  outputStart: number
  outputEnd: number
}

/** Bounded metadata journal; human plaintext is derived ONLY from PTY output. */
export class CommandHistory {
  private entries: HistoryEntry[] = []
  private sequence = 0
  private typing = false
  private echo = ''
  private column = 0
  private complex = false
  private start = 0
  private limit(): void {
    while (this.entries.length > 500 || (this.entries.length && JSON.stringify(this.entries).length > 200000)) this.entries.shift()
  }
  add(entry: Omit<HistoryEntry, 'cursor' | 'time'>): HistoryEntry {
    const row = { ...entry, text: entry.text?.slice(0, 40000), purpose: entry.purpose?.slice(0, 200), cursor: ++this.sequence, time: new Date().toISOString() }
    this.entries.push(row)
    this.limit()
    return row
  }
  finish(row: HistoryEntry, status: string, outputEnd: number, exitCode?: number | null): void {
    row.status = status
    row.outputEnd = outputEnd
    row.exitCode = exitCode
    // Emit a revision so incremental readers also see completion of old runs.
    this.add({ ...row })
  }
  output(text: string, cursor: number): void {
    const last = this.entries.at(-1)
    if (last?.source === 'human') last.outputEnd = cursor
    if (!this.typing) return
    for (const char of text) {
      if (char === '\b') this.column = Math.max(0, this.column - 1)
      else if (char === '\r' || char === '\n' || char === '\x1b') this.complex = true
      else if (char >= ' ') {
        this.echo = (this.echo.slice(0, this.column) + char + this.echo.slice(this.column + 1)).slice(0, 40000)
        this.column = Math.min(this.column + 1, 40000)
      }
    }
  }
  input(data: string, cursor: number, source: 'agent' | 'human', runId?: string): void {
    // Inspect control keys only. Never retain typed plaintext (including passwords).
    if (!this.typing) { this.typing = true; this.start = cursor; this.echo = ''; this.column = 0; this.complex = false }
    if (/[\x00-\x07\x0b\x0c\x0e-\x1f]/.test(data)) this.complex = true
    const submits = data.match(/\r\n|\r|\n/g)?.length || 0
    if (submits || this.complex) {
      this.add({ source, kind: 'input', text: this.echo.trimEnd() || undefined, textSource: this.echo ? 'visible-echo' : undefined,
        runId, status: 'unknown', outputStart: this.start, outputEnd: cursor })
      this.typing = false
      this.echo = ''
    }
  }
  read(cursor = 0) {
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > this.sequence) throw new Error('Invalid history cursor')
    const selected: HistoryEntry[] = []
    let size = 0
    for (const row of this.entries) {
      if (row.cursor <= cursor) continue
      const length = JSON.stringify(row).length
      if (selected.length && size + length > 50000) break
      selected.push({ ...row }); size += length
    }
    return { entries: selected, cursor: selected.at(-1)?.cursor ?? cursor, gap: cursor < (this.entries[0]?.cursor ?? this.sequence + 1) - 1,
      note: 'Human input is observed echo, not a proven shell command. Hidden or unconfirmed input is omitted. Use outputStart/outputEnd to read the actual terminal; statuses remain unknown unless verified.' }
  }
}
