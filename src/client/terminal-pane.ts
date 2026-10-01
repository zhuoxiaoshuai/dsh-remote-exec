import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { FindBar, toHalfWidth } from './terminal-find.ts'
import type { TerminalStream, StreamViewer } from './terminal-stream.ts'
import { terminalSwitchDelta, type TabStatus } from './terminal-chrome.ts'
import { xtermTheme, subscribeHostTheme } from './theme.ts'
import { button, colors } from './ui.ts'
import { xtermCss } from './xterm-css.ts'

const h = React.createElement

const MIN_FIND_WRAP_MS = 800

/** 查找高亮：黄色标记全部匹配，橙色标记当前项；滚动槽同步显示匹配位置。 */
const FIND_DECOR = {
  matchBackground: '#f5c518',
  matchOverviewRuler: '#f5c51866',
  activeMatchBackground: '#ff8c00',
  activeMatchColorOverviewRuler: '#ff8c00',
} as const

let xtermCssInjected = false

/**
 * DSH loads client bundles through a CJS factory with no CSS pipeline, so
 * xterm's stylesheet travels as a string and is injected once at runtime.
 */
function ensureXtermCss(): void {
  if (xtermCssInjected || typeof document === 'undefined') return
  xtermCssInjected = true
  const style = document.createElement('style')
  style.textContent = xtermCss
  document.head.appendChild(style)
}

function copyTerminalSelection(term: Terminal): void {
  const text = term.getSelection()
  if (!text || !navigator.clipboard) return
  void navigator.clipboard.writeText(text).catch(() => undefined)
  term.clearSelection()
}

interface ShellTabProps {
  refreshVersion: number
  serviceId: string
  active: boolean
  terminalInput: boolean
  fontSize: number
  /** 本 service 的共享数据流：所有视口复用同一条连接与 transcript。 */
  stream: TerminalStream
  onStatus: (serviceId: string, status: TabStatus) => void
  onSwitchTerminal?: (delta: 1 | -1) => void
}

/**
 * One pane = one renderer bound to the service's shared stream. The terminal
 * stays mounted across tab switches so its scrollback survives; several panes
 * (main panel + sidebar) can render the same stream with identical content.
 */
