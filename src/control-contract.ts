import type { FileRequest } from './files/contracts.ts'
import type { LocalFilesRequest } from './files/local-contracts.ts'
import type { SshProfileInput } from './ssh-profiles.ts'
import type { RosterService, SshForwardView } from './protocol.ts'
import type { OperationRecord } from './foundation/operation-store.ts'
import type { BatchSnapshot } from './terminal-batch.ts'

/** Wire metadata never shares an object with operation parameters. */
export interface ControlMeta { requestId: string; method: string; wireVersion: 1 | 2 }
export interface ControlInvocation { meta: ControlMeta; params: Record<string, unknown> }
export interface ControlRequestV2 { version: 2; kind: 'request'; requestId: string; method: string; params: Record<string, unknown> }
export interface ControlError { code: string; message: string }
export interface ControlReply { meta: ControlMeta; kind: 'response' | 'progress'; data: Record<string, unknown>; error?: ControlError }
export interface ControlDefinition {
  method: string
  legacyType: string
  responseType: string
  progressTypes?: readonly string[]
  validate(params: Record<string, unknown>): void
  validateResult?(data: Record<string, unknown>): void
  validateProgress?(type: string, data: Record<string, unknown>): void
}
export interface ControlResultMap {
  'workspace.tree.get': { connectionTree: import('./workspace/connection-tree.ts').TreeSnapshot }
  'workspace.tree.createFolder': ControlResultMap['workspace.tree.get']
  'workspace.tree.renameFolder': ControlResultMap['workspace.tree.get']
  'workspace.tree.renameConnection': ControlResultMap['workspace.tree.get']
  'workspace.tree.deleteFolder': ControlResultMap['workspace.tree.get']
  'workspace.tree.move': ControlResultMap['workspace.tree.get']
  'workspace.tree.removeConnection': ControlResultMap['workspace.tree.get']
  'workspace.tree.cloneConnection': ControlResultMap['workspace.tree.get']
  'workspace.tree.updateConnection': ControlResultMap['workspace.tree.get']
  'workspace.listPreferences.update': { success: boolean }
  'workspace.view': { success: boolean }
  'workspace.migrationRetry': { migration: string[] }
  'files.request': { result: unknown }
  'localFiles.request': { result: unknown }
  'profiles.list': { sshProfiles: import('./ssh-profiles.ts').SshProfile[]; passwordStorage: boolean; warning?: string }
  'profiles.delete': ControlResultMap['profiles.list']
  'profiles.forgetSecret': ControlResultMap['profiles.list']
  'batches.submit': { snapshot?: BatchSnapshot; history: BatchSnapshot[] }
  'batches.cancel': ControlResultMap['batches.submit']
  'batches.delete': { deleted: boolean; snapshot?: BatchSnapshot; history: BatchSnapshot[] }
  'batches.clear': { cleared: number; snapshot?: BatchSnapshot; history: BatchSnapshot[] }
  'ssh.test': { success: boolean }
  'ssh.open': { service: RosterService; warning?: string }
  'ssh.confirmHost': { serviceId: string; newSession: boolean }
  'ssh.trustHost': { success: boolean }
  'docker.test': { success: boolean }
  'docker.discover': { containers: { id: string; name: string; image: string; status: string }[] }
  'docker.open': ControlResultMap['ssh.open']
  'services.close': { serviceId: string; serviceIds?: string[] }
  'services.reconnect': ControlResultMap['ssh.confirmHost'] & { passwordSaved?: boolean; warning?: string }
  'services.clone': ControlResultMap['ssh.open']
  'terminal.takeover': { serviceId: string; control: NonNullable<RosterService['control']> }
  'terminal.handBack': ControlResultMap['terminal.takeover']
  'tunnels.open': { serviceId: string; forwards: SshForwardView[] }
  'tunnels.close': ControlResultMap['tunnels.open']
  'operations.list': { records: OperationRecord[] }
  'operations.get': { record?: OperationRecord }
  'operations.retryPersistence': { success: boolean }
  'conversation.snapshot': { services: RosterService[]; operations: OperationRecord[] }
}
export interface ControlProgressMap {
  'services.clone': { diagnostic: import('./overlay-api.ts').OverlayProgress }
}
export interface ControlOperationMap {
  'workspace.tree.get': Record<string, never>
  'workspace.tree.createFolder': { expectedRevision: number; parentId: string | null; name: string }
  'workspace.tree.renameFolder': { expectedRevision: number; id: string; name: string }
  'workspace.tree.renameConnection': { id: string; name: string }
  'workspace.tree.deleteFolder': { expectedRevision: number; id: string; withChildren?: boolean }
  'workspace.tree.move': import('./workspace/connection-tree.ts').MoveNodes
  'workspace.tree.removeConnection': { ids: string[] }
  'workspace.tree.cloneConnection': { id: string }
  'workspace.tree.updateConnection': { id: string; name: string; host?: string; port?: number; user?: string; authKind?: 'default' | 'password' | 'publickey' | 'keyboard-interactive'; identityFile?: string; containerId?: string; containerName?: string; target?: Record<string, string> }
  'workspace.listPreferences.update': { key: string; preferences: import('./list-preferences.ts').ListPreferences }
  'workspace.view': { key: string; layout: import('./workspace/view-state.ts').ViewLayout }
  'workspace.migrationRetry': Record<string, never>
  'files.request': FileRequest & { serviceId: string }
  'localFiles.request': LocalFilesRequest
  'profiles.list': { profileId?: string }
  'profiles.delete': { profileId: string }
  'profiles.forgetSecret': { profileId: string }
  'batches.submit': { serviceIds: string[]; command: string; confirmed?: boolean }
  'batches.cancel': { batchId: string }
  'batches.delete': { batchId: string }
  'batches.clear': Record<string, never>
  'ssh.test': SshProfileInput & { fingerprint?: string }
  'ssh.open': SshProfileInput
  'ssh.confirmHost': { serviceId: string; fingerprint: string; challengeId?: string; attempt?: number; generation?: number }
  'ssh.trustHost': { host: string; port: number; user: string; fingerprint: string }
  'docker.test': Record<string, never>
  'docker.discover': Partial<SshProfileInput> & { serviceId?: string; engine?: boolean }
  'docker.open': Partial<SshProfileInput> & { engine?: boolean; containerId: string; containerName?: string }
  'services.close': { serviceId?: string; serviceIds?: string[] }
  'services.reconnect': { serviceId: string; password?: string; jumpCredential?: string; rememberPassword?: boolean; target?: unknown; containerId?: string; containerName?: string }
  'services.clone': { serviceId: string }
  'terminal.takeover': { serviceId: string }
  'terminal.handBack': { serviceId: string }
  'tunnels.open': { serviceId: string; localPort: number; targetHost: string; targetPort: number }
  'tunnels.close': { serviceId: string; localPort: number }
  'operations.list': { serviceId?: string }
  'operations.get': { operationId: string }
  'operations.retryPersistence': Record<string, never>
  'conversation.snapshot': Record<string, never>
}

