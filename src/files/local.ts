import { spawn, type ChildProcess } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import * as fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { LOCAL_COMPUTER_PATH, type LocalFileEntry, type LocalListing, type LocalPickResult, type LocalRoots } from './local-contracts.ts'

const MAX_LIST_ENTRIES = 5000
const MAX_PATH_LENGTH = 4096
const MAX_ICON_CACHE = 128
const MAX_ICON_EXTENSIONS = 32
const MAX_ICON_BYTES = 8 * 1024 * 1024
const PICK_DIALOG_TIMEOUT_MS = 300_000
const MAX_PICK_OUTPUT_BYTES = 64 * 1024

/** Windows 原生「选择文件夹」窗口（IFileDialog + FOS_PICKFOLDERS）；输出 UTF-8 Base64 避免中文路径经管道乱码。 */
const FOLDER_PICK_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$code = @'",
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class DshFolderPicker {',
  '  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]',
  '  private class FileOpenDialogRCW { }',
  '  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  '  private interface IFileDialog {',
  '    [PreserveSig] int Show(IntPtr hwndOwner);',
  '    void Reserved1();',
  '    void Reserved2();',
  '    void Reserved3();',
  '    void Reserved4();',
  '    void Reserved5();',
  '    void SetOptions(uint fos);',
  '    void GetOptions(out uint pfos);',
  '    void Reserved8();',
  '    void SetFolder(IShellItem psi);',
  '    void Reserved10();',
  '    void Reserved11();',
  '    void Reserved12();',
  '    void Reserved13();',
  '    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);',
  '    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);',
  '    void Reserved16();',
  '    void GetResult(out IShellItem ppsi);',
  '  }',
  '  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  '  private interface IShellItem {',
  '    void Reserved1();',
  '    void Reserved2();',
  '    void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);',
  '  }',
  '  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]',
  '  private static extern void SHCreateItemFromParsingName([MarshalAs(UnmanagedType.LPWStr)] string pszPath, IntPtr pbc, [In] ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItem ppv);',
  '  [DllImport("user32.dll")]',
  '  private static extern IntPtr GetForegroundWindow();',
  '  public static string Pick(string initial, string title, string buttonLabel) {',
  '    IFileDialog dialog = (IFileDialog)new FileOpenDialogRCW();',
  '    try {',
  '      uint options;',
  '      dialog.GetOptions(out options);',
  '      dialog.SetOptions(options | 0x20u | 0x40u | 0x800u | 0x8u);',
  '      if (!string.IsNullOrEmpty(initial)) {',
  '        try {',
  '          Guid iid = typeof(IShellItem).GUID;',
  '          IShellItem folder;',
  '          SHCreateItemFromParsingName(initial, IntPtr.Zero, ref iid, out folder);',
  '          if (folder != null) {',
  '            dialog.SetFolder(folder);',
  '            Marshal.ReleaseComObject(folder);',
  '          }',
  '        } catch { }',
  '      }',
  '      if (!string.IsNullOrEmpty(title)) dialog.SetTitle(title);',
  '      if (!string.IsNullOrEmpty(buttonLabel)) dialog.SetOkButtonLabel(buttonLabel);',
  '      int hr = dialog.Show(GetForegroundWindow());',
  '      if (hr == unchecked((int)0x800704C7)) return null;',
  '      if (hr != 0) Marshal.ThrowExceptionForHR(hr);',
  '      IShellItem result;',
  '      dialog.GetResult(out result);',
  '      try {',
  '        string selected;',
  '        result.GetDisplayName(0x80058000u, out selected);',
  '        return selected;',
  '      } finally {',
  '        if (result != null) Marshal.ReleaseComObject(result);',
  '      }',
  '    } finally {',
  '      Marshal.FinalReleaseComObject(dialog);',
  '    }',
  '  }',
  '}',
  "'@",
  'try {',
  '  Add-Type -TypeDefinition $code -Language CSharp',
  '  $picked = [DshFolderPicker]::Pick($env:DSH_RE_PICK_INITIAL, $env:DSH_RE_PICK_TITLE, $env:DSH_RE_PICK_BUTTON)',
  '  if ([string]::IsNullOrEmpty($picked)) { [Console]::Out.WriteLine("CANCEL") }',
  '  else { [Console]::Out.WriteLine("PATH:" + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($picked))) }',
  '} catch {',
  '  [Console]::Error.WriteLine($_.Exception.Message)',
  '  exit 1',
  '}',
].join('\n')

export function commandError(code: string, detail: string): Error {
  return new Error(`${code}: ${detail}`)
}

export function localFsError(error: unknown, fallback: string): Error {
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'ENOENT' || code === 'ENOTDIR') return commandError('FILE_NOT_FOUND', '目录或文件不存在')
  if (code === 'EACCES' || code === 'EPERM') return commandError('FILE_PERMISSION_DENIED', '没有权限访问该路径')
  if (code === 'EMFILE' || code === 'ENFILE') return commandError('FILE_LOCAL_IO_FAILED', '系统打开的文件过多')
  if (code === 'ENOSPC') return commandError('FILE_LOCAL_IO_FAILED', '本地磁盘空间不足')
  return commandError('FILE_LOCAL_IO_FAILED', `${fallback}（${String(code ?? (error instanceof Error ? error.message : error))}）`)
}

/** 路径必须由宿主规范化，拒绝相对路径、设备命名空间、控制字符和超长输入。 */
export function normalizeLocalPath(raw: string, platform: NodeJS.Platform = process.platform): string {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_PATH_LENGTH || raw.includes('\0')) throw commandError('FILE_INVALID_PATH', '本地路径无效')
  if (platform === 'win32') {
    if (/^\\\\[.?]\\/.test(raw)) throw commandError('FILE_INVALID_PATH', '不支持设备路径')
    if (!/^[A-Za-z]:[\\/]/.test(raw) && !/^\\\\[^\\/]+\\[^\\/]+/.test(raw)) throw commandError('FILE_INVALID_PATH', '请输入绝对路径')
    const resolved = path.win32.resolve(raw)
    const root = path.win32.parse(resolved).root
    return resolved.length > root.length ? resolved.replace(/[\\]+$/, '') : resolved
  }
  if (!raw.startsWith('/')) throw commandError('FILE_INVALID_PATH', '请输入绝对路径')
  const resolved = path.posix.resolve(raw)
  return resolved.length > 1 ? resolved.replace(/\/+$/, '') : resolved
}

