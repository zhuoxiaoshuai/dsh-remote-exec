import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { OperationRecord } from '../foundation/operation-store.ts'
import type { RosterService } from '../protocol.ts'
import type { AgentTraceRow } from './terminal-chrome.ts'
import { colors } from './ui.ts'
import { timeText } from './operation-view.ts'
import {
  ConnectionTypeIcon, IconArrowLeft, IconCheck, IconCopy, IconRefresh, OperatorMark, StatusPill, WorkspaceStyle,
} from './workspace-ui.ts'
import { buildHostDetail, HOST_CONTROL_META, HOST_STATUS_META, type HostField, type HostStatus } from './host-overview.ts'

const h = React.createElement

const STATUS_COLOR: Record<HostStatus, string> = {
  online: colors.ok,
  connecting: colors.accent,
  error: colors.dangerText,
  offline: colors.muted,
}

const WARN_TEXT = 'color-mix(in srgb, #d99a18 68%, var(--re-text))'
const AI_COLOR = '#5b3fc4'
const HUMAN_COLOR = '#0f6b63'

function IconDocument(props: { size?: number }): React.ReactElement {
  const size = props.size ?? 13
  return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.35, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false, style: { display: 'block', flex: 'none' } },
    h('path', { d: 'M4.2 2.4h4.7l2.9 2.9v8.3H4.2V2.4Z' }),
    h('path', { d: 'M8.9 2.4v2.9h2.9M6.1 8h3.8M6.1 10.4h3.8' }))
}

function IconAlert(props: { size?: number }): React.ReactElement {
  const size = props.size ?? 13
  return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false, style: { display: 'block', flex: 'none' } },
    h('path', { d: 'M8 2.2 14 13H2L8 2.2Z' }),
    h('path', { d: 'M8 6.4v3.2M8 11.2v.1' }))
}

function IconInfo(props: { size?: number }): React.ReactElement {
  const size = props.size ?? 13
  return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false, style: { display: 'block', flex: 'none' } },
    h('circle', { cx: 8, cy: 8, r: 5.4 }),
    h('path', { d: 'M8 7.2v3.4M8 5.1v.1' }))
}

