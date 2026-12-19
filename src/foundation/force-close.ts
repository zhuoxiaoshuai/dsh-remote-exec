/**
 * Bounded terminal close orchestration.
 *
 * A close request must always settle: stuck file-cancel or session-release
 * promises fall through to a forced session close after a bounded wait.
 */
const CANCEL_TIMEOUT_MS = 1000
const CLOSE_TIMEOUT_MS = 2000

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function bounded(label: string, work: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>(resolve => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs)
    timer.unref?.()
  })
  try {
    const result = await Promise.race([Promise.resolve(work).then(() => 'done' as const), timeout])
    return result === 'done'
  } catch (error) {
    console.warn(`[remote-exec] ${label}失败: ${messageOf(error)}`)
    return false
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function closeSessionWithForce(
  cancel: () => Promise<unknown> | undefined,
  close: () => Promise<unknown>,
  session?: { close(): Promise<void> },
): Promise<void> {
  try {
    const work = cancel()
    if (work && !await bounded('文件任务取消', work, CANCEL_TIMEOUT_MS)) {
      console.warn('[remote-exec] 取消文件任务超时，继续强制关闭会话')
    }
  } catch (error) {
    console.error(`[remote-exec] 文件任务取消失败: ${messageOf(error)}`)
  }
  const closed = await bounded('会话关闭', close(), CLOSE_TIMEOUT_MS)
  if (closed) return
  console.warn('[remote-exec] 会话关闭超时，已强制断开连接')
  if (!session) return
  void Promise.resolve().then(() => session.close()).catch(error => {
    console.warn(`[remote-exec] 强制关闭会话失败: ${messageOf(error)}`)
  })
}