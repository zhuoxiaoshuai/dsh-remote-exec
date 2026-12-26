/**
 * 「使用说明」浮层：Remote Shell 的功能清单与操作步骤。
 *
 * 内容与代码同源维护：GUIDE_SECTIONS 是纯数据（便于测试与后续增补），
 * UserGuide 只负责渲染 —— 卡片式手风琴，正文用编号步骤讲「怎么做」，
 * 并在同一节里用关键词速查表说明「这件事交给 AI 该怎么说」，原理性
 * 内容统一后置到最后一节并默认折叠。
 *
 * 配色走白底黑字：浮层是浅色卡片 + 深墨正文，不跟随面板的深色底色，
 * 保证在深浅两种主题下都有稳定的阅读对比度。
 *
 * 入口：顶栏「ⓘ」使用说明按钮，因此原生右侧栏页签里随时能打开。
 */
import React, { useState } from 'react'
import { clientOverlay } from '#overlay/client'
import { useDialogFocus } from './ui.ts'
const h = React.createElement

const ink = '#111827'
const inkSoft = '#374151'
const muted = '#6b7280'
const line = '#e5e7eb'
const page = '#f8fafc'
const accent = '#2563eb'
const white = '#ffffff'

/**
 * 说明弹窗自带一套内联色板，**故意不依赖 `--re-*`**：
 * 它由 native-panel 的 createPortal 渲染在 `.remote-shell-root` 之外，拿不到根节点上的主题令牌；
 * 边框/底色/文字全部写成字面色，主题令牌怎么变都不影响这里的观感。
 */
