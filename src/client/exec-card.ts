/**
 * `remote_exec` 的对话内卡片。
 *
 * 宿主对未注册 toolview 的工具只给「工具名 + 原始参数」的通用行；远程执行恰好是
 * 信息密度最高的一类（命令、用途、目标机、退出码、耗时、输出），所以单独注册一个
 * keyed 视图。解析全部委托给 exec-card-parse：那里失败只会返回 undefined。
 *
 * keyed slot 命中即替换宿主通用行，所以本组件**永远不返回 null**：解析不出命令时
 * 退化成一行工具名 + 状态，保证信息量不低于改动前。
 */
import React, { useState } from 'react'
import { colors } from './theme.ts'
import { argumentsOf, folded, metaOf, receiptOf, resultTextOf } from './exec-card-parse.ts'

const h = React.createElement

/** 折叠态显示的输出行数。 */
const COLLAPSED_LINES = 6
/** 展开态的输出上限：一次执行可能回几十 KB，卡片里没有虚拟滚动。 */
const MAX_OUTPUT_CHARS = 8_000
/** 命令展示上限：heredoc 全文塞进头部会把卡片撑满。 */
const MAX_COMMAND_CHARS = 2_000
const COPY_FEEDBACK_MS = 1_200

const CARD: React.CSSProperties = {
  boxSizing: 'border-box',
  border: `1px solid ${colors.border}`,
  borderRadius: 8,
  background: colors.panel,
  color: colors.text,
  overflow: 'hidden',
  fontFamily: 'inherit',
  fontSize: 12,
  lineHeight: '18px',
}

const HEADER: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '6px 10px',
  minWidth: 0,
}

const COMMAND: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  fontSize: 12,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}

const OUTPUT: React.CSSProperties = {
  margin: 0,
  padding: '6px 10px',
  borderTop: `1px solid ${colors.borderSoft}`,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  fontSize: 12,
  lineHeight: '17px',
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  maxHeight: 260,
  overflow: 'auto',
}

const LINK_BUTTON: React.CSSProperties = {
  border: 0,
  background: 'transparent',
  color: colors.muted,
  cursor: 'pointer',
  font: 'inherit',
  fontSize: 11,
  padding: '0 2px',
  flexShrink: 0,
}

function statusOf(receipt: ReturnType<typeof receiptOf>): { label: string; color: string } {
  if (!receipt) return { label: '执行中', color: colors.muted }
  const code = typeof receipt.exitCode === 'number' ? receipt.exitCode : undefined
  if (receipt.ok === false) return { label: code !== undefined ? `退出 ${code}` : '失败', color: colors.dangerText }
  if (code === undefined) return { label: '完成', color: colors.ok }
  return code === 0 ? { label: '退出 0', color: colors.ok } : { label: `退出 ${code}`, color: colors.dangerText }
}

/** 耗时：1s 以下给毫秒，1 分钟以下给秒（10s 内保留一位小数），再长给分秒。 */
function durationLabel(ms: number | undefined): string {
  if (ms === undefined || ms < 0) return ''
  if (ms < 1_000) return `${ms}ms`
  if (ms < 60_000) return `${ms < 10_000 ? (ms / 1_000).toFixed(1) : Math.round(ms / 1_000)}s`
  return `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1_000)}s`
}

export function ExecToolCard(props: { block?: unknown }): React.ReactElement {
  // Hook 必须在任何早退之前无条件调用。
  const [expanded, setExpanded] = useState<boolean | null>(null)
  const [copied, setCopied] = useState(false)
  const args = argumentsOf(props.block)
  const command = typeof args?.command === 'string' ? args.command : typeof args?.text === 'string' ? args.text : undefined
  const purpose = typeof args?.purpose === 'string' ? args.purpose.trim() : ''
  const receipt = metaOf(props.block) ?? receiptOf(resultTextOf(props.block))
  const status = statusOf(receipt)
  const target = typeof receipt?.target === 'string' ? receipt.target : ''
  const duration = durationLabel(typeof receipt?.durationMs === 'number' ? receipt.durationMs : undefined)
  const failed = receipt?.ok === false || (typeof receipt?.exitCode === 'number' && receipt.exitCode !== 0)
  // 失败时默认展开：用户此刻最想看的就是错误输出；点过之后以用户的选择为准。
  const open = expanded ?? failed
  const full = (typeof receipt?.output === 'string' ? receipt.output : '') || (typeof receipt?.error === 'string' ? receipt.error : '')
  const totalLines = full === '' ? 0 : full.split(/\r?\n/).length
  const body = open
    ? (full.length > MAX_OUTPUT_CHARS ? full.slice(0, MAX_OUTPUT_CHARS) : full)
    : folded(full, COLLAPSED_LINES, MAX_OUTPUT_CHARS).text
  const sub = [purpose, target].filter(Boolean).join(' · ')
  // purpose 可能是空串，?? 不会跳过它，所以单独兜一层工具名，保证永远有标题。
  const label = command ?? (purpose || 'remote_exec')
  const title = label.length > MAX_COMMAND_CHARS ? `${label.slice(0, MAX_COMMAND_CHARS)}…` : label
  const copy = (): void => {
    void navigator.clipboard?.writeText(label).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), COPY_FEEDBACK_MS)
    }).catch(() => { /* 剪贴板不可用：命令本身仍可选中，不打断阅读 */ })
  }
  return h('div', { style: CARD },
    h('div', { style: HEADER },
      h('span', { 'aria-hidden': true, style: { color: status.color, flexShrink: 0, fontSize: 10 } }, '●'),
      h('div', { style: COMMAND, title },
        command ? h('span', { style: { color: colors.muted } }, '$ ') : null,
        title),
      duration ? h('span', { style: { color: colors.muted, fontSize: 11, flexShrink: 0 } }, duration) : null,
      h('span', { style: { color: status.color, fontSize: 11, flexShrink: 0 } }, status.label),
      h('button', { type: 'button', style: LINK_BUTTON, onClick: copy }, copied ? '已复制' : '复制')),
    sub ? h('div', { style: { padding: '0 10px 5px', color: colors.muted, fontSize: 11 } }, sub) : null,
    body
      ? h('pre', { style: OUTPUT }, body)
      : h('div', { style: { padding: '6px 10px', borderTop: `1px solid ${colors.borderSoft}`, color: colors.muted, fontSize: 11 } }, '（无输出）'),
    totalLines > COLLAPSED_LINES
      ? h('div', { style: { borderTop: `1px solid ${colors.borderSoft}` } },
          h('button', {
            type: 'button',
            style: { ...LINK_BUTTON, padding: '4px 10px', width: '100%', textAlign: 'left' },
            onClick: () => setExpanded(!open),
          }, open ? '收起' : `展开其余 ${totalLines - COLLAPSED_LINES} 行`))
      : null)
}
