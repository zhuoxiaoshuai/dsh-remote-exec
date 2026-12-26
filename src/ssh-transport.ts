import { createHash } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { readFileSync } from 'node:fs'
import type { Duplex } from 'node:stream'
import ssh2, { Client, type AuthMethod, type ClientChannel, type ConnectConfig, type ParsedKey } from 'ssh2'
import { abortError, type RemoteExecConnectOptions, type RemoteExecSession, type RemoteExecRuntime, type SshHopName } from './adapter.ts'
import type { FileHandle } from './files/contracts.ts'
import { attachPtyStream } from './pty-stream.ts'

const { utils } = ssh2
const FORWARD_TIMEOUT_MS = 10_000
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024

/** Explicit adapter options win; otherwise honor OpenSSH's conventional agent socket. */
export function resolveSshAgent(options: RemoteExecConnectOptions): ConnectConfig['agent'] {
  const input = options as RemoteExecConnectOptions & { agent?: ConnectConfig['agent']; identityAgent?: string }
  const configured = input.agent ?? input.identityAgent
  if (!configured) return process.env.SSH_AUTH_SOCK
  if (configured === 'SSH_AUTH_SOCK') return process.env.SSH_AUTH_SOCK
  if (typeof configured === 'string' && configured.startsWith('$')) return process.env[configured.slice(1)]
  return configured
}

export function sshError(error: unknown): Error {
  const value = error instanceof Error ? error : new Error(String(error))
  const code = (value as NodeJS.ErrnoException).code
  if (code === 'ECONNREFUSED') return new Error('CONNECTION_REFUSED: SSH server refused the connection')
  if (code === 'ETIMEDOUT') return new Error('CONNECTION_TIMEOUT: SSH connection timed out')
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new Error('HOST_UNREACHABLE: SSH host could not be resolved')
  if (/All configured authentication methods failed/i.test(value.message)) return new Error('AUTH_FAILED: SSH authentication failed')
  return value
}

export function hopName(hop?: SshHopName): 'Jump' | 'Target' {
  return hop === 'jump' ? 'Jump' : 'Target'
}

function authName(kind?: RemoteExecConnectOptions['authKind']): string {
  if (kind === 'publickey' || kind === 'default-keys') return 'public key'
  if (kind === 'keyboard-interactive') return 'keyboard-interactive'
  return 'password'
}

/** Keep CODE: message. Say which hop and which auth failed. */
export function annotateSshError(error: Error, options: RemoteExecConnectOptions): Error {
  if (/\b(Jump|Target)\b/.test(error.message)) return error
  const hop = hopName(options.hop)
  const code = error.message.split(':')[0]
  if (code === 'AUTH_FAILED') return new Error(`AUTH_FAILED: ${hop} ${authName(options.authKind)} authentication failed`)
  if (code === 'HOST_KEY_UNTRUSTED') return new Error(`HOST_KEY_UNTRUSTED: ${hop} ${error.message.slice(code.length + 1).trim()}`)
  if (code === 'NO_PRIVATE_KEY') return new Error(`NO_PRIVATE_KEY: ${hop} no default SSH private key was found`)
  if (code === 'CONNECTION_REFUSED' || code === 'CONNECTION_TIMEOUT' || code === 'HOST_UNREACHABLE' || code === 'CONNECTION_LOST') {
    return new Error(`${code}: ${hop} ${error.message.slice(code.length + 1).trim()}`)
  }
  return error
}

/** Read one key file. Passphrase errors stay distinct from an SSH password failure. */
export function readPrivateKey(file: string, passphrase: string | undefined, hop: SshHopName = 'target'): ParsedKey {
  const label = hopName(hop)
  let raw: Buffer
  try { raw = readFileSync(file) }
  catch { throw new Error(`KEY_UNREADABLE: ${label} private key file cannot be read`) }
  const parsed = utils.parseKey(raw, passphrase)
  const failure = parsed instanceof Error ? parsed : Array.isArray(parsed) ? parsed.find(item => item instanceof Error) : undefined
  if (failure instanceof Error || !parsed) {
    const message = failure instanceof Error ? failure.message : ''
    if (/passphrase|integrity check/i.test(message)) throw new Error(`KEY_PASSPHRASE: ${label} private key passphrase is incorrect`)
    throw new Error(`KEY_PARSE: ${label} private key could not be parsed`)
  }
  const key = Array.isArray(parsed) ? parsed.find(item => !(item instanceof Error)) : parsed
  if (!key || key instanceof Error) throw new Error(`KEY_PARSE: ${label} private key could not be parsed`)
  return key
}

