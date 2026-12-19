import React, { useEffect, useRef } from 'react'
import { MENU_BORDER, MENU_HEAD_HEIGHT, MENU_ITEM_HEIGHT, MENU_PADDING_Y, MENU_WIDTH, menuContentHeight, menuPlacement } from './dialog-kit.ts'
import { colors } from './ui.ts'
import { popoverKeyDown } from './connection-tree-popover.ts'
import { useDismissOnOutside } from './use-dismiss.ts'

const h = React.createElement

/** 右键菜单里的单个动作；不可用时仍展示，原因放进 title。 */
export interface TreeMenuItem {
  id: string
  label: string
  disabled?: boolean
  /** 不可用原因，同时作为 title 与 aria-description。 */
  title?: string
  run(): void
}

/** 菜单定位与作用对象：只作用于触发菜单的那一行，不读取多选集。 */
export interface TreeMenuState {
  x: number
  y: number
  /** 行名，作为菜单组头，明确作用对象。 */
  title: string
  trigger?: HTMLElement
  items: TreeMenuItem[]
}

/** 行菜单的可用性输入；作用对象始终是单行。 */
export interface RowMenuInput {
  folder: boolean
  writable: boolean
  connected: boolean
  depth: number
  childCount: number
  terminalCount: number
  active: boolean
  /** 该行对应的终端是否存在（来源失效时可能缺失）。 */
  hasRow: boolean
  /** 是否可编辑配置（SSH / Docker / 覆盖层）。 */
  editable: boolean
  /** SSH / Docker 记录可以克隆；覆盖层类型没有保存记录克隆。 */
  cloneable?: boolean
  maxDepth: number
  actions: {
    /** 在该分组内新建连接：直接打开统一的新建弹窗并预置目标分组。 */
    createConnection(): void
    /** 在该分组内就地新建子文件夹并命名。 */
    createFolder(): void
    rename(): void
    close(): void
    removeFolder(): void
    split(): void
    edit(): void
    clone?(): void
  }
}

/** 按行类型生成菜单项：两侧动作不混用，禁用项保留并说明原因。 */
export function buildRowMenu(input: RowMenuInput): TreeMenuItem[] {
  if (input.folder) {
    return [
      { id: 'newConnection', label: '新建连接', disabled: !input.connected, title: input.connected ? undefined : '连接服务不可用', run: input.actions.createConnection },
      { id: 'newFolder', label: '新建文件夹', disabled: !(input.writable && input.depth < input.maxDepth), title: input.depth >= input.maxDepth ? `分组最多 ${input.maxDepth + 1} 层` : input.writable ? undefined : '只读连接树', run: input.actions.createFolder },
      { id: 'rename', label: '重命名', disabled: !input.writable, title: input.writable ? undefined : '只读连接树', run: input.actions.rename },
      { id: 'close', label: '关闭分组终端', disabled: !(input.connected && input.terminalCount > 0), title: input.connected ? '分组内没有终端' : '连接服务不可用', run: input.actions.close },
      { id: 'delete', label: '删除文件夹', disabled: !input.writable, title: !input.writable ? '只读连接树' : input.childCount ? '默认只删分组，子项移到上一级' : undefined, run: input.actions.removeFolder },
    ]
  }
  return [
    { id: 'split', label: '分屏打开', disabled: !(input.hasRow && !input.active), title: !input.hasRow ? '来源暂不可用' : input.active ? '当前已是激活终端' : undefined, run: input.actions.split },
    { id: 'edit', label: '编辑连接', disabled: !input.editable, title: input.editable ? undefined : '该连接类型不支持编辑目标', run: input.actions.edit },
    ...(input.cloneable && input.actions.clone ? [{ id: 'clone', label: '克隆连接', disabled: !input.writable, title: input.writable ? undefined : '只读连接树', run: input.actions.clone }] : []),
    { id: 'rename', label: '重命名', disabled: !input.writable, title: input.writable ? undefined : '只读连接树', run: input.actions.rename },
    { id: 'disconnect', label: '断开连接', disabled: !(input.connected && input.hasRow), title: input.connected ? '连接未建立' : '连接服务不可用', run: input.actions.close },
  ]
}


