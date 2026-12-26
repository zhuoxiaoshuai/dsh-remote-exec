import React, { useEffect, useId, useRef } from 'react'
import { DIALOG_MAX_HEIGHT, DIALOG_WIDTH, DialogShell, useDialogMaxHeight } from './dialog-kit.ts'
import { FileKindIcon } from './icons/index.ts'
import { fileKind } from './file-kind.ts'
import { formatFileSize } from './file-format.ts'

const h = React.createElement

export interface FileConflictEntry {
  name: string
  type: 'file' | 'directory'
  remoteSize?: number
  localSize?: number
}

export interface FileConflictDialogProps {
  target: string
  conflicts: FileConflictEntry[]
  /** 上传冲突在远端目标；下载冲突在本地目标。默认上传以保持旧调用兼容。 */
  direction?: 'upload' | 'download'
  onCancel(): void
  onSkip(): void
  onReplace(): void
}

/** 同名冲突确认：替换两次 window.confirm；默认焦点在“跳过同名项继续”。 */
export function FileConflictDialog(p: FileConflictDialogProps): React.ReactElement {
  const titleId = useId()
  const skipRef = useRef<HTMLButtonElement>(null)
  const maxHeight = useDialogMaxHeight(DIALOG_MAX_HEIGHT)
  const download = p.direction === 'download'
  useEffect(() => {
    // DialogShell 会先把焦点放到关闭按钮；打开后把默认焦点落到安全选项。
    const timer = requestAnimationFrame(() => skipRef.current?.focus())
    return () => cancelAnimationFrame(timer)
  }, [])
  return h(DialogShell, {
    title: download ? '本地目录已有同名文件' : '目标目录已有同名文件', width: DIALOG_WIDTH, maxHeight, titleId,
    onClose: p.onCancel,
    footer: h(React.Fragment, {},
      h('div', { className: 're-dialog-foot-left' }),
      h('div', { className: 're-dialog-foot-actions' },
        h('button', { type: 'button', className: 're-btn', onClick: p.onCancel }, '取消'),
        h('button', { type: 'button', className: 're-btn re-btn-danger', onClick: p.onReplace }, download ? '覆盖并下载' : '覆盖并上传'),
        h('button', { ref: skipRef, type: 'button', className: 're-btn re-btn-tonal', onClick: p.onSkip }, '跳过同名项继续')
      )
    ),
  },
    h('p', { className: 're-conflict-lead' },
      download ? '本地目录 ' : null,
      h('code', { title: p.target }, p.target),
      ` 中已存在 ${p.conflicts.length} 个与所选同名的条目：`),
    h('div', { className: 're-conflict-list', role: 'list', 'aria-label': '同名条目' },
      ...p.conflicts.map(entry => h('div', { key: entry.name, className: 're-conflict-row', role: 'listitem' },
        h('span', { className: 're-conflict-icon' }, h(FileKindIcon, { kind: fileKind(entry), size: 16 })),
        h('span', { className: 're-conflict-name', title: entry.name }, entry.name),
        h('span', { className: 're-conflict-meta' },
          entry.type === 'directory'
            ? download ? '本地已有同名文件夹' : '远端已有同名文件夹'
            : download
              ? `本地 ${entry.localSize === undefined ? '—' : formatFileSize(entry.localSize)} · 远端 ${entry.remoteSize === undefined ? '—' : formatFileSize(entry.remoteSize)}`
              : `远端 ${entry.remoteSize === undefined ? '—' : formatFileSize(entry.remoteSize)} · 本地 ${entry.localSize === undefined ? '—' : formatFileSize(entry.localSize)}`)
      ))
    ),
    h('p', { className: 're-conflict-note' }, download
      ? '跳过会保留本地原内容，只下载其余文件；覆盖会用远端内容替换同名项。'
      : '跳过会保留远端原内容，只上传其余文件；覆盖会用本地内容替换同名项。')
  )
}