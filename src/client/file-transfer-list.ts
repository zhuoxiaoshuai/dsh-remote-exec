import React, { useEffect, useRef, useState } from 'react'
import type { FileTask as Task, FileTaskItem as TaskItem } from '../files/contracts.ts'
import { FileGlyph } from './files-icons.ts'
import { fileErrorSummary, parseFileError } from './file-errors.ts'
import { formatFileSize } from './file-format.ts'

const h = React.createElement

export type TransferFilter = 'all' | 'active' | 'failed' | 'done'

export interface PendingUpload {
  key: string
  targetPath: string
  phase: 'preparing' | 'failed'
  /** 缺省为上传；下载待处理行仍复用同一列表。 */
  direction?: 'upload' | 'download'
  error?: string
}

export interface TransferTaskMeta {
  direction: 'upload' | 'download' | 'other'
  /** 目标目录：上传为远端目录，下载为本地目录。 */
  target?: string
  /** 来源：上传为本地来源目录，下载为远端来源。 */
  source?: string
  /** 上传清单路径 -> 本地来源显示路径。 */
  sources?: Record<string, string>
  localRootName?: string
}

export interface FileTransferListProps {
  tasks: Task[]
  pending: PendingUpload[]
  meta: Record<string, TransferTaskMeta>
  cancelling: Record<string, true>
  loadingMore: Record<string, true>
  detailsError: Record<string, string>
  /** 打开目标目录可用性（连接断开或能力不可用时禁用）。 */
  canOpenTarget: boolean
  openTargetDisabledReason?: string
  retryBlockedReason?(task: Task): string | undefined
  onCancelTask(taskId: string): void
  onRetryTask(task: Task): void
  onDismissTask(taskId: string): void
  onRetryPending(key: string): void
  onDismissPending(key: string): void
  onCancelPending(key: string): void
  onClearSettled(): void
  onLoadMore(task: Task): void
  onOpenTarget(path: string): void
}

export function isTaskAbnormal(task: Pick<Task, 'outcome' | 'items'>): boolean {
  return task.outcome === 'failed' || task.outcome === 'unknown' || task.items.some(item => item.status === 'failed' || item.status === 'unknown')
}

export function transferCounts(tasks: Task[], pending: PendingUpload[]): Record<TransferFilter, number> {
  const settled = (task: Task): boolean => task.phase === 'settled'
  return {
    all: tasks.length + pending.length,
    active: tasks.filter(task => task.phase !== 'settled').length + pending.filter(row => row.phase === 'preparing').length,
    failed: tasks.filter(isTaskAbnormal).length + pending.filter(row => row.phase === 'failed').length,
    done: tasks.filter(settled).length,
  }
}

export function canClearSettledTask(task: Pick<Task, 'phase' | 'outcome'>): boolean {
  return task.phase === 'settled' && task.outcome !== 'failed' && task.outcome !== 'unknown'
}

export function filterTransferRows(tasks: Task[], pending: PendingUpload[], filter: TransferFilter): { tasks: Task[]; pending: PendingUpload[] } {
  if (filter === 'all') return { tasks, pending }
  if (filter === 'active') {
    return { tasks: tasks.filter(task => task.phase !== 'settled'), pending: pending.filter(row => row.phase === 'preparing') }
  }
  if (filter === 'failed') {
    return { tasks: tasks.filter(isTaskAbnormal), pending: pending.filter(row => row.phase === 'failed') }
  }
  return { tasks: tasks.filter(task => task.phase === 'settled'), pending: [] }
}

/** 客户端无法满足重试约束时的禁用原因：沿用服务端 retry 的 FILE_RETRY_UNSAFE / 截断口径。 */
export function baseRetryBlockReason(task: Task): string | undefined {
  if (task.phase !== 'settled') return '任务尚未结束'
  if (task.outcome !== 'failed') return '任务没有可重试的失败项'
  if (task.items.some(item => item.status === 'unknown')) return '结果未知，不能直接重试'
  if (task.itemsTruncated === true) return '任务条目未完整返回，需要重新发起'
  if (!task.items.some(item => item.status === 'failed')) return '没有可重试的失败项'
  return undefined
}

