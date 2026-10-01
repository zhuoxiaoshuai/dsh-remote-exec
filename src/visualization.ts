/**
 * Shared-session terminal host protocol.
 *
 * Each accepted socket attaches to ONE RemoteExecService session and mirrors
 * its live PTY stream; the shared session outlives any browser connection, so
 * the agent's executions and a human's keystrokes land in the same terminal.
 * Frame shapes live in ./protocol.ts. The upgrade is admitted by the host
 * connection service (Host/Origin fence plus browser session), not a local copy.
 */
import { compileCommandPolicy, type CompiledCommandPolicyConfig } from './command-policy.ts'
import type { SshProfiles, SshProfileInput } from './ssh-profiles.ts'
import type { Duplex } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { WebSocket, WebSocketServer } from 'ws'
import type { RemoteExecService } from './service.ts'
import type { IncomingMessage } from 'node:http'
import type { TerminalClientFrame, TerminalServerFrame } from './protocol.ts'
import type { HostOverlay, OverlayProgress } from './overlay-api.ts'

export const ROUTE = '/plugins/remote-exec'

/** Reasonable terminal viewport ceiling; larger values are client bugs. */
const MAX_DIMENSION = 10_000

/** Host connection admission. 401 is unauthenticated; 403 fails the Host/Origin fence. */
interface ConnectionFace {
  requestRejection(request: IncomingMessage): 401 | 403 | undefined
}

export interface VisualizationOptions {
  /** Accept keystrokes from the browser terminal (default: true). */
  commandPolicy?: CompiledCommandPolicyConfig
  sshProfiles?: SshProfiles
  overlay?: HostOverlay
  serviceFor(sessionId: string): RemoteExecService
  allowTerminalInput?: boolean
}

interface AttachedSocket {
  ws: WebSocket
  conversationId?: string
  service: RemoteExecService
  serviceId?: string
}

/** Message types routed to the control handler; everything else is a terminal frame. */
const CONTROL_MESSAGE_TYPES = [
  'ssh-history', 'ssh-history-delete', 'ssh-password-forget',
  'batch-start', 'batch-cancel',
  'test-ssh-connection', 'create-ssh-session', 'confirm-ssh-host',
  'test-docker-engine', 'docker-containers', 'create-docker-session',
  'close-service', 'reconnect', 'clone-service', 'takeover', 'hand-back',
]

