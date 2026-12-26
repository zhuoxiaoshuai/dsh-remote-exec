/**
 * 插件聊天框的自包含样式与幂等注入。
 *
 * 样式随聊天组件打包，首次接入时注入一份 <style>；配色优先继承宿主 --dsw-alias-* 主题令牌，
 * 缺失时回落内置亮/暗默认值。宿主插件可在自己的容器或主题作用域内覆盖 --plugin-chat-* 变量换肤，
 * 无需依赖任何外部样式表或私有 token。
 */
export const PLUGIN_CHAT_CSS = `
:where(.plugin-chat-panel,.plugin-chat-dock){
--plugin-chat-border-width:1px;--plugin-chat-radius-control:6px;--plugin-chat-radius-panel:8px;
--plugin-chat-panel:var(--dsw-alias-bg-layer-1,#FFFFFF);
--plugin-chat-surface:var(--dsw-alias-bg-layer-1,#FBFCFE);
--plugin-chat-text:var(--dsw-alias-label-primary,#1B242E);
--plugin-chat-muted:var(--dsw-alias-label-secondary,#55616E);
--plugin-chat-placeholder:var(--dsw-alias-label-tertiary,#66727F);
--plugin-chat-line:var(--dsw-alias-border-l2,#E2E8EF);
--plugin-chat-line-strong:var(--dsw-alias-border-l3,#C9D4DF);
--plugin-chat-nav:var(--dsw-alias-bg-module-platform,#EEF2F7);
--plugin-chat-hover:var(--dsw-alias-interactive-bg-hover,#F1F5FA);
--plugin-chat-accent:var(--dsw-alias-state-business-primary,#2563EB);
--plugin-chat-on-accent:var(--dsw-alias-label-on-color,#FFFFFF);
--plugin-chat-tint:#E7EFFC;--plugin-chat-accent-hover:#1D4ED8;--plugin-chat-error:#B42318;--plugin-chat-error-tint:#FBE9E7;--plugin-chat-error-line:#F1B5AD;--plugin-chat-shadow-soft:0 1px 2px #0F172A10;--plugin-chat-shadow-menu:0 2px 6px #0F172A12,0 14px 36px #0F172A24;--plugin-chat-backdrop:var(--dsw-alias-bg-mask-1,#28354638);
--plugin-chat-font:var(--dsw-font-family,Inter,-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei UI","Microsoft YaHei",sans-serif);
}
:where(body[data-ds-dark-theme],html.dark,html[data-theme=dark]) :where(.plugin-chat-panel,.plugin-chat-dock){
--plugin-chat-panel:var(--dsw-alias-bg-layer-1,#1D222A);
--plugin-chat-surface:var(--dsw-alias-bg-layer-1,#1D222A);
--plugin-chat-text:var(--dsw-alias-label-primary,#F3F6FA);
--plugin-chat-muted:var(--dsw-alias-label-secondary,#B7C1CD);
--plugin-chat-placeholder:var(--dsw-alias-label-tertiary,#8A96A3);
--plugin-chat-line:var(--dsw-alias-border-l2,#333B45);
--plugin-chat-line-strong:var(--dsw-alias-border-l3,#4A5460);
--plugin-chat-nav:var(--dsw-alias-bg-module-platform,#222831);
--plugin-chat-hover:var(--dsw-alias-interactive-bg-hover,#2A313B);
--plugin-chat-accent:var(--dsw-alias-state-business-primary,#6BAAFF);
--plugin-chat-on-accent:var(--dsw-alias-label-on-color,#131820);
--plugin-chat-tint:#25344A;--plugin-chat-accent-hover:#8CBEFF;--plugin-chat-error:#FFB4A9;--plugin-chat-error-tint:#452828;--plugin-chat-error-line:#7A4038;--plugin-chat-shadow-soft:0 1px 2px #00000038;--plugin-chat-shadow-menu:0 2px 8px #00000040,0 16px 40px #00000073;--plugin-chat-backdrop:var(--dsw-alias-bg-mask-1,#03060B80);
}
.plugin-chat-panel{flex:1;min-width:0;min-height:0;height:100%;display:flex;flex-direction:column;overflow:hidden;background:var(--plugin-chat-panel);color:var(--plugin-chat-text);font:12px/1.5 var(--plugin-chat-font);container-type:inline-size;container-name:plugin-chat-panel}
/* 助手面板内的输入条只保留宿主原生输入能力：隐藏其它插件注册到输入条左右工具栏的扩展入口（如终端、API），避免跨插件控件混入。 */
.plugin-chat-panel [data-slot="conversation.input.left"]>[data-slot-item],.plugin-chat-panel [data-slot="conversation.input.right"]>[data-slot-item]{display:none!important}
.plugin-chat-head{flex:none;height:42px;display:flex;align-items:center;gap:7px;min-width:0;padding:0 10px 0 12px;border-bottom:var(--plugin-chat-border-width) solid var(--plugin-chat-line);background:var(--plugin-chat-panel)}
.plugin-chat-head-icon{flex:none;width:22px;height:22px;display:grid;place-items:center;border-radius:var(--plugin-chat-radius-control);background:var(--plugin-chat-tint);color:var(--plugin-chat-accent)}
.plugin-chat-title{flex:none;font-size:13px;font-weight:700;letter-spacing:-.005em;color:var(--plugin-chat-text)}
.plugin-chat-chip{display:inline-flex;align-items:center;height:18px;padding:0 8px;border:var(--plugin-chat-border-width) solid var(--plugin-chat-line);border-radius:999px;background:var(--plugin-chat-nav);color:var(--plugin-chat-muted);font-size:11px;line-height:16px;white-space:nowrap}
.plugin-chat-head-actions{flex:none;margin-left:auto;display:flex;align-items:center;gap:6px;min-width:0}
.plugin-chat-panel .plugin-chat-new,.plugin-chat-panel .plugin-chat-head-btn{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:5px;height:26px;padding:0 9px;border:var(--plugin-chat-border-width) solid var(--plugin-chat-line);border-radius:var(--plugin-chat-radius-control);background:var(--plugin-chat-panel);color:var(--plugin-chat-text);font-size:12px;line-height:1;box-shadow:var(--plugin-chat-shadow-soft)}
.plugin-chat-panel .plugin-chat-new svg,.plugin-chat-panel .plugin-chat-head-btn svg{color:var(--plugin-chat-muted)}
.plugin-chat-panel .plugin-chat-new:hover:not(:disabled),.plugin-chat-panel .plugin-chat-head-btn:hover:not(:disabled){background:var(--plugin-chat-hover);border-color:var(--plugin-chat-line-strong)}
.plugin-chat-panel .plugin-chat-new:disabled,.plugin-chat-panel .plugin-chat-head-btn:disabled{opacity:.55;cursor:default}
.plugin-chat-error-bar{flex:none;display:flex;align-items:center;gap:8px;min-width:0;padding:6px 12px;border-bottom:var(--plugin-chat-border-width) solid var(--plugin-chat-error-line);background:var(--plugin-chat-error-tint);color:var(--plugin-chat-error);font-size:12px;line-height:1.4}
.plugin-chat-error-bar>span{flex:1;min-width:0;overflow-wrap:anywhere}
.plugin-chat-panel .plugin-chat-error-bar>button{flex:none;height:22px;padding:0 8px;border:var(--plugin-chat-border-width) solid currentColor;border-radius:var(--plugin-chat-radius-control);background:var(--plugin-chat-panel);color:var(--plugin-chat-error);font-size:12px;line-height:1}
.plugin-chat-body{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.plugin-chat-conversation{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.plugin-chat-conversation>*{flex:1;min-width:0;min-height:0;width:100%}
.plugin-chat-loading{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px 16px;color:var(--plugin-chat-muted);font-size:12px}
.plugin-chat-spinner{width:18px;height:18px;border:2px solid var(--plugin-chat-line);border-top-color:var(--plugin-chat-accent);border-radius:50%;animation:plugin-chat-spin .8s linear infinite}
@keyframes plugin-chat-spin{to{transform:rotate(360deg)}}
.plugin-chat-state{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:24px 22px;text-align:center}
.plugin-chat-state-icon{width:36px;height:36px;display:grid;place-items:center;margin-bottom:4px;border-radius:10px;background:var(--plugin-chat-nav);color:var(--plugin-chat-muted)}
.plugin-chat-state>strong{font-size:13px;font-weight:700;color:var(--plugin-chat-text)}
.plugin-chat-state>p{margin:0;font-size:12px;line-height:1.6;color:var(--plugin-chat-muted);overflow-wrap:anywhere}
.plugin-chat-state-actions{display:flex;align-items:center;gap:10px;margin-top:8px}
.plugin-chat-panel .plugin-chat-state-btn{margin-top:8px;height:28px;padding:0 14px;border:var(--plugin-chat-border-width) solid var(--plugin-chat-accent);border-radius:var(--plugin-chat-radius-control);background:var(--plugin-chat-accent);color:var(--plugin-chat-on-accent);font-size:12px;line-height:1}
.plugin-chat-panel .plugin-chat-state-btn:hover:not(:disabled){background:var(--plugin-chat-accent-hover);border-color:var(--plugin-chat-accent-hover)}
.plugin-chat-panel .plugin-chat-state-btn:disabled{opacity:.55;cursor:default}
.plugin-chat-state-actions .plugin-chat-state-btn{margin-top:0}
.plugin-chat-panel .plugin-chat-state-link{height:28px;padding:0 6px;border:0;background:transparent;color:var(--plugin-chat-muted);font-size:12px}
.plugin-chat-panel .plugin-chat-state-link:hover{color:var(--plugin-chat-text)}
.plugin-chat-home{flex:1;min-width:0;min-height:0;overflow:auto;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:0 18px 12px}
.plugin-chat-home-inner{width:100%;max-width:416px;display:flex;flex-direction:column;align-items:center}
.plugin-chat-hero-icon{width:42px;height:42px;display:grid;place-items:center;border:var(--plugin-chat-border-width) solid color-mix(in srgb,var(--plugin-chat-accent) 22%,var(--plugin-chat-line));border-radius:12px;background:color-mix(in srgb,var(--plugin-chat-accent) 10%,var(--plugin-chat-panel));color:var(--plugin-chat-accent);box-shadow:var(--plugin-chat-shadow-soft)}
.plugin-chat-panel .plugin-chat-home h2{margin:13px 0 5px;font-size:17px;line-height:1.4;font-weight:700;letter-spacing:-.01em;color:var(--plugin-chat-text);text-align:center}
.plugin-chat-panel .plugin-chat-home p{margin:0;font-size:12px;line-height:1.6;color:var(--plugin-chat-muted);text-align:center}
.plugin-chat-suggests{margin-top:20px;width:100%;display:flex;flex-direction:column;gap:7px}
.plugin-chat-panel .plugin-chat-suggest{width:100%;height:40px;display:flex;align-items:center;justify-content:flex-start;gap:9px;min-width:0;padding:0 10px;border:var(--plugin-chat-border-width) solid var(--plugin-chat-line);border-radius:var(--plugin-chat-radius-panel);background:var(--plugin-chat-panel);color:var(--plugin-chat-text);font-size:12.5px;line-height:1.3;text-align:left;box-shadow:var(--plugin-chat-shadow-soft)}
.plugin-chat-panel .plugin-chat-suggest:hover{background:var(--plugin-chat-hover);border-color:var(--plugin-chat-line-strong)}
.plugin-chat-suggest-icon{flex:none;width:24px;height:24px;display:grid;place-items:center;border-radius:var(--plugin-chat-radius-control);background:var(--plugin-chat-nav);color:var(--plugin-chat-accent)}
.plugin-chat-suggest-text{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.plugin-chat-suggest-arrow{flex:none;color:var(--plugin-chat-placeholder)}
.plugin-chat-dock{position:relative;flex:1;min-width:0;min-height:0;height:100%;display:flex;flex-direction:row;overflow:hidden;background:var(--plugin-chat-panel);color:var(--plugin-chat-text);font:12px/1.5 var(--plugin-chat-font)}
.plugin-chat-dock-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.plugin-chat-dock-side{flex:none;min-height:0;display:flex;flex-direction:row;overflow:hidden;position:relative}
.plugin-chat-dock-side.is-compact{position:absolute;inset:0 0 0 auto;z-index:41;max-width:calc(100% - 24px);background:var(--plugin-chat-panel);box-shadow:var(--plugin-chat-shadow-menu)}
.plugin-chat-dock-side.is-compact.is-rail{box-shadow:none;background:transparent}
.plugin-chat-dock-panel{min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden;background:var(--plugin-chat-panel);border-left:var(--plugin-chat-border-width) solid var(--plugin-chat-line)}
.plugin-chat-dock-body{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.plugin-chat-dock-resizer{width:7px;flex:none;cursor:col-resize;background:var(--plugin-chat-nav);border-left:var(--plugin-chat-border-width) solid var(--plugin-chat-line);border-right:var(--plugin-chat-border-width) solid var(--plugin-chat-line);touch-action:none}
.plugin-chat-dock-resizer:hover{background:var(--plugin-chat-hover)}
.plugin-chat-dock-backdrop{position:absolute;inset:0;z-index:40;background:var(--plugin-chat-backdrop)}
.plugin-chat-rail{flex:none;width:40px;align-self:stretch;display:flex;flex-direction:column;align-items:center;gap:2px;padding:4px 0;border-left:var(--plugin-chat-border-width) solid var(--plugin-chat-line);background:var(--plugin-chat-nav)}
.plugin-chat-rail-btn{width:26px;height:24px;display:flex;align-items:center;justify-content:center;border:0;border-radius:var(--plugin-chat-radius-control);background:transparent;color:var(--plugin-chat-muted);cursor:pointer;flex:none}
.plugin-chat-rail-btn:hover{background:var(--plugin-chat-hover);color:var(--plugin-chat-text)}
.plugin-chat-rail-btn.is-active{background:var(--plugin-chat-tint);color:var(--plugin-chat-accent)}
.plugin-chat-rail-sep{width:18px;height:1px;background:var(--plugin-chat-line);margin:2px 0;flex:none}
.plugin-chat-entry{flex:none;display:inline-flex;align-items:center;gap:4px;height:26px;padding:0 8px;border:1px solid transparent;border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:12px;line-height:1;white-space:nowrap;cursor:pointer}
.plugin-chat-entry:hover{background:color-mix(in srgb,currentColor 8%,transparent)}
.plugin-chat-entry svg{flex:none;opacity:.78}
.assistant-memory-backdrop{position:fixed;inset:0;z-index:1000;display:grid;place-items:center;padding:16px;background:var(--plugin-chat-backdrop)}
.assistant-memory-dialog{width:min(440px,100%);max-height:min(560px,calc(100vh - 32px));display:flex;flex-direction:column;min-width:0;border:var(--plugin-chat-border-width) solid var(--plugin-chat-line-strong);border-radius:var(--plugin-chat-radius-panel);background:var(--plugin-chat-panel);color:var(--plugin-chat-text);box-shadow:var(--plugin-chat-shadow-menu);overflow:hidden}
.assistant-memory-head{flex:none;display:flex;align-items:center;gap:8px;min-width:0;padding:10px 12px;border-bottom:var(--plugin-chat-border-width) solid var(--plugin-chat-line)}
.assistant-memory-title-wrap{flex:1;min-width:0;display:flex;align-items:center;gap:7px}
.assistant-memory-title-icon{flex:none;width:22px;height:22px;display:grid;place-items:center;border-radius:var(--plugin-chat-radius-control);background:var(--plugin-chat-tint);color:var(--plugin-chat-accent)}
.assistant-memory-head h3{margin:0;font-size:13px;font-weight:700;letter-spacing:-.005em;color:var(--plugin-chat-text)}
.assistant-memory-head-actions{flex:none;display:flex;align-items:center;gap:5px}
.assistant-memory-clear{height:24px;padding:0 8px;border:var(--plugin-chat-border-width) solid var(--plugin-chat-line);border-radius:var(--plugin-chat-radius-control);background:var(--plugin-chat-panel);color:var(--plugin-chat-muted);font-size:11px;line-height:1;white-space:nowrap}
.assistant-memory-clear:hover:not(:disabled){background:var(--plugin-chat-hover);border-color:var(--plugin-chat-line-strong);color:var(--plugin-chat-text)}
.assistant-memory-clear:disabled{opacity:.5;cursor:default}
.assistant-memory-clear-confirm{color:var(--plugin-chat-error);border-color:var(--plugin-chat-error-line);background:var(--plugin-chat-error-tint)}
.assistant-memory-clear-confirm:hover:not(:disabled){background:var(--plugin-chat-error-tint);border-color:var(--plugin-chat-error);color:var(--plugin-chat-error)}
.assistant-memory-close{width:24px;height:24px;display:grid;place-items:center;padding:0;border:0;border-radius:var(--plugin-chat-radius-control);background:transparent;color:var(--plugin-chat-muted)}
.assistant-memory-close:hover{background:var(--plugin-chat-hover);color:var(--plugin-chat-text)}
.assistant-memory-body{flex:1;min-height:72px;overflow:auto;padding:10px 12px 12px}
.assistant-memory-error{display:flex;align-items:center;gap:8px;margin-bottom:8px;padding:6px 8px;border:var(--plugin-chat-border-width) solid var(--plugin-chat-error-line);border-radius:var(--plugin-chat-radius-control);background:var(--plugin-chat-error-tint);color:var(--plugin-chat-error);font-size:11.5px;line-height:1.45}
.assistant-memory-error>span{flex:1;min-width:0;overflow-wrap:anywhere}
.assistant-memory-error>button{flex:none;height:22px;padding:0 8px;border:var(--plugin-chat-border-width) solid currentColor;border-radius:var(--plugin-chat-radius-control);background:var(--plugin-chat-panel);color:var(--plugin-chat-error);font-size:11px;line-height:1}
.assistant-memory-state{padding:26px 0;text-align:center;color:var(--plugin-chat-muted);font-size:12px}
.assistant-memory-empty{padding:30px 0;text-align:center;color:var(--plugin-chat-muted);font-size:12px}
.assistant-memory-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.assistant-memory-item{padding:9px 10px;border:var(--plugin-chat-border-width) solid var(--plugin-chat-line);border-radius:var(--plugin-chat-radius-panel);background:var(--plugin-chat-surface)}
.assistant-memory-item-head{display:flex;align-items:center;gap:6px;min-width:0}
.assistant-memory-key{flex:none;max-width:58%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--plugin-chat-accent);font:600 11px/1.4 var(--plugin-chat-font)}
.assistant-memory-time{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--plugin-chat-muted);font-size:11px}
.assistant-memory-delete{flex:none;width:22px;height:22px;display:grid;place-items:center;padding:0;border:0;border-radius:var(--plugin-chat-radius-control);background:transparent;color:var(--plugin-chat-muted)}
.assistant-memory-delete:hover:not(:disabled){background:var(--plugin-chat-error-tint);color:var(--plugin-chat-error)}
.assistant-memory-delete:disabled{opacity:.45;cursor:default}
.assistant-memory-text{margin:5px 0 0;color:var(--plugin-chat-text);font-size:12px;line-height:1.55;overflow-wrap:anywhere;white-space:pre-wrap}
@container plugin-chat-panel (max-width: 320px){
  .plugin-chat-home{padding:0 12px 10px}
  .plugin-chat-chip{display:none}
}
`.trim()