/** Windows / Unix 一致的“根 / 此电脑”判断，子目录才有上一级。 */
export function localParent(location: string, platform: NodeJS.Platform = process.platform): string | null {
  if (location === LOCAL_COMPUTER_PATH) return null
  if (platform === 'win32') {
    const root = path.win32.parse(location).root
    if (!root || root === location) return null
    const parent = path.win32.dirname(location)
    return parent === location ? null : parent
  }
  if (location === '/') return null
  const parent = path.posix.dirname(location)
  return parent === location ? null : parent
}

/** 解析目录选择辅助进程输出：CANCEL/空输出表示取消，PATH:<utf8-base64> 表示所选目录。 */
export function parseDirectoryPickerOutput(stdout: string): string | null {
  const line = stdout.split(/\r?\n/).map(value => value.trim()).filter(Boolean).at(-1)
  if (!line || line === 'CANCEL') return null
  if (!line.startsWith('PATH:')) throw commandError('FILE_LOCAL_PICK_FAILED', '系统目录选择窗口返回了无法识别的结果')
  const encoded = line.slice(5)
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw commandError('FILE_LOCAL_PICK_FAILED', '系统目录选择窗口返回了无效路径')
  const decoded = Buffer.from(encoded, 'base64').toString('utf8')
  if (!decoded) throw commandError('FILE_LOCAL_PICK_FAILED', '系统目录选择窗口返回了无效路径')
  return decoded
}