export interface SshEndpoint {
  host: string
  port: number
  username: string
}

/** ssh:// or docker:// host URL. User lives in the path, never in the userinfo. */
export function parseSshEndpoint(endpoint: string): SshEndpoint {
  const url = new URL(endpoint)
  if ((url.protocol !== 'ssh:' && url.protocol !== 'docker:') || !url.hostname || url.username || url.password) throw new Error('Invalid SSH endpoint')
  const host = url.hostname
  const port = Number(url.port || 22)
  const username = decodeURIComponent(url.pathname.replace(/^\//, ''))
  if (!username) throw new Error('Invalid SSH user')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SSH port')
  return { host, port, username }
}

interface OpenClient {
  client: Client
  end(): void
}

/** Capability owner shared by SSH and Docker. PTY construction is lazy and single-flight. */
export function createConnectionRuntime(
  terminal: () => Promise<RemoteExecSession>,
  files: () => Promise<FileHandle>,
  end: () => void,
  forward?: (host: string, port: number) => Promise<Duplex>,
  watch?: (notify: Parameters<NonNullable<RemoteExecSession['setLifecycleHandler']>>[0]) => void,
  extraTerminal?: (signal?: AbortSignal) => Promise<RemoteExecSession>,
): RemoteExecRuntime {
  let closed = false
  let session: RemoteExecSession | undefined
  let opening: Promise<void> | undefined
  let output: Parameters<NonNullable<RemoteExecSession['setOutputHandler']>>[0] | undefined
  let lifecycle: Parameters<NonNullable<RemoteExecSession['setLifecycleHandler']>>[0] | undefined
  let dimensions: [number, number] = [80, 24]
  const handles = new Set<FileHandle>()
  const channels = new Set<RemoteExecSession>()
  const runtime: RemoteExecRuntime = {
    get terminalReady() { return !!session },
    async ensureTerminal() {
      if (closed) throw new Error('CONNECTION_LOST: connection closed')
      if (!opening) opening = terminal().then(async value => {
        if (closed) { await value.close(); throw new Error('CONNECTION_LOST: connection closed') }
        session = value
        if (output) value.setOutputHandler?.(output)
        value.setLifecycleHandler?.(notify)
        value.resize(...dimensions)
      }).catch(error => { opening = undefined; throw error })
      await opening
    },
    async openFiles() {
      if (closed) throw new Error('CONNECTION_LOST: connection closed')
      const handle = await files()
      if (closed) { await handle.close(); throw new Error('CONNECTION_LOST: connection closed') }
      handles.add(handle)
      return handle
    },
    setOutputHandler(handler) { output = handler; session?.setOutputHandler?.(handler) },
    setLifecycleHandler(handler) { lifecycle = handler },
    async exec(command, opts) { await runtime.ensureTerminal(); return session!.exec(command, opts) },
    input(data) { void runtime.ensureTerminal().then(() => session!.input(data), error => lifecycle?.({ type: 'error', error })) },
    resize(cols, rows) { dimensions = [cols, rows]; session?.resize(cols, rows) },
    detachExec(reason) { session?.detachExec?.(reason) },
    openForward: forward,
    async close() {
      if (closed) return
      closed = true
      // Force-drop the transport first: a hung handle/file cleanup must never
      // keep a terminal close request or remote flood connection alive.
      try { end() } catch { /* transport already gone */ }
      const work: Array<Promise<unknown>> = []
      for (const handle of handles) work.push(Promise.resolve().then(() => handle.close()))
      handles.clear()
      const owned = session
      if (owned) work.push(Promise.resolve().then(() => owned.close()))
      const activeChannels = [...channels]
      channels.clear()
      for (const channel of activeChannels) work.push(Promise.resolve().then(() => channel.close()))
      if (!work.length) return
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<'timeout'>(resolve => {
        timer = setTimeout(() => resolve('timeout'), 1500)
        timer.unref?.()
      })
      try { await Promise.race([Promise.allSettled(work), timeout]) }
      finally { if (timer) clearTimeout(timer) }
    },
  }
  if (extraTerminal) {
    runtime.openChannel = async (signal?: AbortSignal) => {
      if (closed) throw new Error('CONNECTION_LOST: connection closed')
      if (signal?.aborted) throw abortError()
      const raw = await extraTerminal(signal)
      if (closed || signal?.aborted) {
        await raw.close().catch(() => {})
        throw closed ? new Error('CONNECTION_LOST: connection closed') : abortError()
      }
      let finished = false
      let onLifecycle: Parameters<NonNullable<RemoteExecSession['setLifecycleHandler']>>[0] | undefined
      const finish = () => { if (finished) return; finished = true; channels.delete(tracked) }
      const tracked: RemoteExecSession = {
        exec: (command, opts) => raw.exec(command, opts),
        input: data => raw.input(data),
        resize: (cols, rows) => raw.resize(cols, rows),
        ...(raw.setOutputHandler ? { setOutputHandler: handler => raw.setOutputHandler?.(handler) } : {}),
        ...(raw.setLifecycleHandler ? { setLifecycleHandler: handler => { onLifecycle = handler } } : {}),
        ...(raw.detachExec ? { detachExec: reason => raw.detachExec?.(reason) } : {}),
        ...(raw.openForward ? { openForward: (host, port) => raw.openForward!(host, port) } : {}),
        async close() {
          finish()
          await raw.close()
        },
      }
      raw.setLifecycleHandler?.(event => { finish(); onLifecycle?.(event) })
      channels.add(tracked)
      return tracked
    }
  }
  function notify(event: Parameters<NonNullable<RemoteExecSession['setLifecycleHandler']>>[0] extends (event: infer E) => void ? E : never) {
    if (closed) return
    lifecycle?.(event)
    void runtime.close()
  }
  watch?.(notify)
  return runtime
}

export function openSshTerminal(client: Client, open: (client: Client, done: (error: Error | undefined, channel?: ClientChannel) => void) => void, message: string, confirm?: (channel: ClientChannel) => Promise<void>, signal?: AbortSignal, logging = true): Promise<RemoteExecSession> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return }
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const abort = () => fail(abortError())
    timer = setTimeout(() => fail(new Error('CONNECTION_TIMEOUT: terminal setup timed out')), 10_000)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      open(client, (error, channel) => {
        if (settled) { channel?.close(); return }
        if (error || !channel) { fail(error ?? new Error('PTY_FAILED: terminal unavailable')); return }
        settled = true
        cleanup()
        const value = attachPtyChannel(client, channel, () => {}, message, logging)
        Promise.resolve(confirm?.(channel)).then(() => resolve(value), async failure => { await value.close(); reject(failure) })
      })
    } catch (error) { fail(error instanceof Error ? error : new Error(String(error))) }
  })
}