export function registerVisualization(ctx: Context, opts: VisualizationOptions): () => void {
  const allowTerminalInput = opts.allowTerminalInput !== false
  const connection = (ctx as Context & { connection: ConnectionFace }).connection
  const wss = new WebSocketServer({ noServer: true })
  const attached = new Set<AttachedSocket>()
  const commandPolicy = opts.commandPolicy || compileCommandPolicy({policy:'blacklist'})
  const matches = (socket: AttachedSocket, payload: unknown) => socket.conversationId === (payload as {conversationId?: string})?.conversationId
  const roster = (service: RemoteExecService) => service.list().map(row => {
    const skip = new Set(['recovery','id','name','control','type','host','port','user','shellGeneration','status','error','commandRisk','namespace','containerId','containerName','engine','active','lastUsed'])
    const extra = Object.fromEntries(Object.entries(row).filter(([key, value]) => !skip.has(key) && value !== undefined))
    return { recovery: row.recovery, id: row.id, name: row.name, control: row.control, type: row.type, host: row.host, port: row.port, user: row.user, shellGeneration: row.shellGeneration, status: row.status, error: row.error, commandRisk: row.commandRisk, ...(row.namespace ? { namespace: row.namespace } : {}), ...(row.containerId ? { containerId: row.containerId, containerName: row.containerName } : {}), ...(row.engine ? { engine: true } : {}), ...extra }
  })
  const broadcastRoster = () => {
    for (const socket of attached) send(socket.ws, { type: 'roster-update', services: roster(socket.service), warning:socket.service.persistenceWarning })
  }
  const disposeRemoved = (ctx.on as Function)('api-session/removed', (id: string) => {
    for (const socket of attached) if (socket.conversationId === id) {
      socket.ws.close(1008, 'Conversation removed')
    }
  })
  const disposeBatch = ctx.on('remote-exec/batch', payload => {
    for (const socket of attached) if (matches(socket, payload)) send(socket.ws, {type:'batch-update', snapshot:payload.snapshot})
  })
  const disposeRoster = ctx.on('remote-exec/roster', broadcastRoster)
  const disposeControl = ctx.on('remote-exec/control', payload => {
    for (const socket of attached) if (matches(socket, payload)) send(socket.ws, { type: 'control', ...payload })
  })
  const disposeAgentTrace = ctx.on('remote-exec/agent-trace', payload => {
    for (const socket of attached) if (matches(socket, payload)) send(socket.ws, { type: 'agent-trace', serviceId: payload.serviceId, entries: payload.entries })
  })
  const browserScans = new WeakMap<WebSocket, { abort: AbortController; scanId?: string }>()
  const control = async (ws: WebSocket, message: any) => {
    const socket = [...attached].find(socket => socket.ws === ws)
    if (!socket) return
    const service = socket.service
    const requestId = message.requestId
    if (typeof requestId !== 'string' || !requestId || requestId.length > 100) return
    let diagnostic: OverlayProgress | undefined
    let sshSecret: string | undefined
    try {
      if (await opts.overlay?.handleControl({ service, message, requestId, ws, send: frame => send(ws, frame as TerminalServerFrame), allowTerminalInput, browserScans })) return
      if (message.type === 'ssh-history' || message.type === 'ssh-history-delete' || message.type === 'ssh-password-forget') {
        if (message.type !== 'ssh-history') {
          if (!allowTerminalInput) throw new Error('Human terminal input is disabled')
          if (typeof message.profileId !== 'string' || !/^[a-f0-9]{64}$/.test(message.profileId)) throw new Error('Invalid SSH profile')
          await opts.sshProfiles?.forget(message.profileId, message.type === 'ssh-password-forget')
        }
        send(ws, {type:'ssh-history-result',requestId,...(opts.sshProfiles?.list() ?? {sshProfiles:[],passwordStorage:false})})
      } else if (message.type === 'batch-start' || message.type === 'batch-cancel') {
        if (!allowTerminalInput) throw new Error('Human terminal input is disabled')
        const batch = service.getBatch(commandPolicy)
        if (message.type === 'batch-start') batch.start(message.serviceIds, message.command, message.confirmed, requestId)
        else batch.cancel(message.batchId)
        send(ws, {type:'batch-result', requestId, snapshot: batch.snapshot})
      } else if (message.type === 'create-ssh-session' || message.type === 'test-ssh-connection') {
        for (const flag of ['useSavedPassword', 'rememberPassword']) if (message[flag] !== undefined && typeof message[flag] !== 'boolean') throw new Error('Invalid SSH preference')
        if (message.profileId !== undefined && typeof message.profileId !== 'string') throw new Error('Invalid SSH profile')
        if (typeof message.host !== 'string' || (message.port !== undefined && (!Number.isInteger(message.port) || message.port < 1 || message.port > 65535)) || (message.user !== undefined && typeof message.user !== 'string') || (message.password !== undefined && typeof message.password !== 'string') || (message.name !== undefined && typeof message.name !== 'string')) throw new Error('Invalid SSH session request')
        if (message.useSavedPassword && !allowTerminalInput) throw new Error('Human terminal input is disabled')
        if (message.useSavedPassword && !opts.sshProfiles) throw new Error('SSH password storage is unavailable')
        const target: SshProfileInput = opts.sshProfiles ? await opts.sshProfiles.resolve(message) : message
        sshSecret = target.password
        if (message.type === 'test-ssh-connection') {
          if (message.fingerprint !== undefined && typeof message.fingerprint !== 'string') throw new Error('Invalid SSH fingerprint')
          const abort = new AbortController()
          const cancel = () => abort.abort()
          ws.once('close', cancel)
          try {
            await service.testSsh(target, abort.signal, message.fingerprint)
            send(ws, { type: 'ssh-test-result', requestId, success: true })
          } finally { ws.off('close', cancel) }
          return
        }
        const created = await service.createSsh({ host: target.host, port: target.port, user: target.user, password: target.password, name: target.name })
        let warning: string | undefined
        try { warning = await opts.sshProfiles?.save(target) } catch { warning = '连接已成功，但无法保存连接历史' }
        send(ws, { type: 'created', requestId, service: created, warning })
      } else if (message.type === 'test-docker-engine') {
        const abort = new AbortController()
        const cancel = () => abort.abort()
        ws.once('close', cancel)
        try {
          await service.pingDockerEngine(abort.signal)
          send(ws, { type: 'docker-engine-test-result', requestId, success: true })
        } finally { ws.off('close', cancel) }
      } else if (message.type === 'docker-containers' || message.type === 'create-docker-session') {
        if (message.engine !== undefined && typeof message.engine !== 'boolean') throw new Error('Invalid Docker target')
        if (message.engine === true) {
          if (message.host !== undefined || message.user !== undefined || message.password !== undefined || message.port !== undefined) throw new Error('本机容器不要填写主机')
          const abort = new AbortController()
          const cancel = () => abort.abort()
          ws.once('close', cancel)
          try {
            if (message.type === 'docker-containers') {
              const containers = await service.listDockerContainers({ engine: true }, abort.signal)
              send(ws, { type: 'docker-containers-response', requestId, containers })
              return
            }
            if (typeof message.containerId !== 'string') throw new Error('请先选择容器')
            if (message.containerName !== undefined && typeof message.containerName !== 'string') throw new Error('Invalid container name')
            if (message.name !== undefined && typeof message.name !== 'string') throw new Error('Invalid Docker session request')
            const created = await service.createDocker({ engine: true, name: message.name, containerId: message.containerId, containerName: message.containerName }, abort.signal)
            send(ws, { type: 'created', requestId, service: created })
          } finally { ws.off('close', cancel) }
          return
        }
        for (const flag of ['useSavedPassword', 'rememberPassword']) if (message[flag] !== undefined && typeof message[flag] !== 'boolean') throw new Error('Invalid SSH preference')
        if (message.profileId !== undefined && typeof message.profileId !== 'string') throw new Error('Invalid SSH profile')
        if (message.type === 'docker-containers' && typeof message.serviceId === 'string') {
          const abort = new AbortController()
          const cancel = () => abort.abort()
          ws.once('close', cancel)
          try {
            const containers = await service.listDockerFor(message.serviceId, abort.signal)
            send(ws, { type: 'docker-containers-response', requestId, containers })
          } finally { ws.off('close', cancel) }
          return
        }
        if (typeof message.host !== 'string' || (message.port !== undefined && (!Number.isInteger(message.port) || message.port < 1 || message.port > 65535)) || (message.user !== undefined && typeof message.user !== 'string') || (message.password !== undefined && typeof message.password !== 'string') || (message.name !== undefined && typeof message.name !== 'string')) throw new Error('Invalid Docker session request')
        if (message.useSavedPassword && !allowTerminalInput) throw new Error('Human terminal input is disabled')
        if (message.useSavedPassword && !opts.sshProfiles) throw new Error('SSH password storage is unavailable')
        const target: SshProfileInput = opts.sshProfiles ? await opts.sshProfiles.resolve(message) : message
        sshSecret = target.password
        const abort = new AbortController()
        const cancel = () => abort.abort()
        ws.once('close', cancel)
        try {
          if (message.type === 'docker-containers') {
            const containers = await service.listDockerContainers(target, abort.signal)
            send(ws, { type: 'docker-containers-response', requestId, containers })
            return
          }
          if (typeof message.containerId !== 'string') throw new Error('请先选择容器')
          if (message.containerName !== undefined && typeof message.containerName !== 'string') throw new Error('Invalid container name')
          const created = await service.createDocker({ host: target.host, port: target.port, user: target.user, password: target.password, name: target.name, containerId: message.containerId, containerName: message.containerName }, abort.signal)
          let warning: string | undefined
          try { warning = await opts.sshProfiles?.save(target) } catch { warning = '连接已成功，但无法保存连接历史' }
          send(ws, { type: 'created', requestId, service: created, warning })
        } finally { ws.off('close', cancel) }
      } else if (message.type === 'confirm-ssh-host') {
        if (typeof message.serviceId !== 'string' || typeof message.fingerprint !== 'string') throw new Error('Invalid SSH host confirmation')
        service.confirmSshHost(message.serviceId, message.fingerprint)
        await service.connect(message.serviceId)
        send(ws, { type: 'reconnected', requestId, serviceId: message.serviceId, newSession: true })
      } else if (message.type === 'takeover' || message.type === 'hand-back') {
        if (!allowTerminalInput) throw new Error('Human terminal input is disabled')
        if (typeof message.serviceId !== 'string') throw new Error('Invalid service')
        if (message.type === 'takeover') service.takeover(message.serviceId)
        else service.handBack(message.serviceId)
        send(ws, { type: 'control', requestId, serviceId: message.serviceId, control: service.controlOf(message.serviceId) })
      } else if (message.type === 'clone-service') {
        if (!allowTerminalInput) throw new Error('Human terminal input is disabled')
        if (typeof message.serviceId !== 'string') throw new Error('Invalid service')
        const abort = new AbortController()
        const cancel = () => abort.abort()
        const start = Date.now()
        ws.once('close', cancel)
        try {
          const created = await service.cloneService(message.serviceId, abort.signal, progress => {
            diagnostic = { ...progress, elapsedMs: Date.now() - start }
            send(ws, { type: opts.overlay?.progressType || 'progress', requestId, diagnostic } as TerminalServerFrame)
          }, requestId)
          send(ws, { type: 'created', requestId, service: created })
        } finally { ws.off('close', cancel) }
      } else if (message.type === 'close-service') {
        const ids = closeServiceIds(message)
        await service.closeServices(ids)
        send(ws, { type: 'closed', requestId, serviceId: ids[0], ...(ids.length > 1 ? { serviceIds: ids } : {}) })
      } else if (message.type === 'reconnect') {
        if (typeof message.serviceId !== 'string') throw new Error('Invalid service')
        const newSession = service.statusOf(message.serviceId) !== 'online'
        if (message.password !== undefined && typeof message.password !== 'string') throw new Error('密码格式不正确')
        if (message.rememberPassword !== undefined && typeof message.rememberPassword !== 'boolean') throw new Error('记住密码选项不正确')
        if (message.containerId !== undefined && typeof message.containerId !== 'string') throw new Error('容器标识无效')
        if (message.containerName !== undefined && typeof message.containerName !== 'string') throw new Error('容器名称无效')
        sshSecret = message.password
        if (message.password !== undefined || message.target !== undefined || message.containerId !== undefined) service.supplyConnection(message.serviceId,message)
        await service.connect(message.serviceId)
        const saved = message.rememberPassword === true ? await service.rememberSshPassword(message.serviceId) : undefined
        send(ws, { type: 'reconnected', requestId, serviceId: message.serviceId, newSession, ...saved })
      }
    } catch (error) {
      const rawText = error instanceof Error ? error.message : String(error)
      const text = sshSecret ? rawText.split(sshSecret).join('[已隐藏]') : rawText
      const serviceId = error instanceof Error && 'serviceId' in error && typeof error.serviceId === 'string' ? error.serviceId : undefined
      send(ws, { type: 'request-error', requestId, message: text, serviceId, ...(error instanceof Error && 'confirmationRequired' in error ? {confirmationRequired:true} : {}), ...opts.overlay?.formatError?.(error, diagnostic) })
    }
  }

  const disposeStatus = ctx.on('remote-exec/status', payload => {
    for (const socket of attached) {
      if (!matches(socket, payload)) continue
      if (socket.serviceId === undefined || socket.serviceId === payload.serviceId) send(socket.ws, { type: 'status', ...payload })
    }
  })

  const disposeTerminal = ctx.on('remote-exec/terminal', payload => {
    for (const socket of attached) {
      if (!matches(socket, payload)) continue
      if (socket.serviceId === payload.serviceId) send(socket.ws, { type: 'output', data: payload.text })
    }
  })

  // When the agent starts executing on a service, ask every connected client
  // to open the panel and select that service. This does not move keyboard
  // focus. Only fires for agent-triggered runs; human keystrokes do not trigger this.
  const disposeCommandRisk = ctx.on('remote-exec/command-risk', payload => {
    for (const socket of attached) {
      if (!matches(socket, payload)) continue
      if (socket.serviceId === undefined || socket.serviceId === payload.serviceId) send(socket.ws, { type: 'command-risk', ...payload })
    }
  })

  const disposeRunStarted = ctx.on('remote-exec/run-started', payload => {
    if (payload.source !== 'agent') return
    for (const socket of attached) {
      if (!matches(socket, payload)) continue
      send(socket.ws, { type: 'open-request', serviceId: payload.serviceId })
    }
  })

  const disposeRoute = ctx.webServer.registerUpgrade({
    path: ROUTE,
    handler(req, socket: Duplex, head) {
      const rejection = connection.requestRejection(req)
      if (rejection !== undefined) {
        rejectUpgrade(socket, rejection)
        return
      }
      wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req))
    },
  })

  wss.on('connection', (ws, req) => {
    const conversationId = new URL(req.url || '/', 'http://localhost').searchParams.get('conversationId') || undefined
    let selected: RemoteExecService
    try { selected = opts.serviceFor(conversationId || ''); if (!selected) throw new Error('缺少对话') } catch { send(ws, {type:'error', message:'请先选择有效的 DSH 对话'}); ws.close(1008); return }
    const service = selected
    const socket: AttachedSocket = { ws, conversationId, service }
    attached.add(socket)
    send(ws, {
      type: 'hello',
      services: roster(socket.service),
      warning: service.persistenceWarning,
      terminalInput: allowTerminalInput,
      ...opts.overlay?.helloFields(service),
      traces: service.agentTraces?.() ?? {},
    })
    if (service.batchSnapshot) send(ws, {type:'batch-update', snapshot:service.batchSnapshot})
    ws.on('message', raw => {
      try { if (opts.serviceFor(conversationId || '') !== service) throw new Error('Conversation replaced') }
      catch { ws.close(1008, 'Conversation unavailable'); return }
      let message
      try { message = JSON.parse(String(raw)) } catch { return }
      if (message?.type === 'activate-conversation') { service.activate(ws,true); return }
      if (message?.type === 'active-terminal') {
        service.setActiveViewer(ws, typeof message.serviceId === 'string' ? message.serviceId : undefined)
        return
      }
      if (CONTROL_MESSAGE_TYPES.includes(message?.type) || opts.overlay?.controlTypes.includes(message?.type)) {
        void control(ws, message)
      } else handleFrame(socket, service, allowTerminalInput, String(raw), opts.overlay)
    })
    ws.on('close', () => { attached.delete(socket); service.setActiveViewer?.(ws); service.activate(ws,false) })
    ws.on('error', () => { attached.delete(socket); service.setActiveViewer?.(ws) })
  })

  return () => {
    disposeBatch()
    disposeRemoved()
    disposeRoster()
    disposeControl()
    disposeAgentTrace()
    disposeTerminal()
    disposeStatus()
    disposeRunStarted()
    disposeCommandRisk()
    disposeRoute()
    for (const socket of attached) {
      try {
        socket.ws.terminate()
      } catch {
        // already gone
      }
    }
    attached.clear()
    wss.close()
  }
}

