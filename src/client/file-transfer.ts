import { openPluginSocket, pluginSocketUrl } from './socket-url.ts'
import { localFilePath, uploadFilePath } from './file-zip.ts'

export const FILE_CHUNK = 64 * 1024
export interface BrowserFile { path: string; type: 'file' | 'directory'; size: number; file?: File }
export interface DirectoryHandle {
  kind: 'directory'; name: string
  values(): AsyncIterable<DirectoryHandle | BrowserFileHandle>
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirectoryHandle>
  getFileHandle(name: string, options?: { create?: boolean }): Promise<BrowserFileHandle>
}
export interface BrowserFileHandle { kind: 'file'; name: string; getFile(): Promise<File>; createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> }> }
export interface FilePickerWindow {
  showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<DirectoryHandle>
  showSaveFilePicker?: (options?: { suggestedName?: string }) => Promise<BrowserFileHandle>
}
export async function collectDirectory(handle: DirectoryHandle, prefix = handle.name, depth = 0, result: BrowserFile[] = []): Promise<BrowserFile[]> {
  if (depth > 128 || result.length >= 100000) throw new Error('目录超过 10 万条目或 128 层限制')
  uploadFilePath(prefix)
  result.push({ path: prefix, type: 'directory', size: 0 })
  for await (const child of handle.values()) {
    const path = `${prefix}/${child.name}`
    if (child.kind === 'directory') await collectDirectory(child, path, depth + 1, result)
    else { if (result.length >= 100000) throw new Error('目录超过 10 万条目限制'); const file = await child.getFile(); result.push({ path: uploadFilePath(path), type: 'file', size: file.size, file }) }
  }
  return result
}
export async function directorySink(root: DirectoryHandle, path: string, overwrite?: (path: string) => boolean): Promise<BrowserFileHandle> {
  const parts = localFilePath(path).split('/')
  let current = root
  for (const name of parts.slice(0, -1)) current = await current.getDirectoryHandle(name, { create: true })
  try {
    await current.getFileHandle(parts.at(-1)!)
    if (!overwrite?.(path)) throw new Error(`本地文件已存在，下载已停止：${path}`)
  } catch (error) { if ((error as Error).name !== 'NotFoundError') throw error }
  return current.getFileHandle(parts.at(-1)!, { create: true })
}
export async function ensureDirectory(root: DirectoryHandle, path: string): Promise<void> {
  let current = root
  for (const name of localFilePath(path).split('/')) current = await current.getDirectoryHandle(name, { create: true })
}
/** An empty directory is complete only after local creation succeeds. */
export async function completeDirectory(create: () => Promise<void>, acknowledge: (status: 'succeeded' | 'failed', error?: string) => Promise<void>): Promise<void> {
  try { await create() }
  catch (failure) { await acknowledge('failed', (failure as Error).message); throw failure }
  await acknowledge('succeeded')
}
export interface TransferTicket { id: string; taskId: string; path: string; direction: 'upload' | 'download'; size: number; expiresAt: number }
/** Stop-and-wait ACKs bound both browser and host pending bytes to one chunk. */
export function transferFile(conversationId: string, ticket: TransferTicket, options: { file?: Blob; write?: (data: Uint8Array) => Promise<void>; complete?: () => Promise<void>; signal?: AbortSignal; progress?: (bytes: number) => void; createSocket?: (url: string) => WebSocket }): Promise<void> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) { reject(new Error('传输已取消')); return }
    const url = new URL(pluginSocketUrl(conversationId)); url.pathname += '/files'; url.searchParams.set('ticket', ticket.id)
    const socket = (options.createSocket ?? openPluginSocket)(url.href)
    socket.binaryType = 'arraybuffer'
    let offset = 0, finished = false, pending = false, chain = Promise.resolve()
    let timer = setTimeout(() => finish(new Error('传输通道等待超时')), 120000)
    const touch = () => { clearTimeout(timer); timer = setTimeout(() => finish(new Error('传输通道等待超时')), 120000) }
    const abort = () => finish(new Error('传输已取消'))
    const finish = (error?: Error) => { if (finished) return; finished = true; clearTimeout(timer); options.signal?.removeEventListener('abort', abort); socket.close(); error ? reject(error) : resolve() }
    options.signal?.addEventListener('abort', abort, { once: true })
    const sendNext = async () => {
      if (finished || pending) return
      if (!options.file) throw new Error('缺少上传文件')
      if (offset >= options.file.size) { socket.send(JSON.stringify({ type: 'end' })); return }
      const data = await options.file.slice(offset, offset + FILE_CHUNK).arrayBuffer()
      if (finished) return
      pending = true; offset += data.byteLength; socket.send(data)
    }
    socket.onmessage = event => {
      touch()
      chain = chain.then(async () => {
        if (finished) return
        if (typeof event.data !== 'string') {
          if (ticket.direction !== 'download' || !options.write) throw new Error('文件传输方向不匹配')
          const data = new Uint8Array(event.data as ArrayBuffer)
          if (data.length > FILE_CHUNK || offset + data.length > ticket.size) throw new Error('文件传输大小不匹配')
          await options.write(data); offset += data.length; options.progress?.(offset); socket.send(JSON.stringify({ type: 'ack' })); return
        }
        const message = JSON.parse(event.data) as { type: string; error?: string }
        if (message.type === 'error') throw new Error(message.error || '文件传输失败')
        if (message.type === 'ready' && ticket.direction === 'upload') await sendNext()
        if (message.type === 'ack' && ticket.direction === 'upload') { if (!pending) throw new Error('文件传输确认异常'); pending = false; options.progress?.(offset); await sendNext() }
        if (message.type === 'end' && ticket.direction === 'download') { if (offset !== ticket.size) throw new Error('文件下载不完整'); await options.complete?.(); socket.send(JSON.stringify({ type: 'complete' })); finish() }
        if (message.type === 'complete' && ticket.direction === 'upload') finish()
      }).catch(error => {
        if (!finished && ticket.direction === 'download' && socket.readyState === 1) {
          try { socket.send(JSON.stringify({ type: 'error', error: error instanceof Error ? error.message : String(error) })) } catch { /* Closure is reported as interrupted by the host. */ }
        }
        finish(error instanceof Error ? error : new Error(String(error)))
      })
    }
    socket.onerror = () => finish(new Error('文件传输通道连接失败'))
    socket.onclose = () => { if (!finished) finish(new Error('文件传输通道已断开，请核验任务结果')) }
  })
}
export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob), link = document.createElement('a')
  link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 60000)
}