const guideStyles: Record<string, React.CSSProperties> = {
  overlay: { zIndex: 120 },
  panel: { width: '100%', maxWidth: 600, maxHeight: '100%', minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', boxSizing: 'border-box', border: `1px solid ${line}`, background: white, color: ink, fontSize: 13 },
  header: { flexShrink: 0, padding: '14px 18px 12px', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, background: white },
  title: { fontSize: 17, fontWeight: 700, color: ink, lineHeight: 1.4 },
  subtitle: { marginTop: 6, fontSize: 12, lineHeight: 1.65, color: muted },
  close: { flexShrink: 0, border: `1px solid ${line}`, borderRadius: 6, minHeight: 28, padding: '3px 12px', background: page, color: inkSoft, cursor: 'pointer', font: 'inherit', fontSize: 12 },
  body: { overflowY: 'auto', minHeight: 0, padding: '4px 16px 16px', display: 'flex', flexDirection: 'column', gap: 10, background: page },
  section: { flexShrink: 0, border: `1px solid ${line}`, borderRadius: 10, background: white, overflow: 'hidden' },
  head: { width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '11px 14px', background: white, border: 0, color: ink, cursor: 'pointer', font: 'inherit', textAlign: 'left' },
  badge: { flexShrink: 0, width: 20, height: 20, borderRadius: '50%', background: accent, color: white, fontSize: 11, fontWeight: 700, display: 'grid', placeItems: 'center' },
  sectionTitle: { flex: 1, minWidth: 0, fontSize: 14, fontWeight: 650, color: ink, overflowWrap: 'anywhere' },
  chevron: { flexShrink: 0, fontSize: 11, color: muted },
  sectionBody: { padding: '0 16px 14px 44px', display: 'flex', flexDirection: 'column', gap: 8 },
  list: { margin: 0, padding: '0 0 0 18px', display: 'flex', flexDirection: 'column', gap: 7 },
  step: { fontSize: 13, lineHeight: 1.75, color: inkSoft, overflowWrap: 'anywhere' },
  pairs: { display: 'flex', flexDirection: 'column' },
  pairsTitle: { fontSize: 12, fontWeight: 650, color: ink, marginBottom: 4, overflowWrap: 'anywhere' },
  pair: { display: 'flex', alignItems: 'flex-start', gap: 8, padding: '6px 0' },
  pairKey: { flexShrink: 0, maxWidth: '42%', padding: '1px 7px', borderRadius: 6, background: '#eff6ff', border: '1px solid #dbeafe', color: '#1d4ed8', fontSize: 12, fontWeight: 600, lineHeight: 1.65, overflowWrap: 'anywhere' },
  pairText: { flex: 1, minWidth: 0, fontSize: 13, lineHeight: 1.7, color: inkSoft, overflowWrap: 'anywhere' },
  notes: { display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, lineHeight: 1.7, color: muted, overflowWrap: 'anywhere' },
  footer: { flexShrink: 0, padding: '10px 16px 12px', display: 'flex', justifyContent: 'flex-end', background: white },
  primary: { border: `1px solid ${accent}`, borderRadius: 6, minHeight: 28, padding: '4px 18px', background: accent, color: white, cursor: 'pointer', font: 'inherit', fontSize: 13, fontWeight: 650 },
}

/** One 「说法 → AI 会做什么」row of a section's keyword cheat sheet. */
export interface GuidePair {
  /** The phrase the user can say to the AI, e.g. 连一下 192.168.1.10. */
  key: string
  /** What the AI does when it hears that phrase. */
  text: string
}

/**
 * One guide section: numbered how-to steps for the person using the panel,
 * an optional keyword cheat sheet for handing the same job to the AI, plus
 * optional small-print notes. `open` marks the sections expanded on first
 * render, so everyday tasks show without any clicking.
 */
export interface GuideSection {
  id: string
  title: string
  open?: boolean
  /** Ordered how-to steps, written for manual operation. */
  steps?: string[]
  /** Heading above the keyword cheat sheet, e.g. 也可以直接对 AI 说. */
  pairsTitle?: string
  /** Keyword cheat sheet rows for driving the AI in this feature area. */
  pairs?: GuidePair[]
  /** Secondary hints, caveats and caps shown under a dashed divider. */
  notes?: string[]
}

/**
 * The info glyph shown by both guide entries: a stroked circle with a dot and
 * a rounded stem. Stroke uses currentColor so it follows the panel text color
 * (and the shared `remote-chrome` hover / focus styles) instead of shipping a
 * bitmap that cannot adapt to the dark surface.
 */
export function GuideIcon(props: { size?: number }): React.ReactElement {
  const size = props.size ?? 16
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
    h('circle', { cx: 12, cy: 12, r: 9, stroke: 'currentColor', strokeWidth: 2 }),
    h('circle', { cx: 12, cy: 7.5, r: 1.6, fill: 'currentColor' }),
    h('line', { x1: 12, y1: 11, x2: 12, y2: 16.6, stroke: 'currentColor', strokeWidth: 3.2, strokeLinecap: 'round' }))
}

