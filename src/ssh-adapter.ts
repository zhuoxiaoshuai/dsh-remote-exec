import { abortError, openReadyRuntime, type RemoteExecAdapter, type RemoteExecConnectOptions, type RemoteExecSession, type RemoteExecRuntime } from './adapter.ts'
import { createConnectionRuntime, openForwardChannel, openSshClient, openSshTerminal, requestShell } from './ssh-transport.ts'
import { openSshFiles } from './files/ssh.ts'

export const SSH_KIND = 'ssh'

export class SshRemoteAdapter implements RemoteExecAdapter {
  readonly kind = SSH_KIND
  readonly capabilities = ['terminal', 'command', 'tunnel', 'files'] as const

  async openRuntime(endpoint: string, signal?: AbortSignal, options: RemoteExecConnectOptions = {}): Promise<RemoteExecRuntime> {
    const opened = await openSshClient(endpoint, signal, options)
    const runtime = createConnectionRuntime(
      () => openSshTerminal(opened.client, requestShell, 'CONNECTION_LOST: SSH shell closed'),
      () => openSshFiles(opened.client),
      opened.end,
      (host, port) => openForwardChannel(opened.client, host, port),
      notify => {
        opened.client.on('error', error => notify({ type: 'error', error }))
        opened.client.on('close', () => notify({ type: 'closed', error: new Error('CONNECTION_LOST: SSH connection closed') }))
      },
      signal => openSshTerminal(opened.client, requestShell, 'CONNECTION_LOST: SSH shell closed', undefined, signal, false),
    )
    return runtime
  }

  async connect(endpoint: string, signal?: AbortSignal, options: RemoteExecConnectOptions = {}): Promise<RemoteExecSession> {
    if (signal?.aborted) throw abortError()
    return openReadyRuntime(() => this.openRuntime(endpoint, signal, options), signal)
  }
}
