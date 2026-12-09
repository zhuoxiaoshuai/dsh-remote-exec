/**
 * Reconnect backoff shared by every socket loop: 2s → 4s → 8s … capped at
 * 30s, reset on a successful open. Without it a dead host socket makes every
 * pane retry (and log) every two seconds forever.
 *
 * 可选的连续失败上限用于把「一直正在恢复」收敛成明确失败态：达到上限后
 * 不再排程，由调用方切换 UI 并给出手动重试入口。
 */
export interface BackoffOptions {
  /** 连续失败上限；缺省不限（终端流这类后台流不需要失败态）。 */
  maxAttempts?: number
  /** 达到上限时的收尾动作。 */
  onExhausted?: () => void
}

export function createBackoff(connect: () => void, options: BackoffOptions = {}): { schedule(): void; reset(): void; cancel(): void; attempts(): number } {
  const maxAttempts = options.maxAttempts ?? Number.POSITIVE_INFINITY
  let attempts = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    schedule() {
      if (attempts >= maxAttempts) { options.onExhausted?.(); return }
      timer = setTimeout(connect, Math.min(2_000 * 2 ** attempts++, 30_000))
    },
    reset() { attempts = 0 },
    cancel() { clearTimeout(timer); timer = undefined },
    attempts() { return attempts },
  }
}
