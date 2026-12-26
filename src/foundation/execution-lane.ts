import type { ExecutionLane } from '../contracts.ts'

/** Minimal view of a session needed to decide whether the shared shell is occupied. */
export interface OccupancyState {
  status: string
  session?: unknown
  control: { snapshot(): { mode: string }; holder(): unknown }
  job?: { status: string }
}

/**
 * Pick the lane for one AI command without mutating control state.
 * Temporary channels are only offered for an online source whose transport supports openChannel().
 */
export function executionLaneFor(
  id: string,
  state: OccupancyState | undefined,
  owner: unknown,
  actorKeyOf: (owner: unknown) => string | undefined,
): ExecutionLane {
  if (!state) throw new Error(`unknown service: ${id}`)
  const session = state.session as { openChannel?: unknown } | undefined
  if (state.status !== 'online' || typeof session?.openChannel !== 'function') return { temporary: false }
  const control = state.control.snapshot()
  if (control.mode === 'human') return { temporary: true, reason: '人工已接管该终端' }
  if (control.mode === 'agent') {
    const holder = state.control.holder()
    const current = actorKeyOf(owner)
    const held = actorKeyOf(holder)
    if (current && held ? current !== held : holder !== owner) return { temporary: true, reason: '另一个 AI 会话正在使用该终端' }
  }
  if (state.job && ['queued', 'running'].includes(state.job.status)) return { temporary: true, reason: '该终端有交互任务正在运行或排队' }
  return { temporary: false }
}