export function openForwardChannel(client: Client, host: string, port: number, signal?: AbortSignal, timeoutMs = FORWARD_TIMEOUT_MS): Promise<ClientChannel> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return }
    let settled = false
    const finish = (error?: Error, stream?: ClientChannel) => {
      if (settled) { stream?.close(); return }
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(stream!)
    }
    const abort = () => finish(abortError())
    const timer = setTimeout(() => finish(new Error('CONNECTION_TIMEOUT: SSH port forward timed out')), timeoutMs)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      client.forwardOut('127.0.0.1', 0, host, port, (error, stream) => {
        if (error || !stream) finish(error ? sshError(error) : new Error('CONNECTION_REFUSED: SSH port forward failed'))
        else finish(undefined, stream)
      })
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

/** Authenticate and return a live client. Caller owns end(). One jump uses forwardOut, not a nested shell. */
export async function openSshClient(endpoint: string, signal: AbortSignal | undefined, options: RemoteExecConnectOptions, timeoutMs = 10_000): Promise<OpenClient> {
  if (signal?.aborted) throw abortError()
  if (options.jump) {
    const jump = await openSshClient(options.jump.endpoint, signal, { ...options.jump.options, hop: 'jump' }, timeoutMs)
    let target: OpenClient | undefined
    try {
      const dest = parseSshEndpoint(endpoint)
      const sock = await openForwardChannel(jump.client, dest.host, dest.port, signal)
      target = await openSshClient(endpoint, signal, { ...options, jump: undefined, sock, hop: 'target' }, timeoutMs)
      const opened = target
      return { client: opened.client, end: () => { opened.end(); jump.end() } }
    } catch (error) {
      target?.end()
      jump.end()
      throw error
    }
  }
  const { host, port, username } = parseSshEndpoint(endpoint)
  const hop = options.hop ?? 'target'
  const kind = options.authKind ?? (options.keyboardInteractive !== undefined ? 'keyboard-interactive' : options.privateKeys?.length ? 'publickey' : options.password !== undefined ? 'password' : 'default-keys')
  const agent = kind === 'password' || kind === 'keyboard-interactive' ? undefined : resolveSshAgent(options)
  if (kind !== 'keyboard-interactive' && kind !== 'password' && !options.privateKeys?.length && !agent) throw annotateSshError(new Error('NO_PRIVATE_KEY: No default SSH private key was found'), { ...options, hop, authKind: kind })
  const client = new Client()
  let ended = false
  const end = () => {
    ended = true
    // Closing a terminal is explicit: send the disconnect and destroy the
    // socket immediately instead of waiting for a flush that may never drain.
    try { client.end() } catch { /* already closed */ }
    try { client.destroy() } catch { /* already destroyed */ }
  }
  let kbdintError: Error | undefined
  await new Promise<void>((resolve, reject) => {
    let settled = false
    let verificationError: Error | undefined
    let deniedFingerprint: string | undefined
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      client.off('ready', onReady)
      client.off('close', onClose)
    }
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      cleanup()
      end()
      const tagged = { ...options, hop, authKind: kind }
      reject(verificationError ?? kbdintError ?? (deniedFingerprint ? new Error(`HOST_KEY_UNTRUSTED: ${hopName(hop)} ${deniedFingerprint}`) : annotateSshError(sshError(error), tagged)))
    }
    const abort = () => fail(abortError())
    const onClose = () => fail(new Error('CONNECTION_LOST: SSH connection closed before the session was ready'))
    const timer = setTimeout(() => fail(new Error('CONNECTION_TIMEOUT: SSH shell setup timed out')), timeoutMs)
    signal?.addEventListener('abort', abort, { once: true })
    const onConnectError = (error: Error) => fail(error)
    const onReady = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }
    client.on('error', onConnectError)
    client.once('close', () => client.off('error', onConnectError))
    client.once('close', onClose)
    client.once('ready', onReady)
    if (kind === 'keyboard-interactive') {
      client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
        if (prompts.length !== 1) {
          kbdintError = new Error(`KBDINT_FAILED: ${hopName(hop)} keyboard-interactive authentication failed`)
          finish([])
          return
        }
        finish([options.keyboardInteractive ?? ''])
      })
    }
    if (signal?.aborted) { abort(); return }
    try {
      const keys: AuthMethod[] | undefined = kind === 'password' || kind === 'keyboard-interactive'
        ? undefined
        : options.privateKeys?.map(key => ({ type: 'publickey' as const, username, key: key.value }))
      const agentMethod = agent ? { type: 'agent' as const, username, agent } : undefined
      const methods: AuthMethod[] | undefined = keys || agentMethod ? [...(keys ?? []), ...(agentMethod ? [agentMethod] : [])] : undefined
      let offeredKeyboard = false
      const keyboard = kind === 'keyboard-interactive'
        ? () => {
          if (offeredKeyboard) return false
          offeredKeyboard = true
          return {
            type: 'keyboard-interactive' as const,
            username,
            prompt: (...args: unknown[]) => { client.emit('keyboard-interactive', ...args) },
          }
        }
        : methods
      client.connect({
        host, port, username,
        sock: options.sock,
        agent,
        password: kind === 'password' ? options.password : undefined,
        tryKeyboard: false,
        authHandler: keyboard,
        readyTimeout: timeoutMs,
        keepaliveInterval: 15_000,
        keepaliveCountMax: 3,
        // 不做 hostHash：让 ssh2 把原始 key 交出来，指纹由我们自己算。
        // 这样既能给 known_hosts 比对提供字节，也避免 ssh2 的 hex 摘要格式漂移。
        hostVerifier: (value: Buffer | string) => {
          const raw = Buffer.isBuffer(value) ? value : Buffer.from(value, 'binary')
          const fingerprint = `SHA256:${createHash('sha256').update(raw).digest('base64').replace(/=+$/, '')}`
          if (!options.verifyHostKey) {
            // 没有校验器就不连：默认信任等于关掉主机密钥校验。
            verificationError = new Error(`HOST_KEY_UNVERIFIED: ${hopName(hop)} 没有可用的主机密钥校验器`)
            return false
          }
          let accepted: boolean
          try { accepted = options.verifyHostKey(fingerprint, raw) }
          catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            verificationError = new Error(/^HOST_KEY_[A-Z_]+:/.test(message) ? message : `HOST_KEY_STORE_FAILED: ${message}`)
            return false
          }
          if (!accepted) deniedFingerprint = fingerprint
          return accepted
        },
      })
    } catch (error) { fail(error instanceof Error ? error : new Error(String(error))) }
  })
  if (ended) throw new Error('CONNECTION_LOST: SSH connection closed before the session was ready')
  return { client, end }
}