export function taskDirection(task: Pick<Task, 'request'>, meta?: TransferTaskMeta): 'upload' | 'download' | 'other' {
  if (meta?.direction) return meta.direction
  if (task.request?.action === 'prepareUpload') return 'upload'
  if (task.request?.action === 'prepareDownload' || task.request?.action === 'prepareDownloadSet') return 'download'
  return 'other'
}

function relativeTo(base: string | undefined, path: string): string | undefined {
  if (!base) return undefined
  const directory = base.replace(/\/+$/, '')
  if (!directory) return path.replace(/^\/+/, '') || undefined
  if (path === directory) return ''
  return path.startsWith(`${directory}/`) ? path.slice(directory.length + 1) : undefined
}

export function transferItemName(task: Pick<Task, 'request' | 'items'>, item: Pick<TaskItem, 'path'>, meta?: TransferTaskMeta): string {
  const direction = taskDirection(task, meta)
  if (direction === 'upload') {
    const relative = relativeTo(meta?.target ?? task.request?.path, item.path)
    if (relative) return relative
  }
  if (direction === 'download') return item.path.split('/').filter(Boolean).at(-1) ?? item.path
  return item.path
}

function parentPath(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  const index = trimmed.lastIndexOf('/')
  return index <= 0 ? '/' : trimmed.slice(0, index)
}

function joinSource(base: string, relative: string): string {
  const trimmed = base.replace(/[\\/]+$/, '')
  const separator = trimmed.includes('\\') ? '\\' : '/'
  return `${trimmed}${separator}${relative.split('/').join(separator)}`
}

function taskOutcomeLabel(task: Task): string {
  if (task.phase !== 'settled') {
    return ({ queued: '等待执行', checking: '正在检查', awaitingApproval: '等待审批', running: '执行中' } as Record<string, string>)[task.phase] ?? task.phase
  }
  return ({ succeeded: '已完成', failed: '失败', cancelled: '已取消', 'not-run': '未执行', unknown: '结果未知' } as Record<string, string>)[task.outcome ?? ''] ?? '已结束'
}

function taskTaskTitle(task: Task, meta: TransferTaskMeta): React.ReactNode {
  const direction = taskDirection(task, meta)
  if (direction === 'upload') {
    const target = meta.target ?? task.request?.path ?? parentPath(task.items[0]?.path ?? '/')
    return h(React.Fragment, {}, '上传到 ', h('code', { title: target }, target))
  }
  if (direction === 'download') {
    if (meta.target) return h(React.Fragment, {}, '下载到 ', h('code', { title: meta.target }, meta.target))
    const source = meta.source ?? task.request?.path ?? task.items[0]?.path ?? '—'
    return h(React.Fragment, {}, '下载 ', h('code', { title: source }, source), ' 到本地')
  }
  const action = task.request?.action
  const label = action === 'delete' ? '删除条目' : action === 'saveText' ? '保存文件' : '文件任务'
  const path = task.request?.path
  return h(React.Fragment, {}, label, path ? h(React.Fragment, {}, ' ', h('code', { title: path }, path)) : null)
}

function itemStatusText(task: Task, item: TaskItem): string {
  switch (item.status) {
    case 'failed': return `失败：${fileErrorSummary(item.error ?? '文件传输失败')}`
    case 'unknown': return '结果未知，请先核验'
    case 'succeeded': return '已完成'
    case 'skipped': return '已跳过'
    case 'cancelled': return '已取消'
    case 'running': return '传输中'
    default: return task.phase === 'awaitingApproval' ? '等待授权' : '等待中'
  }
}

function isItemDetailWorthy(item: TaskItem): boolean {
  return item.status === 'failed' || item.status === 'unknown'
}

