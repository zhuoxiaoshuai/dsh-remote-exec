import { abortError } from '../adapter.ts'
import type { SavedConnection } from '../connection-store.ts'
import type { SessionSpec, SessionState } from '../foundation/session-registry.ts'
import { errorMessage } from './validation.ts'

/**
 * 终止流程需要的宿主能力。
 *
 * 保持原语义：close 只结束会话并换一份干净离线 state；remove 只摘记录与树节点，
 * 在线会话不动。任何一步失败都要收口到可观察的 warning，而不是把异常抛回宿主。
 */
export interface ConnectionLifecyclePort {
  readonly states: Map<string, SessionState>
  readonly records: Map<string, SavedConnection>
  state(id: string): SessionState
  ensureState(spec: SessionSpec): SessionState
  hydrate(row: SavedConnection): { spec: SessionSpec } | undefined
  /** coordinator 的关闭路径：取消文件任务、释放隧道、关闭会话。 */
  closeSession(id: string): Promise<void>
  forgetCredentials(id: string): void
  dropAdapter(id: string): void
  forgetTrust(id: string): void
  forgetRisk(id: string): void
  removeHistory(id: string): void
  emitEmptyTrace(id: string): void
  markManualConnect(id: string): void
  /** 摘除手动连接标记与恢复状态（recovery / restorePending）。 */
  forgetRestore(id: string): void
  pruneViews(): void
  save(strict?: boolean): void
  warn(message: string): void
  emitRoster(): void
}

export class ConnectionLifecycle {
  constructor(private readonly port: ConnectionLifecyclePort) {}

  async closeServices(ids: string[]): Promise<void> {
    const unique = [...new Set(ids.map(id => id.trim()).filter(Boolean))]
    if (!unique.length) throw new Error('请选择要关闭的终端')
    if (unique.length > 64) throw new Error('一次最多关闭 64 个终端')
    for (const id of unique) this.port.state(id)
    for (const id of unique) await this.close(id)
  }

  /** 拆掉一个 service 的运行态与会话级缓存；记录和树的去留由调用方决定。 */
  async releaseService(id: string, st: SessionState): Promise<void> {
    st.lifetime.abort(abortError())
    st.control.close()
    try { await this.port.closeSession(id) }
    finally {
      this.port.forgetCredentials(id)
      if (st.spec.adapter) this.port.dropAdapter(id)
      this.port.states.delete(id)
      this.port.forgetRestore(id)
      this.port.forgetTrust(id)
      this.port.forgetRisk(id)
      this.port.removeHistory(id)
      this.port.emitEmptyTrace(id)
    }
  }

  /**
   * 关闭 = 只结束会话：有保存记录的连接保留记录与树节点，并换一份干净的离线 state 占位，
   * 否则旧 state 的 lifetime 已 abort、control 已 closed，后续 attach/重连都用不了。
   * discard 仅供创建失败清理，此时连记录一起删。
   */
  async close(id: string, options: { discard?: boolean } = {}): Promise<void> {
    const st = this.port.state(id)
    const spec = st.spec
    await this.releaseService(id, st)
    if (options.discard || !this.port.records.has(id)) {
      this.port.records.delete(id)
      this.port.save()
      try { this.port.pruneViews() } catch (error) { this.port.warn(errorMessage(error)) }
    } else {
      // 手动断开后重新要求显式连接：单击只切换视图，不等于发起会话。
      const row = this.port.records.get(id)
      const hydrated = row ? this.port.hydrate(row) : undefined
      this.port.ensureState(hydrated?.spec ?? spec)
      this.port.markManualConnect(id)
    }
    this.port.emitRoster()
  }

  /**
   * 删除 = 只删保存记录与树节点；运行中的会话完全不动。
   * 不存在的 id 视为已删除（幂等），批量上限 64。
   */
  async remove(ids: string[], options: { strict?: boolean } = {}): Promise<void> {
    const unique = [...new Set(ids.map(id => id.trim()).filter(Boolean))]
    if (!unique.length) throw new Error('请选择要删除的连接')
    if (unique.length > 64) throw new Error('一次最多删除 64 个连接')
    let firstError = ''
    const removed: Array<{ id: string; state?: SessionState }> = []
    // 在第一个 await 前一次性摘除本次选中的记录；清理期间并发新增（即使复用 id）不属于本次删除。
    for (const id of unique) {
      if (!this.port.records.delete(id)) continue
      this.port.forgetRestore(id)
      removed.push({ id, state: this.port.states.get(id) })
    }
    for (const { id, state: st } of removed) {
      // 离线的残留页签随记录一起消失；在线/连接中的终端保持运行。
      if (st && st.status !== 'online' && st.status !== 'connecting') {
        try { await this.releaseService(id, st) }
        catch (error) { firstError ||= errorMessage(error) }
      }
    }
    this.port.save(options.strict)
    if (firstError) this.port.warn(`连接已删除，但部分运行态清理失败：${firstError}`)
    try { this.port.pruneViews() } catch (error) { this.port.warn(errorMessage(error)) }
    this.port.emitRoster()
  }
}
