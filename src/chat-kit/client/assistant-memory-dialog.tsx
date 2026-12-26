import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { BookOpen, Trash2, X } from 'lucide-react'
import type { AssistantMemoryEntry } from '../shared/assistant-memory.ts'

/** 记忆弹层全部文案；插件可通过 `memory.texts` 覆盖需要的字段。 */
export interface AssistantMemoryDialogTexts {
  button: string
  buttonTitle: string
  dialogTitle: string
  close: string
  loading: string
  loadFailed: string
  saveFailed: string
  empty: string
  clearAll: string
  confirmClear: string
  cancel: string
  delete: string
  retry: string
}

export const DEFAULT_ASSISTANT_MEMORY_TEXTS: AssistantMemoryDialogTexts = {
  button: '记忆',
  buttonTitle: '查看和管理助手记忆',
  dialogTitle: '助手记忆',
  close: '关闭',
  loading: '正在读取记忆…',
  loadFailed: '读取助手记忆失败，请稍后重试。',
  saveFailed: '保存助手记忆失败，请稍后重试。',
  empty: '还没有记住任何内容',
  clearAll: '清空全部',
  confirmClear: '确认清空',
  cancel: '取消',
  delete: '删除',
  retry: '重试',
}

export interface AssistantMemoryDialogProps {
  /** GET 记忆列表端点，如 `/plugins/demo/assistant-memory`。 */
  listEndpoint: string
  /** POST 删除端点；不传时默认 `${listEndpoint}/forget`。 */
  forgetEndpoint?: string
  /** 文案覆盖；未传字段使用默认中文文案。 */
  texts?: Partial<AssistantMemoryDialogTexts>
}

function parseEntries(value: unknown): AssistantMemoryEntry[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter((item): item is AssistantMemoryEntry => {
    if (item === null || typeof item !== 'object') return false
    const entry = item as Record<string, unknown>
    return typeof entry.key === 'string' && typeof entry.text === 'string'
      && typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
      && typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)
  })
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

function formatUpdatedAt(timestamp: number): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

