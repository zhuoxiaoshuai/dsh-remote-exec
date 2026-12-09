import type { Context } from '@deepseek-ai/cordis'
import type { WebSocket } from 'ws'
import type { RemoteExecAdapter, RemoteExecConnectOptions } from './adapter.ts'
import type { SavedConnection } from './connection-store.ts'
import type { OverlayServicePort, ServiceSnapshot } from './contracts.ts'
/** 控制命令上下文仍需完整编排 API；这里保留类型引用，运行期不会产生值的循环。 */
import type { RemoteExecService } from './service.ts'
import type { GuideSection } from './client/user-guide.ts'
import type { ControlMeta, ControlDefinition } from './control-contract.ts'

export interface OverlayProgress {
  step?: string
  method?: string
  path?: string
  elapsedMs?: number
  message?: string
  httpStatus?: number
  code?: number
  count?: number
  phase?: string
}

export interface OverlayControlContext {
  /** 控制命令的处理上下文需要完整编排 API（树、文件、批量、控制权），不属于 overlay port。 */
  service: RemoteExecService
  meta: ControlMeta
  ws: WebSocket
  progress(type: string, data: Record<string, unknown>): void
  allowTerminalInput: boolean
  scans: WeakMap<WebSocket, { abort: AbortController; scanId?: string }>
}

export interface OverlayGuide {
  topics: string[]
  labels: Record<string, string>
  aliases: Record<string, string>
  text: Record<string, string>
  indexHint?: string
}

export interface HostOverlay {
  persistence?: import('./connection-store.ts').ConnectionCodec
  kind: string
  available: boolean
  scope?: string
  controlOperations: readonly ControlDefinition[]
  skipAttachConnect?: boolean
  connectTimeoutMs?: number
  holdPattern?: RegExp
  routingText?: string
  denyReason?: string
  progressType?: string
  progressTypes?: readonly string[]
  guide?: OverlayGuide
  createAdapter(): RemoteExecAdapter
  registerTools(ctx: Context, serviceFor: (agent: unknown) => OverlayServicePort): void
  hydrate(service: OverlayServicePort, row: SavedConnection): { endpoint: string; nameKey: string } | undefined
  prepareRecovery(service: OverlayServicePort, id: string, signal: AbortSignal): Promise<boolean>
  beforeConnect(service: OverlayServicePort, id: string, signal: AbortSignal): Promise<RemoteExecConnectOptions | undefined>
  snapshot(service: OverlayServicePort, id: string): Record<string, unknown> | undefined
  supply(service: OverlayServicePort, id: string, values: Record<string, unknown>): boolean
  clone(service: OverlayServicePort, id: string, signal?: AbortSignal, progress?: (diagnostic: OverlayProgress) => void): Promise<ServiceSnapshot | undefined>
  drop(service: OverlayServicePort, id: string): void
  dispose(): void
  handleControl(env: OverlayControlContext, params: Record<string, unknown>): Promise<Record<string, unknown>>
  formatError?(error: unknown, diagnostic?: OverlayProgress): Record<string, unknown> | undefined
  helloFields(service: OverlayServicePort): Record<string, unknown>
}

export type OverlayServiceView = import('./protocol.ts').RosterService

/** 覆盖层连接的编辑目标：id/name 之外由宿主按自己的目标结构校验。 */
export interface OverlayEditDetails {
  id: string
  name: string
  target: Record<string, unknown>
  /** 保存时是否处于在线/连接中；在线且目标变化会由宿主自动重连。 */
  live?: boolean
}

/**
 * 统一「新建连接」弹窗的嵌入模式：覆盖层类型作为其中一个类型页签嵌入共享弹窗。
 * 契约只含 ReactNode 与回调；覆盖层表单的具体字段与流程由覆盖层自己实现。
 */
