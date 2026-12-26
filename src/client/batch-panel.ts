import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { BatchSnapshot } from '../terminal-batch.ts'
import type { RosterService } from '../protocol.ts'
import type { TreeSnapshot, TreeNode } from '../workspace/connection-tree.ts'
import { compileCommandPolicy, decideCommand } from '../command-policy.ts'
import { colors } from './ui.ts'
import {
  ConnectionTypeIcon, CopyButton, IconArrowLeft, IconChevron, IconSearch, IconX, MONO,
  OperatorMark, SectionCard, StatusPill, WorkspaceStyle, operatorKind, type Tone,
} from './workspace-ui.ts'
import { serviceInfo } from './operation-view.ts'
import { downloadTextFile, exportFileName, formatRecordsExport } from './batch-export.ts'
import { addSnippet, readSnippets, removeSnippet, SNIPPETS_LIMIT, type CommandSnippet } from './batch-snippets.ts'
import { nextTargetSetName, readTargetSets, removeTargetSet, saveTargetSet, SETS_LIMIT, type TargetSet } from './batch-target-sets.ts'
import { useDismissOnOutside } from './use-dismiss.ts'
import { SearchHighlight } from './search-highlight.ts'

const h = React.createElement
const POLICY = compileCommandPolicy()
const MAX_TARGETS = 32
const MAX_PARALLEL = 4
const HISTORY_LIMIT = 100
const COMMAND_HISTORY_LIMIT = 100
const RECORD_LIMIT = 200
const TERMINAL_ROW_STATES = new Set<BatchSnapshot['rows'][number]['state']>(['completed', 'failed', 'cancelled', 'unknown', 'not-run'])

/** 批量页同一时刻只展开一个浮层；行内搜索不在此列，保持独立开关。 */
type BatchPopover = 'help' | 'history' | 'export' | 'snippets' | 'sets'

/** 结果筛选与头部统计同一分桶，保证数字与列表一致。 */
type RecordFilter = 'all' | 'completed' | 'failed' | 'running' | 'queued' | 'other'
function recordBucket(state: BatchSnapshot['rows'][number]['state']): Exclude<RecordFilter, 'all'> {
  if (state === 'completed') return 'completed'
  if (state === 'failed' || state === 'unknown') return 'failed'
  if (state === 'running') return 'running'
  if (state === 'queued') return 'queued'
  return 'other'
}

interface BatchRecord {
  key: string
  batchId: string
  serviceId: string
  state: BatchSnapshot['rows'][number]['state']
  runId?: string
  exitCode?: number
  error?: string
  outputPreview?: string
  fresh?: boolean
  delayMs?: number
}

function isTerminalRow(row: BatchSnapshot['rows'][number]): boolean {
  return TERMINAL_ROW_STATES.has(row.state)
}

function toBatchRecord(batch: BatchSnapshot, row: BatchSnapshot['rows'][number], options?: { fresh?: boolean; delayMs?: number }): BatchRecord {
  return {
    key: `${batch.id}:${row.serviceId}`,
    batchId: batch.id,
    serviceId: row.serviceId,
    state: row.state,
    runId: row.runId,
    exitCode: row.exitCode,
    error: row.error,
    outputPreview: row.outputPreview,
    fresh: options?.fresh,
    delayMs: options?.delayMs,
  }
}

/** 一个批次里已产出（终态）的记录，最新产出排在最上面；用于初始化与历史回看。 */
function terminalBatchRecords(batch: BatchSnapshot | undefined): BatchRecord[] {
  if (!batch) return []
  return batch.rows.filter(isTerminalRow).reverse().map(row => toBatchRecord(batch, row))
}

function appendCommands(history: readonly string[], commands: readonly string[]): string[] {
  const next = [...history]
  for (const command of commands) {
    if (!command.trim()) continue
    if (next[next.length - 1] === command) continue
    next.push(command)
  }
  return next.length > COMMAND_HISTORY_LIMIT ? next.slice(-COMMAND_HISTORY_LIMIT) : next
}

function collectBatchCommands(history: readonly BatchSnapshot[], snapshot: BatchSnapshot | undefined): string[] {
  const list = [...history]
  if (snapshot && !list.some(item => item.id === snapshot.id)) list.unshift(snapshot)
  return appendCommands([], [...list].reverse().map(item => item.command))
}