function HostPanelStyle(): React.ReactElement {
  return h('style', {}, `
/* 滚动容器保持块级布局：纵向 flex 会让带 overflow:hidden 的卡片按 flex-shrink 被压缩裁切，反而滚不动。 */
.re-hd-root{display:block;height:100%;min-height:0;overflow-y:auto;box-sizing:border-box;padding:16px 18px 20px;color:var(--re-text);container-type:inline-size}
.re-hd-head{display:flex;align-items:center;gap:11px;margin-bottom:13px;flex-wrap:wrap}
.re-hd-tile{width:40px;height:40px;border-radius:10px;background:var(--re-panel);border:1px solid var(--re-border);display:grid;place-items:center;color:var(--re-text);flex:none;position:relative}
.re-hd-tile .re-hd-tile-mark{position:absolute;left:0;right:0;bottom:3px;display:flex;justify-content:center}
.re-hd-title{flex:1;min-width:190px}
.re-hd-title-line1{display:flex;align-items:center;gap:7px;min-width:0}
.re-hd-title h1{margin:0;font-size:18px;line-height:24px;font-weight:680;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.re-hd-title-line2{display:flex;align-items:center;flex-wrap:wrap;gap:0 6px;margin-top:2px;font-size:10.5px;color:var(--re-muted);line-height:15px;min-width:0}
.re-hd-title-line2 .re-hd-endpoint{font-family:Cascadia Mono,Consolas,"Microsoft YaHei UI","PingFang SC",monospace;font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.re-hd-title-line2 .re-hd-sep{color:color-mix(in srgb,var(--re-muted) 65%,transparent)}
.re-hd-actions{display:flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0;max-width:100%;flex-wrap:wrap;justify-content:flex-end}
.re-hd-act{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px;border-radius:7px;border:1px solid var(--re-border);background:var(--re-panel);color:var(--re-text);font-size:10.5px;font-weight:550;cursor:pointer;white-space:nowrap;flex:none}
.re-hd-act.primary{color:var(--re-accent);border-color:color-mix(in srgb,var(--re-accent) 35%,var(--re-border));background:color-mix(in srgb,var(--re-accent) 7%,var(--re-panel))}
.re-hd-act:hover:not(:disabled){border-color:color-mix(in srgb,var(--re-accent) 35%,var(--re-border))}
.re-hd-act:disabled{opacity:.45;cursor:default}
.re-hd-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));background:var(--re-panel);border:1px solid var(--re-border);border-radius:12px;margin-bottom:12px;overflow:hidden}
.re-hd-kpi{padding:11px 14px 12px;min-width:0}
.re-hd-kpi + .re-hd-kpi{box-shadow:inset 1px 0 0 var(--re-line)}
.re-hd-kpi-k{font-size:10px;font-weight:600;color:var(--re-muted);line-height:14px}
.re-hd-kpi-v{display:flex;align-items:baseline;gap:6px;margin-top:3px;font-size:17px;font-weight:680;line-height:23px;letter-spacing:-.01em;font-variant-numeric:tabular-nums;white-space:nowrap}
.re-hd-kpi-v small{font-size:10px;font-weight:500;color:var(--re-muted);letter-spacing:0}
.re-hd-kpi-dot{width:7px;height:7px;border-radius:50%;flex:none;align-self:center;background:currentColor}
.re-hd-kpi-s{font-size:10px;color:var(--re-muted);line-height:14px;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.re-hd-kpi-micro{display:flex;align-items:center;gap:4px;font-size:9.5px;color:var(--re-muted);margin-top:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.re-hd-bar{display:flex;height:4px;border-radius:99px;overflow:hidden;background:var(--re-line);margin-top:7px}
.re-hd-bar .re-hd-bar-ok{background:#35a463;height:100%}
.re-hd-bar .re-hd-bar-bad{background:#d94b3d;height:100%}
.re-hd-card{background:var(--re-panel);border:1px solid var(--re-border);border-radius:12px;margin-bottom:12px;overflow:hidden;min-width:0}
.re-hd-card-head{display:flex;align-items:center;gap:8px;padding:9px 14px 8px;min-height:36px;flex-wrap:wrap}
.re-hd-card-title{font-size:12px;font-weight:650;letter-spacing:-.005em}
.re-hd-card-sub{font-size:10px;color:var(--re-muted)}
.re-hd-chip{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:999px;background:var(--re-button);color:var(--re-muted);font-size:9.5px;font-weight:600;white-space:nowrap}
.re-hd-link{border:0;background:none;padding:0;margin-left:auto;font-size:10.5px;font-weight:550;color:var(--re-accent);cursor:pointer;white-space:nowrap}
.re-hd-link:hover{text-decoration:underline}
.re-hd-assets{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:1px;background:var(--re-line);border-top:1px solid var(--re-line)}
.re-hd-asset{background:var(--re-panel);padding:9px 14px 10px;min-width:0}
.re-hd-asset-l{font-size:9.5px;color:var(--re-muted);line-height:14px}
.re-hd-asset-v{display:flex;align-items:center;gap:3px;font-size:11.5px;font-weight:550;line-height:17px;margin-top:2px;min-width:0}
.re-hd-asset-v > span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.re-hd-asset-v.mono > span{font-family:Cascadia Mono,Consolas,"Microsoft YaHei UI","PingFang SC",monospace;font-size:10.5px;font-weight:500}
.re-hd-copy-mini{border:0;background:transparent;color:var(--re-muted);padding:0;width:18px;height:18px;border-radius:4px;display:inline-grid;place-items:center;cursor:pointer;flex:none}
.re-hd-copy-mini:hover{background:color-mix(in srgb,var(--re-text) 7%,transparent);color:var(--re-text)}
.re-hd-fwd{display:grid;grid-template-columns:minmax(0,190px) 24px minmax(0,1fr) auto;align-items:center;column-gap:4px;row-gap:4px;padding:8px 14px;border-top:1px solid var(--re-line);font-family:Cascadia Mono,Consolas,"Microsoft YaHei UI","PingFang SC",monospace;font-size:10.5px}
.re-hd-fwd > span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.re-hd-fwd-arrow{text-align:center;color:var(--re-muted)}
.re-hd-fwd-status{display:flex;justify-content:flex-end;overflow:visible!important}
.re-hd-fwd-error{grid-column:1/-1;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei UI",sans-serif;font-size:10px;line-height:15px;color:var(--re-danger-text);white-space:normal;overflow-wrap:anywhere}
.re-hd-note{padding:12px 14px;border-top:1px solid var(--re-line);font-size:10.5px;color:var(--re-muted)}
.re-hd-act-row{display:grid;grid-template-columns:16px minmax(0,1fr) 102px 54px 70px;align-items:center;gap:6px;padding:7px 14px;border-top:1px solid var(--re-line);min-height:48px}
.re-hd-act-bullet{width:7px;height:7px;border-radius:50%;justify-self:center}
.re-hd-act-main{min-width:0}
.re-hd-act-purpose{font-size:11.5px;font-weight:600;line-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.re-hd-act-cmd{font-family:Cascadia Mono,Consolas,"Microsoft YaHei UI","PingFang SC",monospace;font-size:9.5px;line-height:14px;color:var(--re-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
.re-hd-act-outcome{font-size:10px;font-weight:600;display:flex;align-items:center;gap:4px;white-space:nowrap}
.re-hd-act-actor{font-size:9.5px;font-weight:650;white-space:nowrap}
.re-hd-act-time{font-size:10px;color:var(--re-muted);font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.re-hd-alert{display:flex;gap:10px;align-items:flex-start;border-radius:11px;padding:10px 12px;margin-bottom:12px}
.re-hd-alert-ic{width:22px;height:22px;border-radius:6px;display:grid;place-items:center;flex:none;margin-top:1px}
.re-hd-alert-body{flex:1;min-width:0}
.re-hd-alert-title{font-size:12px;font-weight:650;line-height:17px;overflow-wrap:anywhere}
.re-hd-alert-detail{font-family:Cascadia Mono,Consolas,"Microsoft YaHei UI","PingFang SC",monospace;font-size:10px;line-height:16px;margin-top:2px;overflow-wrap:anywhere;opacity:.86}
.re-hd-alert-hint{font-size:10px;color:var(--re-muted);line-height:15px;margin-top:3px;overflow-wrap:anywhere}
.re-hd-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;min-height:260px;padding:38px 16px;color:var(--re-muted);font-size:12px;text-align:center}
.re-hd-empty p{margin:0;line-height:18px}
@container (max-width: 700px){
  .re-hd-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}
  .re-hd-kpi + .re-hd-kpi{box-shadow:none}
  .re-hd-kpi:nth-child(even){box-shadow:inset 1px 0 0 var(--re-line)}
  .re-hd-kpi:nth-child(n+3){border-top:1px solid var(--re-line)}
  .re-hd-assets{grid-template-columns:repeat(2,minmax(0,1fr))}
  .re-hd-act-row{grid-template-columns:16px minmax(0,1fr) 96px 68px;gap:5px;padding:7px 12px}
  .re-hd-act-actor{display:none!important}
}
@container (max-width: 460px){
  .re-hd-root{padding:14px 12px 16px}
  .re-hd-title{min-width:0;flex:1 1 180px}
  .re-hd-actions{width:100%;justify-content:flex-start}
  .re-hd-kpis{grid-template-columns:1fr}
  .re-hd-kpi:nth-child(even){box-shadow:none}
  .re-hd-kpi:nth-child(n+2){border-top:1px solid var(--re-line)}
  .re-hd-assets{grid-template-columns:1fr}
  .re-hd-fwd{grid-template-columns:minmax(0,1fr) 18px minmax(0,1fr) auto;font-size:9.5px;padding:8px 12px}
  .re-hd-act-row{grid-template-columns:12px minmax(0,1fr) 88px;gap:5px;padding:7px 10px}
  .re-hd-act-time,.re-hd-act-cmd{display:none!important}
  .re-hd-act-outcome{font-size:9.5px}
  .re-hd-card-head{padding:9px 12px 8px}
}
`)
}