/** Wrap one SSH PTY channel with the shared marker, display and resize path. */
export function attachPtyChannel(client: Client, channel: ClientChannel, end: () => void, closedMessage: string, logging = true): RemoteExecSession {
  type Lifecycle = Parameters<NonNullable<RemoteExecSession['setLifecycleHandler']>>[0]
  let lifecycle: Lifecycle | undefined
  let cleaned = false
  let onChannelClose: (() => void) | undefined
  const onClientError = (error: Error) => { lifecycle?.({ type: 'error', error: sshError(error) }) }
  const onClientClose = () => { lifecycle?.({ type: 'closed', error: new Error('CONNECTION_LOST: SSH connection closed') }) }
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    client.off('error', onClientError)
    client.off('close', onClientClose)
    if (onChannelClose) channel.off('close', onChannelClose)
  }
  const session = attachPtyStream({
    write: data => { channel.write(data) },
    onStdout: listener => { channel.on('data', listener) },
    onStderr: listener => { channel.stderr.on('data', listener) },
    onEnd: listener => {
      lifecycle = listener
      onChannelClose = () => {
        cleanup()
        listener({ type: 'closed', error: new Error(closedMessage) })
      }
      channel.once('close', onChannelClose)
      client.on('error', onClientError)
      client.once('close', onClientClose)
    },
    resize: (cols, rows) => { try { channel.setWindow(rows, cols, 0, 0) } catch { /* channel already closed */ } },
    close: () => { cleanup(); try { channel.close() } catch { /* already closed */ } end() },
  }, { log: logging })
  session.openForward = (host, port) => openForwardChannel(client, host, port)
  return session
}

