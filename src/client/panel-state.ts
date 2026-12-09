/** 只保留活跃、分屏和曾访问服务的终端； roster 删除后同时释放访问记录。 */
export function retainVisitedTerminals(current: ReadonlySet<string>, activeId: string | undefined, secondaryId: string | undefined, liveIds: readonly string[]): ReadonlySet<string> {
  const live = new Set(liveIds), required = new Set([activeId, secondaryId])
  const next = new Set([...current].filter(id => live.has(id)))
  for (const id of required) if (id && live.has(id)) next.add(id)
  return next.size === current.size && [...next].every(id => current.has(id)) ? current : next
}

export function shouldMountTerminal(serviceId: string, activeId: string | undefined, secondaryId: string | undefined, visited: ReadonlySet<string>): boolean {
  return serviceId === activeId || serviceId === secondaryId || visited.has(serviceId)
}

/** 删除服务后丢弃该服务的面板状态；没有变化时保留原引用。 */
export function omitServiceValues<T>(values: Record<string, T>, removed: ReadonlySet<string>): Record<string, T> {
  const entries = Object.entries(values)
  const kept = entries.filter(([id]) => !removed.has(id))
  return kept.length === entries.length ? values : Object.fromEntries(kept)
}

function actionKeyServiceIds(key: string): string[] {
  const separator = key.indexOf(':')
  if (separator < 0) return []
  const head = key.slice(0, separator), tail = key.slice(separator + 1)
  return tail.includes('\0') ? tail.split('\0') : [head]
}

/** 与 pruneServiceActions 同口径清理 pending 记录。 */
export function omitServiceActionValues<T>(values: Record<string, T>, removed: ReadonlySet<string>): Record<string, T> {
  const entries = Object.entries(values)
  const kept = entries.filter(([key]) => !actionKeyServiceIds(key).some(id => removed.has(id)))
  return kept.length === entries.length ? values : Object.fromEntries(kept)
}

/**
 * 动作键为 `serviceId:type` 或 `type:id\0id`。清理后迟到的回复会发现
 * token 已不存在，从而不能把已删除服务的状态写回面板。
 */
export function pruneServiceActions<T>(actions: Map<string, T>, removed: ReadonlySet<string>): void {
  for (const key of [...actions.keys()]) {
    if (actionKeyServiceIds(key).some(id => removed.has(id))) actions.delete(key)
  }
}
