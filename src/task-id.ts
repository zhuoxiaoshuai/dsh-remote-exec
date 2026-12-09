import { randomBytes } from 'node:crypto'

const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/

function generated(): string {
  const now = new Date()
  const date = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
  return `task-${date}-${randomBytes(4).toString('hex')}`
}

/** 读取已有编号；缺省时生成。用于会产生执行记录的入口。 */
export function resolveTaskId(value: unknown): string {
  if (value === undefined || value === null) return generated()
  if (typeof value !== 'string') throw new Error('taskId 必须是文本')
  const text = value.trim()
  if (!text) return generated()
  if (!TASK_ID.test(text)) throw new Error('taskId 只能包含字母、数字、点、下划线、冒号、短横线，且不超过 64 个字符')
  return text
}

/** 只读取已有编号；缺省返回 undefined。用于历史查询等不应该生成新编号的入口。 */
export function optionalTaskId(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') throw new Error('taskId 必须是文本')
  const text = value.trim()
  if (!text) return undefined
  if (!TASK_ID.test(text)) throw new Error('taskId 只能包含字母、数字、点、下划线、冒号、短横线，且不超过 64 个字符')
  return text
}
