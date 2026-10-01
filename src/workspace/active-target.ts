/** Shared focus identity for PTY terminals. */
export type WorkspaceTarget = { source: 'terminal'; id: string }

export class ActiveTargets {
  private readonly viewers = new Map<object, WorkspaceTarget>()

  set(viewer: object, target?: WorkspaceTarget): void {
    this.viewers.delete(viewer)
    if (target) this.viewers.set(viewer, { ...target })
  }

  current(terminalExists: (id: string) => boolean): WorkspaceTarget | undefined {
    return [...this.viewers.values()].reverse().find(target => terminalExists(target.id))
  }

  clear(): void { this.viewers.clear() }
}
