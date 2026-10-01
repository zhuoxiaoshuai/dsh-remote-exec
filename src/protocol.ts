/**
 * Shared TypeScript frame types for the /plugins/remote-exec terminal protocol.
 *
 * These interfaces never ship to the browser: the client half is built by
 * tsdown.client.ts, and `import type` erases at build time.
 */

/** Browser -> host: attach to one shared service session. Viewport geometry
 *  is NOT part of the attach — the session is shared and long-lived, so the
 *  terminal sends an explicit resize frame right after attaching instead. */
export interface TerminalOpenFrame {
  type: 'open'
  serviceId: string
}

/** Browser -> host: a keystroke chunk for the shared PTY. */
export interface TerminalInputFrame {
  type: 'input'
  data: string
}

/** Browser -> host: terminal viewport resize. */
export interface TerminalResizeFrame {
  type: 'resize'
  cols: number
  rows: number
}

export type TerminalClientFrame = ControlRequest | TerminalOpenFrame | TerminalInputFrame | TerminalResizeFrame

/** Host -> browser: connection greeting with the attachable services. */
export interface TerminalHelloFrame {
  warning?: string
  type: 'hello'
  services: RosterService[]
  terminalInput: boolean
  traces?: Record<string, import('./agent-trace-store.ts').AgentTraceEntry[]>
}

/** Host -> browser: the attach was accepted; transcript replays history. */
export interface TerminalAttachedFrame {
  type: 'attached'
  serviceId: string
  transcript: string
}

/** Host -> browser: live PTY output for the attached service. */
export interface TerminalOutputFrame {
  type: 'output'
  data: string
}

/** Host -> browser: attach failed or a malformed frame arrived. */
export interface TerminalErrorFrame {
  type: 'error'
  message: string
}

/** Host -> browser: actual remote session state, independent of attachment. */
export interface TerminalStatusFrame {
  type: 'status'
  serviceId: string
  status: 'offline' | 'connecting' | 'online' | 'error'
  error?: string
}

/** Host -> browser: request the panel to open and focus a specific service. */
export interface TerminalOpenRequestFrame {
  type: 'open-request'
  serviceId: string
}

export interface TerminalControlFrame { type: 'control'; serviceId: string; control: { mode: 'idle' | 'human' | 'agent'; version: number; needsRead: boolean }; requestId?: string }

export type TerminalServerFrame = {type: 'batch-update'; snapshot: import('./terminal-batch.ts').BatchSnapshot} | {type: 'batch-result'; requestId: string; snapshot?: import('./terminal-batch.ts').BatchSnapshot} | TerminalControlFrame | ControlResponse
  | { type: 'agent-trace'; serviceId: string; entries: import('./agent-trace-store.ts').AgentTraceEntry[] }
  | TerminalHelloFrame
  | TerminalAttachedFrame
  | TerminalOutputFrame
  | TerminalErrorFrame
  | TerminalStatusFrame
  | TerminalOpenRequestFrame

export interface RosterService { recovery?: import('./service.ts').ServiceSnapshot['recovery']; commandRisk?: import('./service.ts').CommandRiskNotice; status?: 'offline' | 'connecting' | 'online' | 'error'; error?: string; control?: { mode: 'idle' | 'human' | 'agent'; version: number; needsRead: boolean }; id: string; name?: string; type?: string; host?: string; port?: number; user?: string; shellGeneration?: number; engine?: boolean; containerId?: string; containerName?: string; namespace?: string }
export type ControlRequest =
  | { type: 'activate-conversation' }
  | {type: 'ssh-history' | 'ssh-history-delete' | 'ssh-password-forget'; requestId: string; profileId?: string}
  | {type: 'batch-start'; requestId: string; serviceIds: string[]; command: string; confirmed?: boolean}
  | {type: 'batch-cancel'; requestId: string; batchId: string}
  | { type: 'active-terminal'; serviceId?: string }
  | { type: 'takeover' | 'hand-back'; requestId: string; serviceId: string }
  | { type: 'test-ssh-connection'; requestId: string; host: string; port?: number; user?: string; password?: string; profileId?: string; useSavedPassword?: boolean; rememberPassword?: boolean; fingerprint?: string }
  | { type: 'create-ssh-session'; requestId: string; host: string; port?: number; user?: string; password?: string; profileId?: string; useSavedPassword?: boolean; rememberPassword?: boolean; name?: string }
  | { type: 'test-docker-engine'; requestId: string }
  | { type: 'docker-containers'; requestId: string; serviceId?: string; engine?: boolean; host?: string; port?: number; user?: string; password?: string; profileId?: string; useSavedPassword?: boolean; rememberPassword?: boolean; name?: string }
  | { type: 'create-docker-session'; requestId: string; engine?: boolean; host?: string; port?: number; user?: string; password?: string; profileId?: string; useSavedPassword?: boolean; rememberPassword?: boolean; name?: string; containerId?: string; containerName?: string }
  | { type: 'confirm-ssh-host'; requestId: string; serviceId: string; fingerprint: string }
  | { type: 'close-service'; requestId: string; serviceId?: string; serviceIds?: string[] }
  | { type: 'reconnect'; requestId: string; serviceId: string; password?: string; rememberPassword?: boolean; target?: unknown; containerId?: string; containerName?: string }
  | { type: 'clone-service'; requestId: string; serviceId: string }
export type ControlResponse =
  | {type:'ssh-history-result'; requestId:string; sshProfiles:import('./ssh-profiles.ts').SshProfile[]; passwordStorage:boolean; warning?:string}
  | { type: 'command-risk'; serviceId: string; notice: import('./service.ts').CommandRiskNotice }
  | { type: 'ssh-test-result'; requestId: string; success: true }
  | { type: 'docker-engine-test-result'; requestId: string; success: true }
  | { type: 'reconnected'; requestId: string; serviceId: string; newSession: boolean; passwordSaved?: boolean; warning?: string }
  | { type: 'created'; requestId: string; warning?: string; service: RosterService }
  | { type: 'closed'; requestId: string; serviceId: string; serviceIds?: string[] }
  | { type: 'request-error'; confirmationRequired?: boolean; requestId: string; message: string; serviceId?: string; diagnostic?: Record<string, unknown>; authRequired?: boolean }
  | { type: 'roster-update'; warning?: string; services: RosterService[] }
  | { type: 'docker-containers-response'; requestId: string; containers: { id: string; name: string; image: string; status: string }[] }
