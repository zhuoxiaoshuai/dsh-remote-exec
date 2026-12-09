import React, { useEffect, useId, useRef, useState } from 'react'
import { useDialogFocus } from './ui.ts'
import { useDismissOnOutside } from './use-dismiss.ts'
import { DIALOG_TOP_ANCHOR_OFFSET, FORM_COLUMNS, menuContentHeight, menuPlacement, scrollEdges, useDialogMaxHeight, type MenuPlacement, type ScrollEdges } from './dialog-metrics.ts'
export * from './dialog-metrics.ts'

const h = React.createElement


/** 服务端渲染测试里没有布局，改用 useEffect 避免 useLayoutEffect 的告警。 */
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? React.useEffect : React.useLayoutEffect

interface DialogShellProps {
  title: string
  meta?: string
  width: number
  maxHeight?: number
  titleId: string
  busy?: boolean
  /** 默认就是浮壳；保留该属性只为显式声明，避免再落回旧壳。 */
  shell?: 'floating'
  onClose(): void
  onKeyDown?(event: React.KeyboardEvent): void
  /** 确认框可以没有底栏；不传时整条 footer 不渲染。 */
  footer?: React.ReactNode
  /** 顶部锚定：上边缘固定，高度变化只向下伸展；缺省保持垂直居中。 */
  align?: 'center' | 'top'
  children?: React.ReactNode
}

/** 标题区 38 / 唯一滚动的内容区 / 固定底栏；三个弹窗共用。 */
export function DialogShell(p: DialogShellProps): React.ReactElement {
  const modal = useDialogFocus(p.onClose, p.busy)
  const bodyRef = React.useRef<HTMLDivElement>(null)
  /** 居中在容器与弹窗高度奇偶不同时落在 .5px；记录需要反向微移的像素。 */
  const [nudge, setNudge] = React.useState(0)
  const [edges, setEdges] = React.useState<ScrollEdges>({ top: false, bottom: false })
  const syncEdges = () => {
    const body = bodyRef.current
    if (!body) return
    const next = scrollEdges(body.scrollTop, body.scrollHeight, body.clientHeight)
    setEdges(current => current.top === next.top && current.bottom === next.bottom ? current : next)
  }
  // 每次渲染后按实际布局校正渐隐；切换认证方式、展开跳板都会改变内容高度。
  useIsomorphicLayoutEffect(syncEdges)
  // 同样在每次布局后把弹窗位置校回整设备像素，避免居中后的文字发虚。
  useIsomorphicLayoutEffect(() => {
    // 焦点陷阱占用弹窗的 ref，这里从内容区向上找外壳，避免覆盖 modal.ref。
    const node = bodyRef.current?.closest<HTMLElement>('.re-dialog')
    if (!node) return
    const ratio = window.devicePixelRatio || 1
    const base = (node.getBoundingClientRect().top - nudge) * ratio
    const fraction = base - Math.round(base)
    const next = Math.abs(fraction) > 0.01 ? -fraction / ratio : 0
    if (next !== nudge) setNudge(next)
  })
  return h('div', {
    className: 're-dialog-overlay',
    // 顶部锚定只覆盖垂直对齐：place-items 简写必须写成 'start center'，单写 'start' 会连水平也左对齐。
    style: p.align === 'top' ? { placeItems: 'start center', paddingTop: DIALOG_TOP_ANCHOR_OFFSET } : undefined,
  },
    h('div', {
      ...modal,
      className: 're-dialog',
      'data-shell': p.shell ?? 'floating',
      role: 'dialog',
      'aria-modal': false,
      'aria-labelledby': p.titleId,
      style: { maxWidth: p.width, maxHeight: p.maxHeight ? `min(${p.maxHeight}px, 100%)` : undefined, position: 'relative', top: nudge || undefined },
      onKeyDown: (event: React.KeyboardEvent) => { modal.onKeyDown(event); p.onKeyDown?.(event) },
    },
      h('header', { className: 're-dialog-head' },
        h('strong', { id: p.titleId, className: 're-dialog-title' }, p.title),
        p.meta ? h('span', { className: 're-dialog-meta' }, p.meta) : null,
        h('button', { type: 'button', className: 're-dialog-close', 'aria-label': '关闭', title: '关闭', disabled: p.busy, onClick: p.onClose }, h(IconClose))),
      h('div', { className: 're-dialog-body-wrap' },
        h('div', { className: 're-dialog-body', ref: bodyRef, onScroll: syncEdges }, p.children),
        edges.top ? h('div', { className: 're-dialog-fade', 'data-edge': 'top', 'aria-hidden': true }) : null,
        edges.bottom ? h('div', { className: 're-dialog-fade', 'data-edge': 'bottom', 'aria-hidden': true }) : null),
      p.footer ? h('footer', { className: 're-dialog-foot' }, p.footer) : null))
}

