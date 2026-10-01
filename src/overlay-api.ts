import type { Context } from '@deepseek-ai/cordis'
import type { WebSocket } from 'ws'
import type { RemoteExecAdapter, RemoteExecConnectOptions } from './adapter.ts'
import type { SavedConnection } from './connection-store.ts'
import type { RemoteExecService, ServiceSnapshot } from './service.ts'
import type { GuideSection } from './client/user-guide.ts'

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
  service: RemoteExecService
  message: Record<string, unknown> & { type?: string }
  requestId: string
  ws: WebSocket
  send(frame: Record<string, unknown>): void
  allowTerminalInput: boolean
  browserScans: WeakMap<WebSocket, { abort: AbortController; scanId?: string }>
}

export interface OverlayGuide {
  topics: string[]
  labels: Record<string, string>
  aliases: Record<string, string>
  text: Record<string, string>
  indexHint?: string
}

export interface HostOverlay {
  kind: string
  available: boolean
  scope?: string
  controlTypes: string[]
  skipAttachConnect?: boolean
  connectTimeoutMs?: number
  holdPattern?: RegExp
  routingText?: string
  denyReason?: string
  progressType?: string
  guide?: OverlayGuide
  createAdapter(): RemoteExecAdapter
  registerTools(ctx: Context, serviceFor: (agent: unknown) => RemoteExecService): void
  hydrate(service: RemoteExecService, row: SavedConnection): { endpoint: string; nameKey: string } | undefined
  prepareRecovery(service: RemoteExecService, id: string, signal: AbortSignal): Promise<boolean>
  beforeConnect(service: RemoteExecService, id: string, signal: AbortSignal): Promise<RemoteExecConnectOptions | undefined>
  snapshot(service: RemoteExecService, id: string): Record<string, unknown> | undefined
  supply(service: RemoteExecService, id: string, values: Record<string, unknown>): boolean
  clone(service: RemoteExecService, id: string, signal?: AbortSignal, progress?: (diagnostic: OverlayProgress) => void): Promise<ServiceSnapshot | undefined>
  drop(service: RemoteExecService, id: string): void
  dispose(): void
  handleControl(env: OverlayControlContext): Promise<boolean>
  formatError?(error: unknown, diagnostic?: OverlayProgress): Record<string, unknown> | undefined
  helloFields(service: RemoteExecService): Record<string, unknown>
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
}

export type OverlayServiceView = import('./protocol.ts').RosterService

export interface OverlayPanelApi {
  open(): void
  close(): void
  onHello(message: Record<string, unknown>): void
  onDisconnect(message?: string): void
  onReconnect(): void
  extra(serviceId: string): unknown
}

export interface ClientOverlay {
  kind: string
  emptyActionLabel: string
  menuLabel: string
  kindLabel(type?: string): string | undefined
  closeHint(type?: string): string | undefined
  connectionFields(service: OverlayServiceView): Array<[string, string | number | undefined]> | undefined
  canClone(service: OverlayServiceView): boolean | undefined
  namespace(service: OverlayServiceView): string | undefined
  requestTimeout?(type: string): number | undefined
  isLogin?(type: string): boolean
  interceptReply?(reply: { type?: string; requestId?: string; operationId?: string; [key: string]: unknown }, entry: { login?: boolean; operationId?: string; started?: (id: string) => void; progress?: (reply: { type?: string; [key: string]: unknown }) => void }): 'progress' | 'started' | 'ignore' | 'finish' | undefined
  extraReplyTypes?: string[]
  cloneTimeout?(type?: string): number | undefined
  openOnRecovery?(recovery?: string): boolean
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
