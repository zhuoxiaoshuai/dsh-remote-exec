import React, { useState } from 'react'
import type { OperationRecord } from '../foundation/operation-store.ts'
import type { ClientReply } from './client-requests.ts'
import { button, colors } from './ui.ts'

const h = React.createElement
const labels: Record<string, string> = { queued: '等待中', checking: '检查中', awaitingApproval: '等待审批', running: '执行中', succeeded: '成功', failed: '失败', cancelled: '已取消', 'not-run': '未执行', unknown: '结果未知', settled: '已结束' }

/** Read-only projections from the conversation ledger. Retrying storage never
 * resubmits a command or recreates a remote operation. */
export function OperationPanel(props: {
  records: Record<string, OperationRecord>
  connected: boolean
  request(type: string, values?: Record<string, unknown>): Promise<ClientReply>
  close(): void
}): React.ReactElement {
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState('')
  const request = async (type: string) => {
    setWaiting(true); setError('')
    try {
      const reply = await props.request(type)
      if (reply.error) setError(reply.error)
    }
    catch (err) { setError(err instanceof Error ? err.message : '读取操作记录失败') }
    finally { setWaiting(false) }
  }
  const rows = Object.values(props.records).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const pending = rows.some(row => row.persistence === 'pending')
  return h('section', { 'aria-label': '操作记录', 'data-workspace-view': 'operations', 'data-operation-panel': true, className: 'remote-chrome', style: { height: '100%', color: colors.text, padding: 12, overflow: 'auto', boxSizing: 'border-box' } },
    h('header', { style: { display: 'flex', alignItems: 'center', gap: 8 } }, h('strong', { style: { flex: 1 } }, '操作记录'),
      h('button', { style: button, disabled: waiting || !props.connected, onClick: () => request('operation-list') }, '刷新'),
      h('button', { style: button, onClick: props.close }, '返回终端')),
    pending ? h('p', { role: 'status', style: { color: colors.dangerText } }, '存在尚未保存的记录。', h('button', { style: button, disabled: waiting || !props.connected, onClick: () => request('operation-retry-persistence') }, '重试保存记录')) : null,
    error ? h('p', { role: 'alert', style: { color: colors.dangerText, overflowWrap: 'anywhere' } }, error) : null,
    !rows.length ? h('p', { style: { color: colors.muted } }, '当前工作空间尚无结构化操作记录') : null,
    ...rows.map(row => h('details', { key: row.id, style: { padding: '8px 0', borderBottom: `1px solid ${colors.border}`, overflowWrap: 'anywhere' } },
      h('summary', {}, `${row.purpose || row.kind} · ${labels[row.outcome || row.phase] || row.phase}${row.persistence === 'pending' ? ' · 待保存' : ''}`),
      h('p', {}, `目标 ${row.serviceId} · Shell ${row.generation} · ${row.createdAt}`),
      row.exitCode !== undefined && row.exitCode !== null ? h('p', {}, `退出码 ${row.exitCode}`) : null,
      row.reason ? h('p', {}, row.reason) : null,
      row.outcome === 'unknown' ? h('p', { style: { color: colors.dangerText } }, '操作可能已在远端产生效果，请先核实远端状态。') : null,
      h('small', { style: { color: colors.muted } }, `记录 ${row.id} · revision ${row.revision}`))))
}
