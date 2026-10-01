# 终端与数据库共用插件：源码核对与集成建议

日期：2026-09-15。状态：完成源码核对，尚未实施数据库合并。本轮没有修改 `dsh-database`。

## 推荐方案

保留 `dsh-remote-exec` 安装标识，内部增加独立数据库模块。用户只安装一个插件，使用同一个可拉伸、可最大化的面板；面板提供「服务器终端」「数据库」两个工作区。切换工作区只隐藏，不销毁另一边的 Shell、SQL 草稿与查询结果。

代码按来源分开，先共用已有面板和会话上下文，不把数据库驱动伪装成终端适配器，也不建立通用执行框架。

## 当前源码已确认

| 内容 | 现状与证据 |
| --- | --- |
| 宿主 | `dsh-database/src/index.ts` 注册认证 HTTP 接口与 `database_status`，不是终端 WebSocket 协议 |
| 连接 | `src/connection-service.ts` 按对话拥有连接；独立 Worker、连接尝试限额、generation 校验、迟到结果丢弃；连接目前不持久化 |
| 实际查询 | `src/client/workbench.tsx` 的真实连接走 `Catalog`，再进入 `LiveQuery` / 浏览页面；`connection-api.ts` → Worker → `query.mjs` 已接通只读查询，并非 README 所说的“仅固定查询” |
| SQL 执行 | `query-policy.mjs` 独立解析 MySQL / Oracle SQL；`query.mjs` 每次查询使用独立只读连接，不能套用 PTY 的队列/完成标记 |
| 维护路径 | `connection-api.ts` 接受 maintenance，Worker 调用 `Maintenance.request`；dev/test 可显式 enable，preview 后 confirmed 执行。`host-contract.ts` 同时声明 maintenanceEnabled=false，说明状态声明与实际入口需要统一 |
| 审批 | `approval-ledger.ts` 有独立契约及测试，但生产入口没有引用它；不能据此宣称数据库已经接入 DSH 的 AI 审批 |
| AI | 当前只注册 `database_status`，没有数据库目录/查询/修改工具；不能在合并说明中声称已有这些能力 |
| 页面 | 数据库当前自己注册 overlay、入口和全局 Esc。合并后这些注册应移除，保留 Workbench 及内部组件；否则产生两个浮层和两套收起行为 |
| 构建 | 数据库用 esbuild，终端用 tsdown；两者都输出 DSH client factory，合并必须只生成一个客户端插件注册 |
| 运行要求 | 数据库声明 Node >=24、Harness rc.1；终端仍声明 Node 22.19 或 >=24、部分开发类型为 alpha.5。不能直接拼接两个 package.json 或混用宿主运行包 |

本次仅核对代码，不重跑数据库实库测试；数据库 README 和旧报告只能作为历史记录。MySQL / Oracle、尤其 Oracle 19c 的实际兼容性仍应单独验收。

## 代码与数据边界

建议新增这些目录，现有终端文件不为“整齐”而全量搬迁：

```text
src/
  index.ts                   # 唯一宿主入口，分别注册两个业务模块
  client/index.ts            # 唯一客户端入口
  shared/                    # 有两个真实调用方才提取
    conversation-context.ts  # 当前对话校验、销毁通知
  database/
    host.ts                  # 数据库服务、接口与工具注册
    connection-service.ts
    connection-api.ts
    connection-worker.mjs
    query.mjs / query-policy.mjs / catalog.mjs / browse.mjs
    client/                  # Workbench、SQL 编辑器、表格、数据库表单
  client/                    # 保留终端界面、面板控制器和承载逻辑
  service.ts                 # 终端业务，继续只管理 SSH / Docker
```

统一展示引用采用少量字段：`{ source: 'terminal' | 'database', id, conversationId }`。`source` 表示业务来源；SSH / Docker、MySQL / Oracle 是各自内部类型。即使 ID 相同，也必须按来源与对话路由，不共享控制权或误关另一类连接。

| 可以共用 | 保持独立 |
| --- | --- |
| 原生/可选 better-sidebar 承载、布局、拖动、最大化、标题栏避让 | SSH/Docker 的 PTY、控制权、重连、输出标记 |
| 当前对话身份、删除通知、页面唤起与来源选择 | 数据库 Worker、SQL 解析、事务、查询取消、驱动限额 |
| 少量按钮、提示、搜索、空状态外观 | SQL 表格、Schema 目录、CodeMirror、终端 xterm |
| 通用的原子文件写入或脱敏工具（确认行为一致后提取） | 终端与数据库连接记录格式、凭据、恢复规则 |
| DSH 审批入口可统一接入 | Shell 风险分类与 SQL 风险分类，审批绑定内容 |

