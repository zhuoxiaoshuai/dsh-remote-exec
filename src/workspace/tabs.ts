import type { WorkspaceTarget } from './active-target.ts'

export type WorkspaceTab = WorkspaceTarget & { title: string }
export interface WorkspaceSnapshot {
  readonly tabs: readonly WorkspaceTab[]
  readonly active?: string
  readonly secondary?: string
}

export function workspaceTabKey(target: WorkspaceTarget): string {
  return `${target.source}:${target.id}`
}

/** One instance per conversation, shared by the sidebar and expanded panel. */
export class WorkspaceTabs {
  private state: WorkspaceSnapshot = Object.freeze({ tabs: Object.freeze([]) })
  private readonly listeners = new Set<() => void>()
  readonly getSnapshot = (): WorkspaceSnapshot => this.state
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  open(tab: WorkspaceTab): void {
    const key = workspaceTabKey(tab)
    const existing = this.state.tabs.some(item => workspaceTabKey(item) === key)
    const value = Object.freeze({ ...tab })
    const tabs = existing
      ? this.state.tabs.map(item => workspaceTabKey(item) === key ? value : item)
      : [...this.state.tabs, value]
    this.publish({ tabs, active: key, secondary: this.state.secondary === key ? undefined : this.state.secondary })
  }

  select(key: string): void {
    if (!this.has(key)) return
    this.publish({ ...this.state, active: key, secondary: this.state.secondary === key ? this.state.active : this.state.secondary })
  }

  split(key?: string): void {
    if (key !== undefined && (!this.has(key) || key === this.state.active)) return
    this.publish({ ...this.state, secondary: key })
  }

  /** Call only after the feature has completed its close/disconnect policy. */
  closed(key: string): void {
    if (!this.has(key)) return
    const tabs = this.state.tabs.filter(tab => workspaceTabKey(tab) !== key)
    const active = this.state.active === key
      ? this.state.secondary || (tabs[0] && workspaceTabKey(tabs[0]))
      : this.state.active
    this.publish({ tabs, active, secondary: this.state.secondary === key || this.state.secondary === active ? undefined : this.state.secondary })
  }

  dispose(): void {
    this.publish({ tabs: [], active: undefined, secondary: undefined })
    this.listeners.clear()
  }

  private has(key: string): boolean {
    return this.state.tabs.some(tab => workspaceTabKey(tab) === key)
  }

  private publish(state: WorkspaceSnapshot): void {
    this.state = Object.freeze({ ...state, tabs: Object.freeze([...state.tabs]) })
    for (const listener of this.listeners) listener()
  }
}
