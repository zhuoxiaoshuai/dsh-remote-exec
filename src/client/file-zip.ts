/** Bounded, UTF-8, stored ZIP fallback. No dependency on a Node runtime. */
export interface ZipEntry { path: string; data: Uint8Array; directory?: boolean }
export const FALLBACK_LIMIT = 64 * 1024 * 1024
const encoder = new TextEncoder()
export function localFilePath(path: string): string {
  if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').some(part => !part || part === '.' || part === '..' || /[\x00-\x1f<>:"|?*]/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part))) throw new Error(`本地无法保存这个文件名：${path}`)
  return path
}
/** 上传相对路径只遵守远端相对路径规则，不能用 Windows 本地保存限制拒绝 POSIX 合法文件名。 */
export function uploadFilePath(path: string): string {
  if (!path || path.startsWith('/') || path.includes('\\') || path.includes('\0') || path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error(`无法上传这个文件名：${path}`)
  return path
}
export function assertDistinctPaths(paths: string[]): void {
  const seen = new Set<string>()
  for (const path of paths) { const key = localFilePath(path).toLowerCase(); if (seen.has(key)) throw new Error(`本地文件名冲突：${path}`); seen.add(key) }
}
function crc32(data: Uint8Array): number {
  let crc = -1
  for (const byte of data) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0) }
  return (crc ^ -1) >>> 0
}
export function createFileZip(entries: ZipEntry[], limit = FALLBACK_LIMIT): Blob {
  assertDistinctPaths(entries.map(entry => entry.path))
  if (entries.length > 65535) throw new Error('ZIP 下载最多支持 65535 个条目，请使用目录保存')
  const bodies: Uint8Array[] = [], central: Uint8Array[] = []
  let offset = 0, centralSize = 0
  for (const entry of entries) {
    const name = encoder.encode(entry.path + (entry.directory ? '/' : ''))
    const data = entry.directory ? new Uint8Array() : entry.data
    if (name.length > 65535 || offset + 30 + name.length + data.length + centralSize + 46 + name.length + 22 > limit) throw new Error('下载超过 64 MiB，请使用支持流式目录保存的浏览器')
    const crc = crc32(data), header = new Uint8Array(30 + name.length), view = new DataView(header.buffer)
    view.setUint32(0, 0x04034b50, true); view.setUint16(4, 20, true); view.setUint16(6, 0x800, true)
    view.setUint32(14, crc, true); view.setUint32(18, data.length, true); view.setUint32(22, data.length, true); view.setUint16(26, name.length, true); header.set(name, 30)
    const record = new Uint8Array(46 + name.length), info = new DataView(record.buffer)
    info.setUint32(0, 0x02014b50, true); info.setUint16(4, 20, true); info.setUint16(6, 20, true); info.setUint16(8, 0x800, true)
    info.setUint32(16, crc, true); info.setUint32(20, data.length, true); info.setUint32(24, data.length, true); info.setUint16(28, name.length, true); info.setUint32(38, entry.directory ? 0x10 : 0, true); info.setUint32(42, offset, true); record.set(name, 46)
    bodies.push(header, data); central.push(record); offset += header.length + data.length; centralSize += record.length
  }
  const end = new Uint8Array(22), view = new DataView(end.buffer)
  view.setUint32(0, 0x06054b50, true); view.setUint16(8, entries.length, true); view.setUint16(10, entries.length, true); view.setUint32(12, centralSize, true); view.setUint32(16, offset, true)
  return new Blob([...bodies, ...central, end] as BlobPart[], { type: 'application/zip' })
}
