import React from 'react'

export const DIALOG_TITLE_HEIGHT = 38
export const DIALOG_FOOTER_HEIGHT = 40
export const CONTROL_HEIGHT = 27
/** 内容区滚动条与渐隐层共用的宽度：细、常驻可见，不做隐藏。 */
export const DIALOG_SCROLLBAR_WIDTH = 6
/** 弹窗高度上限的视窗边距，与遮罩层 12px 内边距一致。 */
export const DIALOG_VIEWPORT_MARGIN = 12

/**
 * SSH / Docker 表单网格（内容区可用宽 430）：
 * - 行：左列固定 168，右列吃掉余量（460 弹窗下为 252），列距 10；所有行共用一套列宽，
 *   不因某行内容不同而变化；窄宽只收右列，列位仍对齐。
 * - 字段：标签 14 + 间隔 2 + 控件 27 + 辅助行 14 = 57；错误只写进所属字段的辅助行，
 *   不替换标签、不占相邻列。
 * - 行：同一行内只要有一个字段带错误或说明，两个字段都保留 14px 辅助行，底边因此对齐。
 * - 整行字段：历史连接、认证方式、用户名、密码、私钥路径、跳板地址 / 端口 / 用户名 / 认证直接作为分组子项。
 * - 组：组名 9.5px / 600 / 行高 12 / 字距 .14em，右侧不再拖尾线；组名与首行间距 8。
 * - 组间分隔（B 方案）：整宽 1px 线，色取 `--re-group-line`（theme.ts 纯色），比字段底线深一档；
 *   节奏 16 / 1 / 12 / 8；线只加在第二组及之后（`.re-group+.re-group`），首组顶部不加线。
 *   浮动壳与基础壳共用这套节奏，不再有卡片内边距与浅底。
 */
export const FORM_COLUMNS = '168px minmax(0, 1fr)'
export const FIELD_LABEL_HEIGHT = 14
export const FIELD_LABEL_GAP = 2
export const FIELD_AUX_HEIGHT = 14
export const FIELD_ROW_GAP = 10
/** 上一组内容底边到分隔线的距离。 */
export const GROUP_GAP = 16
/** 分隔线到组名的距离；比组名到首字段的 8 更大，让线贴着上一组而不是下一组。 */
export const GROUP_RULE_GAP = 12

/**
 * 浮动壳分组（只作用于 460px 浮动壳）：
 * 与基础壳共用「16 / 1 / 12」的分界线节奏，内容区净宽回到 430（两列 168 / 10 / 252）。
 * 分组可靠浅底 + 边框的时代已结束：卡片底色在旧内核会随 color-mix 一起消失，只留 1px 线。
 */
/** 组标题到首字段的间距；收起态归零。 */
export const CARD_TITLE_GAP = 8

/** 浮动壳（44 + 内容 + 46）与 V3 卡内控件数值。 */
export const DIALOG_TITLE_HEIGHT_FLOATING = 44
export const DIALOG_FOOTER_HEIGHT_FLOATING = 46
export const DIALOG_FADE_HEIGHT_FLOATING = 16
export const CONTROL_HEIGHT_CARD = 30
export const FIELD_LABEL_GAP_CARD = 6
export const FIELD_ROW_GAP_CARD = 14

export const MENU_WIDTH = 236
/** 浮层行高规格：容器高度由内容行数推导（见 menuContentHeight），不写死。 */
export const MENU_HEAD_HEIGHT = 20
export const MENU_ITEM_HEIGHT = 26
export const MENU_PADDING_Y = 3
export const MENU_BORDER = 1
/** 组头自身是 content-box：20 高之外还有 1px 底线与 1px 下间隔。 */
export const MENU_HEAD_RULE = 1
export const MENU_HEAD_GAP = 1
/** 浮层与触发点、与容器边缘之间保留的间距。 */
export const MENU_ANCHOR_GAP = 4
export const MENU_EDGE_MARGIN = 6

/** 锚点矩形（相对 shell 根容器）。 */
export interface MenuAnchorRect { top: number; bottom: number; left: number }
/** 可用容器尺寸（shell 根容器）。 */
export interface MenuContainerSize { width: number; height: number }
export interface MenuPlacement {
  left: number
  width: number
  /** 只设上限：放得下时等于内容高，放不下时由浮层内部滚动。 */
  maxHeight: number
  flipped: boolean
  /** 向下展开时的上边距；翻转后用 bottom。 */
  top?: number
  bottom?: number
}

/** 浮层内容高度：边框 + 上下内边距 + 组头（含底线与下间隔）+ 条目。 */
export function menuContentHeight(itemCount: number): number {
  return MENU_BORDER * 2 + MENU_PADDING_Y * 2 + MENU_HEAD_HEIGHT + MENU_HEAD_RULE + MENU_HEAD_GAP + Math.max(0, itemCount) * MENU_ITEM_HEIGHT
}

/** 两侧都放不下时，贴顶退化仍要求的最小可读高度：组头 + 一个条目 + 内边距边框。 */
const MENU_MIN_VISIBLE = menuContentHeight(1)

/**
 * 把浮层锚定到触发点：默认向下展开，下方放不下且上方更宽裕时向上翻转。
 * 宽度与高度都按容器可用空间钳制；高度只给上限，真实高度由内容决定，
 * 超出时交给浮层自身滚动，不裁掉内容。
 */