/** Every user-visible feature area, in the order the guide renders them. */
export const GUIDE_SECTIONS: GuideSection[] = [
  {
    id: 'panel',
    title: '打开面板与页签',
    open: true,
    steps: [
      '在会话输入框左侧点「终端」，或从右侧栏「+」菜单、开始页「远程终端」卡片打开页签。',
      '找不到入口时，点顶栏的 info 图标。',
      '切走或隐藏右侧栏页签时，界面进入保活，终端连接和正在运行的任务都继续。',
      '关掉右侧栏页签会卸掉该视口的界面，宿主上的 Shell 和任务仍然保留。',
      'AI 执行命令时会自动打开页签，并定位到它正在操作的那个终端。',
    ],
    notes: [
      '要真正结束会话，请到终端列表里点关闭；关掉页签不会结束 Shell。',
      '同一插件可在右侧栏打开多个「远程终端」页签；切走页签时连接继续、界面保活。',
    ],
  },
  {
    id: 'ssh',
    title: '新建 SSH 终端',
    open: true,
    steps: [
      '点标题栏「＋ 新建」，选「SSH 连接」；终端列表底部也有「＋ 新建终端」入口。',
      '填三项：主机地址（只写 IP 或域名，不带协议和路径）、端口（默认 22）、用户名（默认 root）。',
      '也可从「历史连接」选择成功连接过的服务，自动回填地址、端口和用户名。关闭终端不会删除历史。',
      '「记住密码」默认不勾选；勾选并成功连接后使用 Windows 账户加密保存。已保存的密码不会显示在输入框里，留空即可复用；没有保存密码时，留空尝试本机默认 SSH 私钥。',
      '「忘记密码」只删除密码，「删除记录」同时删除历史和保存密码；修改连接目标后不复用旧密码。',
      '显示名称可选，同地址添加多台时用它区分。',
      '点「测试连接」—— 只验证登录和终端能不能用，不会创建终端。',
      '确认没问题后点「连接并打开」，新终端出现在终端列表里。',
    ],
    pairsTitle: '也可以直接对 AI 说',
    pairs: [
      { key: '连一下 192.168.1.10', text: 'AI 自己建 SSH 连接并登录；用户名默认 root、端口默认 22。' },
      { key: '用 deploy 连 10.0.0.8:2222', text: '按你给的用户名和端口连接，表单都不用你填。' },
      { key: '在这台机器上装个 nginx', text: '普通命令直接执行，只有删除根目录、格式化磁盘这类灾难操作会被拒绝。' },
      { key: '在这台机上看看日志和磁盘', text: '日志和磁盘查看直接执行，不需要审批。' },
    ],
    notes: [
      'AI 建 SSH 连接要等认证完成、终端就绪后才拿到 serviceId，之后所有命令都走这个终端，不会自己另开外部连接。',
      '同一台机器可以添加多次，每次都是独立会话，互不影响。',
      '首次连接会自动记录服务器指纹，之后自动比对；指纹变化会直接拒绝连接，请先确认服务器是否真的变更。',
      'SSH 表单可选私钥、键盘交互和一级跳板。端口转发挂在当前 SSH 终端上，不会新建页签。目标必须是 POSIX shell，否则取不到退出码。',
    ],
  },
  {
    id: 'docker',
    title: '新建 Docker 容器终端',
    open: true,
    steps: [
      '点标题栏「＋ 新建」，选「Docker 容器」。默认是远程主机，主机区与 SSH 相同：历史连接、记住密码、测试连接都可复用。',
      '本机 Docker Desktop 切到「本机」，不要填 127.0.0.1，也不要开 2375。远程主机仍填 Linux 的 IP 和 SSH 账号。',
      '先点「获取容器」。列表只含正在运行的容器；获取失败或空列表时不能进入。',
      '只有一个运行中的容器时会自动选中；有多个时必须手选，不能猜名字。',
      '选中容器后点「连接并打开」。未选出容器时主按钮保持禁用。',
      '关闭终端只结束这次 docker exec，容器继续运行，不会删除。',
    ],
    pairsTitle: '也可以直接对 AI 说',
    pairs: [
      { key: '列出本机容器', text: 'AI 省略 host 调 docker_list_containers，不会把本机猜成 127.0.0.1。' },
      { key: '列出 10.0.0.8 上的容器', text: 'AI 先调用 docker_list_containers，不会猜容器名，也不会猜 127.0.0.1。' },
      { key: '进入那台机器上的 redis 容器', text: '必须先拿到列表里的 containerId，再 docker_create_terminal。' },
    ],
    notes: [
      '容器标识只用查询返回的十六进制 ID，界面上的名字只用于显示和恢复。',
    ],
  },
  {
    id: 'files',
    title: '浏览与传输远程文件',
    open: true,
    steps: [
      '选择 SSH 或 Docker 连接，点工具栏「文件」，在路径栏输入目录或双击目录进入。',
      '点「上传文件」或「上传目录」选择本地内容；遇到同名文件时选择覆盖、跳过或取消。',
      '选中文件或目录后点「下载」；支持的浏览器直接写入所选位置，其他浏览器使用不超过 64 MiB 的文件或 ZIP 下载。',
      '双击 UTF-8 文本文件可编辑，点保存提交；出现冲突或结果未知时保留编辑内容，先核实远端文件。',
      '创建、重命名或删除使用对应按钮；删除目录前确认条目数量，任务区可查看逐项结果、取消和重试已确认失败项。',
    ],
    notes: [
      '文本编辑上限为 2 MiB，递归操作最多 10 万条目、128 层；符号链接不递归跟随。',
      'FinOS 文件能力等待平台原生接口接入；当前仍可使用原有终端功能。',
      '切换终端和文件视图会保留进行中的传输；显式关闭连接会取消该连接的文件任务。',
    ],
  },
  {
    id: 'manage',
    title: '管好手上的终端',
    open: true,
    steps: [
      '点标题栏「终端列表 · N」展开或收起列表；可按名称、地址、用户名、命名空间搜索。',
      '在搜索框输入 名称 / 地址 / 用户名 / 端口 快速过滤，不区分大小写。',
      '点条目切换当前显示的终端（不建立会话）；双击未连接的条目才发起连接，也可点页头「重新连接」。条目上会标出连接状态和控制方，行首默认显示 AI，人工接管后显示远程终端图标；搜索框下方可按「全部 / AI / 人工」筛选。',
      '终端内用 Alt+·（1 左边那颗键）切到下一个，Alt+Shift+· 切到上一个；分屏时只替换当前窗格。',
      '在终端列表里右键该终端，选「分屏打开」；分屏后点「□」退出分屏。',
      '直接输入或粘贴会自动收回 AI 写权限，也可以点「接管终端」；操作完后点「交还 AI」。',
      '页头「AI 执行 · N」默认收起，点开可看本窗口 AI 代发的用途、命令和结果；人工输入和批量面板不进这份列表。',
      'AI 分析完命令输出后，会把简短结论补到对应记录的「结果」中，随本终端记录一起留存。',
      '断线后点「重新连接」重建会话；首次连接同样需要双击条目或点这个按钮发起。',
      '点顶栏的「A− / A+」可以调字号（10–24px）；上下分屏时拖动中间分隔条调整比例（25%–75%）。',
      '点「×」并确认即可关闭终端：SSH 终端会断开会话，Docker 容器终端只结束这次 exec；该窗口的 AI 执行记录也会一并删除。',
      '终端多于一个时，列表里可勾选后点「关闭选中」，一次确认关掉多个连接；Ctrl+单击逐个勾选，Shift+单击连续勾选一段。',
    ],
    pairsTitle: '对 AI 说这些',
    pairs: [
      { key: '用现在这台 / 名字叫 xxx 的那台', text: '指定已有的终端，AI 不会重复新建连接。' },
      { key: '停一下 / 先别动', text: '让 AI 停下当前操作，不再继续发命令。' },
      { key: '我来接管 / 交还给你', text: '收回或还回写权限，对应「接管终端」与「交还 AI」。' },
    ],
    notes: [
      '接管后 AI 会立刻停手，但不会关闭会话、也不会替你发中断；交还后它会先读命令记录与当前输出再继续。',
      'AI 或批量代发的命令行用品红色显示，避免和 ls 目录的青色、以及你自己打的灰蓝色混淆；命令输出保持原色。',
      '终端内快捷键：复制 Ctrl+Shift+C、粘贴 Ctrl+Shift+V、查找 Ctrl+F、切换终端 Alt+· / Alt+Shift+·。右键有选区时复制，无选区时粘贴。',
      '重新连接会丢失原来的工作目录与运行状态，请重新确认状态后再提交命令。',
    ],
  },
  {
    id: 'batch',
    title: '批量执行',
    open: true,
    steps: [
      '点工具栏「批量」，需要事先已有终端。',
      '勾选目标终端，一次 1–32 个，SSH 和 Docker 终端可以混选。',
      '填一条完整命令；命中灾难性黑名单会直接拒绝，不能执行。',
      '点「执行」，结果会逐项显示 等待中 / 执行中 / 成功 / 失败 / 已取消 以及退出码，详细输出回各终端查看。',
    ],
    pairsTitle: '也可以交给 AI',
    pairs: [
      { key: '这几台都跑一遍 df -h', text: 'AI 向多个已有终端下发同一条命令，最多 32 台、4 个并行。' },
      { key: '所有终端重载一下配置', text: '多终端批量下发直接执行，只在灾难性命令时整批拒绝。' },
    ],
    notes: [
      '最多 4 个任务并行，同一终端内串行；每个终端在各自当前目录执行，命令不会被改写或拼接。',
      '只能取消还没开始的任务；返回终端、收起页面或切换对话都不会中断正在运行的任务。',
    ],
  },
  {
    id: 'trouble',
    title: '常见问题速查',
    open: true,
    steps: [
      'SSH 认证失败 —— 检查用户名与密码；密码留空时，确认本机已配置默认私钥。',
      'SSH 拒绝连接 / 连接超时 / 无法访问 —— 检查主机地址、端口和网络连通性，以及远端服务状态。',
      '服务器指纹已变化 —— 连接会被拦截，确认服务器确实变更后再清理旧的信任记录。',
      '与 DSH 的连接已断开 —— 等待自动恢复，恢复前不要重复提交命令，恢复后重新确认终端状态。',
      '任何错误提示都可以点「详情」展开原始错误码与上下文，便于定位。',
    ],
    notes: [
      '目标不唯一时 AI 应该先问你，不会按顺序猜；你也可以直接点名终端名称。',
      '被接管、被拒绝之后，AI 必须等你交还并明确要求继续，不能靠重试或换终端绕过。',
    ],
  },
  {
    id: 'details',
    title: '原理与细节',
    open: false,
    notes: [
      'AI 可用工具：remote_help 按需读取调用细则；remote_exec_help 查插件能力、操作步骤与排障（给用户答疑）；remote_services 查共享工作区终端（带连接树目录）；remote_connect 新建 SSH 终端；remote_remember_password 保存已用密码；docker_list_containers 列出主机上正在运行的容器；docker_create_terminal 按 containerId 进入容器；remote_exec 单条执行；remote_log 远端查日志；remote_exec_many 按终端、名称片段或目录批量下发；remote_terminal 交互式操作（打开、输入、中断、读取、交还）；remote_trace_summary 留存分析结论；remote_history 读取共用命令记录；remote_file_upload / remote_file_download / remote_file_transfer_status 传文件；remote_exec_memory 管理助手记忆。',
      '内嵌「远程终端助手」：点顶栏「助手」打开聊天面板，只调用远程终端工具；问插件是什么或怎么操作时由 remote_exec_help 查内置帮助；点面板头部「记忆」可查看、删除或清空长期记忆。',
      'SSH 建链：remote_connect 只在认证完成、PTY 就绪后才返回 serviceId。Docker 建链：先 docker_list_containers，再用返回的 containerId 调 docker_create_terminal。',
      'SSH 和 Docker 容器在 AI 眼里是同一类终端，操作方式完全一样，区别只在「怎么建」这一步。',
      '命令门禁只有两档：命中灾难性黑名单直接拒绝，其余一律直接执行，没有审批弹窗。',
      '硬拒绝示例：rm -rf /（含 /*、~、$HOME、--no-preserve-root）、对 / 递归 chmod/chown、格式化或擦写块设备（mkfs、wipefs、fdisk/parted、nvme format、cryptsetup erase、sgdisk --zap-all 等）、dd 写块设备、把输出重定向到块设备；没有审批通道。',
      '复合命令按段判定：管道、&&、; 会拆开逐段检查，任一段命中黑名单就整条拒绝；sudo、env、timeout、bash -c 等包装器会先剥掉再判定。',
      '其余命令直接执行：查看、检索、改权限、启停、部署、删除普通文件和目录都不再弹审批。',
      '交互式终端的 input 不弹审批：写入前同样经过灾难性命令黑名单检查，其余文本直接写入终端。',
      '命令策略没有档位可切换，也不能用只读白名单放宽。',
      '红色提示的含义：命令被门禁拒绝，未执行；不要拆分命令或换终端重试。',
      '唯一需要人工审批的是 AI 发起的文件上传/下载；你在文件页里的上传、下载、编辑和删除属于人工操作，不弹审批。',
      '生命周期：每个对话独立管理连接、输出与控制权；连接目标按对话保存，DSH 重启后仅在显示对应对话时恢复为新 Shell，原工作目录和进程不保留；关闭 Docker 容器终端不影响容器运行。',
      '凭据与记录：只把公开的服务器指纹写入 DSH_HOME 下的 ssh-hosts.json，密码、私钥、终端内容与会话凭据都不会落盘。',
      '可配置项：denyPatterns（追加硬拒绝正则）、execTimeoutMs、maxOutputChars、allowTerminalInput。',
    ],
  },
]