const ghostButton: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 4, height: 26, padding: '0 8px', borderRadius: 6,
  border: `1px solid ${colors.border}`, background: colors.panel, color: colors.text, fontSize: 11, fontWeight: 500, cursor: 'pointer', flex: 'none',
}
const primaryButton: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, height: 28, padding: '0 12px', borderRadius: 7,
  border: `1px solid ${colors.accent}`, background: colors.accent, color: '#fff', fontSize: 11.5, fontWeight: 600, cursor: 'pointer', flex: 'none',
}
const EXTRA_CSS = `
.re-bs-root{--re-bs-cols:284px minmax(0,1fr);--re-bs-sans:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei UI",sans-serif;font-family:var(--re-bs-sans)}
@media (max-width:1180px){.re-bs-root{--re-bs-cols:258px minmax(0,1fr)}}
.re-bs-root .re-bs-back{border:0;background:transparent;padding:0 5px 0 1px;height:24px;display:inline-flex;align-items:center;gap:4px;font-family:var(--re-bs-sans);font-size:11px;font-weight:500;line-height:1;color:var(--re-muted);white-space:nowrap;flex:none;border-radius:5px}
.re-bs-back:hover{background:color-mix(in srgb,var(--re-accent) 8%,transparent);color:var(--re-text)}
.re-bs-root .re-bs-help-btn{width:20px;height:20px;border-radius:5px;border:1px solid var(--re-border);background:var(--re-panel);color:var(--re-muted);font:700 10px/1 Georgia,"Times New Roman",serif;display:inline-grid;place-items:center;box-shadow:0 1px 1px rgba(16,24,40,.025);flex:none;padding:0}
.re-bs-help-btn:hover,.re-bs-help-btn[aria-expanded="true"]{background:color-mix(in srgb,var(--re-accent) 8%,var(--re-panel));border-color:color-mix(in srgb,var(--re-accent) 26%,var(--re-border));color:var(--re-accent)}
.re-bs-help-pop{position:absolute;top:calc(100% + 8px);right:0;width:356px;max-width:calc(100vw - 44px);z-index:30;background:var(--re-panel);border:1px solid color-mix(in srgb,var(--re-text) 12%,var(--re-border));border-radius:9px;box-shadow:0 10px 24px rgba(17,26,44,.13),0 2px 6px rgba(17,26,44,.05);padding:9px 11px 10px;box-sizing:border-box}
.re-bs-help-pop:before{content:"";position:absolute;top:-5px;right:13px;width:8px;height:8px;background:var(--re-panel);border-left:1px solid color-mix(in srgb,var(--re-text) 12%,var(--re-border));border-top:1px solid color-mix(in srgb,var(--re-text) 12%,var(--re-border));transform:rotate(45deg)}
.re-bs-help-title{display:flex;align-items:center;gap:6px;font-size:10.5px;font-weight:650;color:var(--re-text);padding-bottom:6px;margin-bottom:6px;border-bottom:1px solid color-mix(in srgb,var(--re-text) 7%,transparent)}
.re-bs-help-q{width:14px;height:14px;border-radius:50%;background:color-mix(in srgb,var(--re-accent) 11%,var(--re-panel));color:var(--re-accent);display:grid;place-items:center;font:700 8.5px/1 Georgia,serif;flex:none}
.re-bs-help-row{display:grid;grid-template-columns:54px 1fr;gap:7px;font-size:9.8px;line-height:1.58;color:color-mix(in srgb,var(--re-text) 78%,var(--re-muted));padding:2px 0}
.re-bs-help-row b{font-weight:650;color:var(--re-text)}
.re-bs-token{font-family:${MONO};font-size:9px;color:var(--re-accent);background:color-mix(in srgb,var(--re-accent) 9%,var(--re-panel));border-radius:3px;padding:1px 4px}
.re-bs-targets{display:flex;flex-direction:column;min-height:0;overflow:hidden}
.re-bs-t-head{min-height:40px;height:auto;flex:none;display:flex;align-items:center;flex-wrap:wrap;gap:2px 7px;padding:4px 8px 4px 11px;box-sizing:border-box}
.re-bs-t-head strong{font-size:12.5px;font-weight:660;color:var(--re-text);white-space:nowrap}
.re-bs-count{font-size:10.5px;color:var(--re-muted);font-variant-numeric:tabular-nums;white-space:nowrap;margin-left:1px}
.re-bs-count b{font-weight:700;color:var(--re-accent)}
.re-bs-t-actions{margin-left:auto;display:flex;align-items:center;gap:1px}
.re-bs-root .re-bs-text-act{border:0;background:transparent;padding:0 5px;height:24px;font-family:var(--re-bs-sans);font-size:10.5px;font-weight:600;line-height:24px;color:var(--re-muted);white-space:nowrap;border-radius:5px;cursor:pointer;flex:none}
.re-bs-text-act:hover:not(:disabled){background:color-mix(in srgb,var(--re-accent) 8%,transparent);color:var(--re-text)}
.re-bs-text-act.accent{color:var(--re-accent)}
.re-bs-text-act:disabled{opacity:.45;cursor:default}
.re-bs-iconact{width:24px;height:24px;border:0;background:transparent;border-radius:6px;display:grid;place-items:center;color:var(--re-muted);cursor:pointer;flex:none;padding:0}
.re-bs-iconact:hover:not(:disabled),.re-bs-iconact[aria-expanded="true"]{background:color-mix(in srgb,var(--re-accent) 9%,transparent);color:var(--re-accent)}
.re-bs-search-row{flex:none;padding:0 10px 8px}
.re-bs-search{height:28px;border:1px solid var(--re-border);border-radius:7px;background:var(--re-panel);display:flex;align-items:center;gap:6px;padding:0 8px;color:var(--re-muted);box-shadow:0 1px 1px rgba(16,24,40,.02);box-sizing:border-box}
.re-bs-search:focus-within{border-color:var(--re-accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--re-accent) 14%,transparent)}
.re-bs-search input{flex:1;min-width:0;height:100%;border:0;outline:none;background:transparent;color:var(--re-text);font-family:var(--re-bs-sans);font-size:11px;font-weight:400;line-height:1}
.re-bs-list{flex:1;min-height:0;overflow-y:auto;padding:4px 6px 8px;display:flex;flex-direction:column;gap:1px;border-top:1px solid color-mix(in srgb,var(--re-text) 5.5%,transparent)}
.re-bs-folder{height:30px;flex:none;display:flex;align-items:center;gap:5px;padding:0 6px 0 4px;border-radius:6px;color:var(--re-text)}
.re-bs-folder .fname{font-size:11.5px;font-weight:650;color:var(--re-text);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.re-bs-folder .fcount{font-size:10px;color:var(--re-muted);font-variant-numeric:tabular-nums;flex:none}
.re-bs-folder:hover{background:color-mix(in srgb,var(--re-accent) 4%,transparent)}
.re-bs-disclosure{border:0;background:transparent;padding:0;margin:0;width:16px;height:20px;display:grid;place-items:center;color:var(--re-muted);cursor:pointer;flex:none;border-radius:4px}
.re-bs-disclosure:hover{background:color-mix(in srgb,var(--re-accent) 9%,transparent);color:var(--re-text)}
.re-bs-target{height:36px;flex:none;display:flex;align-items:center;gap:7px;border-radius:6px;cursor:pointer}
.re-bs-target[data-checked="true"]{background:color-mix(in srgb,var(--re-accent) 5%,transparent)}
.re-bs-target[data-checked="true"]:hover{background:color-mix(in srgb,var(--re-accent) 7%,transparent)}
.re-bs-target:not([data-checked="true"]):hover{background:color-mix(in srgb,var(--re-accent) 5%,transparent)}
.re-bs-check{appearance:none;-webkit-appearance:none;width:14px;height:14px;margin:0;box-sizing:border-box;border:1.2px solid #c5cdd9;border-radius:4px;background:#fff center/9px 9px no-repeat;position:relative;cursor:pointer;flex:none}
.re-bs-check:checked{background-color:var(--re-accent);border-color:var(--re-accent);background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath d='m2.2 6.2 2.4 2.4 5.2-5.2' fill='none' stroke='%23fff' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")}
.re-bs-check:indeterminate{background:#fff;border-color:var(--re-accent)}
.re-bs-check:indeterminate::after{content:"";position:absolute;left:2px;right:2px;top:5px;height:2px;border-radius:1px;background:var(--re-accent)}
.re-bs-check:disabled{opacity:.55;cursor:default}
.re-bs-check:checked:disabled{opacity:.72}
.re-bs-workbench{position:relative;display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden}
.re-bs-cmd-zone{padding:11px 14px 12px;flex:none;display:flex;flex-direction:column;min-height:0}
.re-bs-zone-head{height:28px;flex:none;display:flex;align-items:center;gap:7px;margin-bottom:8px}
.re-bs-zone-label{font-size:12.5px;font-weight:660;color:var(--re-text);letter-spacing:.005em;white-space:nowrap}
.re-bs-spacer{flex:1}
.re-bs-editor{border-radius:8px;background:#121620;box-shadow:inset 0 0 0 1px rgba(255,255,255,.07);display:flex;align-items:stretch;overflow:hidden;min-height:116px}
.re-bs-editor:focus-within{border-color:var(--re-accent)!important;box-shadow:0 0 0 2px color-mix(in srgb,var(--re-accent) 18%,transparent)}
.re-bs-gutter{width:32px;flex:none;padding:10px 6px 10px 0;text-align:right;font:500 11px/18px ${MONO};color:#525d72;background:rgba(255,255,255,.02);user-select:none}
.re-bs-divider{height:1px;background:color-mix(in srgb,var(--re-text) 7%,transparent);flex:none}
.re-bs-results{flex:1;min-height:0;display:flex;flex-direction:column;padding:11px 14px 10px;background:linear-gradient(180deg,#FEFEFF 0%,#FAFBFD 100%)}
.re-bs-res-head{height:22px;display:flex;align-items:center;gap:7px;flex:none;min-width:0}
.re-bs-res-progress{font-size:10.5px;color:var(--re-muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.re-bs-res-progress b{font-size:12.5px;font-weight:680;color:var(--re-text);margin-right:2px}
.re-bs-history-badge{font-size:10px;color:var(--re-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:300px}
.re-bs-stats{margin-left:auto;display:flex;align-items:center;gap:11px;font-size:10.5px;color:var(--re-muted);white-space:nowrap;font-variant-numeric:tabular-nums}
.re-bs-stat{display:inline-flex;align-items:center;gap:4px}
.re-bs-stat i{width:6px;height:6px;border-radius:50%;display:block}
.re-bs-root .re-bs-stat-btn{border:0;background:transparent;padding:0 3px;height:20px;border-radius:4px;cursor:pointer;flex:none;font-family:inherit;font-size:inherit}
.re-bs-root .re-bs-stat-btn:hover:not(:disabled){background:color-mix(in srgb,var(--re-accent) 8%,transparent);color:var(--re-text)}
.re-bs-root .re-bs-stat-btn[aria-pressed="true"]{background:color-mix(in srgb,var(--re-accent) 12%,transparent);color:var(--re-accent)}
.re-bs-root .re-bs-stat-btn:disabled{opacity:.5;cursor:default}
.re-bs-export-wrap{position:relative;display:inline-flex;flex:none}
.re-bs-export-menu{position:absolute;top:calc(100% + 6px);left:0;width:196px;z-index:30;background:var(--re-panel);border:1px solid color-mix(in srgb,var(--re-text) 12%,var(--re-border));border-radius:9px;box-shadow:0 10px 24px rgba(17,26,44,.13),0 2px 6px rgba(17,26,44,.05);padding:4px;box-sizing:border-box}
.re-bs-root .re-bs-export-item{display:flex;align-items:center;width:100%;height:28px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:var(--re-text);font-family:var(--re-bs-sans);font-size:11px;font-weight:500;text-align:left;cursor:pointer;white-space:nowrap}
.re-bs-root .re-bs-export-item:hover:not(:disabled){background:color-mix(in srgb,var(--re-accent) 8%,transparent);color:var(--re-accent)}
.re-bs-root .re-bs-export-item:disabled{opacity:.45;cursor:default}
.re-bs-export-hint{padding:4px 8px 5px;margin-top:2px;border-top:1px solid color-mix(in srgb,var(--re-text) 7%,transparent);font-size:9.5px;line-height:1.45;color:var(--re-muted)}
.re-bs-root .re-bs-zone-act{border:0;background:transparent;padding:0 6px;height:26px;font-family:var(--re-bs-sans);font-size:10.5px;font-weight:600;line-height:26px;color:var(--re-muted);white-space:nowrap;border-radius:6px;cursor:pointer;flex:none}
.re-bs-root .re-bs-zone-act:hover:not(:disabled){background:color-mix(in srgb,var(--re-accent) 8%,transparent);color:var(--re-accent)}
.re-bs-root .re-bs-zone-act:disabled{opacity:.5;cursor:default}
.re-bs-snippet-wrap{position:relative;display:inline-flex;flex:none}
.re-bs-snippet-pop{position:absolute;top:calc(100% + 6px);right:0;width:300px;max-height:260px;overflow:auto;z-index:30;background:var(--re-panel);border:1px solid color-mix(in srgb,var(--re-text) 12%,var(--re-border));border-radius:9px;box-shadow:0 10px 24px rgba(17,26,44,.13),0 2px 6px rgba(17,26,44,.05);padding:6px;box-sizing:border-box}
.re-bs-snippet-head{display:flex;align-items:center;justify-content:space-between;padding:2px 4px 6px;font-size:10px;font-weight:600;color:var(--re-muted)}
.re-bs-snippet-empty{padding:10px 6px;font-size:10.5px;line-height:1.5;color:var(--re-muted)}
.re-bs-snippet-row{display:flex;align-items:center;gap:6px;padding:2px 0}
.re-bs-snippet-apply{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;border:0;background:transparent;padding:6px 8px;border-radius:6px;text-align:left;cursor:pointer;font-family:var(--re-bs-sans)}
.re-bs-snippet-apply:hover{background:color-mix(in srgb,var(--re-accent) 8%,transparent)}
.re-bs-snippet-name{font-size:11px;font-weight:600;color:var(--re-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.re-bs-snippet-cmd{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10px;color:var(--re-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.re-bs-snippet-del{width:22px;height:22px;border:0;border-radius:5px;background:transparent;color:var(--re-muted);cursor:pointer;display:inline-grid;place-items:center;flex:none;padding:0}
.re-bs-snippet-del:hover{background:color-mix(in srgb,var(--re-danger-text,#d9534f) 8%,transparent);color:var(--re-danger-text,#d9534f)}
.re-bs-snippet-save{width:100%;height:28px;border:0;border-top:1px solid color-mix(in srgb,var(--re-text) 7%,transparent);background:transparent;color:var(--re-accent);font-family:var(--re-bs-sans);font-size:10.5px;font-weight:600;cursor:pointer;border-radius:0 0 6px 6px;margin-top:4px}
.re-bs-snippet-save:hover:not(:disabled){background:color-mix(in srgb,var(--re-accent) 8%,transparent)}
.re-bs-snippet-save:disabled{opacity:.45;cursor:default}
.re-bs-set-wrap{position:relative;display:inline-flex;flex:none}
.re-bs-set-pop{position:absolute;top:calc(100% + 6px);right:0;width:236px;max-height:260px;overflow:auto;z-index:30;background:var(--re-panel);border:1px solid color-mix(in srgb,var(--re-text) 12%,var(--re-border));border-radius:9px;box-shadow:0 10px 24px rgba(17,26,44,.13),0 2px 6px rgba(17,26,44,.05);padding:6px;box-sizing:border-box}
.re-bs-set-head{display:flex;align-items:center;justify-content:space-between;padding:2px 4px 6px;font-size:10px;font-weight:600;color:var(--re-muted)}
.re-bs-set-empty{padding:10px 6px;font-size:10.5px;line-height:1.5;color:var(--re-muted)}
.re-bs-set-row{display:flex;align-items:center;gap:6px;padding:2px 0}
.re-bs-set-apply{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;border:0;background:transparent;padding:6px 8px;border-radius:6px;text-align:left;cursor:pointer;font-family:var(--re-bs-sans)}
.re-bs-set-apply:hover{background:color-mix(in srgb,var(--re-accent) 8%,transparent)}
.re-bs-set-name{font-size:11px;font-weight:600;color:var(--re-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.re-bs-set-meta{font-size:9.5px;color:var(--re-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.re-bs-set-del{width:22px;height:22px;border:0;border-radius:5px;background:transparent;color:var(--re-muted);cursor:pointer;display:inline-grid;place-items:center;flex:none;padding:0}
.re-bs-set-del:hover{background:color-mix(in srgb,var(--re-danger-text,#d9534f) 8%,transparent);color:var(--re-danger-text,#d9534f)}
.re-bs-set-save{width:100%;height:28px;border:0;border-top:1px solid color-mix(in srgb,var(--re-text) 7%,transparent);background:transparent;color:var(--re-accent);font-family:var(--re-bs-sans);font-size:10.5px;font-weight:600;cursor:pointer;border-radius:0 0 6px 6px;margin-top:4px}
.re-bs-set-save:hover:not(:disabled){background:color-mix(in srgb,var(--re-accent) 8%,transparent)}
.re-bs-set-save:disabled{opacity:.45;cursor:default}
.re-bs-pct{font-size:12px;font-weight:680;color:var(--re-accent);font-variant-numeric:tabular-nums;min-width:30px;text-align:right;white-space:nowrap}
.re-bs-bar{width:100%;height:5px;border-radius:999px;background:#ECEFF5;overflow:hidden;margin:6px 0 8px;flex:none}
.re-bs-bar i{display:block;height:100%;border-radius:999px;background:linear-gradient(90deg,var(--re-accent),color-mix(in srgb,var(--re-accent) 65%,#8b5cf6))}
.re-bs-results-list{flex:1;min-height:0;display:flex;flex-direction:column;gap:6px;overflow-y:auto}
.re-bs-record-shell{flex:none;display:grid;grid-template-rows:1fr;min-height:0}
.re-bs-record-new{animation:re-bs-record-in .26s cubic-bezier(.22,.8,.32,1) both}
@keyframes re-bs-record-in{0%{opacity:0;transform:translateY(-4px);grid-template-rows:0fr}100%{opacity:1;transform:none;grid-template-rows:1fr}}
@media (prefers-reduced-motion:reduce){.re-bs-record-new{animation:none}}
.re-bs-record-shell > .re-bs-result-row{min-height:0;overflow:hidden}
.re-bs-result-row{position:relative;flex:none;border-radius:8px;overflow:hidden;border:1px solid var(--re-border);background:var(--re-panel);box-shadow:0 1px 1px rgba(16,24,40,.015)}
.re-bs-result-row.is-open{border-color:color-mix(in srgb,var(--re-accent) 30%,var(--re-border));background:color-mix(in srgb,var(--re-accent) 2.2%,var(--re-panel))}
.re-bs-result-main{display:flex;align-items:center;gap:8px;width:100%;min-height:46px;padding:0 9px;border:0;background:transparent;color:inherit;text-align:left;cursor:pointer}
.re-bs-record-del-slot{position:absolute;top:0;right:2px;width:26px;height:46px;display:grid;place-items:center;z-index:1}
.re-bs-root .re-bs-record-del{width:22px;height:22px;border:0;border-radius:5px;background:transparent;color:var(--re-muted);display:grid;place-items:center;padding:0;cursor:pointer;flex:none}
.re-bs-root .re-bs-record-del:hover{background:color-mix(in srgb,var(--re-danger-text,#b42318) 8%,transparent);color:var(--re-danger-text,#b42318)}
.re-bs-root .re-bs-record-clear{border:0;background:transparent;padding:0 5px;height:22px;font-family:var(--re-bs-sans);font-size:10px;font-weight:600;line-height:22px;color:var(--re-muted);white-space:nowrap;border-radius:5px;cursor:pointer;flex:none}
.re-bs-root .re-bs-record-clear:hover{background:color-mix(in srgb,var(--re-accent) 8%,transparent);color:var(--re-accent)}
.re-bs-result-main.re-ws-ghost:hover:not(:disabled),.re-bs-result-main:hover{background:color-mix(in srgb,var(--re-accent) 3%,transparent)}
.re-bs-exit{height:17px;padding:0 5px;border-radius:4px;display:inline-flex;align-items:center;font:600 9.5px/1 ${MONO};background:color-mix(in srgb,var(--re-ok, #16794c) 10%,transparent);color:var(--re-ok, #16794c)}
.re-bs-output{position:relative;border-radius:6px;overflow:hidden;margin:0 9px 9px;background:#11151D;box-shadow:inset 0 0 0 1px rgba(255,255,255,.05)}
.re-bs-output pre{margin:0;padding:9px 30px 9px 11px;font-family:${MONO};font-size:10px;line-height:16.5px;color:#B7C3D4;white-space:pre-wrap;overflow-wrap:anywhere;overflow:hidden;user-select:text}
.re-bs-output-empty{padding:9px 11px;font-size:10px;line-height:16.5px;color:#8E9AAE}
.re-bs-output-copy{position:absolute;top:4px;right:5px}
.re-bs-root .re-bs-output-more{display:flex;align-items:center;gap:4px;width:100%;height:24px;padding:0 10px;border:0;border-top:1px solid rgba(255,255,255,.07);background:transparent;color:#9aa5b8;font-family:var(--re-bs-sans);font-size:9.5px;font-weight:500;line-height:1;cursor:pointer;text-align:left}
.re-bs-output-more:hover{color:#f1f5ff}
.re-bs-history-trigger{height:38px;width:100%;flex:none;border:0;border-top:1px solid color-mix(in srgb,var(--re-text) 7%,transparent);background:#FAFBFD;display:flex;align-items:center;gap:7px;padding:0 13px;cursor:pointer;text-align:left;color:var(--re-text)}
.re-bs-history-trigger:hover{background:color-mix(in srgb,var(--re-accent) 3%,#FAFBFD)}
.re-bs-history-trigger:focus-visible{outline:2px solid var(--re-accent);outline-offset:-2px}
.re-bs-back:focus-visible,.re-bs-help-btn:focus-visible,.re-bs-text-act:focus-visible,.re-bs-iconact:focus-visible,.re-bs-record-clear:focus-visible,.re-bs-record-del:focus-visible{outline-offset:-1px}
.re-bs-history-trigger strong{font-size:11.5px;font-weight:650;color:var(--re-text)}
.re-bs-history-count{font-size:10px;font-weight:600;color:var(--re-muted);font-variant-numeric:tabular-nums}
.re-bs-history-recent{margin-left:auto;display:flex;align-items:center;gap:6px;font-size:10px;color:var(--re-muted);white-space:nowrap}
.re-bs-history-recent b{font-weight:600;color:color-mix(in srgb,var(--re-text) 72%,var(--re-muted));font-variant-numeric:tabular-nums}
.re-bs-history-pop{position:absolute;bottom:46px;right:10px;width:min(380px,calc(100% - 20px));max-height:min(300px,60vh);z-index:30;display:flex;flex-direction:column;overflow:hidden;background:var(--re-panel);border:1px solid color-mix(in srgb,var(--re-text) 12%,var(--re-border));border-radius:10px;box-shadow:0 12px 28px rgba(17,26,44,.14),0 2px 6px rgba(17,26,44,.05)}
.re-bs-history-pop-head{height:32px;flex:none;display:flex;align-items:center;gap:6px;padding:0 10px;border-bottom:1px solid color-mix(in srgb,var(--re-text) 6%,transparent);background:#FCFCFE}
.re-bs-history-pop-head strong{font-size:10.5px;font-weight:650;color:var(--re-text)}
.re-bs-root .re-bs-history-clear{border:0;background:transparent;padding:0 2px;height:22px;font-family:var(--re-bs-sans);font-size:9.5px;font-weight:600;line-height:22px;color:var(--re-accent);cursor:pointer;flex:none}
.re-bs-history-clear:disabled{opacity:.45;cursor:default}
.re-bs-history-list{overflow-y:auto;max-height:240px}
.re-bs-history-row{display:flex;align-items:center;gap:6px;min-height:36px;padding:0 8px;border-bottom:1px solid color-mix(in srgb,var(--re-text) 4.5%,transparent)}
.re-bs-history-row:last-child{border-bottom:0}
.re-bs-history-row[data-active="true"]{background:color-mix(in srgb,var(--re-accent) 5.5%,transparent)}
.re-bs-history-open{flex:1;min-width:0;display:flex;align-items:center;gap:6px;height:36px;padding:0;border:0;background:transparent;color:inherit;text-align:left;cursor:pointer}
.re-bs-history-open:hover{color:var(--re-accent)}
.re-bs-history-time{font-family:${MONO};font-size:9px;color:var(--re-muted);flex:none}
.re-bs-history-cmd{flex:1;min-width:0;font-family:${MONO};font-size:9.5px;font-weight:600;color:var(--re-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.re-bs-history-del{width:24px;height:24px;display:grid;place-items:center;border:0;border-radius:6px;background:transparent;color:var(--re-muted);cursor:pointer;flex:none;padding:0}
.re-bs-history-del:hover:not(:disabled){background:color-mix(in srgb,var(--re-text) 7%,transparent);color:var(--re-text)}
.re-bs-history-del:disabled{opacity:.38;cursor:default}
.re-bs-empty-note{padding:14px 12px;font-size:10.5px;color:var(--re-muted)}
`

