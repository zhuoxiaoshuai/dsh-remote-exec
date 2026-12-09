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
  /** 标记前缀树缓存：replacements/retired 变化时失效，避免每次 write 重建上千项候选。 */
  private markers?: MarkerNode
  private markerLength = 0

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
    this.markers = undefined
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
    this.markers = undefined
    return output
  }

  /**
   * 单遍扫描：只有首字符命中标记集合的位置才做前缀树比较，其余字节直接透传；
   * 只有末尾不足最长标记长度的窗口才可能是不完整标记，需要留到下一块。
   */
  private filter(text: string): string {
    this.pending += text
    const pending = this.pending
    let output = ''
    let emitFrom = 0
    let scan = 0
    while (scan < pending.length) {
      const trie = this.markerTrie()
      // O(1) 预筛：协议文本只可能以 'p'（printf 包装）或 '_'（__DSH_ 标记）开头。
      if (!trie.children.has(pending[scan])) { scan++; continue }
      const match = this.matchMarker(trie, pending, scan)
      if (match) {
        output += pending.slice(emitFrom, scan) + match.to
        scan += match.from.length
        emitFrom = scan
        // END 只清一组标记：重建前缀树，后续文本不再匹配已清掉的标记。
        if (match.from.startsWith('__DSH_END_')) {
          if (match.owner === 'current') this.replacements = []
          else this.retired = []
          this.markers = undefined
        }
        continue
      }
      if (pending.length - scan < this.markerLength && this.isMarkerPrefix(trie, pending, scan)) {
        output += pending.slice(emitFrom, scan)
        this.pending = pending.slice(scan)
        return output
      }
      scan++
    }
    output += pending.slice(emitFrom)
    this.pending = ''
    return output
  }

  /** 前缀树按 replacements → retired 的插入顺序保存终止项，等价于原来的 find 首个匹配。 */
  private markerTrie(): MarkerNode {
    if (this.markers) return this.markers
    const root: MarkerNode = { children: new Map() }
    let longest = 0
    let order = 0
    for (const [owner, list] of [['current', this.replacements], ['retired', this.retired]] as const) {
      for (const [from, to] of list) {
        let node = root
        for (const char of from) {
          let next = node.children.get(char)
          if (!next) { next = { children: new Map() }; node.children.set(char, next) }
          node = next
        }
        node.match ??= { from, to, owner, order: order++ }
        if (from.length > longest) longest = from.length
      }
    }
    this.markerLength = longest
    return (this.markers = root)
  }

  private matchMarker(root: MarkerNode, text: string, index: number): MarkerMatch | undefined {
    let node = root
    let best: MarkerMatch | undefined
    for (let cursor = index; cursor < text.length; cursor++) {
      const next = node.children.get(text[cursor])
      if (!next) return best
      if (next.match && (!best || next.match.order < best.order)) best = next.match
      node = next
    }
    return best
  }

  private isMarkerPrefix(root: MarkerNode, text: string, index: number): boolean {
    let node = root
    for (let cursor = index; cursor < text.length; cursor++) {
      const next = node.children.get(text[cursor])
      if (!next) return false
      node = next
    }
    return node.children.size > 0
  }
}

interface MarkerMatch { from: string; to: string; owner: 'current' | 'retired'; order: number }
interface MarkerNode { children: Map<string, MarkerNode>; match?: MarkerMatch }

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