/** 底部传输列表：任务进度、逐项状态、异常原文与重试入口集中在固定 150px 区域。 */
export function FileTransferList(p: FileTransferListProps): React.ReactElement {
  const [filter, setFilter] = useState<TransferFilter>('all')
  const [collapsed, setCollapsed] = useState(false)
  const [taskOpen, setTaskOpen] = useState<Record<string, boolean>>({})
  const [itemOpen, setItemOpen] = useState<Record<string, boolean>>({})
  const [copied, setCopied] = useState<{ key: string; ok: boolean }>()
  const copyTimer = useRef<ReturnType<typeof setTimeout>>()
  const seenActive = useRef(new Set<string>())

  useEffect(() => () => clearTimeout(copyTimer.current), [])
  // 新任务开始自动展开传输列表，但不抢焦点。
  useEffect(() => {
    const keys = [
      ...p.pending.filter(row => row.phase === 'preparing').map(row => `p:${row.key}`),
      ...p.tasks.filter(task => task.phase !== 'settled').map(task => `t:${task.id}`),
    ]
    const fresh = keys.some(key => !seenActive.current.has(key))
    for (const key of keys) seenActive.current.add(key)
    if (fresh && collapsed) setCollapsed(false)
  }, [p.pending, p.tasks, collapsed])

  const counts = transferCounts(p.tasks, p.pending)
  const visible = filterTransferRows(p.tasks, p.pending, filter)
  const canClear = p.tasks.some(canClearSettledTask)
  const copyText = (key: string, text: string): void => {
    clearTimeout(copyTimer.current)
    const finish = (ok: boolean): void => {
      setCopied({ key, ok })
      copyTimer.current = setTimeout(() => setCopied(current => current?.key === key ? undefined : current), 1800)
    }
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) { finish(false); return }
    void navigator.clipboard.writeText(text).then(() => finish(true)).catch(() => finish(false))
  }
  const copiedStatus = (key: string): React.ReactNode => copied?.key === key
    ? h('span', { role: 'status', className: copied.ok ? 're-copy-ok' : 're-copy-fail' }, copied.ok ? '已复制' : '复制失败')
    : null

  if (counts.all === 0) {
    return h('section', { className: 're-transfer re-transfer-minimal', 'aria-label': '传输列表' },
      h('b', null, '传输列表'), h('span', null, '暂无传输任务'))
  }
  if (collapsed) {
    const summary = [
      counts.active ? `进行中 ${counts.active}` : '',
      counts.failed ? `异常 ${counts.failed}` : '',
      counts.done ? `共 ${counts.all} 项` : '',
    ].filter(Boolean).join(' · ')
    return h('section', { className: 're-transfer re-transfer-minimal', 'aria-label': '传输列表' },
      h('button', { type: 'button', className: 're-transfer-expand', 'aria-label': '展开传输列表', onClick: () => setCollapsed(false) },
        h('b', null, '传输列表'), h('span', null, summary), h(FileGlyph, { name: 'chevronDown', size: 12, style: { transform: 'rotate(180deg)' } })
      )
    )
  }

  const tabs: Array<{ key: TransferFilter; label: string }> = [
    { key: 'all', label: '全部' },
    { key: 'active', label: '进行中' },
    { key: 'failed', label: '异常' },
    { key: 'done', label: '已完成' },
  ]

  const renderPending = (row: PendingUpload): React.ReactElement => {
    const failed = row.phase === 'failed'
    const raw = row.error ?? ''
    const parsed = parseFileError(row.error)
    const download = row.direction === 'download'
    return h('div', { key: `pending:${row.key}`, className: 're-task re-pending', 'data-task-kind': 'pending' },
      h('div', { className: 're-task-line' },
        h('span', { className: `re-task-kind ${download ? 're-kind-down' : 're-kind-up'}` }, h(FileGlyph, { name: download ? 'download' : 'arrowUp', size: 12 })),
        h('span', { className: 're-task-title' }, download ? '下载到 ' : '上传到 ', h('code', { title: row.targetPath }, row.targetPath)),
        h('span', { className: 're-spacer' }),
        failed
          ? h('span', { className: 're-state-danger', title: raw }, h(FileGlyph, { name: 'x', size: 12 }), fileErrorSummary(raw || '发起失败'))
          : h('span', { className: 're-state-accent' }, h('span', { className: 're-spin-dot' }), '准备中'),
        failed
          ? h('button', { type: 'button', className: 're-mini-btn danger', onClick: () => p.onRetryPending(row.key) }, '重试')
          : null,
        failed
          ? h('button', { type: 'button', className: 're-mini-btn ghost', onClick: () => p.onDismissPending(row.key) }, '关闭')
          : h('button', { type: 'button', className: 're-mini-btn', onClick: () => p.onCancelPending(row.key) }, '取消')
      ),
      failed ? h('div', { className: 're-item-detail re-pending-detail' },
        h('div', { className: 're-detail-line' },
          parsed.code ? h('span', { className: 're-code-chip' }, parsed.code) : null,
          h('span', { className: 're-detail-raw', title: raw }, parsed.body),
          h('span', { className: 're-spacer' }),
          h('button', { type: 'button', className: 're-link-btn', onClick: () => copyText(`pending:${row.key}`, raw) }, '复制错误'),
          copiedStatus(`pending:${row.key}`)
        )
      ) : null
    )
  }

  const renderTask = (task: Task): React.ReactElement => {
    const meta = p.meta[task.id] ?? { direction: taskDirection(task, undefined) }
    const direction = taskDirection(task, meta)
    const abnormal = isTaskAbnormal(task)
    const settled = task.phase === 'settled'
    const expanded = taskOpen[task.id] ?? (task.phase !== 'settled' || task.outcome === 'failed' || task.outcome === 'unknown')
    const progress = task.total > 0 ? Math.min(100, Math.round((task.bytes / task.total) * 100)) : (task.phase === 'settled' && task.outcome === 'succeeded' ? 100 : 0)
    const retryReason = settled && task.outcome === 'failed' ? (baseRetryBlockReason(task) ?? p.retryBlockedReason?.(task)) : undefined
    const settledLabel = taskOutcomeLabel(task)
    const total = task.totalItems ?? task.items.length
    const stateClass = task.outcome === 'succeeded' && settled ? 're-state-ok' : abnormal ? 're-state-danger' : task.outcome === 'cancelled' ? 're-state-muted' : 're-state-accent'
    const shownItems = task.items.filter(item => item.type === 'file' || item.status === 'failed' || item.status === 'unknown')
    const canPage = !task.itemsTruncated && total > task.items.length
    return h('div', { key: `task:${task.id}`, className: 're-task', 'data-task-kind': direction, 'data-expanded': expanded ? 'true' : 'false' },
      h('div', { className: 're-task-line' },
        h('button', {
          type: 'button', className: 're-task-toggle', 'aria-label': expanded ? '收起明细' : '展开明细', 'aria-expanded': expanded,
          title: expanded ? '收起明细' : '展开明细', onClick: () => setTaskOpen(current => ({ ...current, [task.id]: !expanded })),
        }, h(FileGlyph, { name: 'chevronRight', size: 12 })),
        h('span', { className: `re-task-kind ${direction === 'upload' ? 're-kind-up' : direction === 'download' ? 're-kind-down' : 're-kind-other'}` },
          h(FileGlyph, { name: direction === 'upload' ? 'arrowUp' : direction === 'download' ? 'download' : 'server', size: 12 })),
        h('span', { className: 're-task-title' }, taskTaskTitle(task, meta)),
        h('span', { className: 're-spacer' }),
        !settled && task.phase === 'running'
          ? h(React.Fragment, {},
            h('span', { className: 're-task-bar', role: 'progressbar', 'aria-label': '任务进度', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': progress }, h('i', { style: { width: `${progress}%` } })),
            h('span', { className: 're-task-pct' }, `${progress}%`)
          )
          : !settled
            ? h('span', { className: 're-state-accent' }, settledLabel)
            : h('span', { className: `${stateClass}` },
              abnormal ? h(FileGlyph, { name: 'x', size: 12 }) : task.outcome === 'succeeded' ? h(FileGlyph, { name: 'check', size: 12 }) : null,
              settledLabel),
        !settled
          ? h('button', {
              type: 'button', className: 're-mini-btn', disabled: !!p.cancelling[task.id],
              onClick: () => p.onCancelTask(task.id),
            }, p.cancelling[task.id] ? '正在取消…' : '取消')
          : null,
        settled && task.outcome === 'failed'
          ? h('button', {
              type: 'button', className: 're-mini-btn danger', disabled: !!retryReason, title: retryReason,
              onClick: () => { if (!retryReason) p.onRetryTask(task) },
            }, '重试失败项')
          : null,
        settled
          ? h('button', { type: 'button', className: 're-mini-btn ghost', onClick: () => p.onDismissTask(task.id) }, '关闭')
          : null
      ),
      expanded ? h('div', { className: 're-items' },
        ...shownItems.map(item => {
          const itemKey = `${task.id}:${item.path}`
          const status = item.status
          const failing = isItemDetailWorthy(item)
          const defaultDetail = failing && (filter === 'failed' || (settled && abnormal))
          const detailOpen = itemOpen[itemKey] ?? defaultDetail
          const retryTitle = status === 'unknown' ? '结果未知，不能直接重试' : retryReason ?? '重试失败项'
          const raw = item.error ?? (status === 'unknown' ? '结果未知，请先核验' : '')
          const parsed = parseFileError(item.error)
          const sizeText = item.type === 'directory'
            ? '—'
            : status === 'running'
              ? `${formatFileSize(item.bytes)} / ${formatFileSize(item.total)}`
              : formatFileSize(item.total)
          const relativeSource = direction === 'upload' ? relativeTo(meta.target, item.path) : undefined
          const itemSource = direction === 'upload'
            ? meta.sources?.[item.path] ?? (relativeSource && meta.source ? joinSource(meta.source, relativeSource) : relativeSource)
            : undefined
          const itemProgress = item.total > 0 ? Math.min(100, Math.round((item.bytes / item.total) * 100)) : 0
          return h(React.Fragment, { key: itemKey },
            h('div', { className: 're-titem', 'data-status': status },
              h('span', { className: 're-ti-icon' },
                status === 'running'
                  ? h('span', { className: 're-spin-dot', 'aria-hidden': true })
                  : h(FileGlyph, { name: status === 'succeeded' || status === 'skipped' ? 'check' : status === 'failed' || status === 'unknown' || status === 'cancelled' ? 'x' : 'alert', size: 12 })
              ),
              h('span', { className: 're-ti-name', title: item.path }, transferItemName(task, item, meta)),
              h('span', { className: 're-ti-size' }, sizeText),
              h('span', { className: 're-ti-status' },
                status === 'running'
                  ? h('span', { className: 're-ti-progress' },
                      h('span', { className: 're-state-accent' }, '传输中'),
                      h('span', { className: 're-ti-bar' }, h('i', { style: { width: `${itemProgress}%` } })),
                      h('span', { className: 're-task-pct' }, `${itemProgress}%`)
                    )
                  : h('span', {
                      className: status === 'succeeded' ? 're-state-ok' : failing ? 're-state-danger' : 're-state-muted',
                      title: item.error ?? undefined,
                    }, itemStatusText(task, item))
              ),
              h('span', { className: 're-ti-actions' },
                failing
                  ? h('button', {
                      type: 'button', className: 're-mini-btn danger',
                      disabled: status === 'unknown' || !!retryReason, title: retryTitle,
                      onClick: () => { if (status !== 'unknown' && !retryReason) p.onRetryTask(task) },
                    }, '重试')
                  : null,
                failing
                  ? h('button', {
                      type: 'button', className: 're-link-btn', 'aria-expanded': detailOpen, 'aria-label': detailOpen ? '收起详情' : `详情 ${item.path}`,
                      onClick: () => setItemOpen(current => ({ ...current, [itemKey]: !detailOpen })),
                    }, detailOpen ? '收起' : '详情')
                  : null
              )
            ),
            detailOpen ? h('div', { className: 're-item-detail' },
              h('div', { className: 're-detail-line' },
                parsed.code ? h('span', { className: 're-code-chip' }, parsed.code) : null,
                h('span', { className: 're-detail-raw', title: raw }, parsed.body),
                h('span', { className: 're-spacer' }),
                h('button', { type: 'button', className: 're-link-btn', onClick: () => copyText(itemKey, raw) }, '复制错误'),
                copiedStatus(itemKey),
                direction === 'upload'
                  ? h('button', {
                      type: 'button', className: 're-link-btn', disabled: !p.canOpenTarget || !meta.target,
                      title: !p.canOpenTarget ? p.openTargetDisabledReason : !meta.target ? '目标目录未知' : `打开 ${parentPath(item.path)}`,
                      onClick: () => p.onOpenTarget(parentPath(item.path)),
                    }, '打开目标目录')
                  : null
              ),
              h('div', { className: 're-detail-target' },
                direction === 'upload'
                  ? h(React.Fragment, {}, '目标 ', h('code', { title: item.path }, item.path),
                      itemSource ? h(React.Fragment, {}, ' · 来源 ', h('code', { title: itemSource }, itemSource)) : null)
                  : direction === 'download'
                    ? h(React.Fragment, {}, '来源 ', h('code', { title: item.path }, item.path),
                        ' · 本地 ', h('code', { title: meta.target ?? '' }, meta.target ?? '—'))
                    : h(React.Fragment, {}, '路径 ', h('code', { title: item.path }, item.path))
              )
            ) : null
          )
        }),
        task.itemsTruncated && total > task.items.length
          ? h('div', { className: 're-items-note' }, `其余 ${total - task.items.length} 个条目未保留，无法继续加载`)
          : null,
        canPage
          ? h('button', {
              type: 'button', className: 're-load-more', disabled: !!p.loadingMore[task.id],
              onClick: () => p.onLoadMore(task),
            }, p.loadingMore[task.id] ? '加载中…' : `加载更多（${task.items.length}/${total}）`)
          : null,
        p.detailsError[task.id] ? h('div', { className: 're-items-note re-items-error', role: 'alert' }, p.detailsError[task.id]) : null
      ) : null
    )
  }

  return h('section', { className: 're-transfer', 'aria-label': '传输列表' },
    h('div', { className: 're-transfer-head' },
      h('span', { className: 're-transfer-title' }, '传输列表'),
      h('div', { className: 're-filter-tabs', role: 'tablist', 'aria-label': '传输筛选' },
        ...tabs.map(tab => h('button', {
          key: tab.key, type: 'button', role: 'tab', className: 're-ftab', 'data-danger': tab.key === 'failed' ? 'true' : undefined,
          'aria-selected': filter === tab.key, 'data-active': filter === tab.key ? 'true' : undefined,
          onClick: () => setFilter(tab.key),
        }, `${tab.label} `, h('i', null, counts[tab.key])))
      ),
      h('div', { className: 're-transfer-actions' },
        h('button', { type: 'button', className: 're-link-btn re-clear-done', disabled: !canClear, onClick: p.onClearSettled }, '清空已完成'),
        h('button', { type: 'button', className: 're-collapse-btn', 'aria-label': '收起传输列表', title: '收起传输列表', onClick: () => setCollapsed(true) },
          '收起', h(FileGlyph, { name: 'chevronDown', size: 12 }))
      )
    ),
    h('div', { className: 're-transfer-body' },
      ...visible.pending.map(renderPending),
      ...visible.tasks.map(renderTask),
      !visible.pending.length && !visible.tasks.length
        ? h('div', { className: 're-transfer-empty' }, '暂无相关任务')
        : null
    )
  )
}