/**
 * 分组卡片。传 open 时组头变成折叠按钮：收起只留组名、摘要和朝向箭头，子项不渲染；
 * 不传 open 则保持原来的静态组头。折叠不使用动画，间距由 CSS 收口。
 */
export function FieldGroup(p: {
  name: string
  action?: React.ReactNode
  open?: boolean
  onToggle?(): void
  summary?: React.ReactNode
  children?: React.ReactNode
}): React.ReactElement {
  const collapsible = p.open !== undefined
  const head = collapsible
    ? h('div', { className: 're-group-head' },
      h('button', {
        type: 'button', className: 're-group-toggle', 'aria-expanded': p.open,
        onClick: p.onToggle,
      },
        p.name,
        p.summary ? h('span', { className: 're-group-summary' }, p.summary) : null,
        h('span', { className: 're-group-chevron' }, h(IconChevron))),
      p.action ? h('div', { className: 're-group-action' }, p.action) : null)
    : h('div', { className: 're-group-head' }, p.name, p.action ? h('div', { className: 're-group-action' }, p.action) : null)
  const collapsed = collapsible && !p.open
  return h('section', { className: 're-group', 'data-collapsed': collapsed ? 'true' : undefined },
    head,
    ...(collapsed ? [] : React.Children.toArray(p.children)))
}

/** 底栏内联状态：小字一行，长文本截断，技术详情用浮层展开，不改变底栏高度。 */
export interface TestResultView {
  tone: 'pending' | 'success' | 'error'
  text: string
  /** 完整技术信息；悬停 / 聚焦 / 点按时在浮层里显示。 */
  detail?: string
}

const MS_PER_SECOND = 1000

/** 成功态的轻量耗时：1 秒内用毫秒，之后保留一位小数的秒。SSH 与 Docker 共用同一口径。 */
export function formatElapsed(ms: number): string {
  return ms < MS_PER_SECOND ? `${Math.max(1, Math.round(ms))}ms` : `${(ms / MS_PER_SECOND).toFixed(1)}s`
}

/** 悬停到弹出之间的延迟：快速划过的鼠标不应一路弹窗。 */
const TEST_DETAIL_HOVER_DELAY = 200

/**
 * 底栏内联结果：一行小字 + 语义色，超长省略。
 * 有技术信息时，悬停 / 键盘聚焦 / 点按都会弹出浮层，Esc 关闭且保留焦点；
 * 不写原生 title（延迟不可控、样式与深色主题都跟不了）。
 */
export function TestResult(p: { result: TestResultView }): React.ReactElement {
  const r = p.result
  const [open, setOpen] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const detailId = useId()
  const hasDetail = !!r.detail
  useEffect(() => () => clearTimeout(timer.current), [])
  // 新一次测试换了内容就收起旧浮层，避免残留上一次的报文。
  useEffect(() => { setOpen(false) }, [r.tone, r.text, r.detail])
  const schedule = () => { clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(true), TEST_DETAIL_HOVER_DELAY) }
  const cancel = () => { clearTimeout(timer.current); setOpen(false) }
  return h('span', {
    className: 're-test-result', 'data-tone': r.tone, 'data-detail': hasDetail ? 'true' : undefined,
    'data-open': open ? 'true' : undefined, role: r.tone === 'error' ? 'alert' : 'status',
    tabIndex: hasDetail ? 0 : undefined, 'aria-describedby': open ? detailId : undefined,
    onMouseEnter: hasDetail ? schedule : undefined,
    onMouseLeave: hasDetail ? cancel : undefined,
    onFocus: hasDetail ? () => setOpen(true) : undefined,
    onBlur: hasDetail ? cancel : undefined,
    // 点按 / 触屏：点击直接展开（点击后会先触发 focus 展开，这里不能用取反，否则同一手势里开了又关）。
    onClick: hasDetail ? () => setOpen(true) : undefined,
    onKeyDown: hasDetail ? (event: React.KeyboardEvent) => {
      if (event.key !== 'Escape' || !open) return
      event.preventDefault(); event.stopPropagation(); setOpen(false)
    } : undefined,
  },
    h('span', { className: 're-test-text' }, r.text),
    open && r.detail ? h('div', { className: 're-test-detail', id: detailId, role: 'tooltip' }, r.detail) : null)
}


/** 同一行是否保留辅助行：由 FieldRow 扫描直接子字段的 error/help 决定。 */
const RowAuxContext = React.createContext(false)