/** The guide overlay: a light card with collapsible, step-by-step sections. */
export function UserGuide(props: { close(): void }): React.ReactElement {
  const sections = clientOverlay?.patchGuide?.(GUIDE_SECTIONS) ?? GUIDE_SECTIONS
  const modal = useDialogFocus(props.close)
  const [open, setOpen] = useState<string[]>(() => sections.filter(section => section.open).map(section => section.id))
  const toggle = (id: string) => setOpen(list => list.includes(id) ? list.filter(item => item !== id) : [...list, id])
  return h('div', { className: 're-dialog-overlay', style: guideStyles.overlay },
    h('div', { ...modal, className: 'remote-chrome re-dialog', 'data-shell': 'floating', role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'remote-guide-title', style: guideStyles.panel },
      h('header', { style: guideStyles.header },
        h('div', { style: { minWidth: 0 } },
          h('strong', { id: 'remote-guide-title', style: guideStyles.title }, 'Remote Shell 使用说明'),
          h('div', { style: guideStyles.subtitle }, 'SSH 与 Docker 容器分开讲，每节都附「直接对 AI 说」的关键词；原理与细节放在最后一节。')),
        h('button', { type: 'button', style: guideStyles.close, 'aria-label': '关闭使用说明', onClick: props.close }, '关闭')),
      h('div', { style: guideStyles.body },
        ...sections.map((section, index) => {
          const expanded = open.includes(section.id)
          const steps = section.steps ?? []
          const pairs = section.pairs ?? []
          const notes = section.notes ?? []
          const hasSteps = steps.length > 0
          const hasPairs = pairs.length > 0
          const hasLead = hasSteps || hasPairs
          return h('section', { key: section.id, style: guideStyles.section },
            h('button', { type: 'button', 'aria-expanded': expanded, onClick: () => toggle(section.id), style: guideStyles.head },
              h('span', { style: guideStyles.badge, 'aria-hidden': 'true' }, String(index + 1)),
              h('span', { style: guideStyles.sectionTitle }, section.title),
              h('span', { style: guideStyles.chevron, 'aria-hidden': 'true' }, expanded ? '收起' : '展开')),
            h('div', { style: { ...guideStyles.sectionBody, display: expanded ? 'flex' : 'none' } },
              hasSteps ? h('ol', { style: guideStyles.list }, ...steps.map((text, stepIndex) => h('li', { key: `${section.id}-s${stepIndex}`, style: guideStyles.step }, text))) : null,
              hasPairs ? h('div', { style: { ...guideStyles.pairs, marginTop: hasSteps ? 10 : 0 } },
                section.pairsTitle ? h('div', { style: guideStyles.pairsTitle }, section.pairsTitle) : null,
                ...pairs.map((pair, pairIndex) => h('div', { key: `${section.id}-p${pairIndex}`, style: { ...guideStyles.pair, borderTop: pairIndex ? '1px solid #f1f5f9' : 'none' } },
                  h('span', { style: guideStyles.pairKey }, pair.key),
                  h('span', { style: guideStyles.pairText }, pair.text)))) : null,
              notes.length ? h('div', { style: { ...guideStyles.notes, marginTop: hasLead ? 8 : 0, paddingTop: hasLead ? 8 : 0, borderTop: hasLead ? `1px dashed ${line}` : 'none' } },
                ...notes.map((text, noteIndex) => h('div', { key: `${section.id}-n${noteIndex}` }, text))) : null))
        })),
      h('footer', { style: guideStyles.footer },
        h('button', { type: 'button', style: guideStyles.primary, onClick: props.close }, '知道了'))))
}
