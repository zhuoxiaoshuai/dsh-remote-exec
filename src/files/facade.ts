import type { RemoteExecRuntime, RemoteExecSession } from '../adapter.ts'
import type { SessionState } from '../foundation/session-registry.ts'
import type { OperationStore } from '../foundation/operation-store.ts'
import type { FileHandle, FileRequest, FileTarget, FileTask } from './contracts.ts'
import { FileService } from './service.ts'

export interface FileFacadeHost {
  state(id: string): SessionState
  /** 目标适配器的能力表；undefined 表示没有该适配器。 */
  capabilities(adapter?: string): readonly string[] | undefined
  connect(id: string, signal?: AbortSignal, terminal?: boolean): Promise<void>
  executionTargetRevision(st: SessionState): string
  closing(): boolean
  ensureOperations(): Promise<void>
  operations: OperationStore
  emitFiles(task: FileTask): void
  /** 同一 runtime 的 openFiles 只开一次；失败后立即摘除，避免缓存失败态。 */
  handles: WeakMap<RemoteExecSession, Promise<FileHandle>>
}

/**
 * 文件通道门面：连接、打开文件通道并校验目标未被替换。
 * 审批与授权仍由调用方（工具层）负责，这里只复用宿主通道。
 */
export class FileFacade {
  private files?: FileService
  constructor(private readonly host: FileFacadeHost) {}

  async target(serviceId: string): Promise<FileTarget> {
    const host = this.host
    const st = host.state(serviceId)
    if (!host.capabilities(st.spec.adapter ?? '')?.includes('files')) throw new Error('FILES_UNAVAILABLE: 文件能力暂未接入')
    await host.connect(serviceId, undefined, false)
    const runtime = st.session as RemoteExecRuntime | undefined
    if (!runtime?.openFiles) throw new Error('FILES_UNAVAILABLE: 文件能力暂未接入')
    const generation = st.generation
    const targetRevision = host.executionTargetRevision(st)
    let opened = host.handles.get(runtime)
    if (!opened) {
      opened = runtime.openFiles().catch(error => { host.handles.delete(runtime); throw error })
      host.handles.set(runtime, opened)
    }
    const handle = await opened
    const isCurrent = () => !host.closing() && !st.lifetime.signal.aborted && st.session === runtime && st.generation === generation && host.executionTargetRevision(st) === targetRevision
    if (!isCurrent()) throw new Error('TARGET_CHANGED: 文件目标已变化')
    return { handle, generation, targetRevision, signal: st.lifetime.signal, isCurrent }
  }

  async request(serviceId: string, request: FileRequest, requestKey: string): Promise<unknown> {
    const st = this.host.state(serviceId)
    if (request.action === 'capabilities' && !this.host.capabilities(st.spec.adapter ?? '')?.includes('files')) return { supported: false, reason: '文件能力暂未接入' }
    return (await this.service()).request({ actorKey: 'host:user', serviceId, requestKey }, request)
  }

  async ticketMetadata(ticket: string) { return (await this.service()).ticketMetadata(ticket) }

  async upload(ticket: string, chunks: AsyncIterable<Uint8Array>, serviceId: string): Promise<void> {
    const files = await this.service()
    // 传输层已从同一张票据取过 metadata；claim() 会再做权威的过期/归属/状态校验。
    await files.upload(ticket, chunks, { actorKey: 'host:user', serviceId, requestKey: ticket })
  }

  async *download(ticket: string, serviceId: string): AsyncIterable<Uint8Array> {
    const files = await this.service()
    yield* files.download(ticket, { actorKey: 'host:user', serviceId, requestKey: ticket }, true)
  }

  async finishDownload(ticket: string, serviceId: string, success: boolean, error?: string, skipped = false): Promise<void> {
    const files = await this.service()
    await files.finishDownload(ticket, { actorKey: 'host:user', serviceId, requestKey: ticket }, success, error, skipped)
  }

  async skipDownload(ticket: string, serviceId: string): Promise<void> {
    const files = await this.service()
    await files.skipDownload(ticket, { actorKey: 'host:user', serviceId, requestKey: ticket })
  }

  async taskSignal(taskId: string): Promise<AbortSignal | undefined> { return (await this.service()).taskSignal(taskId) }

  /** 会话关闭时取消该服务名下未完成的任务。 */
  async cancelService(id: string): Promise<void> { await this.files?.cancelService(id) }

  async close(): Promise<void> { await this.files?.close() }

  private async service(): Promise<FileService> {
    await this.host.ensureOperations()
    this.files ??= new FileService({
      store: this.host.operations,
      resolveTarget: serviceId => this.target(serviceId),
      authorize: async identity => {
        if (identity.actorKey !== 'host:user') throw new Error('FILE_APPROVAL_REQUIRED: 文件操作需要经过宿主授权')
      },
      onChange: task => this.host.emitFiles(task),
    })
    return this.files
  }
}