export function ShellTab(props: ShellTabProps): React.ReactElement {
  const { serviceId, active, terminalInput, fontSize, onStatus } = props
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal>()
  const fitRef = useRef<FitAddon>()
  const searchRef = useRef<SearchAddon>()
  /** The xterm mount element, created once; open is deferred until sized. */
  const elRef = useRef<HTMLDivElement>()
  /** 本视口的渲染器注册句柄与当前数据流（回调内读取，避免闭包过期）。 */
  const viewerRef = useRef<StreamViewer>()
  const streamRef = useRef(props.stream)
  streamRef.current = props.stream
  const onStatusRef = useRef(onStatus)
  onStatusRef.current = onStatus
  const onSwitchRef = useRef(props.onSwitchTerminal)
  onSwitchRef.current = props.onSwitchTerminal
  /** React 管理的终端容器：FindBar 是其前面的兄弟节点，保证查找栏显示在终端上方。 */
  const termWrapRef = useRef<HTMLDivElement>()
  /** Whether term.open() has already run (one-shot per terminal lifetime). */
  const openedRef = useRef(false)
  // Live mirrors read by the deferred open (openWhenSized runs outside the
  // render cycle and must not capture stale props).
  const inputRef = useRef(terminalInput)
  inputRef.current = terminalInput

  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findResult, setFindResult] = useState<{ index: number; count: number } | undefined>()
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [ignoreWidth, setIgnoreWidth] = useState(true)
  const [wrapHint, setWrapHint] = useState(false)
  const [rendererError, setRendererError] = useState('')
  const rendererErrorRef = useRef('')
  const reportRendererError = useCallback((message: string): void => {
    rendererErrorRef.current = message
    setRendererError(message)
  }, [])
  const [rendererRevision, setRendererRevision] = useState(0)
  const wrapTimerRef = useRef<ReturnType<typeof setTimeout>>()
  const findNavRef = useRef({ needle: '', direction: 'next' as 'next' | 'prev', index: 0, count: 0 })
  const findOptsRef = useRef({ caseSensitive, ignoreWidth })
  findOptsRef.current = { caseSensitive, ignoreWidth }

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    ensureXtermCss()
    const term = new Terminal({
      convertEol: false,
      cursorBlink: true,
      allowProposedApi: true,
      fontFamily: '"Cascadia Code", "JetBrains Mono", Consolas, "Microsoft YaHei UI", monospace',
      fontSize: 12,
      scrollback: 10_000,
      theme: xtermTheme(),
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    const search = new SearchAddon()
    term.loadAddon(search)
    search.onDidChangeResults(event => {
      if (event.resultCount === 0) {
        setFindResult(undefined)
        return
      }
      const state = findNavRef.current
      const index = event.resultIndex + 1
      const wrapped = state.count > 0
        && ((state.direction === 'next' && state.index === state.count && index === 1)
          || (state.direction === 'prev' && state.index === 1 && index === event.resultCount))
      setFindResult({ index, count: event.resultCount })
      if (wrapped) {
        setWrapHint(true)
        clearTimeout(wrapTimerRef.current)
        wrapTimerRef.current = setTimeout(() => setWrapHint(false), MIN_FIND_WRAP_MS)
      }
      state.index = index
      state.count = event.resultCount
    })
    let humanEvent = false
    let humanTimer: ReturnType<typeof setTimeout> | undefined
    const markHuman = () => {
      humanEvent = true
      clearTimeout(humanTimer)
      humanTimer = setTimeout(() => { humanEvent = false }, 0)
      if (viewerRef.current) streamRef.current?.focus(viewerRef.current, termRef.current?.cols, termRef.current?.rows)
    }
    const pasteClipboard = (): void => {
      if (!inputRef.current || !navigator.clipboard) return
      void navigator.clipboard.readText().then(text => {
        if (!text || !termRef.current || !inputRef.current) return
        markHuman()
        termRef.current.paste(text)
      }).catch(() => undefined)
    }
    term.attachCustomKeyEventHandler(event => {
      const delta = terminalSwitchDelta(event)
      if (delta) {
        event.preventDefault()
        onSwitchRef.current?.(delta)
        return false
      }
      if (event.type === 'keydown' && event.ctrlKey && !event.altKey && !event.shiftKey && event.code === 'KeyF') {
        event.preventDefault()
        setFindOpen(true)
        return false
      }
      if (event.type !== 'keydown' || !event.ctrlKey || !event.shiftKey) return true
      if (event.code === 'KeyC') {
        copyTerminalSelection(term)
        event.preventDefault()
        return false
      }
      if (event.code === 'KeyV') {
        pasteClipboard()
        event.preventDefault()
        return false
      }
      return true
    })
    const el = document.createElement('div')
    el.style.width = '100%'
    el.style.height = '100%'
    ;(termWrapRef.current ?? host).appendChild(el)
    elRef.current = el
    openedRef.current = false
    const events = ['keydown', 'input', 'paste', 'compositionend']
    for (const event of events) host.addEventListener(event, markHuman, true)
    const onContextMenu = (event: Event) => {
      event.preventDefault()
      event.stopPropagation()
      if (term.getSelection()) copyTerminalSelection(term)
      else pasteClipboard()
    }
    el.addEventListener('contextmenu', onContextMenu)
    term.onData(data => {
      if (!humanEvent || !inputRef.current) return
      streamRef.current?.input(data)
    })
    term.onResize(({ cols, rows }) => {
      if (viewerRef.current) streamRef.current?.requestResize(viewerRef.current, cols, rows)
    })
    viewerRef.current = {
      replay: text => {
        const current = termRef.current
        if (!current) return
        try {
          current.reset()
          if (text) current.write(text)
          if (viewerRef.current) streamRef.current?.requestResize(viewerRef.current, current.cols, current.rows)
        } catch (error) {
          console.error('[remote-exec] terminal replay failed', error)
          reportRendererError(error instanceof Error ? error.message : '终端回放失败')
        }
      },
      write: data => {
        try { termRef.current?.write(data) }
        catch (error) {
          console.error('[remote-exec] terminal write failed', error)
          reportRendererError(error instanceof Error ? error.message : '终端输出渲染失败')
        }
      },
      status: (status, error) => {
        if (['offline', 'connecting', 'online', 'error'].includes(status)) onStatusRef.current(serviceId, status as TabStatus)
      },
      error: message => reportRendererError(message),
    }
    termRef.current = term
    fitRef.current = fit
    searchRef.current = search
    const applyHostTheme = (): void => {
      term.options.theme = xtermTheme()
      if (term.rows > 0) term.refresh(0, term.rows - 1)
    }
    const unsubscribeTheme = subscribeHostTheme(applyHostTheme)
    return () => {
      unsubscribeTheme()
      termRef.current = undefined
      fitRef.current = undefined
      searchRef.current = undefined
      elRef.current = undefined
      viewerRef.current = undefined
      openedRef.current = false
      clearTimeout(humanTimer)
      clearTimeout(wrapTimerRef.current)
      for (const event of events) host.removeEventListener(event, markHuman, true)
      el.removeEventListener('contextmenu', onContextMenu)
      try { term.dispose() } catch { /* already gone */ }
      el.remove()
    }
  }, [rendererRevision, serviceId])

  const openWhenSized = useCallback((): boolean => {
    const term = termRef.current
    const el = elRef.current
    const host = hostRef.current
    if (term === undefined || el === undefined || host === null || openedRef.current) return openedRef.current
    if (host.clientWidth <= 0 || host.clientHeight <= 0) return false
    try {
      term.open(el)
      openedRef.current = true
      term.options.disableStdin = !inputRef.current
      try { fitRef.current?.fit() } catch { /* not laid out yet */ }
      reportRendererError('')
      return true
    } catch (error) {
      console.error('[remote-exec] terminal open failed', error)
      reportRendererError(error instanceof Error ? error.message : '终端渲染器初始化失败')
      return false
    }
  }, [])

  useEffect(() => {
    const stream = props.stream
    const viewer = viewerRef.current
    if (!stream || !viewer) return
    stream.attach(viewer)
    return () => stream.detach(viewer)
  }, [props.stream, rendererRevision, serviceId])

  useEffect(() => { if (props.refreshVersion > 0) props.stream.reconnect() }, [props.refreshVersion, props.stream])

  useEffect(() => {
    const term = termRef.current
    if (term) term.options.disableStdin = !terminalInput
  }, [terminalInput])
  useEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.fontSize = fontSize
    requestAnimationFrame(() => { try { fitRef.current?.fit() } catch { /* not laid out yet */ } })
  }, [fontSize])

  useEffect(() => {
    requestAnimationFrame(() => { try { fitRef.current?.fit() } catch { /* not laid out yet */ } })
  }, [findOpen])

  const runFind = useCallback((direction: 'next' | 'prev' | 'initial', override?: string): void => {
    const search = searchRef.current
    if (!search) return
    const raw = override ?? findQuery
    const { caseSensitive: sensitive, ignoreWidth: noWidth } = findOptsRef.current
    const needle = noWidth ? toHalfWidth(raw) : raw
    if (!needle) {
      search.clearDecorations()
      setFindResult(undefined)
      findNavRef.current = { needle: '', direction: 'next', index: 0, count: 0 }
      return
    }
    const state = findNavRef.current
    if (state.needle !== needle) { state.index = 0; state.count = 0 }
    state.needle = needle
    state.direction = direction === 'prev' ? 'prev' : 'next'
    const options = { caseSensitive: sensitive, decorations: FIND_DECOR, ...(direction === 'initial' ? { incremental: true } : {}) }
    try {
      const found = direction === 'prev' ? search.findPrevious(needle, options) : search.findNext(needle, options)
      if (!found) setFindResult(undefined)
    } catch (err) {
      console.error('[terminal-find] find failed', err)
      setFindResult(undefined)
    }
  }, [findQuery])

  const closeFind = useCallback((): void => {
    setFindOpen(false)
    searchRef.current?.clearDecorations()
    setFindResult(undefined)
    setWrapHint(false)
    termRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!active) return
    let frame: number | undefined
    let attempts = 0
    const step = (): void => {
      frame = undefined
      if (openWhenSized()) {
        try { fitRef.current?.fit() } catch { /* not laid out yet */ }
        return
      }
      if (attempts < 30) {
        attempts += 1
        frame = requestAnimationFrame(step)
      } else if (!openedRef.current && !rendererErrorRef.current) {
        reportRendererError('终端区域没有可用尺寸，渲染器未能初始化')
      }
    }
    step()
    const host = hostRef.current
    const observer = host ? new ResizeObserver(() => {
      if (openWhenSized()) {
        try { fitRef.current?.fit() } catch { /* not laid out yet */ }
      }
    }) : undefined
    observer?.observe(host as Element)
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [active, openWhenSized, rendererRevision])

  return h('div', {
    ref: hostRef,
    style: active
      ? (findOpen ? { ...paneStyle, display: 'flex', flexDirection: 'column' } : paneStyle)
      : { ...paneStyle, display: 'none' },
  },
    rendererError ? h('div', { role: 'alert', className: 'remote-chrome', style: { padding: 10, background: colors.dangerBg, color: colors.dangerText, flexShrink: 0 } },
      h('div', null, '终端渲染失败，连接仍保持'),
      h('details', null, h('summary', { style: { cursor: 'pointer' } }, '技术详情'), h('div', { style: { overflowWrap: 'anywhere' } }, rendererError)),
      h('button', { type: 'button', style: { ...button, marginTop: 6 }, onClick: () => { reportRendererError(''); setRendererRevision(value => value + 1) } }, '重试渲染')) : null,
    findOpen ? h(FindBar, {
      query: findQuery, result: findResult, caseSensitive, ignoreWidth, wrapHint,
      onQuery: value => { setFindQuery(value); runFind('initial', value) },
      onCaseSensitive: value => { setCaseSensitive(value); runFind('next') },
      onIgnoreWidth: value => { setIgnoreWidth(value); runFind('next') },
      onNext: () => runFind('next'), onPrev: () => runFind('prev'), onClose: closeFind,
    }) : null,
    h('div', {
      ref: termWrapRef,
      style: findOpen
        ? { flex: '1 1 0', minHeight: 0 }
        : { width: '100%', height: '100%' },
    }))
}

const paneStyle: React.CSSProperties = { position: 'absolute', inset: 0, padding: 4 }