const LOCAL_FILE_TYPES: Record<string, string> = {
  log: '日志文件', txt: '文本文档', md: 'Markdown 文件', csv: 'CSV 文件', tsv: 'TSV 文件',
  json: 'JSON 文件', yaml: 'YAML 文件', yml: 'YAML 文件', toml: 'TOML 文件', ini: '配置文件',
  conf: '配置文件', cfg: '配置文件', xml: 'XML 文件', properties: '配置文件', env: '配置文件',
  zip: '压缩文件', rar: '压缩文件', '7z': '压缩文件', tar: '压缩文件', gz: '压缩文件', tgz: '压缩文件',
  bz2: '压缩文件', xz: '压缩文件', jar: 'Java 归档', war: 'Java 归档',
  bak: '备份文件', sql: 'SQL 文件', db: '数据库文件', sqlite: 'SQLite 数据库',
  png: 'PNG 图像', jpg: 'JPEG 图像', jpeg: 'JPEG 图像', gif: 'GIF 图像', webp: 'WebP 图像', svg: 'SVG 图像', ico: '图标文件',
  mp4: 'MP4 视频', mkv: 'Matroska 视频', mov: 'MOV 视频', avi: 'AVI 视频', mp3: 'MP3 音频', wav: 'WAV 音频', flac: 'FLAC 音频',
  js: 'JavaScript 文件', mjs: 'JavaScript 文件', cjs: 'JavaScript 文件', ts: 'TypeScript 文件', tsx: 'TypeScript 文件',
  jsx: 'JavaScript 文件', java: 'Java 源文件', py: 'Python 源文件', go: 'Go 源文件', rs: 'Rust 源文件', c: 'C 源文件', h: 'C 头文件',
  cpp: 'C++ 源文件', hpp: 'C++ 头文件', sh: 'Shell 脚本', ps1: 'PowerShell 脚本', bat: '批处理文件', cmd: '批处理文件',
  exe: '应用程序', msi: '安装包', dll: '动态链接库', pdf: 'PDF 文档', doc: 'Word 文档', docx: 'Word 文档',
  xls: 'Excel 表格', xlsx: 'Excel 表格', ppt: 'PowerPoint 演示文稿', pptx: 'PowerPoint 演示文稿',
}

export function localTypeLabel(name: string, type: LocalFileEntry['type'], ext: string): string {
  if (type === 'directory') return '文件夹'
  if (type === 'drive') return '本地磁盘'
  if (type === 'symlink') return '符号链接'
  if (type === 'other') return '文件'
  return LOCAL_FILE_TYPES[ext] ?? '文件'
}

export interface LocalFilesHostOptions {
  platform?: NodeJS.Platform
  home?: string
  /** 测试替换 Shell 图标读取，返回 base64 PNG 映射。 */
  iconExtractor?: (extensions: string[]) => Promise<Record<string, string>>
  /** 测试替换 Windows 原生目录选择窗口，返回所选目录；取消时返回 null。 */
  directoryPicker?: (initialPath: string) => Promise<string | null>
  shellEnabled?: boolean
}

/** 宿主本地文件能力：列目录 / 盘符、受白名单控制的系统 Shell 操作与系统文件图标读取。 */
export class LocalFilesHost {
  private readonly platform: NodeJS.Platform
  private readonly homeDir: string
  private readonly iconExtractor: (extensions: string[]) => Promise<Record<string, string>>
  private readonly directoryPicker: (initialPath: string) => Promise<string | null>
  private readonly shellEnabled: boolean
  private readonly iconCache = new Map<string, string>()
  private readonly iconMisses = new Set<string>()
  private picking = false
  private pickChild?: ChildProcess

  constructor(options: LocalFilesHostOptions = {}) {
    this.platform = options.platform ?? process.platform
    this.homeDir = options.home ?? os.homedir()
    this.shellEnabled = options.shellEnabled ?? true
    this.iconExtractor = options.iconExtractor ?? (extensions => this.readWindowsIcons(extensions))
    this.directoryPicker = options.directoryPicker ?? (initial => this.pickDirectoryWithSystemDialog(initial))
  }

  roots(): LocalRoots {
    return {
      home: this.homeDir,
      computerPath: LOCAL_COMPUTER_PATH,
      shellSupported: this.shellEnabled && this.platform === 'win32',
    }
  }

  async list(raw: string): Promise<LocalListing> {
    if (raw === LOCAL_COMPUTER_PATH) return this.listComputer()
    const target = normalizeLocalPath(raw, this.platform)
    let info
    try { info = await fsp.lstat(target) } catch (error) { throw localFsError(error, '无法读取该路径') }
    if (info.isSymbolicLink()) throw commandError('FILE_SYMLINK_UNSUPPORTED', '不支持打开符号链接或目录重解析点')
    if (!info.isDirectory()) throw commandError('FILE_NOT_DIRECTORY', '该路径不是目录')
    let handle
    try { handle = await fsp.opendir(target) } catch (error) { throw localFsError(error, '无法读取该目录') }
    const names: string[] = []
    try {
      for await (const entry of handle) {
        if (names.length >= MAX_LIST_ENTRIES) throw commandError('FILE_ENTRY_LIMIT', `目录条目超过 ${MAX_LIST_ENTRIES} 个`)
        names.push(entry.name)
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('FILE_')) throw error
      throw localFsError(error, '无法读取该目录')
    }
    let writable = true
    try { await fsp.access(target, fsConstants.W_OK) } catch { writable = false }
    const entries = await mapLimit(names, 16, async name => this.entryOf(target, name))
    return {
      path: target,
      name: target === path.parse(target).root ? target : path.basename(target),
      parent: localParent(target, this.platform),
      entries: entries.filter((entry): entry is LocalFileEntry => entry !== null),
      writable,
    }
  }

