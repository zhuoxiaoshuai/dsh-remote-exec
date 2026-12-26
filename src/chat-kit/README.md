# 插件聊天框通用模块（chat-kit）

`src/chat-kit/` 是可以整目录复制到任意 DeepSeek Harness 插件的内嵌聊天框模块：宿主原生会话消息区与原生输入条复用、专用 side 会话创建、专用 preset、工具白名单、自包含面板样式，以及按插件命名空间隔离的助手长期记忆都在这里。模块只依赖 React、`lucide-react` 与宿主包，不含任何具体插件的业务代码、样式表或私有变量。

输入条、附件、指令、访问模式、模型选择、排队/插话、停止与重试全部使用宿主原生 `conversation.composer.bar`；本模块只注册 `conversation.input.placeholder` 链（占位文案）与会话正文子 slot，不再自绘输入条、队列或模型选择器。助手面板作用域内隐藏其它插件注入 `conversation.input.left` / `conversation.input.right` 的扩展入口（如终端、API），让输入条只保留宿主原生输入能力，不影响主会话输入条。

业务插件自身只负责：**插件标识与工具白名单**、自己的业务 AI 工具与帮助工具/操作手册；业务文案、推荐问题、可选的头部按钮和 UI 挂载位置按需覆盖。其余全部由公共层自动装配。

## 公共入口与目录

外部只从两个入口导入：

```ts
import { createPluginChatClient } from '../chat-kit/client/index.tsx'
import { installPluginChat } from '../chat-kit/host/index.ts'
```

| 文件 | 职责 |
| --- | --- |
| `host/install.ts` | **统一安装入口** `installPluginChat(ctx, { id, title?, allowedTools? \| toolService?, ... })`：按插件标识自动注册动态 preset、会话路由、工具白名单/记忆上下文绑定、记忆工具与记忆管理路由 |
| `host/preset.ts` | `createPluginChatPresetDefinition` / `registerPluginChatPreset`：构造最小中性 persona + 工作目录 + 压缩插件列表的专用 preset，并在插件启动时通过 `agentPresets.register` 动态注册 |
| `host/policy.ts` | `applyPluginChatToolPolicy` / `createPluginChatToolPolicy`：工具白名单策略（`setRoot` 过滤、`restrict`、`guard`），不改写系统提示词 |
| `host/session.ts` | `createPluginChatSession`、`hidePluginChatPresetFromRoster`：创建宿主 `origin: 'side'` 会话（缺 side 服务返回 503，不回退普通会话），并从普通会话 preset 列表隐藏专用 preset |
| `host/register.ts` | `registerPluginChatHost`：注册 `POST` 会话路由并隐藏 preset；`installPluginChat` 内部使用 |
| `host/http.ts` | `sendJson`：路由共用的 JSON 响应辅助 |
| `host/dsh-home.ts` | `resolvePluginChatDshHome` / `pluginChatDirectory`：解析 `<DSH_HOME>` 与默认会话目录 `<DSH_HOME>/<id>-chat` |
| `host/assistant-memory.ts` | 按命名空间落到 `<DSH_HOME>/<namespace>/assistant-memory.json`，进程内单例、原子写盘 |
| `host/assistant-memory-routes.ts` | 注册 `GET <prefix>` 与 `POST <prefix>/forget` 记忆管理接口 |
| `host/assistant-memory-tool.ts` | 生成标准 `defineTool` 记忆工具，工具名由插件配置（默认 `<id>_memory`） |
| `host/memory-context.ts` | `createPluginAssistantMemoryContext` / `applyPluginAssistantMemoryContext`：每轮请求注入本插件记忆 |
| `client/index.tsx` | 客户端公共入口 `createPluginChatClient`：`HostProvider`（side 会话创建、新对话取消旧生成、localStorage 恢复上次会话）、`PanelHost`、`Conversation`、会话保留与槽位注册；只注册 `conversation.input.placeholder` 链与正文 slot，不接管 `conversation.composer` |
| `client/chat-dock.tsx` | 可选通用外壳 `PluginChatDock`：数据库同款左右分栏 + 右侧 40px 图标轨入口（折叠箭头 + 星芒 AI），面板默认 420px 可拖宽，窄容器退化为贴右抽屉；左侧始终保留插件业务页面 |
| `client/config.ts` | 按 `id` / `title` 派生 `presetId`、会话/记忆端点、`slotKey` 与默认文案；覆盖字段按需传入 |
| `client/chat-state.ts`、`client/types.ts` | 会话内存识别/取消、配置与公共类型 |
| `client/chat-style.ts` | 自包含 `.plugin-chat-*` 样式（面板壳、记忆弹层、通用入口按钮），并在 `.plugin-chat-panel` 内隐藏其它插件注入输入条左右工具栏的扩展入口；`ensurePluginChatStyle()` 幂等注入；不含输入条/队列/模型选择样式 |
| `client/assistant-memory-dialog.tsx` | 通用「记忆」按钮与弹层：端点与文案可配，支持查看、单条删除、清空全部、空态/加载/错误重试、Esc 与遮罩关闭 |
| `shared/assistant-memory.ts` | 记忆纯规则：上限常量、key/text 校验、凭据硬拦、上下文渲染（无 IO） |

