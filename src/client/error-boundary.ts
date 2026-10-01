import React from 'react'
import { button, colors, errorSummary } from './ui.ts'

const h = React.createElement

interface Props {
  children?: React.ReactNode
  label: string
  resetKey?: unknown
  onReset?(): void
  labels?: Record<string, string>
}

interface State {
  error?: Error
  revision: number
}

/** Keep a bad dialog, pane or conversation from unmounting sibling terminals. */
export class TerminalErrorBoundary extends React.Component<Props, State> {
  state: State = { revision: 0 }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`[remote-exec] ${this.props.label} crashed`, error, info.componentStack)
  }

  componentDidUpdate(previous: Props): void {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.setState({ error: undefined })
  }

  private reset = (): void => {
    this.props.onReset?.()
    this.setState(state => ({ error: undefined, revision: state.revision + 1 }))
  }

  render(): React.ReactNode {
    if (!this.state.error) return h(React.Fragment, { key: this.state.revision }, this.props.children)
    const detail = this.state.error.message || String(this.state.error)
    return h('div', { role: 'alert', className: 'remote-chrome', style: { minHeight: 72, padding: 12, boxSizing: 'border-box', background: colors.dangerBg, color: colors.dangerText, overflow: 'auto' } },
      h('strong', null, `${this.props.label}加载失败`),
      h('div', { style: { marginTop: 6 } }, errorSummary(detail, this.props.labels)),
      h('details', { style: { marginTop: 6 } }, h('summary', { style: { cursor: 'pointer' } }, '技术详情'),
        h('pre', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 11 } }, detail)),
      h('button', { type: 'button', onClick: this.reset, style: { ...button, marginTop: 8 } }, '重试界面'))
  }
}