export function menuPlacement(input: { anchor: MenuAnchorRect; container: MenuContainerSize; preferredWidth: number; contentHeight: number }): MenuPlacement {
  const { anchor, container } = input
  // 容器与锚点尺寸多来自 getBoundingClientRect，可能带小数；取整后定位，文字才不会落在半像素上。
  const width = Math.round(Math.max(0, Math.min(input.preferredWidth, container.width - MENU_EDGE_MARGIN * 2)))
  const left = Math.round(Math.min(Math.max(anchor.left, MENU_EDGE_MARGIN), Math.max(MENU_EDGE_MARGIN, container.width - MENU_EDGE_MARGIN - width)))
  const roomBelow = Math.max(0, container.height - MENU_EDGE_MARGIN - anchor.bottom - MENU_ANCHOR_GAP)
  const roomAbove = Math.max(0, anchor.top - MENU_ANCHOR_GAP - MENU_EDGE_MARGIN)
  // 容器比浮层还矮、两侧都放不下：贴容器顶部并保留全高上限，避免整块落到可视区外。
  if (Math.max(roomBelow, roomAbove) < Math.min(input.contentHeight, MENU_MIN_VISIBLE)) {
    return { left, width, maxHeight: Math.round(Math.max(0, container.height - MENU_EDGE_MARGIN * 2)), flipped: false, top: MENU_EDGE_MARGIN }
  }
  const flipped = roomBelow < input.contentHeight && roomAbove > roomBelow
  return flipped
    ? { left, width, maxHeight: Math.min(input.contentHeight, roomAbove), flipped, bottom: Math.round(container.height - anchor.top + MENU_ANCHOR_GAP) }
    : { left, width, maxHeight: Math.min(input.contentHeight, roomBelow), flipped, top: Math.round(anchor.bottom + MENU_ANCHOR_GAP) }
}

/** SSH 与 Docker 共用的弹窗尺寸：通用命名，改 Docker 宽度不会静默影响 SSH。 */
export const DIALOG_WIDTH = 460
export const DIALOG_MAX_HEIGHT = 560
/** 恢复连接是单一任务的窄弹窗，只放口令或容器列表。 */
export const REPAIR_DIALOG_WIDTH = 396
/** 确认框比表单弹窗窄一档，动作仍走同一套 head / body / foot。 */
export const CONFIRM_DIALOG_WIDTH = 400
/** 顶部锚定弹窗（统一「新建连接」）的上边距：上边缘固定，高度变化只向下伸展。 */
export const DIALOG_TOP_ANCHOR_OFFSET = 40

/** 浮动壳令牌：连接树浮层与通用弹窗共用同一组圆角 / 双层阴影 / 30% 遮罩。 */
export const FLOATING_DIALOG_RADIUS = 12
export const FLOATING_DIALOG_SHADOW = 'var(--re-dialog-shadow)'
export const FLOATING_DIALOG_SCRIM = 'color-mix(in srgb,var(--re-text) 30%,transparent)'

/**
 * 伪类状态无法写进 React 内联样式，因此集中在这里由 ChromeStyle 注入一次。
 * 输入与下拉均为完整 1px 边框：hover 加深一档，聚焦换 accent，错误叠加 danger；没有外发光。
 */