模块内部只有相对导入；外部只依赖 React、`lucide-react` 与宿主包（见下）。

## 宿主契约与依赖

- 宿主版本基线：当前实测 **0.3.0-rc.4**；`installPluginChat` 的动态 preset 依赖宿主的 `agentPresets.register`（0.3.x 提供）。旧宿主没有该能力时可设 `registerPreset: false` 并自行静态声明同 id 的 preset。
- 宿主侧运行时包：`@deepseek-ai/cordis`、`@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-agent`、`@deepseek-ai/dsh-session`（按目标插件现有打包方式由宿主提供）。
- 浏览器侧运行时：`react`、`lucide-react`；`client/` 只引用宿主**类型**与浏览器安全 API，不依赖 Node 模块。
- 目标插件的宿主入口 `inject` 至少包含 `webServer` 与 `tools`（注册会话/记忆路由与自动记忆工具），其余按插件自身需要。
- 目标插件的客户端入口 `inject` 包含 `slots` 与 `sessions` 时即可使用 `registerSlots` 与 side 会话感知；`package.json` 的 `dsh.client.inject` 至少覆盖实际使用的宿主客户端包。
- 宿主需提供：`agentPresets.register/resolve/mount/list`、`agents.create`、`agentDefaultModel`、`tools`、`systemPrompt.context`、`webServer`、`conversation.input.placeholder` chain、`conversation.composer.bar`（宿主原生输入条，由宿主自动挂载）、`conversation.content` Factory、`SessionProvider`、`sessions.retain`、可选 `configForms` 与 `--dsw-alias-*` 主题变量。

## 迁移步骤

以下用 `demo` 作为目标插件示例。`id` 同时决定默认 preset id（`demo-chat`）、会话路由（`/plugins/demo/chat/session`）、记忆命名空间、记忆路由（`/plugins/demo/assistant-memory`）、记忆工具（`demo_memory`）、会话目录（`<DSH_HOME>/demo-chat`）与客户端 slotKey（`demo.chat.conversation`），因此只需保证 `id` 在插件内唯一。

1. **整目录复制** `src/chat-kit/` 到目标插件（或作为共享包引用）；不要在模块内引用目标插件业务文件。
2. **准备工具白名单**（二选一）：
   - 插件注册完 AI 工具后暴露服务：`ctx.provide('demo', { aiToolNames })`；`installPluginChat` 默认读取与 `id` 同名服务的 `aiToolNames`。
   - 或直接传数组：`allowedTools: [...]`；也可用 `toolService: '<serviceName>'` 指定其它服务名。
   工具名必须与实际注册名一致。若插件自己注册了记忆工具（如数据库的 `db_memory`），它应包含在 `aiToolNames` 中，并在安装配置里传 `memory: { toolName: 'db_memory', registerTool: false }`；否则安装入口会自动注册 `<id>_memory`、追加进白名单并注册对应记忆路由与上下文。
3. **宿主入口一行接入**（在注册完工具之后调用）：
   ```ts
   import { installPluginChat } from './chat-kit/host/index.ts'

   installPluginChat(ctx, {
     id: 'demo',
     title: '示例助手', // 可省略，默认「插件助手」
     // 默认从 ctx.get('demo') 的 aiToolNames 读取白名单；也可显式传 allowedTools: [...]
   })
   ```
   它会自动完成：动态注册专用 preset（最小中性 persona，默认「你是示例助手。」）并从普通会话列表隐藏；注册 `POST /plugins/demo/chat/session`；会话创建后在 setup 中按本次白名单绑定工具策略与 `demo` 命名空间记忆上下文；注册记忆管理路由与自动记忆工具（可关闭）。不再需要在 `cordis.patch.yml` 写 preset，也不需要单独的 `chat-policy.ts`、`memory-context.ts`、`package.json` exports 或构建入口。
4. **客户端最小实例**：
   ```ts
   import { createPluginChatClient } from '../chat-kit/client/index.tsx'

   export const demoChat = createPluginChatClient({
     id: 'demo',
     title: '示例助手',
     // texts: { panelBadge: '仅示例工具' }, // 可选：局部覆盖文案/推荐问题
     // memory: {},                           // 可选：覆盖记忆端点/文案；传 false 关闭
     // headerAction: OptionalHeaderButton,   // 可选
   })
   ```
   默认启用头部「记忆」按钮与弹层，列表端点自动派生为 `/plugins/demo/assistant-memory`；`presetId`、`sessionEndpoint`、`slotKey`、全部通用文案与推荐问题也会派生。需要业务化文案时再传 `texts` 局部覆盖。
