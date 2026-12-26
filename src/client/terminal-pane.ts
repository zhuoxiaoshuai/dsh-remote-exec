import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { FindBar, terminalShortcutAllowed, toHalfWidth, updateFindOptions } from './terminal-find.ts'
import { serializeTerminalBuffer } from './terminal-export.ts'
import { TerminalWritePump } from './terminal-write-pump.ts'
import type { TerminalStream, StreamViewer } from './terminal-stream.ts'
import { retryFitWhenReady, type FitRetryHandle } from './terminal-fit.ts'
import { terminalSwitchDelta, type TabStatus } from './terminal-chrome.ts'
import { findDecor, xtermTheme, subscribeHostTheme } from './theme.ts'
import { button, colors } from './ui.ts'
import { xtermCss } from './xterm-css.ts'

const h = React.createElement

const MIN_FIND_WRAP_MS = 800
/** open 之前最多缓存的输出字节数；超出丢最旧，open 后仍以回放内容为准。 */
const PENDING_LIMIT = 256 * 1024
/** 断开/恢复类错误的确认窗口：窗口内重连成功就不展示，避免建连瞬间闪红条。 */
const TRANSIENT_ERROR_MS = 1200
/** 重试预算耗尽后仍再等这么久才报 open 失败：尺寸往往在这一拍内被布局补上。 */
const OPEN_ERROR_GRACE_MS = 400

/** 查找高亮由 `findDecor()` 按明暗主题提供：暖黄标全部命中，橙色标当前项；滚动槽同步显示匹配位置。 */

/**
 * DOM events that arm the human-input gate before xterm emits onData.
 * Alternate-screen wheel (less/man/vim) and mouse-protocol clicks become
 * key or mouse sequences on onData; those pointer events must be listed
 * here or the PTY never sees them. mousemove is omitted so a hover cannot
 * steal resize authority from another viewport.
 * Composition events are included because IME commits are emitted after
 * compositionend through xterm's own deferred timer.
 */
export const HUMAN_TERMINAL_INPUT_EVENTS = ['keydown', 'input', 'paste', 'compositionstart', 'compositionupdate', 'compositionend', 'wheel', 'mousedown', 'mouseup'] as const

/**
 * xterm's CompositionHelper and IME fallback paths emit onData in a
 * setTimeout(0) queued during the DOM event. A 0ms disarm timer queued first
 * would flip the gate off before that callback runs, dropping candidate
 * commits selected by Space/digit or mouse. Keep the gate armed past the
 * deferred turn (and for longer while composition is active).
 */
export const HUMAN_INPUT_DISARM_MS = 80
const COMPOSITION_IDLE_MS = 2000


/**
 * DSH loads client bundles through a CJS factory with no CSS pipeline, so
 * xterm's stylesheet travels as a string and is adopted at runtime.
 * 优先用可构造样式表（不往 DOM 里插节点，也不会被宿主清理 head 时丢掉）；
 * 不支持时退回 <style>，插到终端所在的 root（shadow DOM 里也生效）。
 */
const styledRoots = new WeakSet<object>()
function ensureXtermCss(host: HTMLElement): void {
  if (typeof document === 'undefined') return
  const root = host.getRootNode() as Document | ShadowRoot
  if (!(root instanceof Document) && !(root instanceof ShadowRoot)) return
  if (styledRoots.has(root)) return
  styledRoots.add(root)
  if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in root) {
    try {
      const sheet = new CSSStyleSheet()
      sheet.replaceSync(xtermCss)
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet]
      return
    } catch { /* 老浏览器无 replaceSync：走下面的 <style> */ }
  }
  const style = document.createElement('style')
  style.textContent = xtermCss
  if (root instanceof Document) document.head.appendChild(style)
  else root.appendChild(style)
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
  focusSequence?: number
  focusRequested?: boolean
  /** 头部查找按钮触发序列：递增即打开查找栏，已打开时重新聚焦输入框。 */
  findSequence?: number
  /** 向父级注册当前回滚缓冲的导出函数；卸载时传入 undefined 注销。 */
  registerExport?: (exporter: (() => string) | undefined) => void
  active: boolean
  terminalInput: boolean
  fontSize: number
  /** 本 service 的共享数据流：所有视口复用同一条连接与 transcript。 */
  stream: TerminalStream
  /** 日志面板打开时终端只读：阻断按键写入。 */
  logActive?: boolean
  onStatus?: (serviceId: string, status: TabStatus) => void
  onSwitchTerminal?: (delta: 1 | -1) => void
}

