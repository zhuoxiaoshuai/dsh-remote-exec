import React from 'react'
import { FileText, History, Server, Terminal } from 'lucide-react'
import { createPluginChatClient, type ChatTexts } from '../chat-kit/client/index.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** 远程终端右栏的嵌入会话正文，必须处于 SessionProvider 提供的 session 作用域内。 */
    'remote-exec.chat.conversation': {
      kind: 'single'
      scope: 'session'
    }
  }
}

const REMOTE_EXEC_CHAT_TEXTS: Partial<ChatTexts> = {
  panelBadge: '仅远程终端工具',
  inputPlaceholder: '问连接、终端、文件或执行记录相关的问题…',
  homeTitle: '终端里的事，直接问我',
  homeDescription: ['和主会话一样调用远程终端工具：', '看连接与主机健康、跑命令、传文件、查执行记录。'],
  suggestions: [
    { icon: Server, text: '列出当前有哪些终端连接' },
    { icon: Terminal, text: '在已连接的终端里看一下磁盘占用' },
    { icon: FileText, text: '把本地这个文件传到远程目录' },
    { icon: History, text: '解释最近一次命令执行记录' },
  ],
}

/** 远程终端插件的聊天框配置：端点、preset id 与 slotKey 均由插件标识 `remote-exec` 自动派生。 */
export const remoteExecChat = createPluginChatClient({
  id: 'remote-exec',
  title: '远程终端助手',
  texts: REMOTE_EXEC_CHAT_TEXTS,
  memory: {},
})

/** 右栏助手面板的挂载点：DSH 运行时里渲染聊天面板，预览/旧宿主退回提示。 */
export function RemoteExecChatPanelHost(): React.ReactElement {
  return <remoteExecChat.PanelHost fallback={<div style={{ padding: 16, fontSize: 12 }}>AI 助手需要在 DSH 宿主中运行。</div>} />
}