  /** 读取系统文件类型图标；只接受小写字母数字扩展名，缓存按扩展名计上限。 */
  async icons(raw: unknown): Promise<{ icons: Record<string, string> }> {
    if (this.platform !== 'win32' || !Array.isArray(raw)) return { icons: {} }
    const extensions = [...new Set(raw.filter((value): value is string => typeof value === 'string' && /^[a-z0-9]{1,16}$/.test(value)))].slice(0, MAX_ICON_EXTENSIONS)
    const icons: Record<string, string> = {}
    const missing: string[] = []
    for (const ext of extensions) {
      const cached = this.iconCache.get(ext)
      if (cached) icons[ext] = cached
      else if (!this.iconMisses.has(ext)) missing.push(ext)
    }
    if (missing.length) {
      try {
        const loaded = await this.iconExtractor(missing)
        for (const ext of missing) {
          const base64 = loaded[ext]
          if (typeof base64 === 'string' && base64.length > 0 && base64.length < 512 * 1024) {
            this.cacheIcon(ext, `data:image/png;base64,${base64}`)
            icons[ext] = this.iconCache.get(ext)!
          } else {
            this.cacheIconMiss(ext)
          }
        }
      } catch {
        for (const ext of missing) this.cacheIconMiss(ext)
      }
    }
    return { icons }
  }

  /** 调起 Windows 原生「选择文件夹」窗口；同一宿主实例同时只允许一个窗口。 */
  async pickDirectory(raw?: string): Promise<LocalPickResult> {
    this.requireShell()
    if (this.picking) throw commandError('FILE_LOCAL_BUSY', '已有目录选择窗口正在打开')
    this.picking = true
    try {
      const initial = await this.pickInitialFolder(raw)
      const picked = await this.directoryPicker(initial)
      if (picked == null) return { path: null }
      if (typeof picked !== 'string') throw commandError('FILE_LOCAL_PICK_FAILED', '目录选择窗口返回了无效路径')
      return { path: await this.assertPickerDirectory(picked) }
    } finally {
      this.picking = false
    }
  }

  /** 结束宿主时关闭仍在等待的原生选择窗口，避免遗留孤儿 powershell 进程。 */
  dispose(): void {
    const child = this.pickChild
    this.pickChild = undefined
    if (child && !child.killed) {
      try { child.kill() } catch { /* already gone */ }
    }
  }

  private async pickInitialFolder(raw?: string): Promise<string> {
    for (const candidate of [raw, this.homeDir]) {
      if (typeof candidate !== 'string' || !candidate || candidate === LOCAL_COMPUTER_PATH) continue
      try {
        const target = normalizeLocalPath(candidate, this.platform)
        const info = await fsp.lstat(target)
        if (info.isDirectory() && !info.isSymbolicLink()) return target
      } catch {
        // 当前目录无效或不可访问时退回宿主主目录；仍无效则让系统选择窗口决定默认位置。
      }
    }
    return ''
  }

  private async assertPickerDirectory(raw: string): Promise<string> {
    let target: string
    try { target = normalizeLocalPath(raw, this.platform) } catch { throw commandError('FILE_LOCAL_PICK_INVALID', '所选目录路径无效') }
    let info
    try { info = await fsp.lstat(target) } catch { throw commandError('FILE_LOCAL_PICK_INVALID', '所选目录不存在或无法访问') }
    if (info.isSymbolicLink()) throw commandError('FILE_LOCAL_PICK_INVALID', '不支持符号链接或目录重解析点')
    if (!info.isDirectory()) throw commandError('FILE_LOCAL_PICK_INVALID', '所选路径不是目录')
    return target
  }