/** Run one non-interactive command and return its bounded output. */
export async function captureSshCommand(endpoint: string, signal: AbortSignal | undefined, options: RemoteExecConnectOptions, command: string): Promise<{ stdout: string; stderr: string; code: number | null }> {
  const opened = await openSshClient(endpoint, signal, options)
  try {
    return await new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
      const stdout: Buffer[] = []
      const stderr: Buffer[] = []
      let code: number | null = null
      let bytes = 0
      let settled = false
      let channel: ClientChannel | undefined
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        channel?.off('data', takeStdout)
        channel?.off('close', close)
        channel?.off('exit', takeExit)
        channel?.off('error', fail)
        channel?.stderr.off('data', takeStderr)
      }
      const fail = (error: Error) => {
        if (settled) return
        settled = true
        cleanup()
        try { channel?.close() } catch { /* already closed */ }
        opened.end()
        reject(sshError(error))
      }
      const take = (target: Buffer[], data: Buffer) => {
        if (settled) return
        bytes += data.length
        if (bytes > MAX_CAPTURE_BYTES) { fail(new Error(`COMMAND_OUTPUT_LIMIT: SSH command output exceeds ${MAX_CAPTURE_BYTES} bytes`)); return }
        target.push(data)
      }
      const takeStdout = (data: Buffer) => take(stdout, data)
      const takeStderr = (data: Buffer) => take(stderr, data)
      const takeExit = (value: number | null) => { code = value }
      const close = () => {
        if (settled) return
        settled = true
        cleanup()
        resolve({ stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), code })
      }
      const abort = () => fail(abortError())
      const timer = setTimeout(() => fail(new Error('CONNECTION_TIMEOUT: SSH command timed out')), 15_000)
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) { abort(); return }
      try {
        opened.client.exec(command, (error, openedChannel) => {
          if (error || !openedChannel) { fail(sshError(error || new Error('exec failed'))); return }
          channel = openedChannel
          channel.on('data', takeStdout)
          channel.stderr.on('data', takeStderr)
          channel.on('exit', takeExit)
          channel.on('close', close)
          channel.on('error', fail)
        })
      } catch (error) { fail(error instanceof Error ? error : new Error(String(error))) }
    })
  } finally { opened.end() }
}

