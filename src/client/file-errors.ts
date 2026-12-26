import { errorSummary } from './ui.ts'

/** 已知文件/传输错误码走统一中文映射；浏览器本地中文提示保持原文。 */
export function fileErrorSummary(message: string): string {
  return /^(FILES?_[A-Z0-9_]+|LOCAL_FILE_[A-Z0-9_]+|TRANSFER_[A-Z0-9_]+|CONVERSATION_CHANGED|OPERATION_[A-Z0-9_]+|RESOURCE_LIMIT|REQUEST_CONFLICT)(?::|$)/.test(message) ? errorSummary(message) : message
}

export interface ParsedFileError {
  code?: string
  /** 原始消息正文（去掉与 code 重复的前缀）；没有 code 时就是原文。 */
  body: string
}

/** 异常详情拆分错误码 chip 与正文；不改写原文，复制时仍使用完整 error。 */
export function parseFileError(error: string | undefined): ParsedFileError {
  if (!error) return { body: '未返回错误详情' }
  const match = /^([A-Z][A-Z0-9_]+)(?::\s*|\s+)([\s\S]*)$/.exec(error)
  if (match) return { code: match[1], body: match[2] || error }
  if (/^[A-Z][A-Z0-9_]+$/.test(error)) return { code: error, body: error }
  return { body: error }
}