  private async pickDirectoryWithSystemDialog(initial: string): Promise<string | null> {
    let child: ChildProcess | undefined
    try {
      const stdout = await runPowerShellScript(FOLDER_PICK_SCRIPT, {
        DSH_RE_PICK_INITIAL: initial,
        DSH_RE_PICK_TITLE: '选择文件夹',
        DSH_RE_PICK_BUTTON: '选择文件夹',
      }, {
        timeoutMs: PICK_DIALOG_TIMEOUT_MS,
        maxBytes: MAX_PICK_OUTPUT_BYTES,
        sta: true,
        errorCode: 'FILE_LOCAL_PICK_FAILED',
        timeoutDetail: '等待选择目录超时',
        oversizeDetail: '目录选择窗口返回数据过大',
        startDetail: '无法启动系统目录选择窗口',
        failureDetail: '打开系统目录选择窗口失败',
        onSpawn: spawned => { child = spawned; this.pickChild = spawned },
      })
      return parseDirectoryPickerOutput(stdout)
    } finally {
      if (child && this.pickChild === child) this.pickChild = undefined
    }
  }

  async open(raw: string): Promise<void> {
    const target = await this.assertShellTarget(raw)
    this.requireShell()
    const info = await fsp.lstat(target)
    if (info.isDirectory()) { this.spawn('explorer.exe', [target]); return }
    this.spawnPowerShell('Start-Process -FilePath $env:DSH_RE_LOCAL_PATH', target)
  }

  async reveal(raw: string): Promise<void> {
    const target = await this.assertShellTarget(raw)
    this.requireShell()
    const info = await fsp.lstat(target)
    if (info.isDirectory()) this.spawn('explorer.exe', [target])
    else this.spawn('explorer.exe', ['/select,', target])
  }

  async properties(raw: string): Promise<void> {
    const target = await this.assertShellTarget(raw)
    this.requireShell()
    const script = [
      "$ErrorActionPreference = 'Stop'",
      '$p = $env:DSH_RE_LOCAL_PATH',
      '$shell = New-Object -ComObject Shell.Application',
      'if (Test-Path -LiteralPath $p -PathType Container) { $item = $shell.Namespace($p).Self } else { $item = $shell.Namespace((Split-Path -Parent $p)).ParseName((Split-Path -Leaf $p)) }',
      'if ($item) { $item.InvokeVerb(\'properties\') }',
    ].join('; ')
    this.spawnPowerShell(script, target)
  }

  private requireShell(): void {
    if (!this.shellEnabled || this.platform !== 'win32') throw commandError('FILE_UNSUPPORTED', '当前宿主不支持系统 Shell 操作')
  }

  private async assertShellTarget(raw: string): Promise<string> {
    if (typeof raw !== 'string' || !raw || raw === LOCAL_COMPUTER_PATH) throw commandError('FILE_INVALID_PATH', '本地路径无效')
    const target = normalizeLocalPath(raw, this.platform)
    let info
    try { info = await fsp.lstat(target) } catch (error) { throw localFsError(error, '无法访问该路径') }
    if (info.isSymbolicLink()) throw commandError('FILE_SYMLINK_UNSUPPORTED', '不支持打开符号链接或目录重解析点')
    return target
  }

  private async listComputer(): Promise<LocalListing> {
    const entries: LocalFileEntry[] = []
    if (this.platform === 'win32') {
      const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')
      const found = await Promise.all(letters.map(async letter => {
        const root = `${letter}:\\`
        try { return (await fsp.lstat(root)).isDirectory() ? { name: `${letter}:`, path: root } : null } catch { return null }
      }))
      for (const drive of found) if (drive) entries.push({ ...drive, type: 'drive', size: 0, mtimeMs: 0, typeLabel: '本地磁盘' })
    } else {
      entries.push({ name: '/', path: '/', type: 'drive', size: 0, mtimeMs: 0, typeLabel: '根目录' })
    }
    return { path: LOCAL_COMPUTER_PATH, name: '此电脑', parent: null, entries, writable: false }
  }

  private async entryOf(directory: string, name: string): Promise<LocalFileEntry | null> {
    const full = path.join(directory, name)
    let info
    try { info = await fsp.lstat(full) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      return { name, path: full, type: 'other', size: 0, mtimeMs: 0, typeLabel: '文件' }
    }
    const type: LocalFileEntry['type'] = info.isSymbolicLink() ? 'symlink' : info.isDirectory() ? 'directory' : info.isFile() ? 'file' : 'other'
    const ext = type === 'file' ? path.extname(name).replace(/^\./, '').toLowerCase() : ''
    return {
      name,
      path: full,
      type,
      size: type === 'file' ? info.size : 0,
      mtimeMs: Number.isFinite(info.mtimeMs) ? info.mtimeMs : 0,
      typeLabel: localTypeLabel(name, type, ext),
      ...(ext ? { ext } : {}),
    }
  }

