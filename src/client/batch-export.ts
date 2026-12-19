/**
 * 批量结果导出：只处理传入的记录快照，不读取宿主数据。
 * 批量快照每行只有最多 2000 字符的输出预览，导出内容据此生成并在界面注明。
 */
import { downloadTextFile } from './download-text.ts'

export { downloadTextFile }

export interface ExportRecord {
  name: string
  /** 行状态展示文案，如「成功」「失败」「未执行」。 */
  status: string
  exitCode?: number
  output: string
}

export function formatRecordsExport(records: readonly ExportRecord[]): string {
  return records.map(record => {
    const detail = [record.status, record.exitCode != null ? `exit ${record.exitCode}` : ''].filter(Boolean).join(' · ')
    const header = `== ${record.name}${detail ? `（${detail}）` : ''} ==`
    const body = record.output.trim() ? record.output : '（无输出）'
    return `${header}\n${body}`
  }).join('\n\n')
}

export function exportFileName(now = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `batch-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.txt`
}