/**
 * One frame up from the browser terminal: attach to a service, or pipe
 * keystrokes / resizes into the service bound to this socket at open.
 */
function handleFrame(
  socket: AttachedSocket,
  service: RemoteExecService,
  allowTerminalInput: boolean,
  raw: string,
  overlay?: HostOverlay,
): void {
  let message: TerminalClientFrame & { serviceId?: unknown }
  try {
    message = JSON.parse(raw)
  } catch {
    return
  }
  if (!message || typeof message.type !== 'string') return

  if (message.type === 'open') {
    if (socket.serviceId !== undefined) return
    const serviceId = typeof message.serviceId === 'string' ? message.serviceId : ''
    const snapshot = service.list().find(item => item.id === serviceId)
    if (!snapshot) {
      send(socket.ws, { type: 'error', message: `unknown service '${serviceId}'` })
      return
    }
    socket.serviceId = serviceId
    send(socket.ws, {
      type: 'attached',
      serviceId,
      transcript: service.terminalTailOf(serviceId, Number.MAX_SAFE_INTEGER),
    })
    send(socket.ws, { type: 'status', serviceId, status: snapshot.status, error: snapshot.error })
    if (snapshot.control) send(socket.ws, { type: 'control', serviceId, control: snapshot.control })
    if (snapshot.type !== 'ssh' && !(overlay?.skipAttachConnect && snapshot.type === overlay.kind)) void service.connect(serviceId).catch(error => {
      // Also report failures that happen before connect emits a status event.
      send(socket.ws, { type: 'error', message: error instanceof Error ? error.message : String(error) })
    })
    return
  }

  const frameServiceId = socket.serviceId
  if (!frameServiceId) return

  if (message.type === 'input') {
    if (!allowTerminalInput) return
    if (typeof message.data !== 'string' || message.data.length === 0) return
    try { service.input(frameServiceId, message.data) } catch (error) { send(socket.ws, { type: 'error', message: error instanceof Error ? error.message : String(error) }) }
    return
  }

  if (message.type === 'resize') {
    const cols = Number(message.cols)
    const rows = Number(message.rows)
    if (
      Number.isFinite(cols) && Number.isFinite(rows) &&
      cols > 0 && rows > 0 && cols <= MAX_DIMENSION && rows <= MAX_DIMENSION
    ) {
      service.resize(frameServiceId, Math.floor(cols), Math.floor(rows))
    }
  }
}

function rejectUpgrade(socket: Duplex, status: 401 | 403): void {
  const reason = status === 401 ? 'Unauthorized' : 'Forbidden'
  socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\n\r\n`)
  socket.destroy()
}

function closeServiceIds(message: { serviceId?: unknown; serviceIds?: unknown }): string[] {
  if (message.serviceIds !== undefined) {
    if (!Array.isArray(message.serviceIds) || message.serviceIds.some(id => typeof id !== 'string' || !id.trim())) throw new Error('Invalid service')
    const ids = [...new Set(message.serviceIds.map(id => String(id).trim()))]
    if (!ids.length || ids.length > 64) throw new Error('请选择要关闭的终端')
    return ids
  }
  if (typeof message.serviceId !== 'string' || !message.serviceId.trim()) throw new Error('Invalid service')
  return [message.serviceId]
}

function send(ws: WebSocket, frame: TerminalServerFrame): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame))
}
