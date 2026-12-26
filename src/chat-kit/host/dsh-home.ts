import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 向上查找 `profiles` 目录的最大层数，避免异常路径下无限回溯。 */
const MAX_PROFILE_LOOKUP_DEPTH = 12

/**
 * 从插件模块路径反推宿主 home。
 * 命中 `.../profiles/<name>/...` 时返回 `profiles` 的父目录，否则 undefined。
 * 兼容 pnpm hoisted 与 generation 两种布局。
 */
export function pluginChatHomeFromModuleUrl(moduleUrl: string): string | undefined {
  let current: string
  try {
    current = dirname(fileURLToPath(moduleUrl))
  } catch {
    return undefined
  }
  for (let depth = 0; depth < MAX_PROFILE_LOOKUP_DEPTH; depth += 1) {
    const parent = dirname(current)
    if (parent === current) return undefined
    if (basename(parent) === 'profiles') return dirname(parent)
    current = parent
  }
  return undefined
}

export function expandPluginChatHome(value: string): string {
  if (value === '~') return homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2))
  return resolve(value)
}

/**
 * 解析宿主 home（供 chat-kit 的默认会话目录使用）：
 * DSH_HOME → 插件所在 profile 反推 → Desktop 旧 APPDATA 布局 → ~/.dsh。
 */
export function resolvePluginChatDshHome(env: NodeJS.ProcessEnv = process.env, moduleUrl: string = import.meta.url): string {
  const configured = env.DSH_HOME?.trim()
  if (configured) return expandPluginChatHome(configured)
  const fromProfile = pluginChatHomeFromModuleUrl(moduleUrl)
  if (fromProfile) return fromProfile
  const appdata = env.APPDATA?.trim()
  if (appdata) {
    const desktop = join(appdata, 'dsh-desktop', 'harness')
    if (existsSync(desktop)) return desktop
  }
  return join(homedir(), '.dsh')
}

/** 插件聊天会话的默认工作目录：`<DSH_HOME>/<namespace>-chat`。 */
export function pluginChatDirectory(
  namespace: string,
  env: NodeJS.ProcessEnv = process.env,
  moduleUrl: string = import.meta.url,
): string {
  return join(resolvePluginChatDshHome(env, moduleUrl), `${namespace}-chat`)
}