/**
 * 行级操作菜单：固定定位，靠近指针/行并按边界翻转，不受抽屉滚动容器裁切。
 * 键盘规则：方向键/Home/End 移动，Enter 执行，Esc/Tab 关闭。
 */
export function TreeContextMenu(props: { state: TreeMenuState; onClose(): void }): React.ReactElement {
  const { state, onClose } = props
  const list = useRef<HTMLDivElement>(null)
  const viewport = typeof window === 'undefined' ? { width: 1024, height: 768 } : { width: window.innerWidth, height: window.innerHeight }
  const placement = menuPlacement({
    anchor: { top: state.y, bottom: state.y, left: state.x },
    container: viewport,
    preferredWidth: MENU_WIDTH,
    contentHeight: menuContentHeight(state.items.length),
  })
  const disabled = state.items.map(item => !!item.disabled)
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[data-tree-menu-item]:not(:disabled)')?.focus()
  }, [])
  useDismissOnOutside(list, true, onClose, { capture: true, scroll: 'any' })
  const restore = (): void => { onClose(); state.trigger?.focus() }
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const buttons = [...(list.current?.querySelectorAll<HTMLElement>('[data-tree-menu-item]') ?? [])]
    popoverKeyDown(event, buttons, document.activeElement, disabled, restore)
  }
  const choose = (item: TreeMenuItem): void => {
    if (item.disabled) return
    onClose()
    item.run()
  }
  return h('div', {
    ref: list,
    className: 'tree-context-menu',
    role: 'menu',
    'data-tree-menu': state.title,
    'aria-label': `${state.title} 操作`,
    onKeyDown,
    style: {
      position: 'fixed',
      left: placement.left,
      top: placement.top,
      bottom: placement.bottom,
      zIndex: 45,
      width: placement.width,
      maxHeight: placement.maxHeight,
      boxSizing: 'border-box',
      overflowY: 'auto',
      padding: `${MENU_PADDING_Y}px 0`,
      background: colors.panel,
      border: `${MENU_BORDER}px solid ${colors.border}`,
      borderRadius: 5,
      boxShadow: '0 8px 20px rgba(16,24,40,.08)',
    },
  },
    h('style', {}, `.tree-context-menu .tree-menu-item{position:relative}
.tree-context-menu .tree-menu-item:hover:not(:disabled)::before,.tree-context-menu .tree-menu-item:focus-visible::before{content:"";position:absolute;left:2px;top:5px;bottom:5px;width:2px;border-radius:1px;background:${colors.text}}
.tree-context-menu .tree-menu-item:hover:not(:disabled) .tree-menu-label,.tree-context-menu .tree-menu-item:focus-visible .tree-menu-label{font-weight:500}
.tree-context-menu .tree-menu-item:focus-visible{outline:1px solid ${colors.accent};outline-offset:-1px}
.tree-context-menu .tree-menu-item:disabled{cursor:not-allowed}
body[data-ds-dark-theme] .tree-context-menu{box-shadow:0 10px 24px rgba(0,0,0,.45)}`),
    h('div', { style: { height: MENU_HEAD_HEIGHT, padding: '0 10px', marginBottom: 1, fontSize: 11, letterSpacing: '.08em', color: colors.muted, borderBottom: `1px solid ${colors.border}`, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, state.title),
    ...state.items.map(item => h('button', {
      key: item.id,
      type: 'button',
      role: 'menuitem',
      className: 'tree-menu-item',
      'data-tree-menu-item': item.id,
      disabled: !!item.disabled,
      title: item.title ?? item.label,
      style: {
        display: 'flex',
        alignItems: 'center',
        width: '100%',
        height: MENU_ITEM_HEIGHT,
        padding: '0 10px',
        border: 0,
        background: 'transparent',
        color: colors.text,
        fontSize: 12,
        lineHeight: '12px',
        textAlign: 'left',
        whiteSpace: 'nowrap',
        cursor: item.disabled ? 'not-allowed' : 'pointer',
        opacity: item.disabled ? 0.45 : 1,
      },
      onClick: () => choose(item),
    }, h('span', { className: 'tree-menu-label' }, item.label))),
  )
}
