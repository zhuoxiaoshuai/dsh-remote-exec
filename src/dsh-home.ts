import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 向上查找 `profiles` 目录的最大层数，避免异常路径下无限回溯。 */
const MAX_PROFILE_LOOKUP_DEPTH = 12

/**
 * 从插件模块路径反推宿主 home（`.../profiles/<name>/...` → `profiles` 的父目录）。
 * 与 dsh-database / dsh-office 保持同一套解析约定。
 */
export function homeFromModuleUrl(moduleUrl: string): string | undefined {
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

/**
 * 解析宿主 home：DSH_HOME → 插件所在 profile 反推 → Desktop 旧 APPDATA 布局 → ~/.dsh。
 * 反推优先于 APPDATA，保证 Desktop 换 profile（harness / ~/.dsh）时终端数据跟随宿主。
 */
export function resolveDshHome(env: NodeJS.ProcessEnv = process.env, moduleUrl: string = import.meta.url): string {
  const configured = env.DSH_HOME?.trim()
  if (configured) return expandHome(configured)
  const fromProfile = homeFromModuleUrl(moduleUrl)
  if (fromProfile) return fromProfile
  const appdata = env.APPDATA?.trim()
  if (appdata) {
    const desktop = join(appdata, 'dsh-desktop', 'harness')
    if (existsSync(desktop)) return desktop
  }
  return join(homedir(), '.dsh')
}

/** 展开 `~` / `~/x` / `~\x`，其余按当前工作目录解析为绝对路径。 */
function expandHome(value: string): string {
  if (value === '~') return homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2))
  return resolve(value)
}

/** 插件数据根 `<home>/remote-exec`，可继续拼接子路径。 */
export function remoteExecDir(...segments: string[]): string {
  return join(resolveDshHome(), 'remote-exec', ...segments)
}

/** 会话级目录：workspace 固定子目录，其余会话按类别分目录（与既有布局一致）。 */
export function remoteExecSessionDir(conversationId: string, kind: 'connections' | 'operations' | 'agent-traces'): string {
  return remoteExecDir(conversationId === 'workspace' ? 'workspace' : kind)
}