/** 默认使用统一的两列网格；其他弹窗（如 FinOS）可传入自己的列定义。 */
export function FieldRow(p: { columns?: string; children?: React.ReactNode }): React.ReactElement {
  const reserveAux = React.Children.toArray(p.children).some(child =>
    React.isValidElement(child) && Boolean((child.props as { error?: string; help?: string }).error || (child.props as { help?: string }).help))
  return h(RowAuxContext.Provider, { value: reserveAux },
    h('div', { className: 're-row', style: { gridTemplateColumns: p.columns || FORM_COLUMNS } }, p.children))
}

/**
 * 标签 + 控件 + 辅助行。
 * 辅助行固定 14px，错误与说明都只写在这一行：不替换标签、不改变总高、不占相邻列。
 * 行内任一字段需要辅助行时，同一行两个字段都保留它，保证底边对齐。
 */
export function Field(p: {
  label: string
  error?: string
  help?: string
  optional?: string
  meta?: string
  children?: React.ReactNode
}): React.ReactElement {
  const rowAux = React.useContext(RowAuxContext)
  const aux = p.error || p.help
  return h('div', { className: 're-field' },
    h('div', { className: 're-field-label' },
      p.label,
      p.optional ? h('span', { className: 're-field-optional' }, p.optional) : null,
      p.meta ? h('span', { className: 're-field-meta' }, p.meta) : null),
    p.children,
    rowAux || aux ? h('div', { className: 're-aux', 'data-error': p.error ? 'true' : undefined, title: p.error || p.help },
      p.error ? h(IconWarning) : null, aux || '') : null)
}

export function TextControl(p: {
  label: string
  value: string
  onChange(text: string): void
  placeholder?: string
  type?: string
  invalid?: boolean
  disabled?: boolean
  autoComplete?: string
  id?: string
  inputMode?: 'text' | 'numeric'
  suffix?: React.ReactNode
  trailing?: React.ReactNode
}): React.ReactElement {
  return h('div', { className: 're-ctl', 'data-invalid': p.invalid ? 'true' : undefined },
    h('input', {
      id: p.id,
      'aria-label': p.label,
      'aria-invalid': p.invalid ? true : undefined,
      value: p.value,
      type: p.type || 'text',
      placeholder: p.placeholder,
      autoComplete: p.autoComplete || 'off',
      inputMode: p.inputMode,
      disabled: p.disabled,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => p.onChange(event.target.value),
    }),
    p.trailing || null,
    p.suffix ? h('span', { className: 're-suffix' }, p.suffix) : null)
}

/** 主机字段右端的端口后缀：仍是可编辑输入，避免退化成固定 :22。 */
export function PortSuffix(p: { value: string; onChange(text: string): void; disabled?: boolean }): React.ReactElement {
  return h(React.Fragment, {}, ':',
    h('input', {
      'aria-label': '端口',
      className: 're-port',
      inputMode: 'numeric',
      value: p.value,
      disabled: p.disabled,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => p.onChange(event.target.value),
    }))
}

/** 下拉条目：只从调用方传入的 <option> 读取 value / label / disabled。 */
export interface SelectOption { value: string; label: string; disabled: boolean }

function selectOptions(children: React.ReactNode): SelectOption[] {
  return React.Children.toArray(children).flatMap(child => {
    if (!React.isValidElement<{ value?: string; disabled?: boolean; children?: React.ReactNode }>(child)) return []
    const label = React.Children.toArray(child.props.children)
      .map(part => typeof part === 'string' || typeof part === 'number' ? String(part) : '')
      .join('')
    return [{ value: String(child.props.value ?? ''), label, disabled: child.props.disabled === true }]
  })
}

/**
 * 自绘下拉：外观与 `.re-fill` 一致，展开层复用 `.re-menu` 的几何（menuPlacement / menuContentHeight），
 * 由 `position:fixed` 脱离内容区滚动裁切，所以不会在卡片或滚动容器边缘被切掉。
 * 键盘：↑↓ 移动、Enter 选中、Esc 关闭并把焦点还给触发器、Tab 关闭后继续走焦点链；
 * 关闭策略与其它浮层一致：点外部、视窗 resize、任意滚动（浮层自身滚动除外）。
 */