5. **声明会话正文子 slot 并挂载工作台**：在客户端 `SlotMap` 中声明 `demo.chat.conversation: { kind: 'single'; scope: 'session' }`（默认 slotKey 为 `<id>.chat.conversation`）；调用 `demoChat.registerSlots(ctx)`；页签 `children` 声明 `{ 'demo.chat.conversation': demoChat.conversationChild }`；页签正文外层用 `demoChat.HostProvider` 包住并传入 `{ sessions: ctx.sessions, SessionProvider, renderSlot }`，`demoChat.Conversation` 接收宿主的 `renderFactorySlot`；面板挂载点用 `demoChat.PanelHost`。有独立页面的插件用 `PluginChatDock` 做左右分栏：左侧传原业务页面、`panel` 传 `<demoChat.PanelHost/>`，右侧图标轨常驻入口，避免整页切换成助手视图。输入条与模型选择不需要任何接线，宿主原生输入条会自动出现；其它插件注入输入条左右工具栏的入口会在助手面板内隐藏。
6. **帮助仍由插件自建**：需要回答“能干什么 / 怎么操作”时，在插件侧注册自己的只读帮助工具并与操作手册同步；不要把能力清单写进系统提示词。记忆是公共能力，已由 `installPluginChat` 统一提供，不需要各插件重写。
7. **样式无需额外接入**：`registerSlots` 与 `HostProvider` 挂载时自动幂等注入 `<style data-plugin-chat>`；需要换肤时在自己的容器作用域内覆盖 `--plugin-chat-*` 即可。

## 高级覆盖项

- `allowedTools` / `toolService`：显式白名单或指定 `aiToolNames` 服务名；都不传时读取与 `id` 同名的服务。
- `presetId` / `description` / `personaPrefix` / `sessionRoute` / `directory` / `memoryRoutePrefix` / `labels`：仅当需要覆盖默认派生值或业务称呼时传入；`personaPrefix` 仍只放最小中性身份句。
- `memory?: false | { toolName?, registerTool?, store?, authorize?, contextName? }`：关闭记忆、复用已有工具注册、注入存储/归属校验或自定义上下文名。
- `registerPreset?: false`：旧宿主或不支持运行时注册 preset 时跳过动态注册（需自行静态声明同 id 的 preset）。
- 客户端 `texts`、`memory`、`headerAction`、`presetId`、`sessionEndpoint`、`slotKey` 均可局部覆盖；例如数据库传入完整 `DATABASE_CHAT_TEXTS` 与 `memory: {}` 保持原有产品文案。

## 迁移自检清单

- [ ] `chat-kit/**/*.ts(x)` 不含目标插件业务模块的导入、专属标识或私有 CSS 变量。
- [ ] 插件 `id` 唯一；会话只调用该白名单内的工具，记忆只读写 `<DSH_HOME>/<id>/assistant-memory.json`。
- [ ] 宿主入口只保留工具白名单与 `installPluginChat` 调用；没有新增插件专属 preset / 策略 / 记忆上下文模块或导出入口。
- [ ] 普通会话的 preset 列表看不到 `<id>-chat`；面板新建会话成功，且不出现在左侧普通会话列表。
- [ ] 客户端最小配置可运行；如需业务文案/推荐问题只局部覆盖；记忆弹层端点与渠道正确。
- [ ] 面板输入区为宿主原生输入条（附件/指令、访问模式、模型选择、发送/停止均可见），不存在自绘输入条/队列/模型控件；占位文案为本插件配置的 `inputPlaceholder`；发送后焦点留在原生编辑器；其它插件注入输入条左右工具栏的扩展入口（如终端、API）在助手面板内不显示。
- [ ] 面板内没有 preset 切换控件、没有宿主其它会话的预设泄漏；side 会话不出现在左侧普通会话列表；刷新/重新打开面板可恢复上次助手会话。
- [ ] 窄栏 / 明暗主题下聊天面板与记忆弹层样式正常；帮助工具与操作手册由插件自身维护。

## 边界说明

- 聊天会话只走宿主 `origin: 'side'` 侧会话；宿主缺少 side 服务时返回 503 并提示当前宿主不支持，绝不回退普通会话。
- 输入条、附件、指令、访问模式、模型选择、排队/插话、停止/重试与焦点保持全部复用宿主原生 `conversation.composer.bar`；本模块只注册 `conversation.input.placeholder` chain 替换占位文案，不接管 `conversation.composer`。因此面板输入体验与宿主普通会话保持同步，旧宿主缺少原生 composer 时由宿主自身降级。宿主 `conversation.input.left` / `conversation.input.right` 是全局 list 槽位，不提供按会话过滤；本模块用它面板作用域内的样式隐藏其它插件条目，使助手面板只保留宿主原生输入控件，主会话不受影响。
- 助手记忆属于 chat-kit 的通用能力但按插件实例隔离：每个插件助手有且仅有自己命名空间下的一份，互不读取、互不注入；第一版只在各自助手的专用会话中生效，不注入普通会话。
- 帮助工具、业务能力说明、其它业务上下文注入与操作手册仍属于具体插件能力，不在本模块内。