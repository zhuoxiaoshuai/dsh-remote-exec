/**
 * Companion invariant plugin. No runtime invariants; command policy is
 * enforced at the tool layer (see ./command-policy.ts in stage 2).
 */
export const name = 'remote-exec.invariant'

export function apply(): void {}