export function FillSelect(p: {
  label: string
  value: string
  onChange(value: string): void
  disabled?: boolean
  children?: React.ReactNode
}): React.ReactElement {
  const options = selectOptions(p.children)
  const chosen = options.find(option => option.value === p.value)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [placement, setPlacement] = useState<MenuPlacement | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const close = (focusTrigger: boolean) => {
    setOpen(false); setPlacement(null)
    if (focusTrigger) trigger.current?.focus()
  }
  const startIndex = () => {
    const selected = options.findIndex(option => option.value === p.value && !option.disabled)
    return selected >= 0 ? selected : Math.max(0, options.findIndex(option => !option.disabled))
  }
  // 打开时量一次锚点：容器取视窗，浮层固定定位，向上翻转由 menuPlacement 决定。
  const show = () => {
    const button = trigger.current
    if (p.disabled || !button || !options.length) return
    const rect = button.getBoundingClientRect()
    setActive(startIndex())
    setPlacement(menuPlacement({
      anchor: { top: rect.top, bottom: rect.bottom, left: rect.left },
      container: { width: window.innerWidth, height: window.innerHeight },
      preferredWidth: Math.round(rect.width),
      contentHeight: menuContentHeight(options.length),
    }))
    setOpen(true)
  }
  const choose = (option?: SelectOption) => {
    if (!option || option.disabled) return
    close(true)
    if (option.value !== p.value) p.onChange(option.value)
  }
  const move = (step: number) => {
    const size = options.length
    if (!size) return
    let next = active
    for (let count = 0; count < size; count++) {
      next = (next + step + size) % size
      if (!options[next].disabled) { setActive(next); return }
    }
  }
  useEffect(() => { if (p.disabled) close(false) }, [p.disabled])
  useDismissOnOutside(root, open, () => close(false), { pointer: 'mousedown', capture: true, scroll: 'outside', scrollInside: list })
  // 键盘移动后把当前项滚进可视区。
  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>('[data-active=true]')?.scrollIntoView({ block: 'nearest' })
  }, [open, active])
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault(); event.stopPropagation(); show()
      }
      return
    }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return }
    if (event.key === 'Tab') { close(false); return }
    if (event.key === 'ArrowDown') { event.preventDefault(); event.stopPropagation(); move(1); return }
    if (event.key === 'ArrowUp') { event.preventDefault(); event.stopPropagation(); move(-1); return }
    if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); choose(options[active]) }
  }
  return h('div', {
    ref: root, className: 're-fill', 'data-open': open ? 'true' : undefined, onKeyDown,
    onBlur: (event: React.FocusEvent) => { if (open && !root.current?.contains(event.relatedTarget as Node)) close(false) },
  },
    h('button', {
      ref: trigger, type: 'button', id, className: 're-select-trigger',
      'aria-label': p.label, 'aria-haspopup': 'listbox', 'aria-expanded': open && !p.disabled,
      'aria-controls': open ? `${id}-listbox` : undefined,
      disabled: p.disabled,
      onClick: () => { if (open) close(false); else show() },
    },
      h('span', { className: 're-select-value' }, chosen?.label ?? ''),
      h(IconChevron)),
    open && placement ? h('div', {
      ref: list, id: `${id}-listbox`, role: 'listbox', 'aria-label': `${p.label}选项`,
      className: 're-menu re-select-menu', 'data-flipped': placement.flipped ? 'true' : undefined,
      style: {
        position: 'fixed' as const, left: placement.left, top: placement.top, bottom: placement.bottom,
        width: placement.width, maxHeight: placement.maxHeight, overflowY: 'auto' as const, zIndex: 40,
      },
    },
      h('div', { className: 're-menu-head' }, p.label),
      options.map((option, index) => h('button', {
        key: `${option.value}-${index}`, type: 'button', role: 'option', tabIndex: -1,
        className: 're-menu-item', 'data-active': index === active ? 'true' : undefined,
        'aria-selected': option.value === p.value, disabled: option.disabled,
        onMouseDown: (event: React.MouseEvent) => event.preventDefault(),
        onMouseEnter: () => setActive(index),
        onClick: () => choose(option),
      }, h('span', { className: 're-menu-label' }, option.label)))) : null)
}

export function Checkbox(p: {
  label: string
  checked: boolean
  onChange(checked: boolean): void
  disabled?: boolean
  hint?: string
  title?: string
  compact?: boolean
}): React.ReactElement {
  return h('label', { className: 're-choice', 'data-compact': p.compact ? 'true' : undefined, title: p.title },
    h('input', {
      type: 'checkbox',
      checked: p.checked,
      disabled: p.disabled,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => p.onChange(event.target.checked),
    }),
    p.label,
    p.hint ? h('span', { className: 're-choice-hint' }, p.hint) : null)
}

export function Radio(p: {
  label: string
  checked: boolean
  onChange(): void
  disabled?: boolean
  name: string
}): React.ReactElement {
  return h('label', { className: 're-choice' },
    h('input', {
      type: 'radio',
      name: p.name,
      checked: p.checked,
      disabled: p.disabled,
      onChange: p.onChange,
    }),
    p.label)
}