interface BatchFolderNode { kind: 'folder'; key: string; name: string; children: BatchTreeNode[]; serviceIds: string[] }
interface BatchServiceNode { kind: 'service'; id: string }
type BatchTreeNode = BatchFolderNode | BatchServiceNode

const collectIds = (nodes: readonly BatchTreeNode[]): string[] => {
  const ids: string[] = []
  const walk = (list: readonly BatchTreeNode[]): void => {
    for (const node of list) {
      if (node.kind === 'folder') walk(node.children)
      else ids.push(node.id)
    }
  }
  walk(nodes)
  return ids
}

/** 与左侧连接树一致的层级：保留文件夹嵌套与顺序；树不可用时退回扁平终端列表。 */
function buildTargetTree(services: readonly RosterService[], tree?: TreeSnapshot): BatchTreeNode[] {
  const rows = new Map(services.map(row => [row.id, row]))
  const placed = new Set<string>()
  const walk = (nodes: readonly TreeNode[], path: string[]): BatchTreeNode[] => {
    const out: BatchTreeNode[] = []
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index]
      if (node.kind === 'folder') {
        const children = walk(node.children, [...path, String(index)])
        if (!children.length) continue
        out.push({ kind: 'folder', key: `f:${[...path, String(index)].join('.')}:${node.id}`, name: node.name, children, serviceIds: collectIds(children) })
      } else if (rows.has(node.serviceId) && !placed.has(node.serviceId)) {
        placed.add(node.serviceId)
        out.push({ kind: 'service', id: node.serviceId })
      }
    }
    return out
  }
  const validTree = !!tree && !tree.warning
  const structured = validTree ? walk(tree.tree.roots, []) : []
  const rest: BatchTreeNode[] = services.filter(row => !placed.has(row.id)).map(row => ({ kind: 'service' as const, id: row.id }))
  if (!rest.length) return structured
  return [...structured, { kind: 'folder', key: 'f:__ungrouped', name: validTree ? '未分组' : '终端', children: rest, serviceIds: rest.map(node => (node as BatchServiceNode).id) }]
}