export interface OverlayEmbedCreate {
  /** true 表示统一弹窗当前选中本覆盖层类型：面板应打开一次嵌入的新建会话。 */
  active: boolean
  /** 分组内新建时宿主在打开瞬间固化的归属标记，面板自行解释。 */
  folderPath?: readonly string[]
  /** 类型单选行；面板必须渲染在自身内容区最顶部。 */
  leading?: import('react').ReactNode
  /** 用户在嵌入面板里取消（关闭按钮/取消按钮/Esc）：宿主关闭统一弹窗。 */
  onCancel(): void
  /** 创建成功：与 onCreated 相同的落组与聚焦契约。 */
  onCreated(service: import('./protocol.ts').RosterService, report: { type?: string; service?: import('./protocol.ts').RosterService; [key: string]: unknown }): void
}

export interface OverlayPanelProps {
  conversationId?: string
  connected: boolean
  request(type: string, extra?: Record<string, unknown>, started?: (id: string) => void, progress?: (reply: { type?: string; [key: string]: unknown }) => void): Promise<{ type?: string; error?: string; state?: string; cancelled?: boolean; service?: import('./protocol.ts').RosterService; [key: string]: unknown }>
  hostUp: boolean
  hostError?: string
  onAvailable(value: boolean): void
  onDialog(open: boolean): void
  onCreated(service: import('./protocol.ts').RosterService, report: { type?: string; service?: import('./protocol.ts').RosterService; [key: string]: unknown }): void
  onBind(api: OverlayPanelApi): void
  /** 编辑已保存的覆盖层连接成功后回调；message 直接展示在提示区。 */
  onEdited?(id: string, message: string): void
  /** 仅当统一弹窗选中本覆盖层类型时非空；编辑流（openEdit）不经过这里。 */
  embedCreate?: OverlayEmbedCreate
}

export interface OverlayPanelApi {
  close(): void
  onHello(message: Record<string, unknown>): void
  onDisconnect(message?: string): void
  onReconnect(): void
  extra(serviceId: string): unknown
  /** 打开已保存连接的编辑面板；目标结构由覆盖层自己解释。 */
  openEdit?(details: OverlayEditDetails): void
}

export interface ClientOverlay {
  controlOperations: readonly ControlDefinition[]
  kind: string
  emptyActionLabel: string
  menuLabel: string
  kindLabel(type?: string): string | undefined
  closeHint(type?: string): string | undefined
  connectionFields(service: OverlayServiceView): Array<[string, string | number | undefined]> | undefined
  canClone(service: OverlayServiceView): boolean | undefined
  namespace(service: OverlayServiceView): string | undefined
  /** 可选只读日志旁路；能力字段与面板实现由覆盖层自己声明。 */
  log?: {
    supports(service: OverlayServiceView): boolean | undefined
    onCapability?(message: Record<string, unknown>): void
    Panel(props: {
      serviceId: string
      name: string
      log?: import('./protocol.ts').TerminalLogState
      connection?: 'offline' | 'connecting' | 'online' | 'error'
      request(type: string, params?: Record<string, unknown>): Promise<{ error?: string; [key: string]: unknown }>
      onBack(): void
      onClose(): void
    }): import('react').ReactElement
  }
  requestTimeout?(type: string): number | undefined
  isLogin?(type: string): boolean
  interceptReply?(reply: { type?: string; requestId?: string; operationId?: string; [key: string]: unknown }, entry: { login?: boolean; operationId?: string; started?: (id: string) => void; progress?: (reply: { type?: string; [key: string]: unknown }) => void }): 'progress' | 'started' | 'ignore' | 'finish' | undefined
  cloneTimeout?(type?: string): number | undefined
  handlesRepair?(row: { recovery?: string; type?: string }): boolean
  patchGuide?(sections: GuideSection[]): GuideSection[]
  errorLabels?: Record<string, string>
  Host: (props: OverlayPanelProps) => unknown
  Repair?: (props: {
    row: import('./protocol.ts').RosterService
    connected: boolean
    close(): void
    request(type: string, values?: Record<string, unknown>): Promise<{ type?: string; error?: string; [key: string]: unknown }>
  }) => unknown
}

export function overlayConfigFields(): Record<string, unknown> {
  return {}
}

export function loadHostOverlay(_config?: unknown, _dataDir?: string): HostOverlay | undefined {
  return undefined
}
