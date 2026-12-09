/** 路径补全的纯逻辑：拆分目录与末段、按前缀筛目录、计算 Tab 补全结果。 */

export interface PathContext { directory: string; prefix: string }

/** 只处理绝对路径；'/var/lo' → 目录 '/var'、前缀 'lo'。 */
export function pathContext(value: string): PathContext | undefined {
  if (!value.startsWith('/')) return undefined
  const slash = value.lastIndexOf('/')
  if (slash <= 0) return { directory: '/', prefix: value.slice(1) }
  return { directory: value.slice(0, slash), prefix: value.slice(slash + 1) }
}

/** 只补全目录：按名称前缀筛选，跳过 . / ..，按名称升序。 */
export function directoryMatches<T extends { name: string; type: string }>(entries: T[], prefix: string): T[] {
  return entries
    .filter(entry => entry.type === 'directory' && entry.name !== '.' && entry.name !== '..' && entry.name.startsWith(prefix))
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
}

/** 多个候选的公共前缀，行为接近 shell 的 Tab。 */
export function commonPrefix(values: string[]): string {
  if (!values.length) return ''
  let prefix = values[0]
  for (const value of values.slice(1)) {
    let index = 0
    while (index < prefix.length && index < value.length && prefix[index] === value[index]) index += 1
    prefix = prefix.slice(0, index)
    if (!prefix) break
  }
  return prefix
}

/**
 * Tab 补全后的输入值：
 * - 唯一候选补全到完整路径并加 '/'，方便继续往下输入；
 * - 多候选取公共前缀；没有前进时返回 undefined，让候选列表继续显示。
 */
export function tabCompletion(value: string, names: string[]): string | undefined {
  const context = pathContext(value)
  if (!context || !names.length) return undefined
  const next = names.length === 1 ? names[0] : commonPrefix(names)
  if (!next) return undefined
  const directory = context.directory === '/' ? '' : context.directory
  const completed = `${directory}/${next}${names.length === 1 ? '/' : ''}`
  return completed === value ? undefined : completed
}