const PTY = { term: 'xterm-256color', cols: 80, rows: 24 }

export function requestShell(client: Client, done: (error: Error | undefined, channel?: ClientChannel) => void): void {
  client.shell(PTY, (error, shell) => done(error, shell))
}

export function requestExecPty(client: Client, command: string, done: (error: Error | undefined, channel?: ClientChannel) => void): void {
  client.exec(command, { pty: PTY }, (error, channel) => done(error, channel))
}

const forwardSockets = new WeakMap<Server, Set<Socket>>()

/** Listen on 127.0.0.1 and splice each local socket to a remote direct-tcpip channel. */
export function bindLocalForward(open: (host: string, port: number) => Promise<Duplex>, spec: { localPort: number; targetHost: string; targetPort: number }, signal?: AbortSignal): Promise<Server> {
  if (signal?.aborted) return Promise.reject(abortError())
  const sockets = new Set<Socket>()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    open(spec.targetHost, spec.targetPort).then(stream => {
      if (socket.destroyed || signal?.aborted) { stream.destroy(); socket.destroy(); return }
      const stop = () => { socket.destroy(); stream.destroy() }
      socket.on('error', stop)
      stream.on('error', stop)
      stream.on('close', () => socket.destroy())
      socket.on('close', () => stream.destroy())
      socket.pipe(stream)
      stream.pipe(socket)
    }, () => socket.destroy())
  })
  forwardSockets.set(server, sockets)
  return new Promise((resolve, reject) => {
    const fail = (error: Error) => { signal?.removeEventListener('abort', abort); void closeServer(server).then(() => reject(error)) }
    const abort = () => fail(abortError())
    server.once('error', fail)
    signal?.addEventListener('abort', abort, { once: true })
    server.listen(spec.localPort, '127.0.0.1', () => {
      server.off('error', fail)
      // listen 成功后仍可能有 accept 期错误（如 fd 耗尽）；没有监听器会以未捕获异常崩掉宿主。
      server.on('error', () => void closeServer(server))
      signal?.removeEventListener('abort', abort)
      if (signal?.aborted) { void closeServer(server).then(() => reject(abortError())); return }
      resolve(server)
    })
  })
}

export function closeServer(server: Server): Promise<void> {
  return new Promise(resolve => {
    const sockets = forwardSockets.get(server)
    forwardSockets.delete(server)
    const finish = () => { sockets?.forEach(socket => socket.destroy()); resolve() }
    // close() also cancels a listen that has not reached its callback yet.
    // Skipping it when !listening can leave a late listener behind.
    try { server.close(finish) } catch { finish() }
    sockets?.forEach(socket => socket.destroy())
  })
}