export function controlObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
export function safeControlData(value: unknown, depth = 0): void {
  if (depth > 128) throw new Error('PROTOCOL_INVALID: parameter depth')
  if (!value || typeof value !== 'object') return
  for (const key of Object.keys(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('PROTOCOL_INVALID: unsafe parameter')
    safeControlData((value as Record<string, unknown>)[key], depth + 1)
  }
}
export function validateFields(params: Record<string, unknown>, required: Record<string, string> = {}, optional: Record<string, string> = {}): void {
  for (const [key, expected] of Object.entries({ ...optional, ...required })) {
    const value = params[key]
    if (value === undefined && !Object.hasOwn(required, key)) continue
    const valid = expected === 'array' ? Array.isArray(value) : expected === 'strings' ? Array.isArray(value) && value.every(row => typeof row === 'string')
      : expected === 'object' ? controlObject(value) : typeof value === expected
    if (!valid) throw new Error(`PROTOCOL_INVALID: invalid ${key}`)
  }
}
const resultFields: Record<string, Record<string, string>> = {
  'files-result': { result: 'object' }, 'local-files-result': { result: 'object' }, 'ssh-history-result': { sshProfiles: 'array', passwordStorage: 'boolean' },
  'ssh-test-result': { success: 'boolean' }, 'ssh-host-trust-result': { success: 'boolean' }, 'docker-engine-test-result': { success: 'boolean' },
  'docker-containers-response': { containers: 'array' }, created: { service: 'object' },
  reconnected: { serviceId: 'string', newSession: 'boolean' }, closed: { serviceId: 'string' },
  control: { serviceId: 'string', control: 'object' }, 'ssh-forward-result': { serviceId: 'string', forwards: 'array' },
  'operation-list-result': { records: 'array' }, 'operation-retry-result': { success: 'boolean' },
}
const spec = <M extends string, L extends string, R extends string>(method: M, legacyType: L, responseType: R, required: Record<string, string> = {}, optional: Record<string, string> = {}, progressTypes?: string[]): ControlDefinition & { method: M; legacyType: L; responseType: R } =>
  ({ method, legacyType, responseType, progressTypes, validate: params => validateFields(params, required, optional),
    validateResult: data => validateFields(data, resultFields[responseType] ?? {}),
    validateProgress: (_type, data) => validateFields(data, { diagnostic: 'object' }) })
const sshFields = { port: 'number', user: 'string', password: 'string', profileId: 'string', useSavedPassword: 'boolean', rememberPassword: 'boolean', name: 'string', authKind: 'string', identityFile: 'string', passphrase: 'string', keyboardInteractive: 'string', jump: 'object', skipConfig: 'boolean' }
/** 批量删除保存记录的上限与单个 id 长度，与 services.close 的批量口径保持一致。 */
const MAX_REMOVE_IDS = 64
const MAX_ID_LENGTH = 200
/**
 * 唯一的操作注册表：方法名、旧帧类型、参数/结果校验都在这里。
 * 刻意不加 `readonly ControlDefinition[]` 注解 —— 注解会把 method/legacyType 拓宽成 string，
 * 从而让下面 `ControlLegacyType` 与编译期覆盖守卫失效。
 */
export const CONTROL_DEFINITIONS = [
  spec('files.request', 'files-request', 'files-result', { serviceId: 'string', action: 'string' }, { path: 'string', paths: 'strings', to: 'string', text: 'string', version: 'string', generation: 'number', targetRevision: 'string', overwrite: 'string', taskId: 'string' }),
  {
    ...spec('localFiles.request', 'local-files-request', 'local-files-result', { action: 'string' }, { path: 'string', paths: 'strings', targetDir: 'string', overwrite: 'string', serviceId: 'string', taskId: 'string', extensions: 'strings' }),
    validate: (params: Record<string, unknown>) => {
      validateFields(params, { action: 'string' }, { path: 'string', paths: 'strings', targetDir: 'string', overwrite: 'string', serviceId: 'string', taskId: 'string', extensions: 'strings' })
      const action = params.action as string
      if (!['roots', 'list', 'icons', 'pickDirectory', 'open', 'reveal', 'properties', 'upload', 'download', 'retry'].includes(action)) throw new Error('PROTOCOL_INVALID: action')
      if (params.overwrite !== undefined && !['skip', 'replace'].includes(params.overwrite as string)) throw new Error('PROTOCOL_INVALID: overwrite')
      if ((action === 'list' || action === 'open' || action === 'reveal' || action === 'properties') && typeof params.path !== 'string') throw new Error('PROTOCOL_INVALID: path')
      if (['upload', 'download', 'retry'].includes(action) && typeof params.serviceId !== 'string') throw new Error('PROTOCOL_INVALID: serviceId')
      if (action === 'upload' && (typeof params.targetDir !== 'string' || !Array.isArray(params.paths))) throw new Error('PROTOCOL_INVALID: upload')
      if (action === 'download' && (typeof params.targetDir !== 'string' || !Array.isArray(params.paths))) throw new Error('PROTOCOL_INVALID: download')
      if (action === 'retry' && typeof params.taskId !== 'string') throw new Error('PROTOCOL_INVALID: taskId')
    },
  },
  spec('profiles.list', 'ssh-history', 'ssh-history-result', {}, { profileId: 'string' }),
  spec('profiles.delete', 'ssh-history-delete', 'ssh-history-result', { profileId: 'string' }),
  spec('profiles.forgetSecret', 'ssh-password-forget', 'ssh-history-result', { profileId: 'string' }),
  spec('batches.submit', 'batch-start', 'batch-result', { serviceIds: 'strings', command: 'string' }, { confirmed: 'boolean' }),
  spec('batches.cancel', 'batch-cancel', 'batch-result', { batchId: 'string' }),
  spec('batches.delete', 'batch-delete', 'batch-result', { batchId: 'string' }),
  spec('batches.clear', 'batch-clear', 'batch-result'),
  spec('ssh.test', 'test-ssh-connection', 'ssh-test-result', { host: 'string' }, { ...sshFields, fingerprint: 'string' }),
  spec('ssh.open', 'create-ssh-session', 'created', { host: 'string' }, { ...sshFields, parentId: 'string' }),
  spec('ssh.confirmHost', 'confirm-ssh-host', 'reconnected', { serviceId: 'string', fingerprint: 'string' }, { challengeId: 'string', attempt: 'number', generation: 'number' }),
  spec('ssh.trustHost', 'trust-ssh-host', 'ssh-host-trust-result', { host: 'string', port: 'number', user: 'string', fingerprint: 'string' }),
  spec('docker.test', 'test-docker-engine', 'docker-engine-test-result'),
  spec('docker.discover', 'docker-containers', 'docker-containers-response', {}, { ...sshFields, host: 'string', serviceId: 'string', engine: 'boolean' }),
  spec('docker.open', 'create-docker-session', 'created', { containerId: 'string' }, { ...sshFields, host: 'string', engine: 'boolean', containerName: 'string', parentId: 'string' }),
  spec('services.close', 'close-service', 'closed', {}, { serviceId: 'string', serviceIds: 'strings' }),
  spec('services.reconnect', 'reconnect', 'reconnected', { serviceId: 'string' }, { password: 'string', jumpCredential: 'string', rememberPassword: 'boolean', target: 'object', containerId: 'string', containerName: 'string' }),
  spec('services.clone', 'clone-service', 'created', { serviceId: 'string' }, {}, ['progress', 'finos-progress']),
  spec('terminal.takeover', 'takeover', 'control', { serviceId: 'string' }),
  spec('terminal.handBack', 'hand-back', 'control', { serviceId: 'string' }),
  spec('tunnels.open', 'start-ssh-forward', 'ssh-forward-result', { serviceId: 'string', localPort: 'number', targetHost: 'string', targetPort: 'number' }),
  spec('tunnels.close', 'stop-ssh-forward', 'ssh-forward-result', { serviceId: 'string', localPort: 'number' }),
  spec('operations.list', 'operation-list', 'operation-list-result', {}, { serviceId: 'string' }),
  spec('operations.get', 'operation-get', 'operation-get-result', { operationId: 'string' }),
  spec('operations.retryPersistence', 'operation-retry-persistence', 'operation-retry-result'),
  ...(['get', 'createFolder', 'renameFolder', 'renameConnection', 'deleteFolder', 'move', 'cloneConnection'] as const).map(action => ({
    ...spec(`workspace.tree.${action}`, `workspace-tree-${action}`, 'workspace-tree-result'),
    validate: (params: Record<string, unknown>) => {
      if (action === 'get') return
      // 连接改名/克隆不改变树的结构顺序，采用后写覆盖；其余树结构操作仍按 revision 拒绝过期写入。
      if (!['renameConnection', 'cloneConnection'].includes(action) && (!Number.isSafeInteger(params.expectedRevision) || (params.expectedRevision as number) < 0)) throw new Error('PROTOCOL_INVALID: revision')
      if (['createFolder', 'move'].includes(action) && params.parentId !== null && (typeof params.parentId !== 'string' || params.parentId.length > 200)) throw new Error('PROTOCOL_INVALID: parent')
      if (['createFolder', 'renameFolder', 'renameConnection'].includes(action)) validateFields(params, {name:'string'})
      if (['renameFolder', 'renameConnection', 'deleteFolder', 'cloneConnection'].includes(action)) validateFields(params, {id:'string'})
      // 默认只删分组并把子项提升到上一级；withChildren 为显式可选的整棵子树删除。
      if (action === 'deleteFolder' && params.withChildren !== undefined && typeof params.withChildren !== 'boolean') throw new Error('PROTOCOL_INVALID: withChildren')
      if (action === 'cloneConnection' && (typeof params.id !== 'string' || !params.id.trim() || params.id.length > MAX_ID_LENGTH)) throw new Error('PROTOCOL_INVALID: id')
      if (action === 'move') {
        const validRef = (value: unknown): boolean => {
          if (!controlObject(value)) return false
          const id = value.kind === 'folder' ? value.id : value.kind === 'connection' ? value.serviceId : undefined
          return typeof id === 'string' && !!id && id.length <= 200
        }
        if (!Array.isArray(params.nodes) || !params.nodes.length || params.nodes.length > 64 || !params.nodes.every(validRef) || params.before !== null && !validRef(params.before)) throw new Error('PROTOCOL_INVALID: move')
      }
    },
    validateResult: (data: Record<string, unknown>) => validateFields(data, {connectionTree:'object'}),
  })),
  // 删除保存的连接记录：幂等（不存在的 id 由宿主忽略），因此不要求 expectedRevision。
  {
    ...spec('workspace.tree.removeConnection', 'workspace-tree-remove-connection', 'workspace-tree-result', { ids: 'strings' }),
    validate: (params: Record<string, unknown>) => {
      validateFields(params, { ids: 'strings' })
      const ids = params.ids as string[]
      if (!ids.length || ids.length > MAX_REMOVE_IDS || ids.some(id => !id.trim() || id.length > MAX_ID_LENGTH)) throw new Error('PROTOCOL_INVALID: ids')
    },
    validateResult: (data: Record<string, unknown>) => validateFields(data, {connectionTree:'object'}),
  },
  {
    ...spec('workspace.tree.updateConnection', 'workspace-tree-updateConnection', 'workspace-tree-result'),
    validate: (params: Record<string, unknown>) => {
      validateFields(params, { id: 'string', name: 'string' }, { host: 'string', port: 'number', user: 'string', authKind: 'string', identityFile: 'string', password: 'string', jump: 'object', jumpEnabled: 'boolean', jumpCredential: 'string', containerId: 'string', containerName: 'string', target: 'object' })
      if (!String(params.id).trim() || String(params.id).length > MAX_ID_LENGTH) throw new Error('PROTOCOL_INVALID: id')
      if (!String(params.name).trim() || [...String(params.name)].length > 80) throw new Error('PROTOCOL_INVALID: name')
      if (params.port !== undefined && (!Number.isInteger(params.port) || (params.port as number) < 1 || (params.port as number) > 65535)) throw new Error('PROTOCOL_INVALID: port')
      if (params.host !== undefined && (!(params.host as string).trim() || (params.host as string).length > 255)) throw new Error('PROTOCOL_INVALID: host')
      if (params.user !== undefined && (!(params.user as string).trim() || (params.user as string).length > 100)) throw new Error('PROTOCOL_INVALID: user')
      if (params.identityFile !== undefined && (params.identityFile as string).length > 4096) throw new Error('PROTOCOL_INVALID: identityFile')
      if (params.containerId !== undefined && !/^[a-f0-9]{12,64}$/i.test(params.containerId as string)) throw new Error('PROTOCOL_INVALID: containerId')
      if (params.containerName !== undefined && (params.containerName as string).length > 255) throw new Error('PROTOCOL_INVALID: containerName')
      if (params.authKind !== undefined && !['default', 'password', 'publickey', 'keyboard-interactive'].includes(params.authKind as string)) throw new Error('PROTOCOL_INVALID: authKind')
      if (params.jump !== undefined) {
        const jump = params.jump as Record<string, unknown>
        validateFields(jump, { host: 'string', port: 'number', user: 'string' }, { authKind: 'string', identityFile: 'string' })
        if (!String(jump.host).trim() || String(jump.host).length > 255) throw new Error('PROTOCOL_INVALID: jump.host')
        if (!Number.isInteger(jump.port) || (jump.port as number) < 1 || (jump.port as number) > 65535) throw new Error('PROTOCOL_INVALID: jump.port')
        if (!String(jump.user).trim() || String(jump.user).length > 100) throw new Error('PROTOCOL_INVALID: jump.user')
        if (jump.authKind !== undefined && !['password', 'publickey', 'keyboard-interactive'].includes(jump.authKind as string)) throw new Error('PROTOCOL_INVALID: jump.authKind')
      }
      if (params.password !== undefined && (params.password as string).length > 4096) throw new Error('PROTOCOL_INVALID: password')
      if (params.jumpCredential !== undefined && (params.jumpCredential as string).length > 4096) throw new Error('PROTOCOL_INVALID: jumpCredential')
    },
    validateResult: (data: Record<string, unknown>) => validateFields(data, {connectionTree:'object'}),
  },
  spec('workspace.listPreferences.update', 'workspace-list-preferences', 'workspace-list-preferences-result', { key: 'string', preferences: 'object' }),
  spec('workspace.view', 'workspace-view', 'workspace-view-result', { key: 'string', layout: 'object' }),
  spec('workspace.migrationRetry', 'workspace-migration-retry', 'workspace-migration-result'),
  spec('conversation.snapshot', 'conversation-snapshot', 'hello'),
]
export const CONTROL_OPERATIONS = Object.fromEntries(CONTROL_DEFINITIONS.map(row => [row.method, row.legacyType]))
export const CONTROL_TYPES = CONTROL_DEFINITIONS.map(row => row.legacyType)
/** 注册表里出现的所有旧帧类型（字面量联合，不是 string）。 */
export type ControlLegacyType = (typeof CONTROL_DEFINITIONS)[number]['legacyType']
/**
 * 编译期覆盖守卫：注册表里有 legacyType、而 `protocol.ts` 的 `ControlRequest`
 * 没有对应成员时，下面的赋值会失败并把缺口类型打印出来。
 * 反向不检查：`activate-conversation` / `active-terminal` 是只存在于旧客户端的帧，
 * 私有覆盖层还会在运行期注册自己的类型。
 */
type MissingLegacyFrame = Exclude<ControlLegacyType, import('./protocol.ts').ControlRequest['type']>
const legacyFrameCoverage: MissingLegacyFrame extends never ? true : MissingLegacyFrame = true
void legacyFrameCoverage
export class ControlRegistry {
  private methods = new Map<string, ControlDefinition>()
  private legacy = new Map<string, ControlDefinition>()
  constructor(extra: readonly ControlDefinition[] = []) {
    for (const row of [...CONTROL_DEFINITIONS, ...extra]) {
      if (this.methods.has(row.method) || this.legacy.has(row.legacyType)) throw new Error('CONTROL_DUPLICATE: duplicate operation')
      this.methods.set(row.method, row); this.legacy.set(row.legacyType, row)
    }
  }
  byMethod(method: string): ControlDefinition {
    const row = this.methods.get(method)
    if (!row) throw new Error('METHOD_UNAVAILABLE: unknown control method')
    return row
  }
  byLegacy(type: string): ControlDefinition | undefined { return this.legacy.get(type) }
  validate(request: ControlInvocation): void { safeControlData(request.params); this.byMethod(request.meta.method).validate(request.params) }
}
export function methodForLegacy(type: string): string { return CONTROL_DEFINITIONS.find(row => row.legacyType === type)?.method ?? `provider.${type}` }
function requestId(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 100) throw new Error('PROTOCOL_INVALID: invalid request id')
  return value
}
export function readControlRequest(value: unknown, registry = new ControlRegistry()): ControlInvocation {
  if (!controlObject(value)) throw new Error('PROTOCOL_INVALID: expected request object')
  if (value.version !== 2) throw new Error('PROTOCOL_VERSION: unsupported control version')
  if (value.kind !== 'request' || typeof value.method !== 'string' || !controlObject(value.params) || Object.hasOwn(value, 'type')) throw new Error('PROTOCOL_INVALID: invalid request envelope')
  const result: ControlInvocation = { meta: { requestId: requestId(value.requestId), method: value.method, wireVersion: 2 }, params: value.params }
  registry.validate(result)
  return result
}
export function readLegacyControlRequest(value: Record<string, unknown>, registry: ControlRegistry): ControlInvocation {
  if (Object.hasOwn(value, 'method') || Object.hasOwn(value, 'params')) throw new Error('PROTOCOL_INVALID: mixed request formats')
  const definition = typeof value.type === 'string' && registry.byLegacy(value.type)
  if (!definition) throw new Error('METHOD_UNAVAILABLE: unknown control method')
  const { type: _type, requestId: id, ...params } = value
  const result: ControlInvocation = { meta: { requestId: requestId(id), method: definition.method, wireVersion: 1 }, params }
  registry.validate(result)
  return result
}
export function writeControlRequest(request: ControlInvocation, registry: ControlRegistry): Record<string, unknown> {
  registry.validate(request)
  if (request.meta.wireVersion === 2) return { version: 2, kind: 'request', requestId: request.meta.requestId, method: request.meta.method, params: request.params }
  if (Object.hasOwn(request.params, 'type') || Object.hasOwn(request.params, 'requestId') || Object.hasOwn(request.params, 'method') || Object.hasOwn(request.params, 'params')) throw new Error('PROTOCOL_INVALID: v1 parameter collision')
  return { ...request.params, type: registry.byMethod(request.meta.method).legacyType, requestId: request.meta.requestId }
}
export function writeControlReply(reply: ControlReply, registry: ControlRegistry, progressType?: string): Record<string, unknown> {
  const definition = registry.byMethod(reply.meta.method)
  const type = reply.error && !reply.data.error ? 'request-error' : reply.kind === 'progress' ? progressType : definition.responseType
  if (reply.kind === 'progress' && (!type || !definition.progressTypes?.includes(type))) throw new Error('PROTOCOL_INVALID: unknown progress')
  safeControlData(reply.data)
  if (reply.kind === 'progress') definition.validateProgress?.(type!, reply.data)
  else if (!reply.error) definition.validateResult?.(reply.data)
  const result = { ...reply.data, ...(reply.error && type === 'request-error' ? { message: reply.error.message } : {}), type, requestId: reply.meta.requestId }
  return reply.meta.wireVersion === 1 ? result : { version: 2, kind: reply.kind, requestId: reply.meta.requestId, ok: !reply.error, result, ...(reply.error ? { error: reply.error } : {}) }
}

