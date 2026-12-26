import type { OperationPhase, OperationOutcome } from '../foundation/operation-store.ts'

export type FileType = 'file' | 'directory' | 'symlink' | 'other'
export interface FileEntry { name: string; path: string; type: FileType; size: number; mtimeMs: number; version: string; /** POSIX mode including type bits when the backend can read it. */ mode?: number; /** True when the path sits on a read-only mount. */ readonly?: boolean; /** True when the current remote user cannot read/execute this entry. */ denied?: boolean; /** True when the parent directory is not writable, so rename/delete cannot succeed. */ locked?: boolean }
export interface FileCapabilities { read: boolean; write: boolean; mkdir: boolean; rename: boolean; remove: boolean; maxFileBytes?: number }
export interface FileWriteStage {
  write(chunk: Uint8Array): Promise<void>
  /** null requires absence; any other value must still match immediately before commit. */
  commit(expectedVersion: string | null): Promise<void>
  abort(): Promise<void>
}
export interface FileHandle {
  capabilities: FileCapabilities
  list(path: string, signal?: AbortSignal): Promise<FileEntry[]>
  stat(path: string, signal?: AbortSignal): Promise<FileEntry | null>
  read(path: string, signal?: AbortSignal): AsyncIterable<Uint8Array>
  beginWrite(path: string, signal?: AbortSignal): Promise<FileWriteStage>
  mkdir(path: string, signal?: AbortSignal): Promise<void>
  rename(from: string, to: string, signal?: AbortSignal): Promise<void>
  remove(path: string, type: FileType, signal?: AbortSignal): Promise<void>
  close(): Promise<void> | void
}
export interface FileIdentity { actorKey: string; serviceId: string; requestKey: string }
export interface FileTarget { handle: FileHandle; generation: number; targetRevision: string; signal?: AbortSignal; isCurrent?: () => boolean }
export interface FileManifestEntry { path: string; type: 'file' | 'directory'; size: number }
export type FileAction = 'capabilities' | 'list' | 'stat' | 'readText' | 'saveText' | 'mkdir' | 'rename' | 'planDelete' | 'delete' | 'prepareUpload' | 'prepareDownload' | 'prepareDownloadSet' | 'task' | 'cancel' | 'retry' | 'rejectTransfer' | 'completeEntry'
export interface FileRequest { action: FileAction; path?: string; paths?: string[]; to?: string; text?: string; version?: string; planId?: string; taskId?: string; manifest?: FileManifestEntry[]; overwrite?: 'skip' | 'replace' | 'cancel'; offset?: number; limit?: number; ticketId?: string; error?: string; generation?: number; targetRevision?: string; acknowledgeDirectories?: boolean; status?: 'succeeded' | 'failed' }
export interface FileTransferTicket { id: string; taskId: string; path: string; direction: 'upload' | 'download'; size: number; expiresAt: number }
export interface FileTaskItem { path: string; type: FileType; status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'cancelled' | 'unknown'; bytes: number; total: number; error?: string; ticket?: string }
export interface FileTaskRequest { action: FileAction; path?: string; overwrite?: 'skip' | 'replace' | 'cancel'; acknowledgeDirectories?: boolean }
export interface FileTask { id: string; serviceId: string; generation: number; targetRevision: string; phase: OperationPhase; outcome?: OperationOutcome; items: FileTaskItem[]; bytes: number; total: number; totalItems?: number; /** True when items is a stored page that cannot be paged further. */ itemsTruncated?: boolean; request?: FileTaskRequest }
