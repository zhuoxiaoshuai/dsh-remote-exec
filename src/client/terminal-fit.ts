/**
 * xterm FitAddon 在字符尺寸或布局尚未就绪时会静默放弃：
 * proposeDimensions() 返回 undefined / NaN，fit() 直接 return，
 * 终端就停在默认 80x24。这里做有限次下一帧重试，避免长期停在默认列宽。
 */
export const FIT_RETRY_LIMIT = 8

export interface FitProbe {
  proposeDimensions(): { cols: number; rows: number } | undefined
  fit(): void
}

/** 尺寸可用时执行一次 fit；返回是否真正完成。 */
export function fitWhenReady(probe: FitProbe): boolean {
  let dimensions: { cols: number; rows: number } | undefined
  try { dimensions = probe.proposeDimensions() } catch { return false }
  if (!dimensions) return false
  if (!Number.isFinite(dimensions.cols) || !Number.isFinite(dimensions.rows) || dimensions.cols <= 0 || dimensions.rows <= 0) return false
  try { probe.fit(); return true } catch { return false }
}

export interface FitRetryHandle {
  cancel(): void
}

/**
 * 在后续帧继续尝试，最多 limit 次；返回取消句柄。
 * 首次即成功或预算耗尽时返回 undefined（没有待取消的帧）。
 */
export function retryFitWhenReady(
  probe: FitProbe,
  schedule: (run: () => void) => number,
  cancelFrame: (handle: number) => void,
  onReady?: () => void,
  limit = FIT_RETRY_LIMIT,
): FitRetryHandle | undefined {
  let stopped = false
  let done = false
  let attempts = 0
  let handle: number | undefined
  const step = (): void => {
    if (stopped) return
    if (fitWhenReady(probe)) {
      done = true
      onReady?.()
      return
    }
    if (attempts >= limit) {
      done = true
      return
    }
    attempts += 1
    handle = schedule(step)
  }
  step()
  if (done) return undefined
  return {
    cancel(): void {
      stopped = true
      if (handle !== undefined) cancelFrame(handle)
    },
  }
}
