import type { RosterService } from '../protocol.ts'

export type ResumeAction = 'repair' | 'reconnect'

/**
 * Explicit credential/target recovery opens the repair dialog. Everything else
 * (including FinOS login recovery) must retry the existing service; opening the
 * overlay would create a new terminal instead of resuming this one.
 */
export function resumeAction(
  row: { trustChallenge?: RosterService['trustChallenge']; recovery?: RosterService['recovery']; type?: string },
  handlesRepair?: (row: { recovery?: string; type?: string }) => boolean | undefined,
): ResumeAction {
  if (row.trustChallenge || row.recovery === 'password' || row.recovery === 'container') return 'repair'
  if (handlesRepair?.(row)) return 'repair'
  return 'reconnect'
}