  private cacheIcon(ext: string, data: string): void {
    if (this.iconCache.size >= MAX_ICON_CACHE) {
      const oldest = this.iconCache.keys().next().value
      if (oldest !== undefined) this.iconCache.delete(oldest)
    }
    this.iconCache.set(ext, data)
  }

  private cacheIconMiss(ext: string): void {
    if (this.iconMisses.size >= MAX_ICON_CACHE) {
      const oldest = this.iconMisses.values().next().value
      if (oldest !== undefined) this.iconMisses.delete(oldest)
    }
    this.iconMisses.add(ext)
  }

  private async readWindowsIcons(extensions: string[]): Promise<Record<string, string>> {
    const script = [
      'Add-Type -AssemblyName System.Drawing',
      '$exts = $env:DSH_RE_LOCAL_EXTS | ConvertFrom-Json',
      '$result = @{}',
      '$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("dsh-re-icon-" + [guid]::NewGuid().ToString("N"))',
      'New-Item -ItemType Directory -Path $tmp | Out-Null',
      'try {',
      '  foreach ($e in $exts) {',
      '    if ($e -notmatch \'^[a-z0-9]{1,16}$\') { continue }',
      '    $file = Join-Path $tmp ("x." + $e)',
      '    [System.IO.File]::WriteAllBytes($file, [byte[]]@())',
      '    $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($file)',
      '    if ($icon) {',
      '      $bmp = $icon.ToBitmap()',
      '      $ms = New-Object System.IO.MemoryStream',
      '      $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)',
      '      $result[$e] = [Convert]::ToBase64String($ms.ToArray())',
      '      $ms.Dispose(); $bmp.Dispose(); $icon.Dispose()',
      '    }',
      '  }',
      '} finally { Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue }',
      'ConvertTo-Json -Compress -InputObject $result',
    ].join('\n')
    const stdout = await runPowerShellScript(script, { DSH_RE_LOCAL_EXTS: JSON.stringify(extensions) }, {
      timeoutMs: 6000,
      maxBytes: MAX_ICON_BYTES,
      timeoutDetail: '读取系统图标超时',
      oversizeDetail: '系统图标数据过大',
      startDetail: '无法启动系统 Shell 辅助进程',
      failureDetail: '读取系统图标失败',
    })
    const parsed = JSON.parse(stdout.trim() || '{}') as Record<string, unknown>
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  }

  private spawn(command: string, args: string[]): ChildProcess {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: false })
    child.on('error', () => {})
    child.unref()
    return child
  }

  private spawnPowerShell(script: string, target: string): void {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, DSH_RE_LOCAL_PATH: target },
    })
    child.on('error', () => {})
    child.unref()
  }
}

async function mapLimit<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let cursor = 0
  const run = async (): Promise<void> => {
    while (cursor < items.length) {
      const index = cursor++
      results[index] = await worker(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
  return results
}

interface PowerShellRunOptions {
  timeoutMs: number
  maxBytes: number
  sta?: boolean
  errorCode?: string
  timeoutDetail: string
  oversizeDetail: string
  startDetail: string
  failureDetail: string
  onSpawn?: (child: ChildProcess) => void
}

function runPowerShellScript(script: string, env: Record<string, string>, options: PowerShellRunOptions): Promise<string> {
  const errorCode = options.errorCode ?? 'FILE_LOCAL_IO_FAILED'
  return new Promise((resolve, reject) => {
    const args = ['-NoProfile', '-NonInteractive', ...(options.sta ? ['-STA'] : []), '-Command', script]
    const child = spawn('powershell.exe', args, {
      windowsHide: true, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    options.onSpawn?.(child)
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) { child.kill(); reject(error) } else resolve(Buffer.concat(chunks).toString('utf8'))
    }
    const timer = setTimeout(() => finish(commandError(errorCode, options.timeoutDetail)), options.timeoutMs)
    child.stderr.on('data', () => {})
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size > options.maxBytes) { finish(commandError(errorCode, options.oversizeDetail)); return }
      chunks.push(chunk)
    })
    child.on('error', () => finish(commandError(errorCode, options.startDetail)))
    child.on('close', code => finish(code === 0 ? undefined : commandError(errorCode, options.failureDetail)))
  })
}