先保留两套传输：终端使用原 WebSocket，数据库保留认证 HTTP。不要为了“共用”而重写数据库为终端消息。认证分别保留原有检查，不能用单纯 conversationId 替代宿主身份验证。

## 页面与会话行为

- 统一入口可显示「连接」，打开后按上次选择展示服务器终端或数据库；现有 `remote_*` AI 唤起必须明确选择终端来源。
- 标题只保留一层，数据库 Workbench 的重复关闭/外层浮窗收起到共用面板。数据库对话框只覆盖自身工作区，不能禁用聊天输入；去掉其全局 Esc 收起监听。
- 隐藏数据库页面保留草稿；不应因隐藏却持续轮询而无限延长数据库闲置连接。连接过期时保留草稿、明确显示已断开。
- 对话 A / B 的终端、数据库、当前目标分别隔离；删除对话同时通知两个业务模块释放资源。
- “当前终端”只在 terminal 来源解析，“当前数据库”只在 database 来源解析；泛称“当前连接”若不明确则依据可见工作区，没有明确目标时要求选择。
- 首轮不把终端的自动恢复直接套给数据库。数据库仍保持原有重启后重新连接行为；数据库目标持久化、密码记忆与自动恢复另列后续任务，避免改变事务/凭据语义。

## 实施顺序

### 1. 冻结数据库基线与开放范围

备份两项目；执行双方原有检查。核对数据库 README、readiness 与 API 实际能力。首轮集成推荐开放已经接通的连接、目录和受限只读查询；维护端点在服务端明确关闭，不能仅隐藏按钮或返回 maintenanceEnabled=false。若需要同时开放维护，应先单独完成审批与实库验收。

确认统一运行环境：以当前已安装 Harness 做隔离兼容验证。推荐整合版明确要求 Node >=24；这是一项运行要求变化，交付说明必须列出。若必须保留 Node 22，则先单独证明数据库依赖和执行路径兼容，不先承诺。

### 2. 合并宿主，不改业务执行链路

把数据库业务文件放入 `src/database/`，唯一宿主入口调用数据库注册函数；移除第二个 Cordis bundle/客户端插件注册。数据库自身初始化失败需显示数据库不可用，不能让 SSH / Docker 整个插件加载失败。

保留现有数据库 URL，便于迁移现有客户端契约，但加载整合版时不能同时加载旧独立 `dsh-database`，防止路由/工具重名。旧插件代码与备份保留，不自动删除。

### 3. 合并页面承载

共用现有面板控制器，在面板内容层添加两个固定工作区，不引入动态模块框架。保留两个业务页面实例，显式传入 `visible` 和 conversationId；仅终端可见时报告“当前正在查看的终端”。数据库第一次打开再挂载其页面。

先接 Workbench，不重写编辑器、目录和结果表格；仅统一外层尺寸与基础控件。数据库 CSS 保留 `.db-` 作用域，避免改变 xterm 或 DSH 全局样式。

### 4. 构建与依赖

沿用终端主构建，增加 TSX 和数据库 CSS；CodeMirror 等浏览器依赖正确打入客户端，React 与 DSH 模块继续由宿主提供。数据库驱动和解析依赖使用原项目明确版本，不复制 node_modules，不升级全部依赖。

Worker 与相对引用的 `.mjs` 文件按固定位置输出，例如 `lib/database/`；同步修正宿主 Worker URL 与发布文件清单，并在实际安装目录验证，不能只在源码目录跑通。生产客户端不得包含 preview 固定数据。

### 5. 集成验收

- 一个插件注册、一个面板；不依赖旧数据库插件或 better-sidebar 启动。
- 两种来源来回切换保留 Shell / SQL 草稿，连续 AI 唤起定位终端；数据库异常、取消或驱动缺失不影响终端。
- 同一 ID 不同来源、同一来源不同对话均不会串连接；删除对话释放双方资源。
- 320/400/480px、低高度、最大化、四向拉伸，聊天和表单焦点可用。
- 终端全量回归、数据库类型与测试、真实 Harness 隔离加载；安装产物下 Worker 路径正确。
- 受控 MySQL / Oracle 连接、只读查询、取消、断线分别验收；现场环境单独标记，不以源码合并代替。

## 不并入本轮集成的功能

数据库 AI 查询/修改工具、数据库密码持久化、跨来源批量执行、经 SSH 自动发现数据库并建立隧道。这些都不是“共用一个插件”的必要条件。

后续若增加数据库 AI 工具，必须复用数据库目录与 SQL 执行器；不得经 remote_exec 调用数据库命令行绕过数据库策略。只读工具无额外人工确认，修改工具走宿主审批并绑定对话、连接 generation、SQL/参数和目标；不能把终端黑名单直接用于 SQL。