export const PLUGIN_CHAT_STYLE_SELECTOR = 'style[data-plugin-chat]'

export interface PluginChatStyleElementLike {
  dataset: { pluginChat?: string }
  textContent: string | null
}

export interface PluginChatStyleDocumentLike {
  querySelector(selector: string): unknown
  createElement(tagName: string): PluginChatStyleElementLike
  head?: { appendChild(node: unknown): unknown }
}

/** 幂等注入聊天框样式：同一文档只保留一份 <style data-plugin-chat>，内容变化时就地更新。 */
export function ensurePluginChatStyle(target?: PluginChatStyleDocumentLike): void {
  const doc = target ?? (typeof document === 'undefined' ? undefined : document as unknown as PluginChatStyleDocumentLike)
  if (doc === undefined) return
  const existing = doc.querySelector(PLUGIN_CHAT_STYLE_SELECTOR) as PluginChatStyleElementLike | null | undefined
  if (existing !== null && existing !== undefined) {
    if (existing.textContent !== PLUGIN_CHAT_CSS) existing.textContent = PLUGIN_CHAT_CSS
    return
  }
  if (doc.head === undefined) return
  const style = doc.createElement('style')
  style.dataset.pluginChat = 'true'
  style.textContent = PLUGIN_CHAT_CSS
  doc.head.appendChild(style)
}