/**
 * Reconnect backoff shared by every socket loop: 2s → 4s → 8s … capped at
 * 30s, reset on a successful open. Without it a dead host socket makes every
 * pane retry (and log) every two seconds forever.
 */
export function createBackoff(connect: () => void): { schedule(): void; reset(): void; cancel(): void } {
  let attempts = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    schedule() { timer = setTimeout(connect, Math.min(2_000 * 2 ** attempts++, 30_000)) },
    reset() { attempts = 0 },
    cancel() { clearTimeout(timer) },
  }
}

