import { Client, type AuthMethod, type ClientChannel } from 'ssh2'
import { abortError, type RemoteExecConnectOptions, type RemoteExecSession } from './adapter.ts'
import { attachPtyStream } from './pty-stream.ts'

export function sshError(error: unknown): Error {
  const value = error instanceof Error ? error : new Error(String(error))
  const code = (value as NodeJS.ErrnoException).code
  if (code === 'ECONNREFUSED') return new Error('CONNECTION_REFUSED: SSH server refused the connection')
  if (code === 'ETIMEDOUT') return new Error('CONNECTION_TIMEOUT: SSH connection timed out')
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new Error('HOST_UNREACHABLE: SSH host could not be resolved')
  if (/All configured authentication methods failed/i.test(value.message)) return new Error('AUTH_FAILED: SSH authentication failed')
  return value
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

/** Authenticate and return a live client. Caller owns end(). */
export async function openSshClient(endpoint: string, signal: AbortSignal | undefined, options: RemoteExecConnectOptions, timeoutMs = 10_000): Promise<OpenClient> {
  if (signal?.aborted) throw abortError()
  const { host, port, username } = parseSshEndpoint(endpoint)
  if (options.password === undefined && !options.privateKeys?.length) throw new Error('NO_PRIVATE_KEY: No default SSH private key was found')
  const client = new Client()
  let ended = false
  const end = () => { ended = true; try { client.end() } catch { /* already closed */ } }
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
      reject(verificationError ?? (deniedFingerprint ? new Error(`HOST_KEY_UNTRUSTED: ${deniedFingerprint}`) : sshError(error)))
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
    if (signal?.aborted) { abort(); return }
    try {
      const keys: AuthMethod[] | undefined = options.password === undefined
        ? options.privateKeys?.map(key => ({ type: 'publickey' as const, username, key: key.value }))
        : undefined
      client.connect({
        host, port, username,
        password: options.password,
        authHandler: keys,
        readyTimeout: timeoutMs,
        keepaliveInterval: 15_000,
        keepaliveCountMax: 3,
        hostHash: 'sha256',
        hostVerifier: (value: string) => {
          const fingerprint = `SHA256:${Buffer.from(value, 'hex').toString('base64').replace(/=+$/, '')}`
          let accepted: boolean
          try { accepted = options.verifyHostKey ? options.verifyHostKey(fingerprint) : true }
          catch (error) { verificationError = new Error(`HOST_KEY_STORE_FAILED: ${error instanceof Error ? error.message : String(error)}`); return false }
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
export function attachPtyChannel(client: Client, channel: ClientChannel, end: () => void, closedMessage: string): RemoteExecSession {
  return attachPtyStream({
    write: data => { channel.write(data) },
    onStdout: listener => { channel.on('data', listener) },
    onStderr: listener => { channel.stderr.on('data', listener) },
    onEnd: listener => {
      channel.on('close', () => listener({ type: 'closed', error: new Error(closedMessage) }))
      client.on('error', error => listener({ type: 'error', error: sshError(error) }))
      client.on('close', () => listener({ type: 'closed', error: new Error('CONNECTION_LOST: SSH connection closed') }))
    },
    resize: (cols, rows) => { try { channel.setWindow(rows, cols, 0, 0) } catch { /* channel already closed */ } },
    close: () => { try { channel.close() } catch { /* already closed */ } end() },
  })
}

/** Run one non-interactive command and return its bounded output. */
export async function captureSshCommand(endpoint: string, signal: AbortSignal | undefined, options: RemoteExecConnectOptions, command: string): Promise<{ stdout: string; stderr: string; code: number | null }> {
  const opened = await openSshClient(endpoint, signal, options)
  try {
    const captured = await new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
      const stdout: Buffer[] = []
      const stderr: Buffer[] = []
      let code: number | null = null
      const timer = setTimeout(() => { opened.end(); reject(new Error('CONNECTION_TIMEOUT: SSH command timed out')) }, 15_000)
      const abort = () => { clearTimeout(timer); opened.end(); reject(abortError()) }
      signal?.addEventListener('abort', abort, { once: true })
      opened.client.exec(command, (error, channel) => {
        if (error || !channel) { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(sshError(error || new Error('exec failed'))); return }
        channel.on('data', (data: Buffer) => stdout.push(data))
        channel.stderr.on('data', (data: Buffer) => stderr.push(data))
        channel.on('exit', (value: number | null) => { code = value })
        channel.on('close', () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', abort)
          resolve({ stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), code })
        })
        channel.on('error', (failure: Error) => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(sshError(failure)) })
      })
    })
    return captured
  } finally { opened.end() }
}

const PTY = { term: 'xterm-256color', cols: 80, rows: 24 }

export function requestShell(client: Client, done: (error: Error | undefined, channel?: ClientChannel) => void): void {
  client.shell(PTY, (error, shell) => done(error, shell))
}

export function requestExecPty(client: Client, command: string, done: (error: Error | undefined, channel?: ClientChannel) => void): void {
  client.exec(command, { pty: PTY }, (error, channel) => done(error, channel))
}

/** Handshake, open one PTY channel, then hand back the shared session. */
export async function connectPtySession(
  endpoint: string,
  signal: AbortSignal | undefined,
  options: RemoteExecConnectOptions,
  open: (client: Client, done: (error: Error | undefined, channel?: ClientChannel) => void) => void,
  closedMessage: string,
  confirm?: (channel: ClientChannel, signal: AbortSignal | undefined) => Promise<void>,
): Promise<RemoteExecSession> {
  const opened = await openSshClient(endpoint, signal, options)
  let channel: ClientChannel | undefined
  try {
    return await new Promise<RemoteExecSession>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CONNECTION_TIMEOUT: SSH shell setup timed out')), 10_000)
      const abort = () => { clearTimeout(timer); reject(abortError()) }
      signal?.addEventListener('abort', abort, { once: true })
      try {
        open(opened.client, (error, openedChannel) => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', abort)
          if (error || !openedChannel) { reject(error ? sshError(error) : new Error('PTY_FAILED: remote shell could not be created')); return }
          channel = openedChannel
          let session: RemoteExecSession
          try { session = attachPtyChannel(opened.client, openedChannel, opened.end, closedMessage) }
          catch (failure) { reject(failure instanceof Error ? failure : new Error(String(failure))); return }
          const ready = confirm ? confirm(openedChannel, signal) : Promise.resolve()
          ready.then(() => resolve(session), failure => { session.close().then(() => reject(failure), () => reject(failure)) })
        })
      } catch (error) {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  } catch (error) {
    try { channel?.close() } catch { /* not open */ }
    opened.end()
    throw error
  }
}