/** Decode a receipt using the locally retained request identity and negotiated format. */
export function readControlReply(value: unknown, meta: ControlMeta, registry: ControlRegistry): ControlReply | undefined {
  if (!controlObject(value) || value.requestId !== meta.requestId) return
  const definition = registry.byMethod(meta.method)
  let kind: ControlReply['kind'], data: Record<string, unknown>, error: ControlError | undefined
  if (meta.wireVersion === 2) {
    if (value.version !== 2 || !['response', 'progress'].includes(String(value.kind)) || typeof value.ok !== 'boolean') return
    if (value.kind === 'progress' && !value.ok) return
    if (value.ok && !controlObject(value.result)) return
    if (value.result !== undefined && !controlObject(value.result)) return
    if (!value.ok) {
      if (!controlObject(value.error) || typeof value.error.code !== 'string' || typeof value.error.message !== 'string') return
      error = { code: value.error.code, message: value.error.message }
    } else if (value.error !== undefined) return
    kind = value.kind as ControlReply['kind']
    const { requestId: _id, ...result } = value.result as Record<string, unknown> ?? {}
    data = result
    // The operation definition owns compatibility discriminators; the wire result cannot select another operation.
    if (kind === 'progress') {
      if (!definition.progressTypes?.includes(String(data.type))) return
    } else data.type = error && (value.result === undefined || data.type === 'request-error') ? 'request-error' : definition.responseType
  } else {
    if (value.type !== definition.responseType && value.type !== 'request-error' && !definition.progressTypes?.includes(String(value.type))) return
    kind = definition.progressTypes?.includes(String(value.type)) ? 'progress' : 'response'
    const { requestId: _id, ...result } = value
    data = result
    if (value.type === 'request-error' || typeof value.error === 'string') error = { code: 'CONTROL_FAILED', message: String(value.error || value.message || '控制请求失败') }
  }
  try {
    safeControlData(data)
    if (kind === 'progress') definition.validateProgress?.(String(data.type), data)
    else if (!error) definition.validateResult?.(data)
  } catch (cause) {
    if (kind !== 'progress') return
    return { meta, kind: 'response', data: { type: 'request-error' }, error: { code: 'PROTOCOL_INVALID', message: cause instanceof Error ? cause.message : '控制进度格式无效，请重试' } }
  }
  return { meta, kind, data, ...(error ? { error } : {}) }
}