export const dialogCss = `
.re-dialog,.re-menu{--re-scroll-thumb:color-mix(in srgb,var(--re-muted) 26%,transparent);--re-scroll-thumb-hover:color-mix(in srgb,var(--re-muted) 44%,transparent);--re-faint:color-mix(in srgb,var(--re-muted) 62%,var(--re-panel));--re-faint-2:color-mix(in srgb,var(--re-faint) 80%,var(--re-panel));--re-ghost:color-mix(in srgb,var(--re-muted) 88%,var(--re-panel));--re-hover:color-mix(in srgb,var(--re-text) 4%,var(--re-panel));--re-ink:var(--re-text);--re-on-ink:var(--re-panel);--re-ink-hover:color-mix(in srgb,var(--re-text) 86%,#000);--re-danger:color-mix(in srgb,var(--re-danger-text) 82%,var(--re-text));--re-tonal-bg:color-mix(in srgb,var(--re-accent) 8%,var(--re-panel));--re-tonal-hover:color-mix(in srgb,var(--re-accent) 13%,var(--re-panel));--re-tonal-active:color-mix(in srgb,var(--re-accent) 18%,var(--re-panel));--re-warn:#b45309;--re-dialog-shadow:0 1px 2px rgba(16,24,40,.05),0 18px 40px -10px rgba(16,24,40,.26)}
body[data-ds-dark-theme] .re-dialog,body[data-ds-dark-theme] .re-menu{--re-hover:color-mix(in srgb,var(--re-text) 6%,var(--re-panel));--re-ink-hover:color-mix(in srgb,var(--re-text) 90%,#fff);--re-on-ink:var(--re-bg);--re-tonal-bg:color-mix(in srgb,var(--re-accent) 14%,var(--re-panel));--re-tonal-hover:color-mix(in srgb,var(--re-accent) 20%,var(--re-panel));--re-tonal-active:color-mix(in srgb,var(--re-accent) 26%,var(--re-panel));--re-warn:#e5a84b;--re-dialog-shadow:0 1px 2px rgba(0,0,0,.50),0 18px 40px -10px rgba(0,0,0,.65)}
body[data-ds-dark-theme] .re-dialog-overlay{--re-scrim-floating:rgba(3,6,11,.55)}
body[data-ds-dark-theme] .re-dialog{box-shadow:0 6px 20px rgba(0,0,0,.35)}
body[data-ds-dark-theme] .re-dialog[data-shell=floating]{box-shadow:var(--re-dialog-shadow)}
body[data-ds-dark-theme] .re-menu{box-shadow:0 10px 24px rgba(0,0,0,.45)}
.re-dialog-overlay{--re-scrim-floating:color-mix(in srgb,var(--re-text) 20%,transparent);position:absolute;inset:0;z-index:100;background:var(--re-scrim-floating);display:grid;place-items:center;padding:${DIALOG_VIEWPORT_MARGIN}px}
/* 30% 遮罩只给浮动壳；20% 仅作为旧壳回退保留，当前没有弹窗再用默认壳。 */
.re-dialog-overlay:has(>.re-dialog[data-shell=floating]){--re-scrim-floating:${FLOATING_DIALOG_SCRIM}}
body[data-ds-dark-theme] .re-dialog-overlay:has(>.re-dialog[data-shell=floating]){--re-scrim-floating:rgba(3,6,11,.55)}
.re-dialog{width:100%;display:flex;flex-direction:column;box-sizing:border-box;overflow:hidden;background:var(--re-panel);color:var(--re-text);border:1px solid var(--re-border);border-radius:8px;box-shadow:0 6px 20px rgba(16,24,40,.05);font-size:13px}
/* B 悬浮式外壳：连接弹窗、确认框、恢复弹窗与使用说明统一 12px 圆角、双层阴影、无头尾分割线。 */
.re-dialog[data-shell=floating]{border-color:var(--re-border-soft,#e9edf2);border-radius:${FLOATING_DIALOG_RADIUS}px;box-shadow:${FLOATING_DIALOG_SHADOW}}
.re-dialog[data-shell=floating] .re-dialog-head{border-bottom:0}
.re-dialog[data-shell=floating] .re-dialog-foot{border-top:0}
.re-dialog-head{display:flex;align-items:center;gap:7px;height:${DIALOG_TITLE_HEIGHT}px;flex:none;box-sizing:border-box;padding:0 7px 0 14px;border-bottom:1px solid var(--re-line,#e6eaef)}
.re-dialog-title{flex:1;min-width:0;font-size:13px;font-weight:500;letter-spacing:.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.re-dialog-meta{flex:0 1 auto;min-width:0;max-width:46%;font-size:9px;line-height:1.2;font-family:"Cascadia Mono",Consolas,"Microsoft YaHei UI","PingFang SC","SFMono-Regular",monospace;color:var(--re-faint);letter-spacing:.04em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.re-dialog-close{width:24px;height:24px;flex:none;display:grid;place-items:center;padding:0;border:0;border-radius:6px;background:transparent;color:var(--re-faint);cursor:pointer}
.re-dialog-close:hover:not(:disabled){background:var(--re-hover);color:var(--re-text)}
.re-dialog-close:disabled{opacity:.45;cursor:default}
.re-dialog-body-wrap{position:relative;flex:1 1 auto;min-height:0;display:flex;flex-direction:column}
/* 统一外框的槽位只做挂载点：display:contents 让内页节点保持原有的布局层级。 */
.re-frame-slot{display:contents}
.re-dialog-body{flex:1 1 auto;min-height:0;overflow-y:auto;box-sizing:border-box;padding:10px 14px 11px;overscroll-behavior:contain}
/* 不隐藏滚动条：6px 细条占用右侧留白，平时低对比，悬停加深。 */
.re-dialog-body::-webkit-scrollbar{width:${DIALOG_SCROLLBAR_WIDTH}px;height:${DIALOG_SCROLLBAR_WIDTH}px}
.re-dialog-body::-webkit-scrollbar-track{background:transparent}
.re-dialog-body::-webkit-scrollbar-thumb{background:var(--re-scroll-thumb);border-radius:3px}
.re-dialog-body::-webkit-scrollbar-thumb:hover{background:var(--re-scroll-thumb-hover)}
/* 上下渐隐只盖住内容，不遮滚动条；由 scrollTop 决定是否出现。 */
.re-dialog-fade{position:absolute;left:0;right:${DIALOG_SCROLLBAR_WIDTH}px;height:14px;pointer-events:none;z-index:1}
.re-dialog-fade[data-edge=top]{top:0;background:linear-gradient(to bottom,var(--re-panel),transparent)}
.re-dialog-fade[data-edge=bottom]{bottom:0;background:linear-gradient(to top,var(--re-panel),transparent)}
.re-dialog-foot{display:flex;align-items:center;gap:8px;height:${DIALOG_FOOTER_HEIGHT}px;flex:none;box-sizing:border-box;padding:0 14px;border-top:1px solid var(--re-line,#e6eaef);position:relative}
.re-dialog-foot-left{flex:1;display:flex;align-items:center;gap:8px;min-width:0}
.re-dialog-foot-actions{display:flex;align-items:center;gap:8px}
.re-dialog-note{font-size:10px;line-height:1.5;color:var(--re-faint);overflow-wrap:anywhere;text-wrap:balance}
/* 底栏内联结果：一行小字，超长省略；有技术信息时悬停 / 聚焦 / 点按弹出浮层，不占底栏高度。 */
.re-test-result{display:flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0;font-size:10px;line-height:1;color:var(--re-muted);white-space:nowrap}
.re-test-result[data-detail=true]{cursor:pointer}
.re-test-result:focus-visible{outline:1px solid var(--re-accent);outline-offset:2px;border-radius:2px}
.re-test-result[data-tone=success]{color:var(--re-ok)}
.re-test-result[data-tone=error]{color:var(--re-danger)}
.re-test-result[data-tone=pending]{color:var(--re-faint)}
.re-test-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 贴底栏右缘弹出：宽度按弹窗内容宽钳制，长文本内部滚动，不撑高底栏。 */
.re-test-detail{position:absolute;right:14px;bottom:calc(100% + 8px);width:min(360px,calc(100vw - 60px));max-height:180px;overflow:auto;box-sizing:border-box;padding:8px 10px;border:1px solid var(--re-border);border-radius:8px;background:var(--re-panel);box-shadow:var(--re-dialog-shadow);color:var(--re-text);font-size:10px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;z-index:60}
/* 指纹变化确认面板：嵌在内容区顶部；新旧指纹等宽、换行、不截断。 */
.re-hostkey{margin:0 0 14px;padding:12px;border:1px solid color-mix(in srgb,var(--re-danger) 30%,var(--re-border-soft));border-radius:8px;background:color-mix(in srgb,var(--re-danger) 4%,var(--re-panel));display:flex;flex-direction:column;gap:8px;box-sizing:border-box}
.re-hostkey:focus{outline:none}
.re-hostkey-head{display:flex;align-items:center;gap:8px}
.re-hostkey-title{font-size:13px;font-weight:600;line-height:18px;color:var(--re-text)}
.re-hostkey-hop{flex:none;padding:0 6px;border-radius:4px;font-size:10px;line-height:16px;color:var(--re-warn);background:color-mix(in srgb,var(--re-warn) 12%,var(--re-panel))}
.re-hostkey-who{font-size:11px;line-height:16px;color:var(--re-muted);font-family:"Cascadia Mono",Consolas,"SFMono-Regular",monospace;overflow-wrap:anywhere}
.re-hostkey-why,.re-hostkey-risk{margin:0;font-size:10px;line-height:1.6;color:var(--re-muted)}
.re-hostkey-risk{color:var(--re-danger)}
.re-hostkey-row{display:flex;flex-direction:column;gap:2px}
.re-hostkey-label{font-size:10px;line-height:12px;font-weight:600;letter-spacing:.12em;color:var(--re-faint)}
.re-hostkey-fp{display:block;box-sizing:border-box;padding:5px 7px;border:1px solid var(--re-line,#e6eaef);border-radius:5px;background:var(--re-panel);font-family:"Cascadia Mono",Consolas,"SFMono-Regular",monospace;font-size:10px;line-height:1.55;white-space:pre-wrap;word-break:break-all;overflow-wrap:anywhere;color:var(--re-text)}
.re-hostkey-fp[data-kind=known]{color:var(--re-muted)}
.re-hostkey .re-choice{white-space:normal;line-height:1.4}
/* 面板在内容区，不受底栏「首个按钮左移 9px」的规则影响。 */
.re-hostkey .re-btn{margin-left:0}
.re-hostkey-error{font-size:10px;line-height:1.5;color:var(--re-danger);overflow-wrap:anywhere}
.re-hostkey-actions{display:flex;align-items:center;gap:8px;justify-content:flex-end}
/* 正文/页脚左侧的文字按钮抵消自身 9px 左内边距，让文字与字段标签、正文同左缘。 */
.re-dialog-body .re-btn,.re-dialog-foot-left>.re-btn:first-child{margin-left:-9px}
/* 分组之间只加一条比字段底线深一档的 1px 通栏线：不加底色、圆角或阴影，首组顶部不加。
   节奏：上组内容 →16→ 线 1 →12→ 组名 12 →8→ 首字段。 */
.re-group+.re-group{margin-top:${GROUP_GAP}px;padding-top:${GROUP_RULE_GAP}px;border-top:1px solid var(--re-group-line,#d3dae3)}
/* 拖尾线已按 B 方案去掉：组名不再向右延伸细线，收口交给上方通栏线。 */
.re-group-head{display:flex;align-items:center;gap:8px;height:12px;margin:0 0 8px;font-size:10px;line-height:12px;font-weight:600;letter-spacing:.14em;color:var(--re-faint)}
/* 卡头右侧动作：贴右缘，不参与标题截断。 */
.re-group-action{margin-left:auto;display:flex;align-items:center;flex:none}
/* 可折叠组头：整行按钮，右侧朝向箭头；收起后组头不再保留 8px 下间距。 */
.re-group-toggle{display:flex;align-items:center;gap:8px;flex:1;min-width:0;height:100%;padding:0;border:0;background:transparent;color:inherit;font:inherit;letter-spacing:inherit;text-align:left;cursor:pointer}
.re-group-toggle:hover .re-group-chevron{color:var(--re-text)}
.re-group-summary{margin-left:auto;min-width:0;font-size:10px;font-weight:400;line-height:14px;letter-spacing:0;color:var(--re-faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.re-group-chevron{display:flex;align-items:center;flex:none;margin-left:auto;color:var(--re-faint)}
.re-group-summary+.re-group-chevron{margin-left:0}
.re-group-chevron svg{width:10px;height:10px;transform:rotate(-90deg)}
.re-group-toggle[aria-expanded=true] .re-group-chevron svg{transform:none}
.re-group[data-collapsed=true] .re-group-head{margin-bottom:0}
.re-row{display:grid;gap:${FIELD_ROW_GAP}px;align-items:start}
/* 分组内所有相邻子项统一 10px 间距：首个字段、整行字段与两列行之间不再出现 0 间距。 */
.re-group>*+*{margin-top:${FIELD_ROW_GAP}px}
/* 组名与首个字段按 8 收口：去掉首字段的 10，避免外边距合并把 8 吃成 10。 */
.re-group-head+*{margin-top:0}
.re-field{position:relative;min-width:0}
.re-field-label{display:flex;align-items:center;gap:4px;height:${FIELD_LABEL_HEIGHT}px;margin-bottom:${FIELD_LABEL_GAP}px;font-size:10px;line-height:${FIELD_LABEL_HEIGHT}px;color:var(--re-ghost);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.re-field-label svg{width:9px;height:9px;flex:none}
.re-field-optional{font-size:9px;color:var(--re-faint);letter-spacing:.03em}
.re-ctl{display:flex;align-items:center;gap:5px;height:${CONTROL_HEIGHT}px;box-sizing:border-box;padding:0 7px;border:1px solid var(--re-field-line,#dfe5ec);border-radius:5px;font-size:12px;line-height:${CONTROL_HEIGHT}px;color:var(--re-text)}
.re-ctl:hover{border-color:var(--re-border)}
.re-ctl:focus-within{border-color:var(--re-accent);box-shadow:inset 0 0 0 1px var(--re-accent)}
.re-ctl[data-invalid]{border-color:color-mix(in srgb,var(--re-danger-text) 62%,var(--re-border));box-shadow:inset 0 0 0 1px var(--re-danger-text)}
.re-ctl input{flex:1 1 auto;width:100%;min-width:0;border:0;outline:0;background:transparent;padding:0;font-size:inherit;font-weight:inherit;line-height:inherit;color:inherit}
.re-ctl input::placeholder{color:var(--re-faint)}
.re-ctl input:disabled{color:var(--re-muted)}
/* 未登录时字段整体降一档：边框变浅、文字降到 faint（只作用于 460 浮动壳，396 弹窗不变）。 */
.re-dialog[data-shell=floating] .re-ctl[data-disabled]{border-color:var(--re-border-soft,#e9edf2)}
.re-dialog[data-shell=floating] .re-ctl[data-disabled] input{color:var(--re-faint)}
.re-port{flex:none;width:26px;text-align:left}
.re-suffix{flex:none;margin-left:auto;padding-left:8px;display:flex;align-items:center;font-size:10px;line-height:1;font-family:"Cascadia Mono",Consolas,"SFMono-Regular",monospace;color:var(--re-faint)}
.re-suffix input{width:26px;font-size:10px;font-family:inherit;color:inherit;text-align:left}
.re-icon-input{width:16px;height:16px;flex:none;display:grid;place-items:center;padding:0;border:0;border-radius:3px;background:transparent;color:var(--re-faint);cursor:pointer}
.re-icon-input:hover{color:var(--re-text)}
.re-fill{position:relative;display:flex;align-items:center;gap:5px;height:${CONTROL_HEIGHT}px;box-sizing:border-box;padding:0 7px;border:1px solid var(--re-field-line,#dfe5ec);border-radius:4px;background:var(--re-input);font-size:12px;color:var(--re-text)}
/* 触发器撑满整行：文字左对齐、右侧留出 9px 箭头，原生按钮外观全部清掉。 */
.re-select-trigger{flex:1 1 auto;display:flex;align-items:center;gap:5px;width:100%;min-width:0;height:100%;padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.re-select-trigger:disabled{color:var(--re-muted);cursor:default}
.re-select-value{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.re-fill svg{width:9px;height:9px;flex:none;color:var(--re-muted)}
.re-aux{display:flex;align-items:center;gap:3px;height:${FIELD_AUX_HEIGHT}px;font-size:10px;color:var(--re-faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.re-aux[data-error]{color:var(--re-danger)}
.re-aux svg{width:9px;height:9px;flex:none}
.re-field-meta{margin-left:auto;font-size:9px;color:var(--re-faint);letter-spacing:.02em}
.re-choice{display:inline-flex;align-items:center;gap:5px;min-width:0;font-size:12px;color:var(--re-muted);cursor:pointer;white-space:nowrap}
.re-choice[data-compact]{font-size:10px;gap:4px}
.re-choice[data-compact] .re-choice-hint{font-size:9px}
.re-choice input{appearance:none;-webkit-appearance:none;flex:none;width:11px;height:11px;margin:0;border-radius:50%;border:1px solid color-mix(in srgb,var(--re-muted) 55%,var(--re-border));background:transparent;cursor:pointer}
.re-choice input[type=checkbox]{width:12px;height:12px;border-radius:3px;position:relative}
.re-choice input:checked{border-color:var(--re-ink);background:var(--re-ink)}
.re-choice input[type=radio]:checked{background:radial-gradient(circle,var(--re-ink) 0 2.5px,transparent 2.6px);border-color:var(--re-ink)}
.re-choice input[type=checkbox]:checked::after{content:"";position:absolute;left:3px;top:1px;width:4px;height:7px;border:solid var(--re-on-ink);border-width:0 1.5px 1.5px 0;transform:rotate(45deg)}
.re-choice input:disabled{cursor:default;opacity:.45}
.re-choice:has(input:checked){color:var(--re-text)}
.re-choice:has(input:disabled){cursor:default}
.re-choice-hint{flex:0 1 auto;min-width:0;font-size:9px;color:var(--re-faint);margin-left:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.re-choices{display:flex;align-items:center;gap:14px;height:27px;min-width:0;flex-wrap:wrap}
/* 统一「新建连接」弹窗首行的类型单选行：图标 + 文字横向排列，超长省略。 */
.re-type-row{display:flex;align-items:center;gap:18px;height:27px;min-width:0;margin-bottom:2px}
.re-type-row .re-choice svg{width:14px;height:14px;flex:none;color:var(--re-muted)}
.re-type-row .re-choice:has(input:checked) svg{color:var(--re-text)}
.re-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:26px;padding:0 9px;border:0;border-radius:4px;background:transparent;color:var(--re-muted);font-size:11px;font-weight:400;line-height:11px;letter-spacing:.01em;white-space:nowrap;cursor:pointer}
.re-btn:hover:not(:disabled){color:var(--re-text);background:var(--re-hover)}
.re-btn:disabled{color:var(--re-faint);cursor:default}
.re-btn-solid{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:28px;padding:0 12px;border:0;border-radius:4px;background:var(--re-ink);color:var(--re-on-ink);font-size:11px;font-weight:500;line-height:11px;letter-spacing:.01em;white-space:nowrap;cursor:pointer}
.re-btn-solid:hover:not(:disabled){background:var(--re-ink-hover);color:var(--re-on-ink)}
.re-btn-solid:disabled{background:color-mix(in srgb,var(--re-text) 11%,var(--re-panel));color:var(--re-faint);font-weight:400;cursor:default}
.re-dialog button:focus-visible,.re-menu button:focus-visible{outline:2px solid var(--re-accent);outline-offset:1px}
/* 下拉本身 outline:0，焦点框画在外层容器：边框换 accent 色，不叠加内描边、不改变高度。 */
.re-fill:has(.re-select-trigger:focus-visible){border-color:var(--re-accent)}
.re-fill .re-select-trigger:focus-visible{outline:0}
/* 单选/复选的外观被重置，浏览器默认焦点框随之消失，显式补 2px accent 外描边。 */
.re-choice input:focus-visible{outline:2px solid var(--re-accent);outline-offset:2px}
.re-spin{width:11px;height:11px;flex:none;color:var(--re-accent);animation:re-spin .9s linear infinite}
@keyframes re-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.re-spin{animation-duration:2.4s}}
.re-menu{position:absolute;z-index:40;box-sizing:border-box;padding:${MENU_PADDING_Y}px 0;background:var(--re-panel);color:var(--re-text);border:${MENU_BORDER}px solid var(--re-border);border-radius:5px;box-shadow:0 8px 20px rgba(16,24,40,.08);overscroll-behavior:contain}
.re-menu-head{display:flex;align-items:center;height:${MENU_HEAD_HEIGHT}px;padding:0 10px;margin-bottom:1px;font-size:11px;font-weight:400;letter-spacing:.08em;color:var(--re-faint);border-bottom:1px solid var(--re-line,#e6eaef)}
.re-menu-item{position:relative;display:flex;align-items:center;gap:8px;width:100%;height:${MENU_ITEM_HEIGHT}px;padding:0 10px;border:0;background:transparent;color:var(--re-text);font-size:12px;line-height:12px;text-align:left;white-space:nowrap;cursor:pointer}
.re-menu-item svg{width:14px;height:14px;flex:none;color:var(--re-muted)}
.re-menu-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.re-menu-hint{font-size:9px;color:var(--re-faint-2);letter-spacing:.02em}
.re-menu-item:hover svg,.re-menu-item:focus-visible svg{color:var(--re-text)}
.re-menu-item:hover .re-menu-label,.re-menu-item:focus-visible .re-menu-label{font-weight:500}
.re-menu-item:hover::before,.re-menu-item:focus-visible::before{content:"";position:absolute;left:2px;top:5px;bottom:5px;width:2px;border-radius:1px;background:var(--re-ink)}
.re-opt{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 8px;width:100%;box-sizing:border-box;padding:6px 8px;border:0;border-radius:5px;background:transparent;color:var(--re-text);font-size:12px;text-align:left;cursor:pointer}
.re-opt:hover:not(:disabled){background:var(--re-hover)}
.re-opt[data-active="true"]{background:var(--re-hover)}
.re-opt[aria-selected=true]{background:color-mix(in srgb,var(--re-accent) 10%,var(--re-panel));box-shadow:inset 2px 0 var(--re-ink)}
.re-opt:disabled{cursor:default}
.re-opt-name{display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.re-opt-meta{grid-column:1;font-size:10px;color:var(--re-faint);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.re-opt-tag{grid-column:2;grid-row:1/3;align-self:center;font-size:10px;color:var(--re-muted)}
/* 资源级联下拉：fixed 浮层脱离内容区滚动与高度计算，不会被内容区裁切；限高由 menuPlacement 给。 */
.re-res-pop{position:fixed;z-index:40;box-sizing:border-box;display:grid;gap:2px;padding:4px;overflow-y:auto;overscroll-behavior:contain;border:1px solid var(--re-border);border-radius:8px;background:var(--re-panel);box-shadow:var(--re-dialog-shadow)}
.re-res-empty{padding:6px 8px;font-size:10px;color:var(--re-faint)}
.re-dot{width:5px;height:5px;flex:none;border-radius:50%;background:var(--re-faint)}
.re-dot[data-on]{background:var(--re-ok)}
.re-brand{display:flex;align-items:center;gap:7px;margin-bottom:8px}
.re-brand-icon{display:grid;place-items:center;width:18px;height:18px;flex:none;color:var(--re-muted)}
.re-brand-icon svg{width:14px;height:14px}
.re-brand-name{font-size:12px;font-weight:500;line-height:14px}
.re-brand-sub{font-size:10px;line-height:12px;color:var(--re-faint);margin-top:1px}
.re-kv{display:grid;grid-template-columns:56px minmax(0,1fr) auto;align-items:center;gap:8px;min-height:23px;font-size:12px}
.re-kv-key{font-size:11px;color:var(--re-ghost)}
.re-kv-value{display:flex;align-items:center;gap:5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.re-kv-side{display:flex;align-items:center;gap:6px;font-size:10px;color:var(--re-faint);white-space:nowrap}
.re-kv-dot{width:5px;height:5px;flex:none;border-radius:50%;background:var(--re-muted)}
.re-kv-dot[data-on="true"]{background:var(--re-ink)}
.re-link{height:auto;padding:0;border:0;background:transparent;color:var(--re-faint);font-size:11px;line-height:1;cursor:pointer}
.re-link:hover:not(:disabled){color:var(--re-text)}
.re-link:disabled{color:var(--re-faint);cursor:default}
.re-menu-item[data-active="true"]{background:var(--re-hover)}
/* 自绘下拉浮层：沿用 .re-menu 的几何与 token，圆角、阴影向浮动壳看齐；选中项 accent 浅底 + 左墨条。 */
.re-select-menu{border-radius:8px;box-shadow:var(--re-dialog-shadow)}
.re-menu-item[aria-selected=true]{background:color-mix(in srgb,var(--re-accent) 10%,var(--re-panel))}
.re-menu-item[aria-selected=true]::before{content:"";position:absolute;left:2px;top:5px;bottom:5px;width:2px;border-radius:1px;background:var(--re-ink)}
/* ===== 浮动壳尺寸覆盖：只作用于 460px 浮动壳（SSH / Docker / FinOS） =====
   分组不再用卡片：与基础壳共用「16 / 1 / 12」分界线节奏，内容区净宽回到 430。 */
.re-dialog[data-shell=floating] .re-dialog-head{height:${DIALOG_TITLE_HEIGHT_FLOATING}px;padding:0 8px 0 14px;border-bottom:0}
.re-dialog[data-shell=floating] .re-dialog-title{font-size:14px;font-weight:600;line-height:20px;letter-spacing:0}
.re-dialog[data-shell=floating] .re-dialog-body{padding:14px 14px 20px}
.re-dialog[data-shell=floating] .re-dialog-foot{height:${DIALOG_FOOTER_HEIGHT_FLOATING}px;border-top:0}
/* 底部渐隐 16px，靠上 32% 保持实色再淡出；横向避开 6px 滚动条。 */
.re-dialog[data-shell=floating] .re-dialog-fade{height:${DIALOG_FADE_HEIGHT_FLOATING}px}
.re-dialog[data-shell=floating] .re-dialog-fade[data-edge=bottom]{background:linear-gradient(to top,var(--re-panel) 32%,transparent)}
.re-dialog[data-shell=floating] .re-dialog-fade[data-edge=top]{background:linear-gradient(to bottom,var(--re-panel) 32%,transparent)}
.re-dialog[data-shell=floating] .re-group-head{height:18px;margin:0 0 ${CARD_TITLE_GAP}px;font-size:13px;line-height:18px;font-weight:600;letter-spacing:0;color:var(--re-text)}
/* 浮动壳里收起态同样去掉标题下间距：收起后只剩组头 18 + 上方 12 内边距 + 1px 分界线。 */
.re-dialog[data-shell=floating] .re-group[data-collapsed=true] .re-group-head{margin-bottom:0}
/* 组内字段 14；组标题后的首字段仍按 8 收口，避免被 14 顶开。 */
.re-dialog[data-shell=floating] .re-group>*+*{margin-top:${FIELD_ROW_GAP_CARD}px}
.re-dialog[data-shell=floating] .re-group-head+*{margin-top:0}
.re-dialog[data-shell=floating] .re-field-label{height:16px;margin-bottom:${FIELD_LABEL_GAP_CARD}px;font-size:12px;line-height:16px;font-weight:500;color:var(--re-muted)}
.re-dialog[data-shell=floating] .re-field-optional,.re-dialog[data-shell=floating] .re-field-meta{font-size:10px;line-height:16px}
.re-dialog[data-shell=floating] .re-ctl{height:${CONTROL_HEIGHT_CARD}px;line-height:16px;font-size:12px}
.re-dialog[data-shell=floating] .re-fill{height:${CONTROL_HEIGHT_CARD}px;font-size:12px}
.re-dialog[data-shell=floating] .re-choices{height:${CONTROL_HEIGHT_CARD}px;gap:18px}
.re-dialog[data-shell=floating] .re-choice{font-size:12px}
.re-dialog[data-shell=floating] .re-choice[data-compact]{font-size:11px}
.re-dialog[data-shell=floating] .re-choice input{width:12px;height:12px}
.re-dialog[data-shell=floating] .re-choice input[type=checkbox]{width:14px;height:14px}
.re-dialog[data-shell=floating] .re-aux{height:15px;margin-top:6px;font-size:11px;line-height:15px}
/* 四类按钮统一 6px 圆角与 16 行高：主按钮、次按钮、测试连接（tonal）、危险/文字按钮（共用 .re-btn）。 */
.re-dialog[data-shell=floating] .re-btn,.re-dialog[data-shell=floating] .re-btn-solid{border-radius:6px;line-height:16px}
/* 测试连接：accent 与面板的浅混合底，层级低于实心主按钮、高于纯文字。 */
.re-btn-tonal{background:var(--re-tonal-bg);color:var(--re-text)}
.re-btn-tonal:hover:not(:disabled){background:var(--re-tonal-hover);color:var(--re-text)}
.re-btn-tonal:active:not(:disabled){background:var(--re-tonal-active);color:var(--re-text)}
.re-btn-tonal:disabled{background:var(--re-tonal-bg);color:var(--re-faint)}
/* 危险主按钮：浮壳下仍保留危险色底与文字，不退回中性实心。 */
.re-btn-danger{background:var(--re-danger-bg);color:var(--re-danger-text)}
.re-btn-danger:hover:not(:disabled){background:color-mix(in srgb,var(--re-danger-text) 14%,var(--re-danger-bg));color:var(--re-danger-text)}
.re-btn-danger:disabled{background:var(--re-danger-bg);color:var(--re-danger-text);opacity:.55;cursor:default}
/* ===== FinOS 连接状态条（三态）：20 高单行，只放状态 / 身份 / 右端动作，下距 10 =====
   颜色不是唯一表达：每态都带状态词；等待授权用静态 2px 空心琥珀环，不加 animation/transition。 */
.re-status-bar{display:flex;align-items:center;gap:6px;height:20px;min-width:0;margin-bottom:10px;font-size:12px;line-height:20px;color:var(--re-text)}
.re-status-dot{width:6px;height:6px;flex:none;box-sizing:border-box;border-radius:50%;background:var(--re-muted)}
.re-status-bar[data-state=pending] .re-status-dot{width:8px;height:8px;background:transparent;border:2px solid var(--re-warn)}
.re-status-bar[data-state=ok] .re-status-dot{background:var(--re-ok)}
.re-status-word{flex:none;font-weight:500;color:var(--re-text)}
.re-status-who{min-width:0;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--re-muted)}
.re-status-who::before{content:"· ";color:var(--re-faint)}
.re-status-actions{margin-left:auto;display:flex;align-items:center;gap:10px;flex:none}
.re-status-action{padding:0;border:0;background:transparent;font:inherit;font-size:11px;font-weight:500;line-height:16px;color:var(--re-accent);cursor:pointer}
.re-status-action[data-tone=danger]{color:var(--re-danger-text)}
.re-status-action:disabled{color:var(--re-faint);cursor:default}
.re-card-action{padding:0;border:0;background:transparent;font-size:11px;font-weight:500;line-height:18px;color:var(--re-accent);cursor:pointer}
.re-card-action:disabled{color:var(--re-faint);cursor:default}
/* ===== FinOS 固定槽：资源状态提示与接口验证详情各占固定高度，互不推动 =====
   状态区只替换文案 / 重试入口，内容变化不改高度；验证详情常驻展开，无报告时保留占位。 */
.re-finos-status{display:flex;align-items:center;gap:8px;height:22px;flex:none;margin-top:2px;overflow:hidden}
.re-finos-status[data-empty=true]{visibility:hidden}
.re-finos-status-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px;line-height:1.5;color:var(--re-faint)}
.re-finos-status .re-link{flex:none}
.re-verify{display:flex;flex-direction:column;gap:2px;flex:none;margin-top:2px}
.re-verify-head{display:flex;align-items:center;gap:8px;min-width:0;height:18px}
.re-verify-title{flex:none;font-size:10px;line-height:12px;font-weight:600;letter-spacing:.14em;color:var(--re-faint)}
.re-verify-copied{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px;line-height:1.5;color:var(--re-faint);text-align:right}
.re-verify-head .re-link{flex:none;margin-left:auto}
.re-verify-pre{height:46px;margin:0;overflow:auto;box-sizing:border-box;padding:5px 7px;border:1px solid var(--re-line,#e6eaef);border-radius:5px;background:var(--re-panel);font-family:"Cascadia Mono",Consolas,"SFMono-Regular",monospace;font-size:10px;line-height:1.45;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--re-muted)}
.re-verify[data-empty=true] .re-verify-pre{color:var(--re-faint)}
`