export function Choices(p: { children?: React.ReactNode }): React.ReactElement {
  return h('div', { className: 're-choices' }, p.children)
}

export function TextButton(p: {
  children?: React.ReactNode
  onClick(): void
  disabled?: boolean
  title?: string
}): React.ReactElement {
  return h('button', { type: 'button', className: 're-btn', disabled: p.disabled, title: p.title, onClick: p.onClick }, p.children)
}

/** 「测试连接」专用：保留文字按钮尺寸与层级，只多一层 accent 浅底。 */
export function TonalButton(p: {
  children?: React.ReactNode
  onClick(): void
  disabled?: boolean
  title?: string
}): React.ReactElement {
  return h('button', { type: 'button', className: 're-btn re-btn-tonal', disabled: p.disabled, title: p.title, onClick: p.onClick }, p.children)
}

export function SolidButton(p: {
  children?: React.ReactNode
  onClick(): void
  disabled?: boolean
  title?: string
}): React.ReactElement {
  return h('button', { type: 'button', className: 're-btn-solid', disabled: p.disabled, title: p.title, onClick: p.onClick }, p.children)
}

/** 危险动作主按钮：浮壳下仍是危险色，仅圆角与实心按钮一致（6px）。 */
export function DangerButton(p: {
  children?: React.ReactNode
  onClick(): void
  disabled?: boolean
  title?: string
}): React.ReactElement {
  return h('button', { type: 'button', className: 're-btn-solid re-btn-danger', disabled: p.disabled, title: p.title, onClick: p.onClick }, p.children)
}

export function DialogNote(p: { children?: React.ReactNode; style?: React.CSSProperties }): React.ReactElement {
  return h('div', { className: 're-dialog-note', style: p.style }, p.children)
}

export function Spinner(): React.ReactElement {
  return h('svg', { className: 're-spin', viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', 'aria-hidden': true, focusable: false },
    h('path', { d: 'M8 1.9a6.1 6.1 0 1 1-6.1 6.1' }))
}

/** 9px 线性图标，跟随 currentColor。 */
function small(children: React.ReactNode): React.ReactElement {
  return h('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false }, children)
}

export function IconWarning(): React.ReactElement {
  return small(h(React.Fragment, {}, h('circle', { cx: 8, cy: 8, r: 6.1 }), h('path', { d: 'M8 4.9v4.2M8 11.4h.01' })))
}

export function IconChevron(): React.ReactElement {
  return h('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false },
    h('path', { d: 'm4.6 6.6 3.4 3.4 3.4-3.4' }))
}

export function IconEye(p: { open: boolean }): React.ReactElement {
  return h('svg', { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false },
    h('path', { d: 'M1.9 8s2.3-3.8 6.1-3.8S14.1 8 14.1 8s-2.3 3.8-6.1 3.8S1.9 8 1.9 8Z' }),
    p.open ? h('circle', { cx: 8, cy: 8, r: 1.7 }) : h('path', { d: 'M3.2 3.2l9.6 9.6' }))
}

export function IconClose(): React.ReactElement {
  return h('svg', { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', 'aria-hidden': true, focusable: false },
    h('path', { d: 'M4.4 4.4l7.2 7.2M11.6 4.4l-7.2 7.2' }))
}

export function IconSsh(): React.ReactElement {
  return h('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false },
    h('rect', { x: 2.2, y: 2.8, width: 11.6, height: 10.4, rx: 1.8 }),
    h('path', { d: 'M4.9 6.4 6.9 8l-2 1.6M8.3 9.6h2.8' }))
}

export function IconDocker(): React.ReactElement {
  return h('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false },
    h('rect', { x: 2.4, y: 4.2, width: 3.2, height: 3.2, rx: 0.7 }),
    h('rect', { x: 6.4, y: 4.2, width: 3.2, height: 3.2, rx: 0.7 }),
    h('rect', { x: 10.4, y: 4.2, width: 3.2, height: 3.2, rx: 0.7 }),
    h('rect', { x: 6.4, y: 8.2, width: 3.2, height: 3.2, rx: 0.7 }),
    h('path', { d: 'M2.2 13.1h11.6' }))
}

export function IconCloud(): React.ReactElement {
  return h('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false },
    h('path', { d: 'M4.6 12.3h6.9a2.7 2.7 0 0 0 .3-5.4 3.9 3.9 0 0 0-7.4-.6 3.3 3.3 0 0 0 .2 6Z' }))
}
