import React, { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { TreeNode } from '../workspace/connection-tree.ts'
import { CONFIRM_DIALOG_WIDTH, DialogShell } from './dialog-kit.ts'
import { colors } from './ui.ts'

const h = React.createElement

export interface FolderDeleteImpact {
  folders: number
  connections: number
}

/** 统计分组子树：只数「会一起消失」的对象，用于确认框写清影响面。 */
export function folderDeleteImpact(node: TreeNode): FolderDeleteImpact {
  const impact: FolderDeleteImpact = { folders: 0, connections: 0 }
  const walk = (current: TreeNode): void => {
    if (current.kind !== 'folder') { impact.connections += 1; return }
    for (const child of current.children) {
      if (child.kind === 'folder') { impact.folders += 1; walk(child) }
      else impact.connections += 1
    }
  }
  walk(node)
  return impact
}

export interface FolderDeleteDialogProps {
  name: string
  impact: FolderDeleteImpact
  /** choose：两种删除方式；confirm：连同子项的二次确认。 */
  stage: 'choose' | 'confirm'
  /**
   * 挂载宿主：抽屉位于窄侧栏内，遮罩层若留在面板里只能撑到面板宽度。
   * 传入 Remote Shell 根节点后，弹窗与其它确认框一样在整个面板内居中。
   */
  host?: HTMLElement | null
  onCancel(): void
  onOnly(): void
  onAll(): void
  onConfirmAll(): void
}

/** 正文段落与其它确认框同一档字号与行高。 */
const bodyText: React.CSSProperties = { margin: 0, fontSize: 12, lineHeight: 1.6, overflowWrap: 'anywhere' }
const bodyMuted: React.CSSProperties = { ...bodyText, color: colors.muted }
const bodyDanger: React.CSSProperties = { ...bodyText, color: colors.dangerText }

/** 底栏动作按钮：quiet 文字、tonal 浅底、danger 危险实底，与其它确认框共用同一套按钮规格。 */
function footAction(kind: string, label: string, tone: 'quiet' | 'tonal' | 'danger', onClick: () => void): React.ReactElement {
  const className = tone === 'danger' ? 're-btn-solid re-btn-danger' : tone === 'tonal' ? 're-btn re-btn-tonal' : 're-btn'
  return h('button', { type: 'button', 'data-delete-action': kind, className, onClick }, label)
}

/**
 * 删除分组确认框：默认不丢数据，危险选项必须经过第二次确认。
 * 两步都走 dialog-kit 的浮动壳，正文与底栏结构同「删除连接记录」一致。
 */
export function FolderDeleteDialog(p: FolderDeleteDialogProps): React.ReactElement {
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // 变化阶段后把焦点放回底栏第一个动作：choose 是「取消」，confirm 是「返回」。
    body.current?.closest('.re-dialog')?.querySelector<HTMLElement>('[data-delete-action]')?.focus()
  }, [p.stage])
  const scope = `包含 ${p.impact.folders} 个子文件夹、${p.impact.connections} 个连接。`
  const footer = h(React.Fragment, {},
    h('div', { className: 're-dialog-foot-left' }),
    h('div', { className: 're-dialog-foot-actions' },
      p.stage === 'choose'
        ? h(React.Fragment, {},
          footAction('cancel', '取消', 'tonal', p.onCancel),
          footAction('only', '只删分组', 'quiet', p.onOnly),
          footAction('all', '连同子项删除', 'danger', p.onAll))
        : h(React.Fragment, {},
          footAction('back', '返回', 'tonal', p.onCancel),
          footAction('confirm-all', '确认删除全部', 'danger', p.onConfirmAll))))
  const dialog = h(DialogShell, {
    title: p.stage === 'choose' ? `删除文件夹「${p.name}」` : '再次确认：连同子项删除',
    titleId: 'remote-folder-delete-title',
    width: CONFIRM_DIALOG_WIDTH,
    shell: 'floating',
    onClose: p.onCancel,
    footer,
  },
  h('div', {
    ref: body,
    'data-folder-delete': true,
    'data-delete-stage': p.stage,
    style: { display: 'flex', flexDirection: 'column', gap: 8 },
  },
    p.stage === 'choose' ? h(React.Fragment, {},
      p.impact.folders + p.impact.connections > 0 ? h('p', { style: bodyText }, scope) : null,
      h('p', { style: bodyMuted }, '只删分组，子项移到上一级：子文件夹与连接记录都保留，只移除当前分组。'),
      h('p', { style: bodyMuted }, `连同子项一起删除：子文件夹会一起消失，${p.impact.connections} 条连接记录也会删除；正在运行的终端不受影响，但记录无法恢复。`))
      : h(React.Fragment, {},
        h('p', { style: bodyText }, `将永久删除「${p.name}」及 ${p.impact.folders} 个子文件夹、${p.impact.connections} 条连接记录。`),
        h('p', { style: bodyDanger }, '此操作无法撤销；正在运行的终端不受影响。'))))
  return p.host ? createPortal(dialog, p.host) : dialog
}