/**
 * 弹窗高度上限：可用高度（视窗减上下边距）内，大屏最多占视窗 80%，小屏至少争取 560。
 * 结果永远不超过可用高度，窗口很矮时按可用高度收缩，不会超出视窗。
 */
export function dialogMaxHeight(windowHeight: number, preferred: number): number {
  if (!Number.isFinite(windowHeight) || windowHeight <= 0) return preferred
  const room = Math.max(0, windowHeight - DIALOG_VIEWPORT_MARGIN * 2)
  return Math.min(room, Math.max(preferred, Math.round(windowHeight * 0.8)))
}

/**
 * 内容驱动上限：只扣掉视窗上下边距，内容多高弹窗就多高（由 CSS 只设 max-height 收口）。
 * 只有内容确实比屏幕高时才滚；视窗未知（SSR）时回退到原偏好，避免生成 0 高弹窗。
 */
export function dialogFitHeight(windowHeight: number, fallback: number): number {
  if (!Number.isFinite(windowHeight) || windowHeight <= 0) return fallback
  return Math.max(0, windowHeight - DIALOG_VIEWPORT_MARGIN * 2)
}

/** 跟随视窗高度变化的上限；fit 为 true 时按内容驱动（仅 FinOS）。 */
export function useDialogMaxHeight(preferred: number, fit = false): number {
  const read = () => typeof window === 'undefined'
    ? preferred
    : fit ? dialogFitHeight(window.innerHeight, preferred) : dialogMaxHeight(window.innerHeight, preferred)
  const [height, setHeight] = React.useState(read)
  React.useEffect(() => {
    const sync = () => setHeight(read())
    sync()
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [preferred, fit])
  return height
}

/**
 * 回车提交：输入法组词中的回车（isComposing 或 keyCode 229）只用于选词，
 * 不能触发连接/测试，否则中文输入法选词会直接发起连接。
 */
export function submitOnEnter(event: Pick<React.KeyboardEvent, 'key' | 'keyCode' | 'nativeEvent' | 'preventDefault'>, enabled: boolean, submit: () => void): boolean {
  if (event.key !== 'Enter' || !enabled || event.nativeEvent.isComposing || event.keyCode === 229) return false
  event.preventDefault()
  submit()
  return true
}

export interface ScrollEdges { top: boolean; bottom: boolean }

/** 只有确实被遮挡的一侧才显示渐隐；滚到端点即撤掉，内容不足一屏时两侧都没有。 */
export function scrollEdges(scrollTop: number, scrollHeight: number, clientHeight: number): ScrollEdges {
  const max = Math.max(0, scrollHeight - clientHeight)
  return { top: scrollTop > 1, bottom: scrollTop < max - 1 }
}
