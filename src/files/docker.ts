import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { abortError } from '../adapter.ts'
import type { FileEntry, FileHandle, FileType, FileWriteStage } from './contracts.ts'

export interface FileExecChannel {
  stdin: Writable
  stdout: Readable
  completion: Promise<number>
  close(): void
}
export type FileExec = (argv: string[], signal?: AbortSignal) => Promise<FileExecChannel>
export function shellQuote(value: string): string { return `'${value.replace(/'/g, `'"'"'`)}'` }
const STAT = `stat -c '%f %s %Y %u %g %i %Z' -- "$1"`
// 先取 metadata 再一次性成对输出：stat 失败时整条跳过，绝不能只留下 path 造成 \0 流错位。
const LIST = `[ -r "$1" ] && [ -x "$1" ] || exit 4; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; m=$(stat -c '%f %s %Y %u %g %i %Z' -- "$p") || continue; printf '%s\\0%s\\0' "$p" "$m"; done`
export function parse(path: string, metadata: string): FileEntry {
  const [modeHex, sizeText, timeText] = metadata.trim().split(' ')
  const mode = parseInt(modeHex, 16)
  const bits = mode & 0xf000
  const type: FileType = bits === 0xa000 ? 'symlink' : bits === 0x4000 ? 'directory' : bits === 0x8000 ? 'file' : 'other'
  const size = Number(sizeText)
  const mtimeMs = Number(timeText) * 1000
  if (!Number.isFinite(mode) || !Number.isFinite(size) || !Number.isFinite(mtimeMs)) throw new Error('FILE_PROTOCOL: invalid container metadata')
  return { name: posix.basename(path), path, type, size, mtimeMs, mode, version: metadata.trim() }
}

/** Same filesystem primitives for local Engine and SSH Docker exec transports. */
export async function openDockerFiles(exec: FileExec): Promise<FileHandle> {
  let closed = false
  const active = new Set<FileExecChannel>()
  const stages = new Set<FileWriteStage>()
  const open = async (script: string, args: string[], signal?: AbortSignal) => {
    if (closed) throw new Error('CONNECTION_LOST: file capability closed')
    if (signal?.aborted) throw abortError()
    const channel = await exec(['sh', '-c', script, 'dsh-files', ...args], signal)
    active.add(channel)
    void channel.completion.finally(() => active.delete(channel)).catch(() => {})
    return channel
  }
  const capture = async (script: string, args: string[], signal?: AbortSignal) => {
    const channel = await open(script, args, signal)
    channel.stdin.end()
    const chunks: Buffer[] = []
    let length = 0
    try {
      for await (const chunk of channel.stdout) {
        const buffer = Buffer.from(chunk)
        length += buffer.length
        if (length > 16 * 1024 * 1024) throw new Error('FILE_LIMIT: directory metadata exceeds limit')
        chunks.push(buffer)
      }
      const code = await channel.completion
      return { code, output: Buffer.concat(chunks).toString('utf8') }
    } finally { channel.close() }
  }
  const run = async (script: string, args: string[], signal?: AbortSignal) => {
    const result = await capture(script, args, signal)
    if (result.code !== 0) throw new Error(`FILE_IO: container operation failed (${result.code})`)
    return result.output
  }
  /**
   * 能力探测要区分「缺什么」：BusyBox/Alpine 的 mv/ln 没有 -T，此前统一映射成
   * FILE_IO (127)，用户分不清是容器不支持还是临时故障。这里把缺失原语回传并给出专用错误码。
   * 脚本第一行保持 `for c in sh stat …` 前缀，既有测试替身按此前缀识别探测调用。
   */
  const probe = await capture([
    'for c in sh stat cat chmod mv ln rm mkdir rmdir; do command -v "$c" >/dev/null || missing="$missing $c"; done',
    'case "$(mv --help 2>&1)" in *-T*) ;; *) missing="$missing mv-T" ;; esac',
    'case "$(ln --help 2>&1)" in *-T*) ;; *) missing="$missing ln-T" ;; esac',
    `if [ -n "$missing" ]; then printf '%s\\n' "$missing"; exit 1; fi`,
    `stat -c '%f %s %Y %u %g %i %Z' / >/dev/null || exit 2`,
  ].join('\n'), [])
  if (probe.code !== 0) {
    const missing = probe.output.trim().replace(/\s+/g, ' ')
    throw Object.assign(
      new Error(`FILES_UNSUPPORTED: 容器缺少文件页所需原语${missing ? `（${missing}）` : ''}；需要 GNU coreutils（mv -T / ln -T），Alpine/BusyBox 容器不可用`),
      { code: 'FILES_UNSUPPORTED' },
    )
  }
  const stat = async (path: string, signal?: AbortSignal) => {
    const result = await capture(`[ -e "$1" ] || [ -L "$1" ] || exit 3; ${STAT}`, [path], signal)
    if (result.code === 3) return null
    if (result.code !== 0) throw new Error(`FILE_IO: cannot stat target (${result.code})`)
    return parse(path, result.output)
  }
  /** 只读挂载点缓存：递归删除会对每个目录调用 list，不能每次都读挂载表。 */
  let mounts: { at: number; roots: string[] } | undefined
  const readOnlyRoots = async (): Promise<string[]> => {
    if (mounts && Date.now() - mounts.at < 10_000) return mounts.roots
    try {
      const result = await capture(`awk '$4 ~ /^ro(,|$)/ { print $2 }' /proc/mounts 2>/dev/null || true`, [])
      const roots = result.output.split('\n').filter(Boolean).map(path => path.replace(/\\([0-7]{3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8))))
      mounts = { at: Date.now(), roots }
      return roots
    } catch { return [] }
  }
  const handle: FileHandle = {
    capabilities: { read: true, write: true, mkdir: true, rename: true, remove: true, safeReplace: true },
    stat,
    async list(path, signal) {
      const directory = await stat(path, signal)
      if (directory?.type !== 'directory') throw new Error('FILE_NOT_DIRECTORY: directory unavailable')
      const listed = await run(LIST, [path], signal).catch(error => {
        if (/\(4\)/.test(String((error as Error)?.message ?? error))) throw new Error('FILE_PERMISSION_DENIED: 没有权限访问该目录')
        throw error
      })
      const fields = listed.split('\0')
      const entries: FileEntry[] = []
      for (let index = 0; index + 1 < fields.length; index += 2) entries.push(parse(fields[index], fields[index + 1]))
      const roots = await readOnlyRoots()
      const locked = (entry: string) => roots.some(root => entry === root || (root === '/' ? entry.startsWith('/') : entry.startsWith(root + '/')))
      return entries.map(entry => locked(entry.path) ? { ...entry, readonly: true } : entry)
    },
    async *read(path, signal) {
      const channel = await open('cat -- "$1"', [path], signal)
      channel.stdin.end()
      try {
        for await (const chunk of channel.stdout) { if (signal?.aborted) throw abortError(); yield chunk as Buffer }
        if (await channel.completion !== 0) throw new Error('FILE_IO: file read failed')
      } finally { channel.close() }
    },
    async beginWrite(path, signal) {
      const temporary = posix.join(posix.dirname(path), `.dsh-upload-${randomUUID()}`)
      const channel = await open('umask 077; set -C; cat > "$1"', [temporary], signal)
      // Consume stdout even for tools that emit diagnostic output unexpectedly.
      channel.stdout.resume()
      let finished = false
      let ended = false
      const finish = async () => { if (!ended) { ended = true; channel.stdin.end() }; if (await channel.completion !== 0) throw new Error('FILE_IO: upload staging failed') }
      const stage: FileWriteStage = {
        async write(chunk) {
          if (finished || closed) throw new Error('FILE_STAGE_CLOSED: upload is closed')
          if (signal?.aborted) throw abortError()
          await new Promise<void>((resolve, reject) => channel.stdin.write(chunk, error => error ? reject(error) : resolve()))
        },
        async commit(expectedVersion) {
          if (finished || closed) throw new Error('FILE_STAGE_CLOSED: upload is closed')
          await finish()
          const current = await stat(path, signal)
          if ((current?.version ?? null) !== expectedVersion) throw new Error('FILE_CONFLICT: target changed before save')
          if (current && current.type !== 'file') throw new Error('FILE_CONFLICT: target is not a regular file')
          if (current) {
            const permissions = (parseInt(current.version.split(' ')[0], 16) & 0o777).toString(8)
            await run('chmod "$1" -- "$2"', [permissions, temporary], signal)
          }
          try {
            await run(current ? 'mv -T -f -- "$1" "$2"' : 'ln -T -- "$1" "$2" && rm -- "$1"', [temporary, path], signal)
          } catch (error) {
            if (/CONNECTION_|AbortError/.test(`${(error as Error).name} ${(error as Error).message}`)) throw new Error('FILE_UNKNOWN: save acknowledgement was lost')
            throw error
          }
          finished = true
          stages.delete(stage)
        },
        async abort() {
          if (finished) return
          finished = true
          stages.delete(stage)
          channel.close()
          try { await channel.completion } catch { /* cancellation */ }
          await run('rm -f -- "$1"', [temporary])
        },
      }
      stages.add(stage)
      return stage
    },
    async mkdir(path, signal) { await run('mkdir -- "$1"', [path], signal) },
    async rename(from, to, signal) {
      if (await stat(to, signal)) throw new Error('FILE_CONFLICT: destination already exists')
      try { await run('[ ! -e "$2" ] && [ ! -L "$2" ] && mv -T -n -- "$1" "$2"', [from, to], signal) }
      catch (error) {
        const detail = String((error as Error)?.message ?? error)
        if (/CONNECTION_|FILE_CANCELLED|AbortError/i.test(detail)) throw error
        throw new Error('FILE_RENAME_BLOCKED: 目标可能是只读挂载点、正在使用或权限不足')
      }
      if (await stat(from, signal)) throw new Error('FILE_CONFLICT: destination changed during rename')
    },
    async remove(path, type, signal) { await run(type === 'directory' ? 'rmdir -- "$1"' : 'rm -- "$1"', [path], signal) },
    async close() {
      if (closed) return
      for (const channel of active) channel.close()
      await Promise.allSettled([...stages].map(stage => stage.abort()))
      closed = true
      for (const channel of active) channel.close()
      active.clear()
    },
  }
  return handle
}
