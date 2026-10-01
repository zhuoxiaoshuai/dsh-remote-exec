/** Foreground-only paint for plugin-injected commands (AI / batch), not PTY stdin. */
export const INJECTED_COMMAND_SGR = '\x1b[38;5;177m'
export const RESET_FOREGROUND_SGR = '\x1b[39m'

export function paintInjectedCommand(command: string): string {
  return `${INJECTED_COMMAND_SGR}${command}${RESET_FOREGROUND_SGR}`
}

/** Remove only this execution's exact protocol text, including split frames. */
export class TerminalDisplay {
  private pending = ''
  private replacements: [string, string][] = []
  private retired: [string, string][] = []
  private echo?: { wrapper: string; command: string; token: string; text: string }
  private ready = ''

  begin(wrapper: string, command: string, token: string): void {
    this.ready += this.finish()
    this.retired = this.replacements
    this.echo = { wrapper: wrapper.replace(/\r$/, ''), command, token, text: '' }
    this.replacements = [
      [wrapper.replace(/\r$/, '') + '\r\n', paintInjectedCommand(command) + '\r\n'],
      [wrapper.replace(/\r$/, '') + '\n', paintInjectedCommand(command) + '\r\n'],
      [`__DSH_BEG_${token}__\r\n`, ''],
      [`__DSH_BEG_${token}__\n`, ''],
      ...Array.from({ length: 256 }, (_, code): [string, string][] => [
        [`__DSH_END_${token}__${code}__\r\n`, ''],
        [`__DSH_END_${token}__${code}__\n`, ''],
      ]).flat(),
    ]
  }

  write(text: string): string {
    let output = this.ready
    this.ready = ''
    if (this.echo) {
      const echo = this.echo
      echo.text += text
      const begin = new RegExp(`__DSH_BEG_${echo.token}__\\r?\\n`).exec(echo.text)
      if (!begin) {
        // Bound a stalled prelude without swallowing unrelated background output.
        if (echo.text.length <= Math.max(65536, echo.wrapper.length * 16)) return output
        output += cleanEcho(echo.text, echo.wrapper)
        echo.text = ''
        return output
      }
      output += this.filter(cleanEcho(echo.text.slice(0, begin.index), echo.wrapper))
      output += this.pending + paintInjectedCommand(echo.command) + '\r\n'
      this.pending = ''
      text = echo.text.slice(begin.index + begin[0].length)
      this.echo = undefined
    }
    return output + this.filter(text)
  }

  /** Flush ordinary buffered text and forget the execution on cancel/close. */
  finish(): string {
    let output = this.echo ? this.filter(cleanEcho(this.echo.text, this.echo.wrapper)) : ''
    this.echo = undefined
    if (!this.pending.startsWith('__DSH_')) output += this.pending
    this.pending = ''
    // Ctrl+C may still be followed by the old wrapper's END marker. Keep only
    // exact markers until it arrives (or one subsequent execution replaces it).
    this.replacements = this.replacements.filter(([from]) => from.startsWith('__DSH_'))
    return output
  }

  private filter(text: string): string {
    this.pending += text
    let output = ''
    while (this.pending) {
      const candidates = [...this.replacements, ...this.retired]
      const match = candidates.find(([from]) => this.pending.startsWith(from))
      if (match) {
        output += match[1]
        this.pending = this.pending.slice(match[0].length)
        if (match[0].startsWith('__DSH_END_')) {
          if (this.replacements.includes(match)) this.replacements = []
          else this.retired = []
        }
      } else if (candidates.some(([from]) => from.startsWith(this.pending))) {
        break
      } else {
        // Emit ordinary output up to the next possible protocol prefix.
        const next = this.pending.slice(1).search(/[p_]/)
        const length = next < 0 ? this.pending.length : next + 1
        output += this.pending.slice(0, length)
        this.pending = this.pending.slice(length)
      }
    }
    return output
  }
}

// Readline may wrap with " \r", or repaint overlapping substrings using CSI
// cursor/erase sequences. Normalize only for comparison; unrelated lines retain
// their original bytes, including color and cursor controls.
function cleanEcho(raw: string, wrapper: string): string {
  let result = ''
  let continuation = false
  for (const line of raw.match(/[^\n]*\n|[^\n]+$/g) || []) {
    const plain = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    const parts = plain.replace(/\n$/, '').split(/[\r\b]+/).filter(Boolean)
    let prefix = ''
    const first = parts[0]?.indexOf('printf ') ?? -1
    if (first > 0) { prefix = line.slice(0, line.indexOf('printf ')); parts[0] = parts[0].slice(first) }
    const startsEcho = parts[0]?.startsWith('printf ') && (wrapper.startsWith(parts[0].trimEnd()) || parts[0].startsWith("printf '__DSH_BEG_"))
    const matches = parts.length > 0 && parts.every(part => {
      // Horizontal scrolling can retain a clipped prompt before the first redraw.
      if (part.startsWith('<') && part.includes('printf ')) part = part.slice(part.indexOf('printf '))
      return wrapper.includes(part) || (part.endsWith(' ') && wrapper.includes(part.slice(0, -1)))
    })
    if ((startsEcho || continuation) && matches) {
      result += prefix
      continuation = !parts.at(-1)!.endsWith('$?')
    } else {
      result += line
      continuation = false
    }
  }
  return result
}