/** 搜索保留祖先路径；命中文件夹名时保留其整棵子树。 */
function filterTargetTree(
  nodes: readonly BatchTreeNode[],
  query: string,
  rows: ReadonlyMap<string, RosterService>,
  services: readonly RosterService[],
  path: string[] = [],
  ancestorMatched = false,
): BatchTreeNode[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...nodes]
  const out: BatchTreeNode[] = []
  const serviceMatches = (id: string): boolean => {
    const row = rows.get(id)
    const info = serviceInfo(id, services)
    return [row?.name, row?.id, info.typeLabel, info.meta, ...path].filter(Boolean).join(' ').toLowerCase().includes(q)
  }
  for (const node of nodes) {
    if (node.kind === 'service') {
      if (ancestorMatched || serviceMatches(node.id)) out.push(node)
      continue
    }
    const matched = ancestorMatched || node.name.toLowerCase().includes(q)
    const children = matched ? node.children : filterTargetTree(node.children, query, rows, services, [...path, node.name], false)
    if (!children.length) continue
    out.push({ ...node, children, serviceIds: collectIds(children) })
  }
  return out
}

function batchRowMeta(state: BatchSnapshot['rows'][number]['state']): { tone: Tone; label: string; spin?: boolean; failed?: boolean } {
  if (state === 'completed') return { tone: 'ok', label: '成功' }
  if (state === 'failed') return { tone: 'bad', label: '失败', failed: true }
  if (state === 'running') return { tone: 'run', label: '执行中', spin: true }
  if (state === 'queued') return { tone: 'wait', label: '等待中' }
  if (state === 'cancelled') return { tone: 'muted', label: '已取消' }
  if (state === 'unknown') return { tone: 'unknown', label: '结果未知', failed: true }
  return { tone: 'muted', label: '未执行' }
}

function batchCounts(batch: BatchSnapshot | undefined): { completed: number; failed: number; running: number; queued: number; other: number } {
  const counts = { completed: 0, failed: 0, running: 0, queued: 0, other: 0 }
  for (const row of batch?.rows ?? []) {
    if (row.state === 'completed') counts.completed++
    else if (row.state === 'failed' || row.state === 'unknown') counts.failed++
    else if (row.state === 'running') counts.running++
    else if (row.state === 'queued') counts.queued++
    else counts.other++
  }
  return counts
}

function batchSummary(batch: BatchSnapshot): { tone: Tone; label: string; spin?: boolean } {
  if (batch.running) return { tone: 'run', label: '执行中', spin: true }
  const counts = batchCounts(batch)
  if (!batch.rows.length) return { tone: 'muted', label: '空批次' }
  if (counts.failed > 0) return { tone: 'bad', label: counts.failed === batch.rows.length ? '失败' : `部分失败 ${counts.failed}` }
  if (counts.other === batch.rows.length) return { tone: 'muted', label: '已取消' }
  return { tone: 'ok', label: '已完成' }
}

function formatBatchTime(value?: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatRecentTime(value?: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const now = new Date()
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
  if (!sameDay) return formatBatchTime(value)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 历史浮层里的紧凑状态：沿用设计稿「成功 n/N」语义，不重复计数副文案。 */
function batchHistoryLabel(batch: BatchSnapshot): string {
  const counts = batchCounts(batch)
  if (batch.running) return '运行中'
  if (!batch.rows.length) return '空批次'
  if (counts.failed > 0) return counts.failed === batch.rows.length ? `失败 ${counts.failed}` : `部分失败 ${counts.failed}`
  if (counts.other === batch.rows.length) return '已取消'
  return `成功 ${counts.completed}/${batch.rows.length}`
}

function FolderGlyph(): React.ReactElement {
  return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true, style: { display: 'block', flex: 'none' } },
    h('path', { d: 'M2.2 5.05c0-.67.54-1.2 1.2-1.2h2.5c.3 0 .58.13.78.35l.84.95h4.88c.66 0 1.2.53 1.2 1.2v4.1c0 .66-.54 1.2-1.2 1.2H3.4c-.66 0-1.2-.54-1.2-1.2v-5.4z', fill: '#FBF2DE', stroke: '#D3A13C', strokeWidth: 1.1, strokeLinejoin: 'round' }))
}

function ClockIcon(props: { size?: number }): React.ReactElement {
  const size = props.size ?? 13
  return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.35, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, style: { display: 'block', flex: 'none' } },
    h('circle', { cx: 8, cy: 8, r: 5.6 }), h('path', { d: 'M8 4.8V8l2.1 1.4' }))
}

function ChevronDown(props: { size?: number; up?: boolean }): React.ReactElement {
  const size = props.size ?? 10
  return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, style: { display: 'block', flex: 'none', transform: props.up ? 'rotate(180deg)' : 'none', transition: 'transform .14s ease' } },
    h('path', { d: 'm4 6 4 4 4-4' }))
}

/** 结果展开输出：设计稿深色块；默认最多 7 行，保留复制与超长展开全部。 */
function BatchOutputBlock(props: { text: string; failed?: boolean; connected?: boolean; emptyText: string; maxLines?: number }): React.ReactElement {
  const [expanded, setExpanded] = useState(false)
  const maxLines = props.maxLines ?? 7
  const lines = props.text ? props.text.split('\n') : []
  const long = lines.length > maxLines
  const failed = !!props.failed
  return h('div', { 'data-output-block': failed ? 'stderr' : 'stdout', className: 're-bs-output' },
    props.text
      ? h('pre', { className: 're-ws-code', style: { color: failed ? '#ff8f86' : undefined, maxHeight: expanded ? undefined : maxLines * 16.5 + 18, overflow: expanded ? 'visible' : 'hidden' } }, props.text)
      : h('div', { className: 're-bs-output-empty', style: failed ? { color: '#ff8f86' } : undefined }, props.emptyText),
    props.text ? h('span', { className: 're-bs-output-copy' }, h(CopyButton, { text: props.text, dark: true, disabled: props.connected === false, label: '复制' })) : null,
    long ? h('button', {
      type: 'button', className: 're-bs-output-more',
      onClick: (event: React.MouseEvent) => { event.stopPropagation(); setExpanded(value => !value) },
    }, expanded ? '收起输出' : `展开全部 ${lines.length} 行`) : null)
}

function targetUnavailable(row: RosterService): string | undefined {
  if (row.status !== undefined && row.status !== 'online') return row.status === 'error' ? '连接失败' : row.status === 'connecting' ? '连接中' : '未连接'
  const mode = row.control?.mode
  if (mode && mode !== 'idle') return mode === 'human' ? '人工接管' : 'AI 执行中'
  return undefined
}

/** 批量列表与结果行共用的紧凑前缀：类型图标在上、无背景操作方标识在下（16×24）。 */
function batchPrefix(service: RosterService | undefined): React.ReactElement {
  const status = service?.status
  const color = status === 'online' ? colors.ok : status === 'error' ? colors.dangerText : colors.muted
  const dot = status === 'online' ? colors.ok : status === 'error' ? colors.dangerText : colors.muted
  return h('span', { 'data-batch-prefix': 'operator-slot', style: { width: 16, height: 24, flex: 'none', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 1 } },
    h('span', { style: { position: 'relative', width: 15, height: 15, flex: 'none', display: 'grid', placeItems: 'center', color } },
      h(ConnectionTypeIcon, { type: service?.type, size: 14 }),
      h('span', { 'aria-hidden': true, style: { position: 'absolute', right: -2, bottom: -1, width: 6, height: 6, boxSizing: 'border-box', borderRadius: '50%', border: `1.5px solid ${colors.panel}`, background: dot } })),
    h(OperatorMark, { kind: operatorKind(service) }))
}

function TriCheckbox(props: { checked: boolean; indeterminate?: boolean; disabled?: boolean; label: string; onChange: () => void }): React.ReactElement {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { if (ref.current) ref.current.indeterminate = !!props.indeterminate }, [props.indeterminate])
  return h('input', {
    ref, type: 'checkbox', className: 're-bs-check', checked: props.checked, disabled: props.disabled,
    'aria-label': props.label, onChange: props.onChange,
  })
}