/**
 * One pane = one renderer bound to the service's shared stream. The terminal
 * stays mounted across tab switches so its scrollback survives; several panes
 * (main panel + sidebar) can render the same stream with identical content.
 */
export function ShellTab(props: ShellTabProps): React.ReactElement {
  const consumedFocus = useRef<number>()
  const consumedFind = useRef<number>()
  const registerExportRef = useRef(props.registerExport)
  registerExportRef.current = props.registerExport
  const { serviceId, active, terminalInput, fontSize, onStatus } = props
  const logActive = !!props.logActive
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal>()
  const pumpRef = useRef<TerminalWritePump>()
  const fitRef = useRef<FitAddon>()
  const searchRef = useRef<SearchAddon>()
  /** The xterm mount element, created once; open is deferred until sized. */
  const elRef = useRef<HTMLDivElement>()
  /** 本视口的渲染器注册句柄与当前数据流（回调内读取，避免闭包过期）。 */
  const viewerRef = useRef<StreamViewer>()
  const streamRef = useRef(props.stream)
  streamRef.current = props.stream
  /** 可见性镜像：隐藏/收起的视口不能推动 PTY 尺寸。 */
  const activeRef = useRef(active)
  activeRef.current = active
  /** 首次 fit 是否成功：未就绪时不得把 xterm 默认 80 列当成权威尺寸。 */
  const sizedRef = useRef(false)
  /** 未完成的 fit 重试；重新布局时取消旧的，避免旧布局覆盖新尺寸。 */
  const fitRetryRef = useRef<FitRetryHandle>()
  const onStatusRef = useRef(onStatus)
  onStatusRef.current = onStatus
  const onSwitchRef = useRef(props.onSwitchTerminal)
  onSwitchRef.current = props.onSwitchTerminal
  /** React 管理的终端容器：FindBar 是其前面的兄弟节点，保证查找栏显示在终端上方。 */
  const termWrapRef = useRef<HTMLDivElement>()
  /** Whether term.open() has already run (one-shot per terminal lifetime). */
  const openedRef = useRef(false)
  /** open 之前的回放/输出先缓存：xterm 未初始化时写入会抛错，表现为红色“渲染失败”闪条。 */
  const pendingRef = useRef<{ replay?: string; chunks: string[]; bytes: number }>({ chunks: [], bytes: 0 })
  // Live mirrors read by the deferred open (openWhenSized runs outside the
  // render cycle and must not capture stale props).
  const inputRef = useRef(terminalInput)
  inputRef.current = terminalInput
  // 日志模式：键处理器只注册一次，必须用 ref 读最新状态。
  const logRef = useRef(logActive)
  logRef.current = logActive

  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findResult, setFindResult] = useState<{ index: number; count: number } | undefined>()
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [ignoreWidth, setIgnoreWidth] = useState(true)
  const [wrapHint, setWrapHint] = useState(false)
  const [rendererError, setRendererError] = useState('')
  const rendererErrorRef = useRef('')
  /** open 失败但仍有重试预算时的原因；只有预算耗尽才升级成用户可见的红条。 */
  const openErrorRef = useRef('')
  const openErrorTimerRef = useRef<ReturnType<typeof setTimeout>>()
  const reportRendererError = useCallback((message: string): void => {
    rendererErrorRef.current = message
    setRendererError(message)
  }, [])
  /** 断开/恢复类错误延迟确认：重连成功（回放或 online）就撤销，避免建连瞬间闪红条。 */
  const transientErrorRef = useRef<ReturnType<typeof setTimeout>>()
  const reportTransientError = useCallback((message: string): void => {
    clearTimeout(transientErrorRef.current)
    transientErrorRef.current = setTimeout(() => {
      transientErrorRef.current = undefined
      reportRendererError(message)
    }, TRANSIENT_ERROR_MS)
  }, [reportRendererError])
  const clearTransientError = useCallback((): void => {
    clearTimeout(transientErrorRef.current)
    transientErrorRef.current = undefined
  }, [])
  const claimFocusRef = useRef<(force?: boolean) => void>(() => {})
  /**
   * 声明本视口为 resize 权威。force=true 用于真实焦点/点击：即使尺寸没变
   * 也强制定向重发一次；后台文档不发送，避免覆盖另一个窗口的活跃视图。
   */
  const claimFocus = useCallback((force = false): void => {
    const stream = streamRef.current
    const viewer = viewerRef.current
    const term = termRef.current
    if (!stream || !viewer || !term || !openedRef.current || !sizedRef.current) return
    if (viewer.visible?.() === false) return
    if (typeof document !== 'undefined' && typeof document.hasFocus === 'function' && !document.hasFocus()) return
    stream.focus(viewer, term.cols, term.rows, force)
  }, [])
  claimFocusRef.current = claimFocus
  /** 切回终端时等 fit 算出新尺寸后再重发，避免用隐藏期间的旧 cols/rows 强推。 */
  const reassertOnFitRef = useRef(false)
  /**
   * 只重发当前尺寸、不抢占权威：窗口重新聚焦或切回终端时使用。
   * 是否真正发送由 TerminalStream 的 isPreferred/visible 守卫决定。
   */
  const reassertFocus = useCallback((): void => {
    const stream = streamRef.current
    const viewer = viewerRef.current
    const term = termRef.current
    if (!stream || !viewer || !term || !openedRef.current || !sizedRef.current) return
    stream.reassert(viewer, term.cols, term.rows)
  }, [])
  /**
   * fit 的有限重试：首次布局/字符尺寸未就绪时 xterm 会停在默认 80 列，
   * 这里在后续帧继续尝试。成功后以非强制方式声明权威（已发送过的尺寸不重复）；
   * 若是切回终端触发的 fit，则改为只重发新尺寸，不改变权威顺序。
   */
  const scheduleFit = useCallback((): void => {
    fitRetryRef.current?.cancel()
    fitRetryRef.current = undefined
    const fit = fitRef.current
    if (!fit || !openedRef.current) return
    fitRetryRef.current = retryFitWhenReady(
      { proposeDimensions: () => fit.proposeDimensions(), fit: () => fit.fit() },
      run => requestAnimationFrame(run),
      handle => cancelAnimationFrame(handle),
      () => {
        fitRetryRef.current = undefined
        sizedRef.current = true
        if (reassertOnFitRef.current) {
          reassertOnFitRef.current = false
          reassertFocus()
        } else {
          claimFocusRef.current(false)
        }
      },
    )
  }, [reassertFocus])
  const [rendererRevision, setRendererRevision] = useState(0)
  const wrapTimerRef = useRef<ReturnType<typeof setTimeout>>()
  const findNavRef = useRef({ needle: '', direction: 'next' as 'next' | 'prev', index: 0, count: 0 })
  const findOptsRef = useRef({ caseSensitive, ignoreWidth })
  findOptsRef.current = { caseSensitive, ignoreWidth }

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    ensureXtermCss(host)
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
    let composing = false
    let composingTimer: ReturnType<typeof setTimeout> | undefined
    const markHuman = (event?: Event) => {
      const type = event?.type
      if (type === 'compositionstart' || type === 'compositionupdate') {
        composing = true
        clearTimeout(composingTimer)
        composingTimer = setTimeout(() => { composing = false; humanEvent = false }, COMPOSITION_IDLE_MS)
      } else if (type === 'compositionend') {
        composing = false
        clearTimeout(composingTimer)
      } else if (type === 'keydown' && composing && (event as KeyboardEvent).keyCode !== 229) {
        // Enter 等非组词按键可能在 compositionend 之前结束组词；后续提交仍走 xterm 的延迟发送。
        composing = false
        clearTimeout(composingTimer)
      }
      humanEvent = true
      clearTimeout(humanTimer)
      if (!composing) humanTimer = setTimeout(() => { humanEvent = false }, HUMAN_INPUT_DISARM_MS)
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
      if (!terminalShortcutAllowed(event.target)) return true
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
      if (event.type === 'keydown' && event.ctrlKey && event.shiftKey) {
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
      }
      // 日志面板打开时终端只读：按键不进 PTY。退出由面板自己的 q / 返回处理。
      if (logRef.current && event.type === 'keydown') {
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
    sizedRef.current = false
    pendingRef.current = { chunks: [], bytes: 0 }
    const pump = new TerminalWritePump({
      write: (data, callback) => term.write(data, callback),
      reset: () => term.reset(),
    }, {
      onOverflow: () => streamRef.current?.resync(),
      onError: error => {
        console.error('[remote-exec] terminal write failed', error)
        reportRendererError(error instanceof Error ? error.message : '终端输出渲染失败')
      },
    })
    pumpRef.current = pump
    let activateTimer: ReturnType<typeof setTimeout> | undefined
    // 点击/触摸终端：等浏览器完成焦点转移后再强制声明权威（iframe 内
    // mousedown 触发时 document.hasFocus() 可能还没切换到这个文档）。
    const markActivated = (): void => {
      clearTimeout(activateTimer)
      activateTimer = setTimeout(() => {
        activateTimer = undefined
        claimFocusRef.current(true)
      }, 0)
    }
    host.addEventListener('mousedown', markActivated, true)
    for (const event of HUMAN_TERMINAL_INPUT_EVENTS) host.addEventListener(event, markHuman, true)
    const onContextMenu = (event: Event) => {
      event.preventDefault()
      event.stopPropagation()
      if (term.getSelection()) copyTerminalSelection(term)
      else pasteClipboard()
    }
    el.addEventListener('contextmenu', onContextMenu)
    term.onData(data => {
      if (logRef.current) return
      if (!humanEvent || !inputRef.current) return
      streamRef.current?.input(data)
    })
    term.onResize(({ cols, rows }) => {
      if (viewerRef.current) streamRef.current?.requestResize(viewerRef.current, cols, rows)
    })
    viewerRef.current = {
      replay: text => {
        const current = termRef.current
        if (!current || !activeRef.current) return
        clearTransientError()
        // open 之前 reset/write 会踩到未初始化的渲染器：先缓存，等 open 后一次性回放。
        if (!openedRef.current) { pendingRef.current = { replay: text, chunks: [], bytes: 0 }; return }
        try {
          const pump = pumpRef.current
          if (pump) pump.replay(text)
          else {
            current.reset()
            if (text) current.write(text)
          }
          if (viewerRef.current) streamRef.current?.requestResize(viewerRef.current, current.cols, current.rows)
          reportRendererError('')
        } catch (error) {
          console.error('[remote-exec] terminal replay failed', error)
          reportRendererError(error instanceof Error ? error.message : '终端回放失败')
        }
      },
      write: data => {
        if (!activeRef.current) return
        if (!openedRef.current) {
          const pending = pendingRef.current
          pending.chunks.push(data)
          pending.bytes += data.length
          while (pending.bytes > PENDING_LIMIT && pending.chunks.length > 1) {
            pending.bytes -= pending.chunks[0].length
            pending.chunks.shift()
          }
          return
        }
        try {
          const pump = pumpRef.current
          if (pump) pump.write(data)
          else termRef.current?.write(data)
        }
        catch (error) {
          console.error('[remote-exec] terminal write failed', error)
          reportRendererError(error instanceof Error ? error.message : '终端输出渲染失败')
        }
      },
      status: (status, error) => {
        if (status === 'online') clearTransientError()
        if (['offline', 'connecting', 'online', 'error'].includes(status)) onStatusRef.current?.(serviceId, status as TabStatus)
      },
      error: message => reportTransientError(message),
      visible: () => activeRef.current,
      size: () => {
        const current = termRef.current
        if (!openedRef.current || !current || current.cols <= 0 || current.rows <= 0) return undefined
        return { cols: current.cols, rows: current.rows }
      },
    }
    termRef.current = term
    fitRef.current = fit
    searchRef.current = search
    const applyHostTheme = (): void => {
      term.options.theme = xtermTheme()
      if (term.rows > 0) term.refresh(0, term.rows - 1)
      // 主题切换后按新配色重建当前查找命中；不重建会保留旧主题的高亮，文字可能失去对比度。
      const find = findNavRef.current
      if (find.needle) {
        search.clearDecorations()
        search.findNext(find.needle, { caseSensitive: findOptsRef.current.caseSensitive, decorations: findDecor() })
      }
    }
    const unsubscribeTheme = subscribeHostTheme(applyHostTheme)
    return () => {
      unsubscribeTheme()
      pumpRef.current?.dispose()
      pumpRef.current = undefined
      termRef.current = undefined
      fitRef.current = undefined
      searchRef.current = undefined
      elRef.current = undefined
      viewerRef.current = undefined
      openedRef.current = false
      sizedRef.current = false
      fitRetryRef.current?.cancel()
      fitRetryRef.current = undefined
      clearTimeout(humanTimer)
      clearTimeout(composingTimer)
      clearTimeout(activateTimer)
      clearTimeout(wrapTimerRef.current)
      clearTransientError()
      host.removeEventListener('mousedown', markActivated, true)
      for (const event of HUMAN_TERMINAL_INPUT_EVENTS) host.removeEventListener(event, markHuman, true)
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
      term.options.disableStdin = !inputRef.current || logRef.current
      // 字符尺寸/布局未就绪时 fit 会静默失败，交给有限重试，避免停在 80 列。
      scheduleFit()
      // 把 open 之前攒下的回放/输出补进渲染器；以回放内容为准，避免早到输出丢失。
      const pending = pendingRef.current
      const pump = pumpRef.current
      if (pending.replay !== undefined) {
        if (pump) pump.replay(pending.replay)
        else {
          term.reset()
          if (pending.replay) term.write(pending.replay)
        }
        pending.replay = undefined
      }
      if (pending.chunks.length) {
        const joined = pending.chunks.join('')
        pending.chunks = []
        pending.bytes = 0
        if (pump) pump.write(joined)
        else term.write(joined)
      }
      openErrorRef.current = ''
      clearTimeout(openErrorTimerRef.current)
      openErrorTimerRef.current = undefined
      reportRendererError('')
      return true
    } catch (error) {
      // 面板刚挂上、布局还没算出尺寸时 term.open 会失败，下一帧重试通常就好了。
      // 这里只记原因，不报红条；是否要展示由重试预算耗尽时决定。
      openErrorRef.current = error instanceof Error ? error.message : '终端渲染器初始化失败'
      console.warn('[remote-exec] terminal open deferred', error)
      return false
    }
  }, [scheduleFit])

  useEffect(() => {
    const stream = props.stream
    const viewer = viewerRef.current
    if (!stream || !viewer || !active) return
    stream.attach(viewer)
    return () => stream.detach(viewer)
  }, [props.stream, rendererRevision, serviceId, active])

  useEffect(() => { if (props.refreshVersion > 0) props.stream.reconnect() }, [props.refreshVersion, props.stream])

  useEffect(() => {
    const term = termRef.current
    if (term) term.options.disableStdin = !terminalInput || logRef.current
  }, [terminalInput, logActive])
  useEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.fontSize = fontSize
    scheduleFit()
  }, [fontSize, scheduleFit])

  useEffect(() => {
    scheduleFit()
  }, [findOpen, scheduleFit])

  useEffect(() => {
    if (!active || props.findSequence === undefined || consumedFind.current === props.findSequence) return
    consumedFind.current = props.findSequence
    setFindOpen(true)
  }, [active, props.findSequence])

  useEffect(() => {
    const register = registerExportRef.current
    if (!register) return
    register(() => serializeTerminalBuffer(termRef.current?.buffer.active))
    return () => register(undefined)
  }, [])

  /** 窗口重新获得焦点/从后台可见时，只让仍为权威的视口重发尺寸（方案 B）。 */
  useEffect(() => {
    if (!active) return
    const claim = (): void => reassertFocus()
    const onVisibility = (): void => { if (document.visibilityState === 'visible') claim() }
    window.addEventListener('focus', claim)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', claim)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [active, reassertFocus])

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
    const options = { caseSensitive: sensitive, decorations: findDecor(), ...(direction === 'initial' ? { incremental: true } : {}) }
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
    setFindQuery('')
    searchRef.current?.clearDecorations()
    setFindResult(undefined)
    setWrapHint(false)
    clearTimeout(wrapTimerRef.current)
    findNavRef.current = { needle: '', direction: 'next', index: 0, count: 0 }
    termRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!active) return
    let frame: number | undefined
    let attempts = 0
    const step = (): void => {
      frame = undefined
      // 切换回这个终端时布局可能已变化：不要先用旧 cols/rows 强推，
      // 等 fit 成功后再重发当前尺寸（只重发，不改变权威顺序）。
      const wasSized = sizedRef.current
      if (openWhenSized()) {
        if (wasSized) reassertOnFitRef.current = true
        scheduleFit()
        if (props.focusSequence !== undefined && consumedFocus.current !== props.focusSequence && props.focusRequested) { termRef.current?.focus(); consumedFocus.current = props.focusSequence }
        return
      }
      if (attempts < 30) {
        attempts += 1
        frame = requestAnimationFrame(step)
      } else if (!openedRef.current && !rendererErrorRef.current) {
        // 预算耗尽后再等一拍：ResizeObserver 常在此时才量到尺寸，
        // 立刻报错就会留下「红条一闪又消失」的观感。
        const message = openErrorRef.current || '终端区域没有可用尺寸，渲染器未能初始化'
        clearTimeout(openErrorTimerRef.current)
        openErrorTimerRef.current = setTimeout(() => {
          openErrorTimerRef.current = undefined
          if (!openedRef.current) reportRendererError(message)
        }, OPEN_ERROR_GRACE_MS)
      }
    }
    step()
    const host = hostRef.current
    const observer = host ? new ResizeObserver(() => {
      if (openWhenSized()) scheduleFit()
    }) : undefined
    observer?.observe(host as Element)
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      clearTimeout(openErrorTimerRef.current)
      openErrorTimerRef.current = undefined
      observer?.disconnect()
    }
  }, [active, props.focusRequested, props.focusSequence, openWhenSized, scheduleFit, rendererRevision])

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
      query: findQuery, result: findResult, caseSensitive, ignoreWidth, wrapHint, focusSequence: props.findSequence,
      onQuery: value => { setFindQuery(value); runFind('initial', value) },
      onCaseSensitive: value => { const next = updateFindOptions(findOptsRef.current, { caseSensitive: value }); findOptsRef.current = next; setCaseSensitive(next.caseSensitive); runFind('next') },
      onIgnoreWidth: value => { const next = updateFindOptions(findOptsRef.current, { ignoreWidth: value }); findOptsRef.current = next; setIgnoreWidth(next.ignoreWidth); runFind('next') },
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
