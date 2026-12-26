/** 文件列表 / 冲突弹窗 / 传输列表共用的字节与时间显示格式。 */
export function formatFileSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`
}

const pad = (value: number): string => String(value).padStart(2, '0')

/** 紧凑时间列：MM-DD HH:mm；缺失时间显示 —。 */
export function formatFileTime(mtimeMs: number | undefined): string {
  if (!mtimeMs) return '—'
  const date = new Date(mtimeMs)
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}