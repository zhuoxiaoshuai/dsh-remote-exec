/**
 * `remote_exec` 卡片的解析层：从宿主下发的 tool 节点里取出参数、结果文本与回执。
 *
 * 单独成文件、不依赖 React 与配色，便于在 Node 测试里直接验证——历史会话、
 * 旧版本记录、流式阶段的半截参数都会走到这里，解析失败必须安静地返回 undefined，
 * 让宿主通用行接手。
 */

type ToolBlock = Record<string, unknown>

function recordOf(value: unknown): ToolBlock | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as ToolBlock : undefined
}

/** 参数既可能是对象，也可能是流式阶段的 JSON 片段。 */
export function argumentsOf(block: unknown): ToolBlock | undefined {
  const record = recordOf(block)
  if (!record) return undefined
  const nested = recordOf(record.call)
  // 原始 JSON 最权威：结算节点的 `args` 可能是空对象，先解析 argsRaw 再退回对象。
  const raw = typeof nested?.argsRaw === 'string' ? nested.argsRaw
    : typeof record.argsRaw === 'string' ? record.argsRaw
      : typeof record.arguments === 'string' ? record.arguments
        : undefined
  if (raw !== undefined) {
    try { return recordOf(JSON.parse(raw)) } catch { /* 流式半截参数：落到下面的对象分支 */ }
  }
  return recordOf(record.args) ?? recordOf(record.arguments)
}

/** 结果正文：不同宿主版本的结算节点字段不同，按已知形状依次尝试。 */
export function resultTextOf(block: unknown): string {
  const record = recordOf(block)
  if (!record) return ''
  const nested = recordOf(record.result)
  for (const candidate of [record.content, nested?.content, record.parts]) {
    if (!Array.isArray(candidate)) continue
    const text = candidate.map(part => {
      const item = recordOf(part)
      return typeof item?.text === 'string' ? item.text : ''
    }).join('')
    if (text.trim()) return text
  }
  return typeof record.text === 'string' ? record.text : ''
}

export interface Receipt {
  ok?: boolean
  exitCode?: number | null
  output?: string
  error?: string
  /** 人可读的执行目标（终端名 · user@host）。 */
  target?: string
  /** 本次执行耗时。 */
  durationMs?: number
}

/** 回执是 JSON 字符串；不是回执（例如 help 文档）时返回 undefined，走纯文本展示。 */
export function receiptOf(text: string): Receipt | undefined {
  if (!text.trim().startsWith('{')) return undefined
  try {
    const parsed = recordOf(JSON.parse(text))
    return parsed ? parsed as Receipt : undefined
  } catch { return undefined }
}

/**
 * 结算节点上的 `meta` 就是 `output.presentationMeta` 的投影，比重新解析正文可靠。
 * 读不到（准备/执行中、旧记录）时返回 undefined，由调用方回退到正文解析。
 */
export function metaOf(block: unknown): Receipt | undefined {
  const record = recordOf(block)
  const meta = recordOf(record?.meta)
  if (!meta) return undefined
  const exitCode = typeof meta.exitCode === 'number' ? meta.exitCode : undefined
  const output = typeof meta.output === 'string' ? meta.output : undefined
  if (exitCode === undefined && output === undefined) return undefined
  const target = typeof meta.target === 'string' && meta.target ? meta.target : undefined
  const durationMs = typeof meta.durationMs === 'number' && meta.durationMs >= 0 ? meta.durationMs : undefined
  return {
    ...(typeof meta.ok === 'boolean' ? { ok: meta.ok } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(target !== undefined ? { target } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
  }
}

/** 输出折叠：按行取前 N 行，并给总量封顶，超长单行不吞内容。 */
export function folded(output: string, lines: number, maxChars: number): { text: string; hidden: number } {
  const capped = output.length > maxChars ? output.slice(0, maxChars) : output
  const rows = capped.split(/\r?\n/)
  if (rows.length <= lines) return { text: capped, hidden: 0 }
  return { text: rows.slice(0, lines).join('\n'), hidden: rows.length - lines }
}
