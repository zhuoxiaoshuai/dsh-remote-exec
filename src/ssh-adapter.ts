import { abortError, type RemoteExecAdapter, type RemoteExecConnectOptions, type RemoteExecSession } from './adapter.ts'
import { connectPtySession, requestShell } from './ssh-transport.ts'

export const SSH_KIND = 'ssh'

export class SshRemoteAdapter implements RemoteExecAdapter {
  readonly kind = SSH_KIND

  async connect(endpoint: string, signal?: AbortSignal, options: RemoteExecConnectOptions = {}): Promise<RemoteExecSession> {
    if (signal?.aborted) throw abortError()
    return connectPtySession(endpoint, signal, options, requestShell, 'CONNECTION_LOST: SSH shell closed')
  }
}