export interface HostPanelProps {
  service?: RosterService
  groupPath?: readonly string[]
  connected: boolean
  terminalInput: boolean
  error?: string
  message?: string
  records?: readonly OperationRecord[]
  traces?: readonly AgentTraceRow[]
  pendingReconnect?: boolean
  onReconnect?(): void
  onOpenFiles?(id: string): void
  onOpenRecords?(): void
  onCreate?(): void
  close(): void
}

export function HostPanel(props: HostPanelProps): React.ReactElement {
  const { service } = props
  const detail = useMemo(() => service
    ? buildHostDetail(service, {
      groupPath: props.groupPath, connected: props.connected, terminalInput: props.terminalInput,
      error: props.error, message: props.message, records: props.records, traces: props.traces,
    })
    : undefined, [service, props.groupPath, props.connected, props.terminalInput, props.error, props.message, props.records, props.traces])

  const [copied, setCopied] = useState<string>()
  const copyTimer = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => () => { clearTimeout(copyTimer.current) }, [])
  useEffect(() => { clearTimeout(copyTimer.current); setCopied(undefined) }, [service?.id])

  const copyText = (key: string, text: string): void => {
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
    if (!clipboard?.writeText || !text) {
      setCopied('fail')
      clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(undefined), 1400)
      return
    }
    clipboard.writeText(text).then(() => {
      setCopied(key)
      clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(undefined), 1400)
    }, () => {
      setCopied('fail')
      clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(undefined), 1400)
    })
  }

  if (!service || !detail) {
    return h('section', {
      'aria-label': '主机资产', 'data-host-panel': true, 'data-workspace-view': 'hosts', className: 're-ws re-hd-root',
    },
      h(WorkspaceStyle),
      h(HostPanelStyle),
      h('div', { 'data-host-empty': 'none', className: 're-hd-card re-hd-empty' },
        h('p', {}, '还没有主机连接'),
        h('p', { style: { fontSize: 10.5 } }, '连接一台主机后，这里会显示对应的资产、健康与最近活动。'),
        props.onCreate ? h('button', {
          type: 'button', 'data-host-create': '', className: 're-hd-act primary', disabled: !props.connected,
          style: { opacity: props.connected ? 1 : .5 }, onClick: props.onCreate,
        }, '新建连接') : null))
  }

  const { identity, fields, forwards, alert, health, activity } = detail
  const statusMeta = HOST_STATUS_META[identity.status]
  const controlMeta = HOST_CONTROL_META[identity.control]
  const statusColor = STATUS_COLOR[identity.status]
  const canFiles = props.connected && identity.status === 'online'
  const canReconnect = identity.status === 'error' || identity.status === 'offline'
  const controlColor = identity.control === 'agent' ? AI_COLOR : identity.control === 'human' ? HUMAN_COLOR : colors.text
  const statusSub = identity.status === 'online'
    ? (props.connected ? '会话已连接，可执行命令与传输文件' : '控制服务已断开，暂不可操作')
    : identity.status === 'connecting' ? '正在建立连接…'
      : identity.status === 'error' ? '当前会话不可用' : '尚无活动会话'
  const controlSub = identity.control === 'agent' ? 'AI 正在执行终端命令'
    : identity.control === 'human' ? '人工接管中，AI 暂不操作' : 'AI 可执行，人工可随时接管'
  const filesSub = canFiles ? '浏览、上传与下载远程文件' : (props.connected ? '主机在线后可浏览文件' : '控制服务恢复后可用')

  const copyPayload = [
    `${identity.name}（${identity.typeLabel}）`,
    ...fields.map(field => `${field.label}：${field.copyValue ?? field.value}`),
  ].join('\n')
  const copyLabel = copied === 'fail' ? '复制失败' : copied === 'main' ? '已复制' : '复制信息'

  const forwardFailed = forwards.filter(forward => forward.error).length

  const alertPalette = alert?.tone === 'bad'
    ? { fg: colors.dangerText, bg: colors.dangerBg, line: `color-mix(in srgb, ${colors.dangerText} 24%, transparent)`, icBg: `color-mix(in srgb, ${colors.dangerText} 13%, transparent)` }
    : alert?.tone === 'warn'
      ? { fg: WARN_TEXT, bg: `color-mix(in srgb, #d99a18 11%, ${colors.panel})`, line: `color-mix(in srgb, #d99a18 28%, transparent)`, icBg: `color-mix(in srgb, #d99a18 15%, transparent)` }
      : { fg: colors.accent, bg: `color-mix(in srgb, ${colors.accent} 8%, ${colors.panel})`, line: `color-mix(in srgb, ${colors.accent} 24%, transparent)`, icBg: `color-mix(in srgb, ${colors.accent} 13%, transparent)` }

  const renderField = (field: HostField): React.ReactElement => {
    const toneColor = field.tone === 'ok' ? colors.ok : field.tone === 'warn' ? WARN_TEXT : field.tone === 'muted' ? colors.muted : undefined
    const valueText = h('span', { style: { color: toneColor }, title: field.title || field.value }, field.value)
    const copyKey = `field:${field.key}`
    return h('div', { key: field.key, 'data-host-asset': field.key, className: 're-hd-asset' },
      h('div', { className: 're-hd-asset-l' }, field.label),
      h('div', { className: `re-hd-asset-v${field.mono ? ' mono' : ''}` },
        field.tone === 'ok' ? h('i', { 'aria-hidden': true, style: { width: 5, height: 5, borderRadius: '50%', background: 'currentColor', color: colors.ok, flex: 'none' } }) : null,
        valueText,
        field.copyValue ? h('button', {
          type: 'button', className: 're-hd-copy-mini', 'data-host-copy-field': field.key,
          title: copied === copyKey ? '已复制' : `复制${field.label}`, 'aria-label': copied === copyKey ? `已复制${field.label}` : `复制${field.label}`,
          onClick: () => copyText(copyKey, field.copyValue || ''),
        }, copied === copyKey ? h(IconCheck, { size: 11 }) : h(IconCopy, { size: 11 })) : null))
  }

  const renderActivityRow = (item: (typeof activity.items)[number]): React.ReactElement => {
    const color = item.state === 'ok' ? colors.ok : item.state === 'bad' ? colors.dangerText : item.state === 'run' ? colors.accent : colors.muted
    const marker = item.state === 'ok' ? '✓ ' : item.state === 'bad' ? '✕ ' : ''
    const exitText = item.exitCode !== undefined && item.exitCode !== null ? ` · exit ${item.exitCode}` : ''
    const operatorLabel = item.operator === 'ai' ? 'AI' : item.operator === 'human' ? '人工' : '—'
    const operatorColor = item.operator === 'ai' ? AI_COLOR : item.operator === 'human' ? HUMAN_COLOR : colors.muted
    return h('div', { key: item.id, 'data-host-activity': item.state, className: 're-hd-act-row' },
      h('i', { 'aria-hidden': true, className: 're-hd-act-bullet', style: { background: color } }),
      h('div', { className: 're-hd-act-main' },
        h('div', { className: 're-hd-act-purpose', title: item.purpose }, item.purpose),
        item.command ? h('div', { className: 're-hd-act-cmd', title: item.command }, `$ ${item.command}`) : null),
      h('span', { className: 're-hd-act-outcome', style: { color } }, `${marker}${item.statusLabel}${exitText}`),
      h('span', { className: 're-hd-act-actor', style: { color: operatorColor } }, operatorLabel),
      h('span', { className: 're-hd-act-time' }, item.time))
  }

  return h('section', {
    'aria-label': '主机资产', 'data-host-panel': true, 'data-workspace-view': 'hosts', 'data-host-detail': identity.id,
    className: 're-ws re-hd-root',
  },
    h(WorkspaceStyle),
    h(HostPanelStyle),

    h('div', { className: 're-hd-head' },
      h('div', { className: 're-hd-tile' },
        h(ConnectionTypeIcon, { type: identity.kind === 'other' ? identity.type : identity.kind, size: 22 }),
        h('span', { className: 're-hd-tile-mark' }, h(OperatorMark, { kind: identity.control === 'human' ? 'human' : 'ai' }))),
      h('div', { className: 're-hd-title' },
        h('div', { className: 're-hd-title-line1' },
          h('h1', { title: identity.name }, identity.name),
          h(StatusPill, { tone: statusMeta.tone, label: statusMeta.label, spin: statusMeta.spin }),
          identity.status === 'online' ? h(StatusPill, { tone: controlMeta.tone, label: controlMeta.label, spin: controlMeta.spin }) : null),
        h('div', { className: 're-hd-title-line2' },
          h('span', {}, identity.kind === 'ssh' ? 'SSH' : identity.typeLabel),
          h('span', { className: 're-hd-sep' }, '·'),
          h('span', { className: 're-hd-endpoint', title: identity.endpoint }, identity.endpoint),
          h('span', { className: 're-hd-sep' }, '·'),
          h('span', { 'data-host-group': '', title: identity.group }, identity.group))),
      h('div', { className: 're-hd-actions' },
        h('button', {
          type: 'button', className: 're-hd-act', 'data-host-copy': '',
          title: copied === 'main' ? '已复制连接信息' : copied === 'fail' ? '复制失败' : '复制连接信息',
          onClick: () => copyText('main', copyPayload),
        }, copied === 'main' ? h(IconCheck, { size: 12 }) : h(IconCopy, { size: 12 }), copyLabel),
        h('button', {
          type: 'button', className: 're-hd-act', 'data-host-open-files': '',
          disabled: !canFiles,
          title: canFiles ? `打开 ${identity.name} 的远程文件` : (props.connected ? '主机未在线，无法浏览文件' : '控制服务已断开，无法浏览文件'),
          onClick: () => { if (canFiles) props.onOpenFiles?.(identity.id) },
        }, h(IconDocument, { size: 12 }), '浏览文件'),
        canReconnect ? h('button', {
          type: 'button', className: 're-hd-act primary', 'data-host-reconnect': '',
          disabled: !!props.pendingReconnect || !props.connected,
          title: props.connected ? '重连当前主机' : '控制服务已断开，暂时无法重连',
          onClick: () => { if (!props.pendingReconnect && props.connected) props.onReconnect?.() },
        }, h(IconRefresh, { size: 12 }), props.pendingReconnect ? '重连中…' : '重连') : null,
        h('button', {
          type: 'button', 'data-host-back': '',
          className: `re-hd-act${canReconnect ? '' : ' primary'}`,
          title: '返回终端', onClick: props.close,
        }, h(IconArrowLeft, { size: 12 }), '返回终端'))),

    alert ? h('div', {
      'data-host-alert': alert.key, role: alert.tone === 'bad' ? 'alert' : 'status',
      className: 're-hd-alert',
      style: { background: alertPalette.bg, boxShadow: `inset 0 0 0 1px ${alertPalette.line}` },
    },
      h('span', { className: 're-hd-alert-ic', style: { color: alertPalette.fg, background: alertPalette.icBg } },
        alert.tone === 'info' ? h(IconInfo) : h(IconAlert)),
      h('div', { className: 're-hd-alert-body' },
        h('div', { className: 're-hd-alert-title', style: { color: alertPalette.fg } }, alert.title),
        alert.detail ? h('div', { className: 're-hd-alert-detail', style: { color: alertPalette.fg } }, alert.detail) : null,
        alert.hint ? h('div', { className: 're-hd-alert-hint' }, alert.hint) : null)) : null,

    h('div', { className: 're-hd-kpis' },
      h('div', { className: 're-hd-kpi', 'data-host-kpi': 'connection' },
        h('div', { className: 're-hd-kpi-k' }, '连接状态'),
        h('div', { className: 're-hd-kpi-v', style: { color: statusColor } }, h('span', { className: 're-hd-kpi-dot' }), statusMeta.label),
        h('div', { className: 're-hd-kpi-s', title: statusSub }, statusSub)),
      h('div', { className: 're-hd-kpi', 'data-host-kpi': 'control' },
        h('div', { className: 're-hd-kpi-k' }, '当前占用'),
        identity.status === 'online'
          ? h('div', { className: 're-hd-kpi-v', style: { color: controlColor } }, h('span', { className: 're-hd-kpi-dot' }), controlMeta.label)
          : h('div', { className: 're-hd-kpi-v', style: { color: colors.muted } }, '—'),
        h('div', { className: 're-hd-kpi-s' }, identity.status === 'online' ? controlSub : '连接恢复后显示操作方')),
      h('div', { className: 're-hd-kpi', 'data-host-kpi': 'health' },
        h('div', { className: 're-hd-kpi-k' }, '执行健康'),
        h('div', { className: 're-hd-kpi-v' },
          h('span', {}, health.rate === null ? '—' : `${health.rate}%`),
          health.sample > 0 ? h('small', {}, `近 ${health.sample} 次`) : null),
        h('div', { className: 're-hd-bar' },
          health.rate === null
            ? h('span', { style: { width: '100%', height: '100%', background: colors.line, display: 'block' } })
            : [
              h('span', { key: 'ok', className: 're-hd-bar-ok', style: { width: `${health.rate}%` } }),
              health.rate < 100 ? h('span', { key: 'bad', className: 're-hd-bar-bad', style: { width: `${100 - health.rate}%` } }) : null,
            ]),
        h('div', { className: 're-hd-kpi-micro', title: health.sample > 0 ? `${health.ok} 成功 · ${health.bad} 失败` : undefined },
          health.sample > 0
            ? `${health.ok} 成功 · ${health.bad} 失败${health.running ? ` · ${health.running} 执行中` : ''}${health.recentAt ? ` · 最近 ${timeText(health.recentAt)}` : ''}`
            : (health.total > 0 ? '暂无已结算执行' : '暂无执行记录'))),
      h('div', { className: 're-hd-kpi', 'data-host-kpi': 'files' },
        h('div', { className: 're-hd-kpi-k' }, '文件访问'),
        h('div', { className: 're-hd-kpi-v', style: { color: canFiles ? colors.ok : colors.muted } }, canFiles ? '可用' : '不可用'),
        h('div', { className: 're-hd-kpi-s', title: filesSub }, filesSub))),

    h('div', { className: 're-hd-card' },
      h('div', { className: 're-hd-card-head' },
        h('span', { className: 're-hd-card-title' }, '连接档案'),
        h('span', { className: 're-hd-card-sub' }, identity.status === 'online' ? '来自当前连接配置与会话' : '离线时仍可查看完整配置')),
      h('div', { className: 're-hd-assets' }, ...fields.map(renderField))),

    identity.kind === 'ssh' ? h('div', { className: 're-hd-card' },
      h('div', { className: 're-hd-card-head' },
        h('span', { className: 're-hd-card-title' }, '端口转发'),
        h('span', { className: 're-hd-chip' }, `${forwards.length} 条规则`),
        h('span', { style: { marginLeft: 'auto' }, className: 're-hd-card-sub' },
          forwards.length === 0 ? '未配置端口转发'
            : forwardFailed > 0 ? h('span', { style: { color: colors.dangerText } }, `${forwardFailed} 条异常`) : '全部正常')),
      ...(forwards.length
        ? forwards.map((forward, index) => h('div', { key: forward.key, 'data-host-forward': index, className: 're-hd-fwd' },
          h('span', { title: forward.local }, forward.local),
          h('span', { className: 're-hd-fwd-arrow' }, '→'),
          h('span', { title: forward.target }, forward.target),
          h('span', { className: 're-hd-fwd-status' }, h(StatusPill, { tone: forward.error ? 'bad' : 'ok', label: forward.error ? '异常' : '正常' })),
          forward.error ? h('div', { className: 're-hd-fwd-error', title: forward.error }, forward.error) : null))
        : [h('div', { key: 'none', className: 're-hd-note' }, '当前连接未配置端口转发。')])) : null,

    h('div', { className: 're-hd-card' },
      h('div', { className: 're-hd-card-head' },
        h('span', { className: 're-hd-card-title' }, '最近活动'),
        h('span', { className: 're-hd-chip' }, `${activity.total} 条`),
        activity.total > 0 ? h('span', { className: 're-hd-card-sub' }, `${activity.ok} 成功 · ${activity.bad} 失败`) : null,
        props.onOpenRecords ? h('button', { type: 'button', className: 're-hd-link', 'data-host-open-records': '', onClick: props.onOpenRecords }, '查看全部记录 →') : null),
      activity.items.length
        ? activity.items.map(renderActivityRow)
        : h('div', { className: 're-hd-note', 'data-host-activity': 'none' }, '暂无执行记录，AI 或人工命令执行后会显示在这里。')))
}