function isoTime(timestamp: number): string | undefined {
  const date = new Date(timestamp)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

async function readJson(response: Response): Promise<Record<string, unknown> | undefined> {
  const payload: unknown = await response.json().catch(() => undefined)
  return payload !== null && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : undefined
}

/**
 * 聊天面板头部的「记忆」入口：按钮 + 查看/单条删除/清空弹层。
 * 不依赖宿主其它控件；数据只走插件自己的同源接口，端点与文案由配置传入。
 */
export function AssistantMemoryAction(props: AssistantMemoryDialogProps): React.ReactElement {
  const { listEndpoint } = props
  const forgetEndpoint = props.forgetEndpoint ?? `${listEndpoint.replace(/\/+$/, '')}/forget`
  const messages = useMemo<AssistantMemoryDialogTexts>(
    () => ({ ...DEFAULT_ASSISTANT_MEMORY_TEXTS, ...props.texts }),
    [props.texts],
  )
  const [open, setOpen] = useState(false)
  const [entries, setEntries] = useState<AssistantMemoryEntry[] | undefined>(undefined)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<string | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  const [confirmingClear, setConfirmingClear] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(undefined)
    try {
      const response = await fetch(listEndpoint, { method: 'GET', credentials: 'same-origin', cache: 'no-store' })
      const payload = await readJson(response)
      const parsed = parseEntries(payload?.entries)
      if (!response.ok || parsed === undefined) {
        throw new Error(typeof payload?.error === 'string' && payload.error ? payload.error : messages.loadFailed)
      }
      setEntries(parsed)
    } catch (reason) {
      setError(errorText(reason, messages.loadFailed))
    } finally {
      setLoading(false)
    }
  }, [listEndpoint, messages.loadFailed])

  const openDialog = (): void => {
    setEntries(undefined)
    setError(undefined)
    setBusy(undefined)
    setConfirmingClear(false)
    setOpen(true)
  }

  const closeDialog = (): void => {
    setOpen(false)
    setConfirmingClear(false)
  }

  useEffect(() => {
    if (!open) return
    void load()
  }, [open, load])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [open])

  const mutate = async (body: { key: string } | { all: true }, pendingKey: string): Promise<void> => {
    if (busy !== undefined) return
    setBusy(pendingKey)
    setError(undefined)
    try {
      const response = await fetch(forgetEndpoint, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const payload = await readJson(response)
      const parsed = parseEntries(payload?.entries)
      if (!response.ok || payload?.ok !== true || parsed === undefined) {
        throw new Error(typeof payload?.error === 'string' && payload.error ? payload.error : messages.saveFailed)
      }
      setEntries(parsed)
      setConfirmingClear(false)
    } catch (reason) {
      setError(errorText(reason, messages.saveFailed))
    } finally {
      setBusy(undefined)
    }
  }

  const list = entries ?? []

  return <>
    <button type="button" className="plugin-chat-head-btn" onClick={openDialog} title={messages.buttonTitle} aria-label={messages.buttonTitle}>
      <BookOpen size={13} aria-hidden="true"/>{messages.button}
    </button>
    {open && <div className="assistant-memory-backdrop" role="presentation" onMouseDown={event => {
      if (event.target === event.currentTarget) closeDialog()
    }}>
      <section className="assistant-memory-dialog" role="dialog" aria-modal="true" aria-label={messages.dialogTitle}>
        <header className="assistant-memory-head">
          <div className="assistant-memory-title-wrap">
            <span className="assistant-memory-title-icon" aria-hidden="true"><BookOpen size={13}/></span>
            <h3>{messages.dialogTitle}</h3>
          </div>
          <div className="assistant-memory-head-actions">
            {list.length > 0 && (confirmingClear
              ? <>
                <button type="button" className="assistant-memory-clear assistant-memory-clear-confirm" onClick={() => { void mutate({ all: true }, '__all__') }} disabled={busy !== undefined}>
                  {messages.confirmClear}
                </button>
                <button type="button" className="assistant-memory-clear" onClick={() => setConfirmingClear(false)} disabled={busy !== undefined}>
                  {messages.cancel}
                </button>
              </>
              : <button type="button" className="assistant-memory-clear" onClick={() => setConfirmingClear(true)} disabled={busy !== undefined}>
                {messages.clearAll}
              </button>)}
            <button type="button" className="assistant-memory-close" onClick={closeDialog} title={messages.close} aria-label={messages.close}>
              <X size={14} aria-hidden="true"/>
            </button>
          </div>
        </header>
        <div className="assistant-memory-body">
          {error !== undefined && <div className="assistant-memory-error" role="alert">
            <span>{error}</span>
            <button type="button" onClick={() => { void load() }} disabled={loading}>{messages.retry}</button>
          </div>}
          {entries === undefined
            ? (loading && <div className="assistant-memory-state" role="status">{messages.loading}</div>)
            : entries.length === 0
              ? <div className="assistant-memory-empty">{messages.empty}</div>
              : <ul className="assistant-memory-list">
                {entries.map(entry => <li key={entry.key} className="assistant-memory-item">
                  <div className="assistant-memory-item-head">
                    <span className="assistant-memory-key">[{entry.key}]</span>
                    <time className="assistant-memory-time" dateTime={isoTime(entry.updatedAt)}>{formatUpdatedAt(entry.updatedAt)}</time>
                    <button
                      type="button"
                      className="assistant-memory-delete"
                      onClick={() => { void mutate({ key: entry.key }, entry.key) }}
                      disabled={busy !== undefined}
                      title={`${messages.delete} ${entry.key}`}
                      aria-label={`${messages.delete} ${entry.key}`}
                    >
                      <Trash2 size={12} aria-hidden="true"/>
                    </button>
                  </div>
                  <p className="assistant-memory-text">{entry.text}</p>
                </li>)}
              </ul>}
        </div>
      </section>
    </div>}
  </>
}