export function BatchPanel(props: {
  services: RosterService[]
  tree?: TreeSnapshot
  connected: boolean
  snapshot?: BatchSnapshot
  history?: BatchSnapshot[]
  request(type: string, values: Record<string, unknown>): Promise<{ error?: string }>
  close(): void
}): React.ReactElement {
  const [ids, setIds] = useState<string[]>([])
  const [command, setCommand] = useState('')
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<string>()
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [selectedHistoryId, setSelectedHistoryId] = useState<string>()
  const [openPopover, setOpenPopover] = useState<BatchPopover | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [recordFilter, setRecordFilter] = useState<RecordFilter>('all')
  const [copyState, setCopyState] = useState<'idle' | 'ok' | 'fail'>('idle')
  const [snippets, setSnippets] = useState<CommandSnippet[]>(() => readSnippets())
  const [targetSets, setTargetSets] = useState<TargetSet[]>(() => readTargetSets())
  const [records, setRecords] = useState<BatchRecord[]>(() => {
    const initial = props.snapshot ?? props.history?.[0]
    return terminalBatchRecords(initial)
  })
  const [commandHistory, setCommandHistory] = useState<string[]>(() => collectBatchCommands(props.history ?? [], props.snapshot))
  const [historyCursor, setHistoryCursor] = useState<number | null>(null)
  const helpRef = useRef<HTMLDivElement>(null)
  const helpToggleRef = useRef<HTMLButtonElement>(null)
  const historyRef = useRef<HTMLDivElement>(null)
  const historyToggleRef = useRef<HTMLButtonElement>(null)
  const exportRef = useRef<HTMLSpanElement>(null)
  const exportToggleRef = useRef<HTMLButtonElement>(null)
  const snippetRef = useRef<HTMLSpanElement>(null)
  const snippetToggleRef = useRef<HTMLButtonElement>(null)
  const setsRef = useRef<HTMLSpanElement>(null)
  const setsToggleRef = useRef<HTMLButtonElement>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout>>()
  const searchToggleRef = useRef<HTMLButtonElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const draftCommandRef = useRef('')
  const seenRecordKeysRef = useRef<Set<string>>(new Set(records.map(item => item.key)))
  const seenBatchIdsRef = useRef<Set<string>>(new Set([
    ...(props.history ?? []).map(item => item.id),
    ...(props.snapshot ? [props.snapshot.id] : []),
  ]))
  const services = props.services ?? []
  const snapshot = props.snapshot
  const history = useMemo(() => {
    const list = [...(props.history ?? [])]
    if (snapshot && !list.some(item => item.id === snapshot.id)) list.unshift(snapshot)
    return list.slice(0, HISTORY_LIMIT)
  }, [props.history, snapshot])
  const latest = snapshot ?? history[0]
  const viewed = history.find(item => item.id === selectedHistoryId) ?? latest
  const denied = !!command.trim() && decideCommand(command, POLICY) === 'deny'
  const busy = waiting || !!latest?.running
  // 用户勾选只受「终端是否还在列表里」约束；运行占用、离线等只影响本次能否投递，不再反向清空勾选。
  const selected = ids.filter(id => services.some(row => row.id === id)).slice(0, MAX_TARGETS)
  const selectedSet = useMemo(() => new Set(selected), [selected])
  const serviceRows = useMemo(() => new Map(services.map(row => [row.id, row])), [services])
  const tree = useMemo(() => buildTargetTree(services, props.tree), [services, props.tree])
  const filteredTree = useMemo(() => filterTargetTree(tree, query, serviceRows, services), [tree, query, serviceRows, services])
  const filtering = !!query.trim()
  const highlight = query.trim()
  useEffect(() => { setSelectedHistoryId(undefined) }, [snapshot?.id])
  useEffect(() => {
    const currentIds = new Set(history.map(item => item.id))
    const removed = [...seenBatchIdsRef.current].filter(id => !currentIds.has(id))
    if (removed.length) {
      for (const id of removed) seenBatchIdsRef.current.delete(id)
      const removedSet = new Set(removed)
      setRecords(current => current.filter(item => !removedSet.has(item.batchId)))
    }
    const fresh = history.filter(item => !seenBatchIdsRef.current.has(item.id))
    for (const item of history) seenBatchIdsRef.current.add(item.id)
    if (!fresh.length) return
    const commands = [...fresh].reverse().map(item => item.command)
    setCommandHistory(current => appendCommands(current, commands))
  }, [history])
  useEffect(() => {
    if (!snapshot) return
    const additions: BatchRecord[] = []
    for (const row of snapshot.rows) {
      if (!isTerminalRow(row)) continue
      const key = `${snapshot.id}:${row.serviceId}`
      if (seenRecordKeysRef.current.has(key)) continue
      seenRecordKeysRef.current.add(key)
      additions.push(toBatchRecord(snapshot, row, { fresh: true, delayMs: Math.min(additions.length, 4) * 45 }))
    }
    if (!additions.length) return
    setRecords(current => {
      const merged = [...[...additions].reverse(), ...current]
      return merged.length > RECORD_LIMIT ? merged.slice(0, RECORD_LIMIT) : merged
    })
  }, [snapshot])
  useEffect(() => {
    if (selectedHistoryId && !history.some(item => item.id === selectedHistoryId)) setSelectedHistoryId(undefined)
  }, [history, selectedHistoryId])
  useEffect(() => {
    // 只剪除已从终端列表消失的 id；不可用状态不影响用户已做的勾选。
    const live = new Set(services.map(row => row.id))
    setIds(current => { const next = current.filter(id => live.has(id)); return next.length === current.length ? current : next })
  }, [services])

  useDismissOnOutside(helpRef, openPopover === 'help', () => setOpenPopover(current => current === 'help' ? null : current), { resize: false })
  useDismissOnOutside(historyRef, openPopover === 'history', () => setOpenPopover(current => current === 'history' ? null : current), { resize: false })
  useDismissOnOutside(exportRef, openPopover === 'export', () => setOpenPopover(current => current === 'export' ? null : current), { resize: false })
  useDismissOnOutside(snippetRef, openPopover === 'snippets', () => setOpenPopover(current => current === 'snippets' ? null : current), { resize: false })
  useDismissOnOutside(setsRef, openPopover === 'sets', () => setOpenPopover(current => current === 'sets' ? null : current), { resize: false })
  useEffect(() => () => { clearTimeout(copyTimerRef.current) }, [])
  useEffect(() => { setRecordFilter('all'); setCopyState('idle') }, [snapshot?.id, selectedHistoryId])
  useEffect(() => {
    if (!searchOpen) return
    const frame = requestAnimationFrame(() => searchInputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [searchOpen])
  useEffect(() => {
    if (!openPopover && !searchOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (openPopover) {
        event.preventDefault()
        event.stopPropagation()
        setOpenPopover(null)
        if (openPopover === 'help') helpToggleRef.current?.focus()
        else if (openPopover === 'history') historyToggleRef.current?.focus()
        else if (openPopover === 'export') exportToggleRef.current?.focus()
        else if (openPopover === 'snippets') snippetToggleRef.current?.focus()
        else setsToggleRef.current?.focus()
        return
      }
      if (searchOpen) {
        event.preventDefault()
        event.stopPropagation()
        setSearchOpen(false)
        setQuery('')
        searchToggleRef.current?.focus()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [openPopover, searchOpen])

  const togglePopover = (key: BatchPopover): void => {
    setOpenPopover(current => current === key ? null : key)
  }
  const toggleSearch = (): void => {
    setSearchOpen(open => {
      if (open) setQuery('')
      return !open
    })
  }
  const closeHistory = (refocus = false): void => {
    setOpenPopover(current => current === 'history' ? null : current)
    if (refocus) historyToggleRef.current?.focus()
  }

  const request = async (type: string, values: Record<string, unknown>) => {
    setWaiting(true); setError('')
    try { const result = await props.request(type, values); if (result.error) setError(result.error) }
    catch (err) { setError(String(err)) } finally { setWaiting(false) }
  }

  /** 当前运行批次占用的目标：不再显示「AI 执行中」阻塞标签，由运行态统一锁定。 */
  const batchActive = (id: string): boolean => !!latest?.running && latest.rows.some(row => row.serviceId === id && (row.state === 'queued' || row.state === 'running'))
  const blockedReason = (row: RosterService): string | undefined => batchActive(row.id) ? undefined : targetUnavailable(row)
  const toggle = (id: string): void => {
    if (busy) return
    setIds(current => current.includes(id) ? current.filter(item => item !== id) : current.length >= MAX_TARGETS ? current : [...current, id])
  }
  const availableIds = collectIds(filteredTree).filter(id => { const row = serviceRows.get(id); return row && !blockedReason(row) })
  const allSelected = availableIds.length > 0 && availableIds.every(id => selectedSet.has(id))
  const runnableIds = selected.filter(id => { const row = serviceRows.get(id); return row && !blockedReason(row) })
  const commandLines = Math.max(1, command.split('\n').length)

  const canRun = !busy && props.connected && runnableIds.length > 0 && runnableIds.length <= MAX_TARGETS && !!command.trim() && !denied
  const runBatch = (): void => {
    if (!canRun) return
    setCommandHistory(current => appendCommands(current, [command]))
    setHistoryCursor(null)
    draftCommandRef.current = ''
    void request('batch-start', { serviceIds: runnableIds, command })
  }
  const runLabel = busy ? '执行中…' : latest && runnableIds.length > 0 ? `再次执行 (${runnableIds.length})` : `执行 (${runnableIds.length})`
  const excludedCount = selected.length - runnableIds.length
  const runHint = !props.connected
    ? '连接已断开，恢复连接后可继续执行'
    : excludedCount > 0
      ? `已勾选 ${selected.length} 个，${excludedCount} 个当前不可执行，将投递 ${runnableIds.length} 个`
      : denied
        ? '该命令命中危险命令策略，无法执行'
        : undefined

  const viewCounts = batchCounts(viewed)
  const latestCounts = batchCounts(latest)
  const total = viewed?.rows.length ?? 0
  const done = viewCounts.completed + viewCounts.failed + viewCounts.other
  const percent = total ? done >= total ? 100 : Math.floor((done / total) * 100) : 0
  const commandSummary = viewed ? viewed.command.replace(/\s+/g, ' ').trim() : ''
  const viewingHistory = !!selectedHistoryId && !!latest && viewed?.id !== latest.id
  const baseRecords = viewingHistory ? terminalBatchRecords(viewed) : records
  const displayRecords = recordFilter === 'all' ? baseRecords : baseRecords.filter(item => recordBucket(item.state) === recordFilter)
  // 重跑只覆盖 failed 与 not-run；unknown 可能已执行，cancelled 为用户主动取消，均不纳入。
  const rerunCandidates = viewed ? viewed.rows.filter(row => row.state === 'failed' || row.state === 'not-run') : []
  const rerunRunnable = rerunCandidates.map(row => row.serviceId).filter(id => { const row = serviceRows.get(id); return row && !blockedReason(row) })
  const rerunDenied = viewed ? decideCommand(viewed.command, POLICY) === 'deny' : false
  const canRerun = !busy && props.connected && rerunRunnable.length > 0 && !rerunDenied
  const rerunHint = !props.connected
    ? '连接已断开，恢复连接后可重跑'
    : rerunDenied
      ? '历史命令命中危险命令策略，无法重跑'
      : rerunRunnable.length === 0
        ? `${rerunCandidates.length} 个失败或未执行终端当前不可执行`
        : rerunCandidates.length > rerunRunnable.length
          ? `${rerunRunnable.length} 个可重跑，${rerunCandidates.length - rerunRunnable.length} 个当前不可执行`
          : `用原命令重跑失败或未执行的 ${rerunRunnable.length} 个终端`
  const latestHistory = history[0]
  const latestSummary = latestHistory ? batchSummary(latestHistory) : undefined
  const helpRows: Array<[string, Array<string | React.ReactElement>]> = [
    ['执行', ['Enter 执行，Shift+Enter 换行，↑ / ↓ 调出输入历史；在各自当前目录执行同一条命令。']],
    ['范围上限', [`最多 ${MAX_PARALLEL} 个同时运行、最多选 ${MAX_TARGETS} 个；仅已连接且空闲的终端可选；命令上限 16000 字符。`]],
    ['运行保护', ['运行中返回终端不取消批次，保留勾选；命中危险命令策略会直接拦截。']],
    ['结果历史', [`点击结果行展开输出；历史保留最近 ${HISTORY_LIMIT} 条，支持回看、单条删除与清空。`]],
    ['结果导出', ['「复制全部」与「导出 .txt」基于每行最多 2000 字符的输出预览，不含完整日志。']],
    ['命令片段', ['「片段」可保存、复用常用命令；片段只存在当前浏览器本机，不上传。']],
    ['目标集合', ['「集合」保存当前勾选；应用时只保留仍存在且当前可用的终端。']],
  ]
  const helpParagraph = (text: string): React.ReactElement => {
    const parts = text.split(/(Enter|Shift\+Enter)/g)
    return h('span', {}, ...parts.map((part, index) => part === 'Enter' || part === 'Shift+Enter'
      ? h('span', { key: index, className: 're-bs-token' }, part)
      : h(React.Fragment, { key: index }, part)))
  }
  const selectAll = (): void => {
    setIds(current => [...new Set([...current, ...availableIds])].slice(0, MAX_TARGETS))
  }
  const removeRecord = (key: string): void => {
    setRecords(current => current.filter(item => item.key !== key))
    setExpanded(current => current === key ? undefined : current)
  }
  const clearRecords = (): void => {
    setRecords([])
    setExpanded(undefined)
  }
  const saveCurrentSnippet = (): void => {
    const next = addSnippet(snippets, command)
    if (next) { setSnippets(next); setError('') }
    else setError(snippets.length >= SNIPPETS_LIMIT ? `片段已达上限 ${SNIPPETS_LIMIT} 条，请先删除不用的片段` : '当前命令为空或超过 16000 字符，无法保存')
  }
  const applySnippet = (snippet: CommandSnippet): void => {
    applyEditorCommand(snippet.command)
    setOpenPopover(null)
  }
  const deleteSnippet = (snippet: CommandSnippet): void => {
    setSnippets(removeSnippet(snippets, snippet.command))
  }
  const saveCurrentTargetSet = (): void => {
    const next = saveTargetSet(targetSets, nextTargetSetName(targetSets), selected)
    if (next) { setTargetSets(next); setError('') }
    else setError(selected.length === 0 ? '先勾选要保存的终端' : `目标集合已达上限 ${SETS_LIMIT} 组`)
  }
  const applyTargetSet = (set: TargetSet): void => {
    const kept = set.ids.filter(id => { const row = serviceRows.get(id); return row && !blockedReason(row) }).slice(0, MAX_TARGETS)
    setIds(kept)
    setOpenPopover(null)
  }
  const deleteTargetSet = (set: TargetSet): void => {
    setTargetSets(removeTargetSet(targetSets, set.name))
  }
  const rerunBatch = (): void => {
    if (!canRerun || !viewed) return
    void request('batch-start', { serviceIds: rerunRunnable, command: viewed.command })
  }
  const recordsForExport = (): Array<{ name: string; status: string; exitCode?: number; output: string }> => displayRecords.map(record => {
    const info = serviceInfo(record.serviceId, services)
    const output = record.outputPreview || record.error || ''
    return { name: info.name, status: batchRowMeta(record.state).label, exitCode: record.exitCode, output }
  })
  const selectFilter = (bucket: Exclude<RecordFilter, 'all'>): void => {
    setRecordFilter(current => current === bucket ? 'all' : bucket)
  }
  const copyAllRecords = (): void => {
    const text = formatRecordsExport(recordsForExport())
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
    clearTimeout(copyTimerRef.current)
    if (!clipboard?.writeText) setCopyState('fail')
    else clipboard.writeText(text).then(() => setCopyState('ok'), () => setCopyState('fail'))
    copyTimerRef.current = setTimeout(() => setCopyState('idle'), 1400)
  }
  const exportRecords = (): void => {
    if (!displayRecords.length) return
    if (downloadTextFile(exportFileName(), formatRecordsExport(recordsForExport()))) setOpenPopover(null)
    else setError('当前环境不支持文件导出，请使用「复制全部」')
  }
  const applyEditorCommand = (value: string): void => {
    setCommand(value)
    requestAnimationFrame(() => {
      const editor = editorRef.current
      if (!editor) return
      editor.focus()
      editor.setSelectionRange(value.length, value.length)
    })
  }
  const recallHistory = (direction: -1 | 1): boolean => {
    if (direction === -1) {
      if (!commandHistory.length) return false
      let next: number
      if (historyCursor === null) {
        draftCommandRef.current = command
        next = commandHistory.length - 1
      } else {
        next = Math.max(0, historyCursor - 1)
      }
      if (next === historyCursor) return true
      setHistoryCursor(next)
      applyEditorCommand(commandHistory[next])
      return true
    }
    if (historyCursor === null) return false
    const next = historyCursor + 1
    if (next >= commandHistory.length) {
      setHistoryCursor(null)
      applyEditorCommand(draftCommandRef.current)
    } else {
      setHistoryCursor(next)
      applyEditorCommand(commandHistory[next])
    }
    return true
  }

  const folderCheck = (node: BatchFolderNode): { all: boolean; some: boolean; selectable: number } => {
    const selectableIds = node.serviceIds.filter(id => { const row = serviceRows.get(id); return row && !blockedReason(row) })
    const all = selectableIds.length > 0 && selectableIds.every(id => selectedSet.has(id))
    const some = node.serviceIds.some(id => selectedSet.has(id))
    return { all, some, selectable: selectableIds.length }
  }
  const toggleFolder = (node: BatchFolderNode): void => {
    if (busy) return
    const selectableIds = node.serviceIds.filter(id => { const row = serviceRows.get(id); return row && !blockedReason(row) })
    const all = selectableIds.length > 0 && selectableIds.every(id => selectedSet.has(id))
    setIds(current => {
      const next = new Set(current)
      if (all) {
        for (const id of node.serviceIds) next.delete(id)
        return [...next]
      }
      for (const id of selectableIds) {
        if (next.has(id)) continue
        if (next.size >= MAX_TARGETS) break
        next.add(id)
      }
      return [...next]
    })
  }

  const renderResultRow = (record: BatchRecord): React.ReactElement => {
    const service = serviceRows.get(record.serviceId)
    const info = serviceInfo(record.serviceId, services)
    const meta = batchRowMeta(record.state)
    const rowKey = record.key
    const isOpen = expanded === rowKey
    const output = record.outputPreview || (record.state === 'failed' || record.state === 'unknown' ? record.error || '' : '')
    const emptyText = record.state === 'completed'
      ? '无返回输出'
      : record.state === 'cancelled'
        ? record.error || '已取消'
        : record.state === 'not-run'
          ? record.error || '未执行'
          : record.error || '无输出'
    const exitChip = record.exitCode != null
      ? h('span', { className: 're-bs-exit', style: record.exitCode === 0 ? undefined : { background: colors.dangerBg, color: colors.dangerText } }, `exit ${record.exitCode}`)
      : null
    const main = h('button', {
      type: 'button', className: 're-ws-ghost re-bs-result-main', 'aria-expanded': isOpen,
      style: { padding: viewingHistory ? '0 9px' : '0 34px 0 9px' },
      onClick: () => setExpanded(current => current === rowKey ? undefined : rowKey),
    },
      batchPrefix(service),
      h('span', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 } },
        h('span', { style: { fontSize: 12, fontWeight: 600, lineHeight: '15px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: colors.text } }, info.name),
        h('span', { style: { display: 'flex', alignItems: 'center', minWidth: 0, fontSize: 10, lineHeight: '12px', color: colors.muted, overflow: 'hidden', whiteSpace: 'nowrap' } },
          h('span', { style: { flex: 'none' } }, info.typeLabel),
          info.meta ? h('span', { style: { flex: 'none' } }, ` · ${info.meta}`) : null)),
      h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none' } },
        exitChip,
        h(StatusPill, { tone: meta.tone, label: meta.label, spin: meta.spin }),
        h('span', { style: { display: 'grid', placeItems: 'center', color: colors.muted } }, h(IconChevron, { size: 10, down: isOpen }))))
    const detail = isOpen
      ? h('div', { className: 're-ws-fade', style: { padding: '0 9px 9px' } }, h(BatchOutputBlock, { text: output, failed: meta.failed, connected: props.connected, emptyText, maxLines: 7 }))
      : null
    const deleteSlot = !viewingHistory
      ? h('span', { className: 're-bs-record-del-slot' },
        h('button', {
          type: 'button', 'data-batch-record-delete': record.key, 'aria-label': `删除记录 ${info.name}`, title: '删除该记录',
          className: 're-bs-record-del',
          onClick: () => removeRecord(record.key),
        }, h(IconX, { size: 11 })))
      : null
    return h('div', {
      key: record.key, className: `re-bs-record-shell${record.fresh ? ' re-bs-record-new' : ''}`,
      style: record.fresh && record.delayMs ? { animationDelay: `${record.delayMs}ms` } : undefined,
    }, h('div', {
      'data-batch-row': record.serviceId, 'data-batch-record': record.key,
      className: `re-bs-result-row${isOpen ? ' is-open' : ''}`,
    }, main, detail, deleteSlot))
  }

  const renderTree = (nodes: readonly BatchTreeNode[], depth: number, hasFolderAtRoot: boolean): React.ReactElement[] => {
    const rowsOut: React.ReactElement[] = []
    for (const node of nodes) {
      if (node.kind === 'folder') {
        const opened = filtering || !collapsed[node.key]
        const check = folderCheck(node)
        const indeterminate = check.some && !check.all
        const disabled = busy || (check.selectable === 0 && !check.some)
        rowsOut.push(h('div', {
          key: node.key, 'data-batch-group': node.name, 'data-batch-folder': node.key, role: 'treeitem', 'aria-expanded': opened,
          className: 're-bs-folder',
          style: { height: 30, padding: `0 6px 0 ${4 + depth * 14}px` },
        },
          h('button', {
            type: 'button', className: 're-bs-disclosure', 'data-batch-folder-toggle': node.key,
            'aria-label': `${opened ? '折叠' : '展开'}分组 ${node.name}`, 'aria-expanded': opened,
            onClick: () => setCollapsed(current => ({ ...current, [node.key]: !current[node.key] })),
          }, h(IconChevron, { size: 10, down: opened })),
          h(TriCheckbox, { checked: check.all, indeterminate, disabled, label: `选择分组 ${node.name}`, onChange: () => toggleFolder(node) }),
          h('span', { style: { display: 'grid', placeItems: 'center', flex: 'none' } }, h(FolderGlyph)),
          h('span', { style: { flex: 1, minWidth: 0, fontSize: 11.5, fontWeight: 650, lineHeight: '16px', color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, h(SearchHighlight, { text: node.name, query: highlight })),
          h('span', { style: { fontSize: 10, color: colors.muted, fontVariantNumeric: 'tabular-nums', flex: 'none' } }, `${node.serviceIds.filter(id => selectedSet.has(id)).length}/${node.serviceIds.length}`)))
        if (opened) rowsOut.push(...renderTree(node.children, depth + 1, hasFolderAtRoot))
        continue
      }
      const row = serviceRows.get(node.id)
      if (!row) continue
      const info = serviceInfo(node.id, services)
      const blocked = blockedReason(row)
      const checked = selectedSet.has(node.id)
      const muted = !!blocked && !checked
      rowsOut.push(h('label', {
        key: node.id, 'data-batch-target': node.id, 'data-checked': checked ? 'true' : undefined, role: 'treeitem', className: 're-bs-target',
        title: blocked ? `${info.name} 暂不可选：${blocked}` : `${info.name} · ${info.typeLabel}${info.meta ? ` · ${info.meta}` : ''}`,
        style: { padding: `0 6px 0 ${4 + depth * 14 + (hasFolderAtRoot || depth > 0 ? 16 : 0)}px`, cursor: busy || (blocked && !checked) ? 'default' : 'pointer' },
      },
        h(TriCheckbox, { checked, disabled: busy || (!checked && !!blocked), label: `选择 ${info.name}`, onChange: () => toggle(node.id) }),
        batchPrefix(row),
        h('span', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 } },
          h('span', { style: { fontSize: 12, fontWeight: 500, lineHeight: '16px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: muted ? colors.muted : colors.text } }, h(SearchHighlight, { text: info.name, query: highlight })),
          h('span', { style: { fontSize: 10, lineHeight: '13px', color: colors.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, h(SearchHighlight, { text: `${info.typeLabel}${info.meta ? ` · ${info.meta}` : ''}`, query: highlight }))),
        blocked ? h('span', { style: { fontSize: 9.5, color: colors.muted, flex: 'none' } }, blocked) : null))
    }
    return rowsOut
  }

  const hasFolderAtRoot = tree.some(node => node.kind === 'folder')
  const removableHistory = history.filter(item => !item.running).length
  const historyActiveId = viewed?.id
  const helpOpen = openPopover === 'help'
  const historyOpen = openPopover === 'history'
  const statChip = (bucket: Exclude<RecordFilter, 'all'>, count: number, dot: React.ReactElement, label: string, style?: React.CSSProperties): React.ReactElement =>
    h('button', {
      type: 'button', className: 're-bs-stat re-bs-stat-btn', 'data-batch-filter': bucket,
      'aria-pressed': recordFilter === bucket ? 'true' : 'false',
      disabled: count === 0 && recordFilter !== bucket,
      title: recordFilter === bucket ? `${label}：再次点击取消筛选` : `${label}：点击只看这一类`,
      onClick: () => selectFilter(bucket), style,
    }, dot, `${label} ${count}`)

  return h('section', {
    'aria-label': '批量执行', 'data-workspace-view': 'batch', 'data-batch-panel': true, className: 'remote-chrome re-ws re-bs-root',
    style: { height: '100%', display: 'flex', flexDirection: 'column', color: colors.text, padding: '8px 22px 12px', overflow: 'hidden', boxSizing: 'border-box' },
  },
    h(WorkspaceStyle),
    h('style', {}, EXTRA_CSS),
    // 顶部工具行：返回终端 + 说明入口（说明不常驻正文）
    h('div', { style: { height: 24, flex: 'none', display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 } },
      h('button', { type: 'button', 'data-batch-back': '', className: 're-bs-back', onClick: props.close }, h(IconArrowLeft), '返回终端'),
      h('span', { style: { flex: 1 } }),
      h('div', { ref: helpRef, style: { position: 'relative', display: 'flex' } },
        h('button', {
          type: 'button', ref: helpToggleRef, 'data-batch-help-toggle': '', 'aria-label': '批量执行说明',
          'aria-expanded': helpOpen, 'aria-controls': 'batch-help-popover', title: '使用说明',
          className: `re-bs-help-btn${helpOpen ? ' is-open' : ''}`,
          onClick: () => togglePopover('help'),
        }, '?'),
        helpOpen ? h('div', {
          id: 'batch-help-popover', role: 'dialog', 'aria-label': '批量执行使用说明', 'data-batch-help-popover': '',
          'data-shell': 'anchored',
          className: 're-ws-fade re-bs-help-pop',
        },
          h('div', { className: 're-bs-help-title' }, h('span', { className: 're-bs-help-q' }, '?'), '批量执行 · 使用说明'),
          ...helpRows.map(([label, parts]) => h('div', { key: label, className: 're-bs-help-row' },
            h('b', {}, label),
            h('span', {}, ...parts.map((part, index) => typeof part === 'string'
              ? h(React.Fragment, { key: index }, helpParagraph(part))
              : React.cloneElement(part as React.ReactElement, { key: index })))))
        ) : null)
    ),
    h('div', { style: { flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: 'var(--re-bs-cols, 284px minmax(0, 1fr))', gap: 12, alignItems: 'stretch' } },
      // 左列：目标终端（搜索按需展开，不常驻占位）
      h('div', { className: 're-bs-targets', style: { display: 'flex', flexDirection: 'column', minHeight: 0 } },
        h(SectionCard, { style: { flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minHeight: 0 } },
          h('div', { className: 're-bs-t-head' },
          h('strong', {}, '目标终端'),
          h('span', { className: 're-bs-count' }, '已选 ', h('b', {}, String(selected.length)), ` / ${services.length}`),
          h('span', { style: { flex: 1 } }),
          h('button', {
            type: 'button', 'data-batch-select-all': '', className: 're-bs-text-act',
            disabled: busy || !availableIds.length || allSelected, onClick: selectAll, title: '全选可用终端',
          }, '全选'),
          selected.length > 0 ? h('button', {
            type: 'button', 'data-batch-clear': '', className: 're-bs-text-act accent', disabled: busy, onClick: () => setIds([]),
            title: busy ? '正在执行，完成后可清空勾选' : '清空全部勾选',
          }, '清空') : null,
          h('span', { ref: setsRef, className: 're-bs-set-wrap' },
            h('button', {
              type: 'button', ref: setsToggleRef, 'data-batch-sets-toggle': '', className: 're-bs-text-act',
              'aria-haspopup': 'dialog', 'aria-expanded': openPopover === 'sets',
              disabled: busy, title: '目标集合：保存或应用常用勾选',
              onClick: () => togglePopover('sets'),
            }, '集合'),
            openPopover === 'sets' ? h('div', {
              role: 'dialog', 'aria-label': '目标集合', 'data-batch-sets-popover': '',
              className: 're-ws-fade re-bs-set-pop',
            },
              h('div', { className: 're-bs-set-head' }, h('span', {}, '目标集合'), h('span', {}, `${targetSets.length} / ${SETS_LIMIT}`)),
              targetSets.length === 0
                ? h('div', { className: 're-bs-set-empty' }, '还没有保存的集合。勾选终端后点击「保存当前勾选」。')
                : targetSets.map(set => {
                  const usable = set.ids.filter(id => { const row = serviceRows.get(id); return row && !blockedReason(row) }).length
                  const meta = usable === set.ids.length ? `${set.ids.length} 个终端` : `${set.ids.length} 个终端 · ${set.ids.length - usable} 个当前不可用`
                  return h('div', { key: set.name, className: 're-bs-set-row' },
                    h('button', {
                      type: 'button', className: 're-bs-set-apply', 'data-batch-set-apply': set.name, title: `应用 ${set.name}`,
                      onClick: () => applyTargetSet(set),
                    },
                      h('span', { className: 're-bs-set-name' }, set.name),
                      h('span', { className: 're-bs-set-meta' }, meta)),
                    h('button', {
                      type: 'button', className: 're-bs-set-del', 'data-batch-set-delete': set.name,
                      'aria-label': `删除集合 ${set.name}`, title: '删除集合', onClick: () => deleteTargetSet(set),
                    }, h(IconX, { size: 10 })))
                }),
              h('button', {
                type: 'button', className: 're-bs-set-save', 'data-batch-set-save': '',
                disabled: selected.length === 0 || busy,
                title: selected.length === 0 ? '先勾选要保存的终端' : `保存当前勾选的 ${selected.length} 个终端`,
                onClick: saveCurrentTargetSet,
              }, '保存当前勾选')) : null),
          h('button', {
            type: 'button', ref: searchToggleRef, 'data-batch-search-toggle': '', className: 're-bs-iconact',
            'aria-label': '搜索终端或分组', 'aria-expanded': searchOpen, title: '搜索终端或分组',
            onClick: toggleSearch,
          }, h(IconSearch, { size: 13 }))),
        searchOpen ? h('div', { className: 're-bs-search-row', 'data-batch-search-row': '' },
          h('div', { className: 're-bs-search' },
            h('span', { style: { display: 'grid', placeItems: 'center', flex: 'none' } }, h(IconSearch, { size: 12 })),
            h('input', {
              ref: searchInputRef, type: 'text', value: query, autoComplete: 'off',
              placeholder: '搜索终端或分组', 'aria-label': '搜索终端或分组', 'data-batch-search-input': '',
              onChange: (event: React.ChangeEvent<HTMLInputElement>) => setQuery(event.target.value),
            }))) : null,
        h('div', { role: 'tree', 'aria-label': '批量目标树', className: 're-ws-scroll re-bs-list' },
          !services.length ? h('div', { style: { padding: '18px 6px', fontSize: 11, color: colors.muted, textAlign: 'center' } }, '当前对话还没有可用终端') : null,
          services.length > 0 && !filteredTree.length ? h('div', { style: { padding: '18px 6px', fontSize: 11, color: colors.muted, textAlign: 'center' } }, '没有匹配的终端') : null,
          ...renderTree(filteredTree, 0, hasFolderAtRoot))
        )),
      // 右列：单一工作台（命令 + 结果 + 折叠历史）
      h('div', {
        'data-batch-workbench': '', className: 're-bs-workbench',
        style: {
          display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, background: colors.panel,
          border: `1px solid ${colors.border}`, borderRadius: 12, boxSizing: 'border-box', overflow: 'hidden', padding: 0, position: 'relative',
        },
      },
        h('div', { 'data-batch-command-zone': '', className: 're-bs-cmd-zone', style: { flex: viewed ? 'none' : 1 } },
          h('div', { className: 're-bs-zone-head' },
            h('span', { className: 're-bs-zone-label' }, '命令'),
            h(StatusPill, { tone: denied ? 'bad' : command.trim() ? 'ok' : 'muted', label: denied ? '危险命令已拒绝' : command.trim() ? '策略通过' : '等待输入' }),
            h('span', { className: 're-bs-spacer' }),
            h('span', { ref: snippetRef, className: 're-bs-snippet-wrap' },
              h('button', {
                type: 'button', ref: snippetToggleRef, 'data-batch-snippets-toggle': '', className: 're-bs-zone-act',
                'aria-haspopup': 'dialog', 'aria-expanded': openPopover === 'snippets',
                disabled: busy, title: '命令片段：点击应用，或保存当前命令',
                onClick: () => togglePopover('snippets'),
              }, '片段'),
              openPopover === 'snippets' ? h('div', {
                role: 'dialog', 'aria-label': '命令片段', 'data-batch-snippets-popover': '',
                className: 're-ws-fade re-bs-snippet-pop',
              },
                h('div', { className: 're-bs-snippet-head' }, h('span', {}, '命令片段'), h('span', {}, `${snippets.length} / ${SNIPPETS_LIMIT}`)),
                snippets.length === 0
                  ? h('div', { className: 're-bs-snippet-empty' }, '还没有保存的片段。在编辑器输入命令后点击「保存当前命令」。')
                  : snippets.map(snippet => h('div', { key: snippet.command, className: 're-bs-snippet-row' },
                    h('button', {
                      type: 'button', className: 're-bs-snippet-apply', 'data-batch-snippet-apply': snippet.command, title: snippet.command,
                      onClick: () => applySnippet(snippet),
                    },
                      h('span', { className: 're-bs-snippet-name' }, snippet.name),
                      h('span', { className: 're-bs-snippet-cmd' }, snippet.command.replace(/\s+/g, ' ').trim())),
                    h('button', {
                      type: 'button', className: 're-bs-snippet-del', 'data-batch-snippet-delete': snippet.command,
                      'aria-label': `删除片段 ${snippet.name}`, title: '删除片段', onClick: () => deleteSnippet(snippet),
                    }, h(IconX, { size: 10 })))),
                h('button', {
                  type: 'button', className: 're-bs-snippet-save', 'data-batch-snippet-save': '',
                  disabled: !command.trim(), title: command.trim() ? '把当前命令保存为片段' : '先在编辑器输入命令',
                  onClick: saveCurrentSnippet,
                }, '保存当前命令')) : null),
            latest?.running ? h('button', {
              type: 'button', className: 're-ws-ghost',
              disabled: waiting || !props.connected || latestCounts.queued === 0,
              onClick: () => { void request('batch-cancel', { batchId: latest.id }) },
              style: { ...ghostButton, height: 28, border: '1px solid transparent', background: 'transparent', boxShadow: 'none', color: '#596679', padding: '0 8px', opacity: waiting || !props.connected || latestCounts.queued === 0 ? .5 : 1 },
            }, `取消未开始 (${latestCounts.queued})`) : null,
            h('button', {
              type: 'button', 'data-batch-run': '', className: 're-ws-ghost', disabled: !canRun, onClick: runBatch,
              title: runHint, style: { ...primaryButton, opacity: canRun ? 1 : .5 },
            },
              busy ? h('i', { className: 're-ws-spin', style: { width: 8, height: 8, borderRadius: '50%', border: '1.5px solid rgba(255,255,255,.45)', borderTopColor: '#fff', boxSizing: 'border-box' } }) : null,
              runLabel)),
          h('div', {
            className: 're-bs-editor',
            style: {
              flex: viewed ? 'none' : 1, height: viewed ? 116 : undefined, minHeight: 116, boxSizing: 'border-box',
              border: `1px solid ${denied ? colors.dangerText : 'rgba(255,255,255,.07)'}`,
              borderRadius: 8, background: '#121620', display: 'flex', alignItems: 'stretch', overflow: 'hidden',
            },
          },
            h('div', { 'aria-hidden': true, className: 're-bs-gutter' },
              ...Array.from({ length: commandLines }, (_, index) => h('div', { key: index }, index + 1))),
            h('textarea', {
              ref: editorRef, 'aria-label': '批量命令', value: command, disabled: busy, maxLength: 16000, spellCheck: false,
              placeholder: '输入要在各终端执行的命令，例如：\ndf -h / && free -m && uptime',
              onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
                setCommand(event.target.value)
                setHistoryCursor(null)
              },
              onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                  const editor = event.currentTarget
                  if (editor.selectionStart !== editor.selectionEnd) return
                  const before = command.slice(0, editor.selectionStart)
                  const after = command.slice(editor.selectionEnd)
                  if (event.key === 'ArrowUp' && before.includes('\n')) return
                  if (event.key === 'ArrowDown' && after.includes('\n')) return
                  if (recallHistory(event.key === 'ArrowUp' ? -1 : 1)) event.preventDefault()
                  return
                }
                if (event.key !== 'Enter' || event.shiftKey) return
                event.preventDefault()
                runBatch()
              },
              style: { flex: 1, minWidth: 0, minHeight: 0, width: '100%', boxSizing: 'border-box', padding: '10px 12px', border: 0, outline: 'none', background: 'transparent', color: denied ? '#ff8f86' : '#e4e9f2', fontFamily: MONO, fontSize: 11.5, lineHeight: '18px', resize: 'none', caretColor: '#8b93ff' },
            })),
          error ? h('p', { role: 'alert', style: { margin: '7px 0 0', color: colors.dangerText, fontSize: 11.5, lineHeight: '16px', overflowWrap: 'anywhere' } }, error) : null),

        viewed ? h(React.Fragment, {},
          h('div', { className: 're-bs-divider' }),
          h('div', { 'data-batch-results': '', className: 're-bs-results' },
            h('div', { className: 're-bs-res-head' },
              h('span', { className: 're-bs-zone-label' }, '执行进度'),
              h('span', { className: 're-bs-res-progress' }, h('b', {}, String(done)), ` / ${total} 已完成`),
              viewingHistory ? h('span', { className: 're-bs-history-badge', title: viewed.command }, `历史批次 · ${formatBatchTime(viewed.startedAt)} · $ ${commandSummary}`) : null,
              !viewingHistory && displayRecords.length > 0 ? h('button', {
                type: 'button', 'data-batch-records-clear': '', className: 're-bs-record-clear',
                title: '清空全部执行记录', onClick: clearRecords,
              }, '清空记录') : null,
              rerunCandidates.length > 0 ? h('button', {
                type: 'button', 'data-batch-rerun': '', className: 're-bs-record-clear',
                disabled: !canRerun, title: rerunHint, onClick: rerunBatch,
                style: { opacity: canRerun ? 1 : .5 },
              }, `重跑失败/未执行 (${rerunCandidates.length})`) : null,
              baseRecords.length > 0 ? h('span', { ref: exportRef, className: 're-bs-export-wrap' },
                h('button', {
                  type: 'button', ref: exportToggleRef, 'data-batch-export-toggle': '', className: 're-bs-record-clear',
                  'aria-haspopup': 'menu', 'aria-expanded': openPopover === 'export',
                  title: '复制或导出当前结果', onClick: () => { setCopyState('idle'); togglePopover('export') },
                }, '导出 ▾'),
                openPopover === 'export' ? h('div', {
                  role: 'menu', 'aria-label': '结果导出', 'data-batch-export-menu': '',
                  className: 're-ws-fade re-bs-export-menu',
                },
                  h('button', {
                    type: 'button', role: 'menuitem', 'data-batch-copy-all': '', className: 're-bs-export-item',
                    disabled: displayRecords.length === 0, onClick: copyAllRecords,
                  }, copyState === 'ok' ? '已复制' : copyState === 'fail' ? '复制失败' : '复制全部'),
                  h('button', {
                    type: 'button', role: 'menuitem', 'data-batch-export-download': '', className: 're-bs-export-item',
                    disabled: displayRecords.length === 0, onClick: exportRecords,
                  }, '导出 .txt'),
                  h('div', { className: 're-bs-export-hint' }, `当前 ${displayRecords.length} 条 · 仅含每行 ≤2000 字符输出预览`)) : null) : null,
              h('span', { style: { flex: 1 } }),
              h('span', { className: 're-bs-stats' },
                statChip('completed', viewCounts.completed, h('i', { style: { background: colors.ok } }), '成功'),
                statChip('failed', viewCounts.failed, h('i', { style: { background: colors.dangerText } }), '失败'),
                statChip('running', viewCounts.running, viewCounts.running
                  ? h('i', { className: 're-ws-spin', style: { border: '1.5px solid currentColor', borderTopColor: 'transparent', boxSizing: 'border-box' } })
                  : h('i', { style: { background: colors.accent } }), '执行中', { color: viewCounts.running ? colors.accent : colors.muted }),
                statChip('queued', viewCounts.queued, h('i', { style: { background: colors.muted } }), '等待'),
                viewCounts.other ? statChip('other', viewCounts.other, h('i', { style: { background: '#98a2b3' } }), '其他') : null),
              h('span', { className: 're-bs-pct' }, `${percent}%`)),
            h('div', {
              className: 're-bs-bar', role: 'progressbar', 'aria-label': '批量执行进度',
              'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': done,
            }, h('i', { style: { width: `${percent}%` } })),
            h('div', { className: 're-ws-scroll re-bs-results-list' }, displayRecords.map(renderResultRow)))) : null,

        // 底部历史入口 + 浮层：不占常驻高度，不改工作台布局
        h('div', { ref: historyRef, 'data-batch-history': '', style: { position: 'static', flex: 'none' } },
          h('button', {
            type: 'button', ref: historyToggleRef, 'data-batch-history-toggle': '', 'aria-expanded': historyOpen,
            'aria-controls': 'batch-history-popover', className: 're-bs-history-trigger',
            onClick: () => togglePopover('history'),
          },
            h('span', { style: { color: colors.muted, display: 'grid' } }, h(ClockIcon, { size: 13 })),
            h('strong', {}, '执行历史'),
            h('span', { className: 're-bs-history-count' }, `${history.length} / ${HISTORY_LIMIT}`),
            latestHistory && latestSummary
              ? h('span', { className: 're-bs-history-recent' }, h('span', {}, `最近 ${formatRecentTime(latestHistory.startedAt)} · `), h('b', {}, latestSummary.label))
              : h('span', { style: { flex: 1 } }),
            h('span', { style: { display: 'grid', placeItems: 'center', color: colors.muted } }, h(ChevronDown, { size: 10, up: historyOpen }))),
          historyOpen ? h('div', {
            id: 'batch-history-popover', role: 'dialog', 'aria-label': '执行历史', 'data-batch-history-popover': '',
            'data-shell': 'anchored',
            className: 're-ws-fade re-bs-history-pop',
          },
            h('div', { className: 're-bs-history-pop-head' },
              h('strong', {}, '执行历史'),
              h('span', { className: 're-bs-history-count' }, `${history.length} / ${HISTORY_LIMIT}`),
              h('span', { style: { flex: 1 } }),
              history.length ? h('button', {
                type: 'button', 'data-batch-history-clear': '', className: 're-bs-history-clear', disabled: waiting || !removableHistory,
                title: latest?.running ? '清空已完成记录，保留正在执行的批次' : '清空全部批量执行记录',
                onClick: () => { void request('batch-clear', {}) },
              }, '清空') : null),
            history.length
              ? h('div', { className: 're-ws-scroll re-bs-history-list' },
                ...history.map(item => {
                  const active = historyActiveId === item.id
                  const summary = batchSummary(item)
                  const label = item.command.replace(/\s+/g, ' ').trim()
                  const historyLabel = batchHistoryLabel(item)
                  return h('div', {
                    key: item.id, 'data-batch-history-row': item.id, 'data-active': active ? 'true' : undefined, className: 're-bs-history-row',
                  },
                    h('button', {
                      type: 'button', 'data-batch-history-view': item.id, 'aria-pressed': active,
                      title: `查看批次：${label}`, onClick: () => { setSelectedHistoryId(item.id); closeHistory(true) },
                      className: 're-bs-history-open',
                    },
                      h('span', { className: 're-bs-history-time' }, formatRecentTime(item.startedAt)),
                      h('span', { className: 're-bs-history-cmd' }, `$ ${label}`),
                      h(StatusPill, { tone: summary.tone, label: historyLabel, spin: summary.spin })),
                    h('button', {
                      type: 'button', 'data-batch-history-delete': item.id, 'aria-label': `删除批量记录 ${label}`,
                      disabled: waiting || item.running, title: item.running ? '正在执行的批次不可删除' : '删除该记录',
                      className: 're-bs-history-del',
                      onClick: () => { void request('batch-delete', { batchId: item.id }) },
                    }, h(IconX, { size: 11 })))
                }))
              : h('div', { className: 're-bs-empty-note' }, '暂无执行历史')) : null)
      )
    )
  )
}