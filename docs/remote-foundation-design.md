# 远程服务连接基座：架构、功能与代码详细设计

版本：0.2 · 日期：2026-10-05 · 状态：设计完成，基座核心已接入源码；完整验收进行中

适用项目：`G:\ai\DSH\dsh-remote-exec`。本文依据当前工作区源码和本次代码评审编写，包含未提交的 SSH 配置、跳板和转发实现。功能存在于源码不代表已经通过真实环境验收。

配套执行文档：[实施任务、迁移与验收计划](remote-foundation-implementation-plan.md)。本文规定目标设计；配套文档规定实施顺序、工作量、检查和退出条件。实际实现和未完成项见[实施证据](remote-foundation-execution.md)，目标设计中的接口不能全部视为已发布 API。

## 1. 产品定位与交付边界

把项目建设成 DSH 内的远程服务连接基座：用户、AI 工具和受信任的本地插件通过同一个入口连接目标、发现资源、打开会话、执行操作、查看结果和恢复连接。首批完整实现 SSH、Docker 本机引擎和 Docker over SSH；后续来源沿同一生命周期注册。

“基座”的主要价值是共享连接和执行规则，而不是支持越多协议越好：新增来源应主要增加一个来源模块和必要的能力实现，不要求在核心、协议、前端、历史记录中各复制一套流程。

| 范围 | 设计决策 |
| --- | --- |
| 部署 | 首期继续作为一个 DSH 插件，Host 内运行模块化单体；保留当前包名和入口 |
| 首批来源 | SSH、Docker 本机、Docker over SSH；三条路径必须分别验收 |
| 首批业务能力 | 连接档案、发现、终端、结构化命令执行、人工接管、批量操作、记录、SSH 转发 |
| 下一阶段 | SSH SFTP 文件浏览与传输；稳定 Host SDK；按实际需求接 Kubernetes 或平台网关 |
| 数据库等服务 | SQL、Redis、Kafka 的业务工作台继续独立；可消费基座提供的受控隧道等能力，不继承 Shell 的执行和审批语义 |
| 首期不建设 | 中央资产中台、用户 SSO、分布式任务队列、工作流引擎、插件市场、任意脚本热加载、跨进程全局连接池 |
| 可共享的基础 | 来源注册、作用域、目标身份、认证挑战、连接生命周期、操作回执、控制协议、客户端状态、可观察性 |
| 保持专属的部分 | SSH 认证与主机信任、Docker Engine/SSH 访问、Kubernetes 上下文、网关登录、文件与终端语义 |

外部 SDK 首先是同一个 DSH Host 内的接口。需要独立进程时，再定义网络服务和身份认证；本计划不会因为有 SDK 就额外启动服务。

## 2. 当前结构与要解决的问题

| 当前证据 | 结构问题 | 目标处理 | 实施编号 |
| --- | --- | --- | --- |
| `src/adapter.ts` 的 `RemoteExecAdapter` 仅有 `connect`；`src/service.ts` 分别处理恢复、快照、克隆和凭据补充 | 传输统一，来源生命周期未统一 | 来源定义负责配置和目标解析，核心负责生命周期，能力实现负责远程 I/O | F03–F06 |
| `src/overlay-api.ts` 同时包含生命周期、协议、工具、UI 和异常特例 | 可选来源依赖核心内部细节，扩展点过宽 | 注册来源与能力，UI 独立注册；兼容桥有明确删除条件 | F06、F15 |
| `src/client/terminal-wake.ts` 与 `src/client/index.ts` 各建控制连接并处理 `open-request` | 重复连接、重连、通知和状态处理 | 每个浏览器插件实例、每个对话共享一个控制连接 | F10 |
| `src/client/index.ts` 同时保存 roster 与 statuses；转发面板从 roster 读取 status | 同一状态有两份读写路径 | 单一实体仓库，所有组件通过 selector 读取 | F10、F11 |
| `src/workspace/tabs.ts` 只有测试引用；实际使用原生页签及组件局部状态 | 未被产品使用的第二套工作区模型 | 删除确定无生产调用的实现和自测，保留真正使用的 xterm 保活机制 | F11 |
| 命令历史、AI trace、交互 job、人工批次和工具批次分别解释完成状态 | 结果语义分散，持久化失败不可见 | 一个 OperationRecord；其他列表由它投影，批次仅编排成员 | F07、F08 |
| SSH alias、连接持久化、历史凭据、跳板和主机信任分别处理身份 | 解析前后身份漂移，恢复容易取错或取不到凭据 | 一次解析，显式区分用户输入、解析结果、认证主体和服务端信任身份 | F03、F04 |
| `protocol.ts`、Host 控制类型列表、控制分支、Client 回复类型列表分别维护操作 | 新功能需要同步多个手工列表 | 声明操作契约，统一请求/响应信封，Host 注册处理器 | F09 |
| 现有 `pty-stream.ts`、`ssh-transport.ts`、`TerminalControl`、`TerminalStreamPool` | 已有可复用核心 | 优先保留行为及回归，按新边界逐步迁移 | F05、F07、F10 |

代码评审发现的命令策略绕过、超时结果错误归类、SSH alias/跳板恢复问题先修复或形成失败回归，随后迁移。架构调整不能以增加抽象掩盖这些功能缺陷。

## 3. 不可破坏的设计约束

1. 一个 `serviceId` 在任一 generation 只有一个当前共享终端；人工与 AI 观察、操作同一 PTY。同一连接档案可以显式新建多个独立 service。
2. 来源负责访问远端；只有核心可以改变连接状态、写入操作结果、分配控制权和发布领域事件。
3. 远端命令、文件写入、隧道创建等业务操作经过同一操作服务；UI、AI、SDK 不能直调 Provider 执行方法。配置读取、资源发现和连接建立经应用门面授权后由各自协调器处理，不人为生成无意义的命令记录。
4. 已开始向远端发送的操作，若不能证明执行结果，记录为 `unknown`。不因重连、重试、审批恢复而自动重放。
5. 浏览器只接收脱敏 DTO；凭据引用、允许访问的来源和对话均由 Host 校验。AI 参数不构成权限证明。
6. 连接状态、控制权、操作结果、视口布局属于不同维度，各有一个写入者；不能合并成一个巨大的 status 枚举，也不能让多个模块写同一维度。
7. 页面切换和控制 WebSocket 重连不创建新远端 Shell。用户显式重连新 Shell 时 generation 必须变化，旧队列、旧审批和旧控制 lease 失效。
8. DSH 原生页签管理页面布局；基座管理终端视口保活及其绑定。保留 Host ESM、Client `__ModuleLoader__.load`、浏览器准入和固定 DSH 依赖。
9. 来源扩展在启动时由本地受信任代码注册；不从网络下载并执行来源代码。移除来源不会删除其用户配置。
10. 只读数据、命令退出、远端副作用分别描述。退出码非零不意味着此前所有写入都已回滚。

## 4. 总体架构

```mermaid
flowchart TB
  UI[原生页签与 React 视图] --> CS[ConversationStore / ControlChannel]
  CS --> GW[Host 控制协议入口]
  AI[现有 AI 工具兼容入口] --> APP[RemoteFoundation 应用门面]
  SDK[受信任的本地插件 SDK] --> APP
  GW --> APP
  APP --> REG[来源与能力注册表]
  APP --> CONN[ConnectionCoordinator]
  APP --> OPS[OperationService / BatchService]
  OPS --> CTRL[TerminalControl / 授权绑定]
  CONN --> REPO[单写入者 Repository]
  OPS --> REPO
  CONN --> SEC[CredentialVault / TrustStore]
  CONN --> PROV[SSH / Docker / 后续来源]
  OPS --> PROV
  PROV --> IO[SSH Transport / Docker Engine / 来源客户端]
  UI --> STREAM[每 service 的 TerminalStream]
  STREAM --> PTY[Host TerminalStreamGateway]
  PTY --> CTRL
  PTY --> PROV
```

图中的 PTY 快速路径由 Host 校验连接作用域、终端 generation、人工输入开关和控制权后转发；它不能接受结构化 AI 执行操作，也不能绕过 OperationService。

| 层 | 拥有的职责 | 禁止承担的职责 |
| --- | --- | --- |
| contracts | ID、DTO、错误、版本、操作与事件 schema | Node I/O、React、私钥与 token |
| domain | 状态转换、身份、控制权、操作结果规则 | WebSocket、磁盘、具体来源分支 |
| application | 连接编排、授权、执行、批次、清理 | React 状态、底层 ssh2 对象处理 |
| providers | 配置解析、发现、协议认证、能力句柄 | 修改核心仓库、自行注册第二套批次或历史 |
| infrastructure | 凭据、信任、持久化、宿主绑定、传输 | 产品级流程决策 |
| client | 对话状态投影、视口、表单、展示 | 判定 Host 权限、推测执行成功 |
| compatibility | 旧工具和 v1 协议到新门面的映射 | 保存第二套状态或独立执行 |

采用普通 TypeScript 模块和显式构造注入。首期不引入通用 DI 容器、装饰器框架、规则 DSL 或复杂事件溯源框架。

## 5. 领域对象、身份与生命周期所有权

### 5.1 对象定义

| 对象 | 标识与作用域 | 保存内容与寿命 | 唯一写入者 |
| --- | --- | --- | --- |
| ConnectionProfile | `profileId`，本地用户级 | 显示名、providerId、配置版本、无密配置、凭据引用；用户选择保存 | ProfileRepository |
| ConnectionBinding | `bindingId`，对话级 | 引用 profile 的固定 revision 或内联无密配置；绑定来源与访问范围 | ConnectionCoordinator |
| TargetDescriptor | `targetId`，binding 内 | provider 生成的稳定资源 ID、无密显示信息、目标 revision | provider 解析后由 Coordinator 接纳 |
| ServiceRuntime | `serviceId`，对话级 | binding、target、generation、连接快照、能力句柄；同一目标可多个 service，也可仅为文件/隧道打开无终端实例 | ConnectionCoordinator |
| TerminalControl | `serviceId + generation` | 人工/AI 占用、leaseVersion、读取门槛；仅内存 | ControlService |
| OperationRecord | `operationId`，对话级 | actor、目标冻结快照、阶段、结果、时间、退出码、输出引用、审批绑定摘要 | OperationService |
| BatchRecord | `batchId`，对话级 | 有序的 operationId、并发限制、取消请求；状态由成员推导 | BatchService |
| TunnelHandle | `tunnelId`，所有者与对话级 | 本地监听地址、精确远端目标、service generation、释放状态 | TunnelService |
| ViewState | `windowId + viewId` | 当前终端、分屏、缩放、焦点；仅客户端 | 该视口 |

`profileId` 是配置对象标识，不是连接身份；`serviceId` 是运行实例标识，不是主机去重键；`targetId` 由来源确定，不能从展示名称反推。

### 5.2 SSH 身份规则

一次连接解析得到不可变 `ResolvedSshTarget`：原始 alias、实际 host/port/user、每个跳点、认证类型、配置来源及解析版本。创建、测试、恢复、凭据匹配都使用同一解析模块。

- 目标账号身份包含目标 host、port、user；跳点账号身份逐跳独立记录。
- 凭据绑定包含账号身份、认证类型及必要的路由上下文。目标密码、跳板密码、私钥口令、交互挑战回答不可互换。
- 主机公钥信任身份由规范化的服务端地址、端口与可信配置明确的 trust namespace 组成，不包含登录用户。是否采用 host-key alias 由 SSH 配置解析结果显式给出。
- 输入 alias 和已解析地址都保留。重新连接重新解析时若目标或跳点改变，展示变更并重新确认；旧审批和凭据适用性必须复核。
- 全局 SSH config 不可读：显式完整地址配置允许继续，显示降级信息；依赖 alias 才能解析的目标返回可操作错误。不得悄悄把未解析 alias 当成另一台主机。
- 首次主机指纹采用可解释的 TOFU 流程；是否自动记录沿兼容策略明确配置。指纹变化必须由人工确认，AI 不可确认。

Docker 身份是“引擎身份 + 完整 containerId”；容器名称仅展示。后续 Kubernetes 身份应包含可信集群标识、namespace、Pod UID、container，而非单独使用 Pod 名称。

### 5.3 连接生命周期

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> resolving: 显式连接或允许的恢复
  resolving --> connecting: 目标解析成功
  resolving --> awaitingInput: 缺少凭据或信任确认
  connecting --> awaitingInput: 认证挑战
  awaitingInput --> connecting: 挑战已响应且仍有效
  connecting --> ready: 所需能力打开成功
  connecting --> failed: 失败或超时
  resolving --> failed: 解析失败
  ready --> failed: 远端断开
  failed --> resolving: 显式恢复
  ready --> closing: 关闭
  failed --> closing: 关闭
  awaitingInput --> closing: 放弃连接
  idle --> closing: 删除未连接实例
  closing --> closed: 子资源释放完成
```

重连或重置前必须关闭旧 generation 的句柄、撤销 lease、拒绝旧排队操作，再创建下一代。连接尝试使用 `attemptId`，过期回调不得覆盖新状态。`failed` 保留阶段和原因；清理未完成时保留 `closing` 与错误，不能假报已关闭。

`recoveryAction` 从连接错误和 provider 返回的 challenge 推导，例如“输入跳板密码”“确认目标指纹”“重新选择容器”。它是当前状态的附加数据，不再维护一张可独立漂移的 recovery 状态表。

Host 重启后只恢复配置和操作证据，所有旧运行句柄失效。激活对话可按配置恢复连接；查询列表不触发连接。自动恢复只允许建立新的连接，不能恢复或重发旧执行。

## 6. 来源与能力的详细接口

### 6.1 来源注册

以下为拟定接口草案，实施时需通过 TypeScript 和来源契约测试冻结版本：

```ts
interface ProviderDefinition<C, T> {
  id: string
  apiVersion: 1
  configVersion: number
  parseConfig(value: unknown): C
  serializeConfig(config: C): JsonObject // 显式白名单，不含秘密
  migrateConfig(value: unknown, fromVersion: number): C
  resolve(config: C, context: ResolveContext): Promise<ResolvedTarget<T>>
  connect(target: ResolvedTarget<T>, context: ConnectContext): Promise<ProviderConnection>
  discovery?: DiscoveryCapability<C, T>
}

interface ProviderConnection {
  events: AsyncIterable<ProviderConnectionEvent>
  terminal?: TerminalCapability
  files?: FileCapability
  tunnel?: TunnelCapability
  close(): Promise<void>
}
```

`ResolveContext` 只提供批准范围内的配置读取、取消信号和时钟；`ConnectContext` 提供 `attemptId`、deadline、受限凭据解析器、信任检查和脱敏诊断器。Provider 不接收 `RemoteExecService`、全局 ctx、完整 Repository 或其他来源的凭据。

核心以类型擦除的注册包装器持有来源，泛型细节仅在注册处转换；运行边界必须经过 schema 校验，不在核心写 `as any` 链。注册重复 providerId 或不兼容 apiVersion 立即失败；可选 provider 缺依赖只将该来源标记不可用并给出原因。

来源有三种能力信息：实现支持的静态能力、当前目标探测出的能力、当前 actor 被授权的能力。UI 展示最终可用能力；能力缺失统一返回 `CAPABILITY_UNAVAILABLE`，不会替用户运行一条猜测的 shell 命令。

### 6.2 能力职责

| 能力 | 接口职责 | 核心统一部分 | 来源专属部分 |
| --- | --- | --- | --- |
| discovery | 分页列目标、返回稳定身份与有期限的选择引用 | 取消、缓存边界、作用域、过期处理 | Docker 列容器、Kubernetes 列 Pod 等 |
| terminal | 打开一个终端 channel；字节输入输出、resize、close | 控制权、显示、输出游标、操作记录 | SSH PTY、Docker exec attach、网关终端 |
| command | 在当前 terminal 上运行有完成证据的命令 | 队列、审批、结果、超时和取消语义 | POSIX marker；后续原生 exit 事件 |
| files | list/stat/read/write/rename；独立传输句柄 | 审批、进度、冲突、取消、记录 | SSH SFTP；来源不支持则不展示 |
| tunnel | 打开目标字节通道 | 监听地址、端口占用、所有者、授权与释放 | SSH direct-tcpip；后续来源原生转发 |

`command` 是 terminal 的可选执行能力，不强制所有终端支持 POSIX 包装。只有确认有可用完成检测后才开放 `remote_exec`；否则只开放明确授权的交互终端，结果保持未知。

来源能力矩阵如下。表中 V1/后续是计划，并不表示当前版本已完成：

| 来源 | 发现 | 共享终端 | 完成结果 | 文件 | 隧道 |
| --- | --- | --- | --- | --- | --- |
| SSH | 直接目标解析，V1 | V1 | 经验证的 POSIX Shell，V1 | SFTP，V1 后 | direct-tcpip，V1 |
| Docker 本机 | Engine 运行容器，V1 | exec attach，V1 | 经验证的容器 Shell，V1 | 不默认提供 | 不默认提供 |
| Docker over SSH | SSH 上的容器发现，V1 | 容器 exec PTY，V1 | 经验证的容器 Shell，V1 | 不把主机 SFTP 冒充容器文件 | 主机隧道应申请 SSH service，不冒充容器转发 |
| Kubernetes | 后续集群资源发现 | 后续 Pod exec | 依实现返回完成证据 | 按需另设计 | 后续 Pod port-forward |
| 平台网关 | 按平台契约 | 按平台契约 | 不能默认假设 POSIX | 能力明确支持才展示 | 能力明确支持才展示 |

### 6.3 连接复用与所有权

首期维持“一 service 一连接所有者”，文件和转发可在该 service 的 provider connection 上申请子通道。发现/测试使用有期限的临时连接，操作结束释放。先统一实现和生命周期，后续有测量证据再引入底层传输池。

同一 profile 的不同 service 不因地址相同自动共享 Shell。未来若复用 TCP/SSH transport，必须有引用计数、认证与路由键、空闲释放和故障范围测试，并保证一个终端退出不关闭另一个终端。不得以全局 `Map<host, client>` 作为连接池。

### 6.4 可选来源与 UI 扩展

Host 注册 `ProviderDefinition`；Client 注册独立 `ProviderUiDefinition`，只包含表单、目标展示、能力入口、挑战输入组件和帮助文本。基座负责提交、连接状态、重连、错误、列表及操作进度。

复杂来源允许专属 React 表单；不建设万能表单 DSL。专属表单只能提交已声明契约，不得创建自己的 WebSocket、命令历史或批次执行器。

现有 overlay 先通过兼容桥实现这些契约。私有实现未读取或未验证时，状态为 `NOT_RUN`；公共包中不注入空的私有功能页面，不删除未知私有实现来换取编译通过。

### 6.5 应用门面与能力调用合同

这些方法由应用门面提供，参数中的 conversation/actor 从已认证上下文绑定。Provider 的底层方法不对外导出。

| 门面方法 | 主要输入 | 返回与约束 |
| --- | --- | --- |
| `profiles.save` | profileId（可选）、expectedRevision、来源配置、secret submission（可选） | 新 revision；乐观并发冲突不覆盖另一修改；返回无密 DTO |
| `targets.resolve` | binding 或 profile revision、来源目标输入 | ResolvedTargetView；实际地址与跳点预览，不包含认证材料 |
| `targets.discover` | binding、query、pageToken、limit | targets、nextPageToken、expiresAt；pageToken 仅对此 binding/revision 有效 |
| `connections.test` | resolved target 引用、deadline | 分阶段结果；临时连接释放，不加入终端列表 |
| `services.open` | binding、targetRef、requestedCapabilities、requestKey | serviceId、连接快照或 challenge；重试相同 key 不创建第二个实例 |
| `services.respond` | serviceId、attemptId、challengeId、回答 | 更新连接快照；秘密回答不能复制到普通操作记录 |
| `services.reconnect` | serviceId、expectedGeneration、requestKey | 新 generation；明确提示 Shell 上下文变化 |
| `services.clone` | serviceId、expectedTargetRevision、requestKey | 新 serviceId；复用目标配置，独立 Shell |
| `operations.submit` | serviceId、expectedGeneration、kind、payload、purpose、requestKey | operationId；最终结果经查询/订阅获得 |
| `operations.get/cancel` | operationId、cancelMode | 统一回执；区分取消排队、停止等待、请求中断 |
| `batches.submit/cancel` | 有序操作草稿、requestKey / batchId、cancelMode | batchId + member operationId；成员不再被替换 |
| `terminals.takeover/handBack` | serviceId、expectedGeneration | ControlSnapshot；AI 不得调用人工确认入口冒充用户 |
| `tunnels.open/close` | serviceId、精确目标、本地端口、owner / tunnelId | operation 回执 + TunnelView；关闭仅作用于本 owner 句柄 |
| `services.close` | serviceId、expectedGeneration、requestKey | 清理状态；存在其他 owner 的共享引用时按所有权规则释放 |

连接创建/克隆同样需要请求去重，但其进度来自 ConnectionCoordinator；共享 RequestDeduplicator 仅保存请求到实体的映射，不再实现一套业务状态机。读取、发现、测试各有 deadline 与并发配额，不进入会话命令队列。

典型输入上限沿当前兼容范围定义，并在 schema 中统一：最多 32 个批次成员、有限命令长度、有限页大小和帧体积。各方法的最终上限随 F09 冻结，不能由 UI 和 Host 各写一份不同的数值。

## 7. 功能设计与用户流程

### 7.1 信息架构

原生右侧栏提供“远程连接”入口；默认进入当前终端。顶部显示当前连接名、来源、状态和目标，提供新建、连接列表和更多操作。文件、转发和执行记录根据能力出现，避免把所有设置展开在主界面。

| 页面/区域 | 用户操作 | 行为约束 |
| --- | --- | --- |
| 新建连接 | 选择 SSH 或 Docker；填写最小配置；可选保存档案 | 测试不创建永久终端；保存档案与立即连接是两个明确动作 |
| 连接档案 | 搜索、重命名、复制、修改、忘记凭据、删除 | 修改产生 revision；不热替换正在运行的连接目标 |
| 资源选择 | 显示当前引擎的运行容器、刷新、选择 | 过期选择重新校验完整身份；不自动转向同名新容器 |
| 终端 | 输入、搜索、复制、分屏、独立新 Shell、接管/交还 | 每个 service 一个共享 PTY；克隆创建新 serviceId |
| 执行记录 | 来源、命令目的、目标、结果、退出码、输出 | 人工回显标为观察记录；不冒充已验证命令 |
| 批量执行 | 选择目标、预览、确认、逐项进度、取消未开始项 | 只对新选择的目标执行；中途增删连接不改变已冻结批次 |
| 连接修复 | 按错误阶段补充凭据或重选资源 | 明确是 jump 还是 target；challenge 超时或 generation 改变即作废 |
| 转发 | 精确填写本地端口和远端地址，启动/停止 | 默认仅 loopback；端口冲突可操作报错；生命周期可见 |
| 文件（后续） | 浏览、下载、上传、覆盖确认、取消 | 能力启用后展示；首版不支持递归删除、脚本编辑器或远程解压工作流 |

### 7.2 连接、发现与认证

1. Host 解析配置，返回无密预览：实际地址、用户、跳点及能力。
2. 需要发现资源时建立临时连接，返回绑定 profile revision 和 actor scope 的选择引用；缓存有 TTL 与数量上限。
3. 用户选择目标；Host 在创建时复核稳定身份和状态。目标已替换返回 `TARGET_STALE`。
4. 通过认证后打开终端；只有终端真正可用才显示 ready。测试连接关闭临时句柄并释放监听器。
5. 需要补充信息时返回带 `challengeId/attemptId/hop/expiresAt` 的 challenge；秘密经当前受信任 Host 通道提交，不放入 URL、日志或操作摘要。

初始 SSH 支持现有源码涉及的密码、默认私钥、指定私钥/口令、单跳和有限 keyboard-interactive。真正多轮 MFA、系统 SSH agent、ProxyCommand、多跳链需单独能力与验收，不在文档中视作已有实现。

### 7.3 人工、AI 与批量执行

AI 必须给出目标与 purpose。结构化命令经策略判定后进入审批或排队；人工直接输入维持现有终端交互，通过共享控制权立即接管，不强制对每次按键审批。人工点击批量/文件写入等结构化动作有明确目标确认。

人工接管撤销旧 AI lease 和队列写权限，不自动发送 Ctrl+C。交还后 AI 必须读取当前输出和历史，Host 验证读取门槛后才能再次写入。控制 lease、Shell generation、输出游标分别管理。

AI raw input 不能靠逐片段关键词检查获得自动执行权限：输入可能是 shell 片段，也可能是前台程序回答。设计单独的交互授权，绑定 service、generation、前台 operation、actor、有效期及允许的交互类别；无法确认上下文时需要显式授权或拒绝。即使有交互授权，也不能把任意 shell 解释器认定为只读沙箱。

`remote_exec_many` 与人工批次使用同一个 BatchService；不同入口只决定确认/审批方式。默认保持每批最多 32 个项目、并发最多 4，同一 service 串行。还需 Host 总并发和队列上限，避免多个批次绕过局部上限。

### 7.4 断线、重连、关闭

控制 WebSocket 断线只影响浏览器可见性；Host 持有的远端连接与已派发操作继续受其自身 deadline 管理。恢复时以快照和事件 revision 重建界面，不重新执行命令。

远端断线导致当前句柄失效；明确收到的退出结果保留，缺少结果的运行操作归为 unknown。重连创建新 Shell 并提示工作目录与进程上下文不继承。关闭页签仅释放视口，关闭终端释放该 service 的 channel，Docker 关闭终端不会停止容器。

删除连接档案不自动关闭由旧 revision 创建的运行 service；UI 显示仍有运行实例。对话关闭、移除、删除、插件卸载分别处理，先核实 DSH 事件契约。不能仅凭 `api-session/removed` 删除磁盘记录。

## 8. 执行模型与审批设计

### 8.1 单一操作回执

```ts
type OperationPhase = 'queued' | 'checking' | 'awaitingApproval' | 'running' | 'settled'
type OperationOutcome = 'succeeded' | 'failed' | 'cancelled' | 'not-run' | 'unknown'

interface OperationRecord {
  id: string
  conversationId: string
  actor: ActorRef
  kind: string
  serviceId: string
  generation: number
  targetRevision: string
  phase: OperationPhase
  outcome?: OperationOutcome // 仅 settled 有值
  dispatch: 'not-started' | 'attempted' | 'acknowledged'
  createdAt: string
  settledAt?: string
  exitCode?: number | null
  reason?: ErrorCode
  output?: OutputReference
  revision: number
}
```

actor 由 Host 入口生成，不能使用浏览器/工具提交的 actor 身份。命令参数、审批摘要与输出存储另有受控字段；日志不直接序列化整条记录。

| 情形 | outcome | 说明 |
| --- | --- | --- |
| 命令完成且退出码为 0 | succeeded | 只证明该命令报告成功 |
| 命令明确返回非零退出码 | failed | 展示退出码，不推断无副作用 |
| 策略拒绝、审批拒绝、排队时 generation 改变 | not-run | Host 能证明未开始派发 |
| 派发前用户取消 | cancelled | 未向远端发送 |
| 已派发且取消得到来源明确终止确认 | cancelled | 可以说明停止已确认，仍可能有部分副作用 |
| 已派发后超时、断线、接管失去完成跟踪 | unknown | 不自动重放；中断请求不等于终止确认 |
| 非 POSIX 或无完成检测的交互输入 | 不伪造命令成功 | 记录输入观察；需要归档时标明结果不可判断 |

历史与 trace 里的 `completed` 只表示流程结束，不代表命令成功；成功只看 `exitCode === 0`，非零记为 `failed`，拿不到退出码记为 `unknown`。

对“取消等待”“请求中断”“关闭通道”使用不同 operation action。接管或调用方取消等待不应让底层 Promise 的迟到结果覆盖另一代 operation。若后续拿到同一 generation 的可信完成证据，可把 unknown 调整为确认结果并记录 revision 与证据来源；人工备注不能伪造机器确认。

### 8.2 派发步骤

```mermaid
sequenceDiagram
  participant E as UI / AI / SDK
  participant O as OperationService
  participant A as Policy & Approval
  participant R as Repository
  participant P as Provider Capability
  E->>O: 请求 + 幂等键
  O->>O: 解析作用域、目标、generation
  O->>R: 建立 operation / 检查重复请求
  O->>A: 判定并冻结审批内容
  A-->>O: 准许或拒绝
  O->>O: 派发前复核权限、lease、generation、目标
  O->>R: 持久化 dispatch=attempted
  O->>P: 单次派发
  P-->>O: 完成证据或不确定错误
  O->>R: 保存统一结果
  O-->>E: 回执与事件
```

`attempted` 在 I/O 前持久化，因此崩溃窗口可能出现“记录 unknown、实际未发出”的保守结果。设计不承诺远端 exactly-once。幂等键能防止本机重复派发，不能消除远端协议自身的不确定性。

### 8.3 授权与策略

审批绑定 actor、对话、operationId、目标稳定身份、profile revision、generation、能力、最终参数摘要、策略版本、有效期。批准后修改任何绑定字段均需重新审批。批量审批绑定每个成员，跳过或失败的成员不得替换成新目标。

命令策略统一返回 `allow/requireApproval/deny` 及结构化原因。默认新配置采用可解释的 `auto`；旧配置的 `blacklist/approve-all/allow-all` 显式迁移，不静默提高权限。既有 blacklist 在漏洞修复前不能作为安全边界；无法可靠解释的 shell 结构需审批或拒绝。

保留用户明确设置的宿主 full-access 行为，但记录授权来源；硬拒绝仍然优先。文件写入和隧道申请使用各自的结构化策略，不套用 shell 正则。

### 8.4 幂等、批次与持久化失败

- 以 Host 认证作用域、对话、调用入口和 `requestKey` 去重；记录最终参数摘要。相同 key 不同参数返回 `REQUEST_CONFLICT`。
- 重复请求返回原 operation；正在执行返回进度；unknown 返回未知结果，禁止重发。
- 批次只保存成员 ID；成功、失败、未知、未执行数量从 OperationRecord 计算。取消未开始项与请求停止运行项分为两个动作。
- 需要审批或具有写入效果的结构化操作，派发前的审计持久化失败则不派发。纯读取记录失败可以降级但必须显式显示。
- 派发后最终结果保存失败：保留内存中的已知结果，标注“结果尚未持久化”，仅重试保存；磁盘上的 attempted 记录保证重启后不会误重放。
- 人工终端输入无法保证逐字持久化审计；记录能力下降要可见，不能宣称具备完整审计。企业强审计模式若需要阻断输入，必须单独产品定义。

## 9. Host—Client 协议与客户端状态

### 9.1 控制协议

沿用现有路由，通过 hello 协商 v2；迁移期 v1 映射到相同应用门面。Host 注册操作表，每项包含名字、请求 schema、响应 schema、授权类别和处理器。Client 使用统一 response/error 信封，不维护每种 `*-result` 的完成白名单。

```ts
type ControlRequestV2 = {
  version: 2
  kind: 'request'
  requestId: string
  method: string
  params: JsonObject
}

type ControlResponseV2 = {
  version: 2
  kind: 'response'
  requestId: string
  ok: boolean
  result?: JsonValue
  error?: PublicError
}

type ConversationEvent = {
  kind: 'event'
  epoch: string
  sequence: number
  entity: 'service' | 'operation' | 'batch' | 'tunnel'
  entityId: string
  revision: number
  change: JsonObject
}
```

服务端序列属于对话，epoch 在重启后变化。Client 建连先获得同一 revision 边界的快照，再接收其后事件；实现需原子捕获或先订阅缓冲，避免快照与增量之间漏事件。断线或检测到缺口请求新快照，首期不建设无限事件重放日志。

所有入站帧做运行时校验及长度限制；未知方法、错误字段或不支持版本返回稳定错误。秘密字段不能由通用回包逻辑回显。requestId 只负责关联，结构化写操作仍需独立、可持久化的 requestKey。

### 9.2 一个对话状态仓库

`ConversationStore` 按 serviceId/operationId 存实体，唯一 reducer 应用快照与事件；终端标题、转发面板、修复对话框、列表从同一 selector 读取。表单草稿、弹窗开关和分屏比例可以留在组件局部，不复制服务端状态。

`ControlChannelPool` 的键是当前浏览器插件实例内的 conversationId。当前对话的唤醒订阅与已挂载视图共同引用它；没有消费者可断开控制连接，Host 远端会话不随之结束。多个浏览器窗口各有自己的池，依靠 Host 统一状态。

视口有独立 viewId、选中终端和焦点，不互相强制覆盖。当前目标由可见视口的显式激活事件确定；出现多个不可区分目标时 AI 返回 `TARGET_AMBIGUOUS`，要求明确 serviceId，不从数组第一项猜测。

### 9.3 PTY 流

保留独立 `TerminalStreamPool`，键为 conversationId + serviceId，协议附带 generation。输出带 cursor，重连 attach 返回 generation、快照游标和截断说明；旧 generation 数据丢弃，新 generation 重置终端上下文并提示。

同一 PTY 多视口只允许当前获准 resize 的视口更新几何尺寸；切回时主动提交当前尺寸。Host 校验合理范围并节流，避免两个分屏不停互相覆盖。

每个流有有界缓冲和慢消费者策略；不能通过停读所有 WebSocket 阻塞远端程序。超限返回可见的 gap/truncated，按连接局部断开慢消费者，保持其他终端可用。

## 10. 凭据、存储与故障恢复

Repository 的最小接口和关键派发持久化在 M1/M2 就实现；M4 完成旧数据迁移、容量管理和回滚演练。不能等迁移阶段才补建 OperationService 依赖的存储。

### 10.1 分离存储，但统一引用

| 数据 | 设计 |
| --- | --- |
| profiles | 全局用户级无密配置与 revision；显式 serialize 白名单 |
| conversation aggregate | bindings、service 恢复元数据、operations、batches、幂等索引；单写入者 |
| credentials | CredentialVault 专门管理；延续 Windows DPAPI，其他系统不声称支持安全记忆 |
| host trust | 独立 TrustStore；服务端身份到指纹与确认记录 |
| transcript/output | 有界内存/独立输出文件，OperationRecord 只保存引用和截断信息 |
| client preferences | 视口设置；不存密码、token 或第二份运行结果 |

首期保留文件持久化，采用版本化快照、串行写入、临时文件和平台验证过的替换方式；先完成关键元数据持久化再执行远端副作用。内部事件用于通知，不要求搭建事件数据库。必须在 Windows 验证文件占用、替换失败和重启恢复，不能只凭 rename 调用宣称掉电安全。

多 Host 进程共享同一数据目录时，写入文件有显式所有权锁；无法取得锁返回 `STORE_IN_USE`。跨进程同时写入不是首版支持场景。输出体积、操作数增长超出实际性能预算后，再用证据决定是否迁移 SQLite。

建议初始限制：每对话最多保留 1,000 条已终结结构化操作元数据、50 MiB 元数据总量；unknown/运行中/待保存记录不自动淘汰。到达硬上限则暂停新的需审计派发并提示归档。具体阈值在验收环境测量后冻结，不伪称当前性能。

### 10.2 数据迁移

读取旧 connection/profile/trace 文件并校验，生成新文件和 migration manifest，保留原件。旧 serviceId 保持稳定；从 alias 无法确定凭据绑定时设置 challenge，禁止推测归并。旧 trace 的 completed 未必代表退出码 0，按证据转换；缺少派发结果的运行项保守归 unknown。

升级后所有写入只落新仓库。旧格式是兼容读取来源，不做无限双写。只有在旧版可表示且具备完整转换规则时才支持数据降级；否则回滚使用升级前备份，并明确升级后的记录保存在独立归档中。

### 10.3 清理

关闭 service 释放终端、转发、文件句柄、定时器与 listeners，但按保留策略留操作证据。对话正式删除且宿主语义已核实后，可以执行明确的数据删除流程；过期/卸载事件只释放运行资源。孤立持久化目录由带预览的清理动作处理，不能启动时猜测删除。

## 11. 文件与隧道的后续详细设计

文件能力先实现 SSH SFTP。目录列表分页；下载/上传以流处理并限制并发和内存；上传默认先写同目录临时文件，完成后按服务器能力重命名。覆盖前显示原文件大小和时间，派发前复核版本；不支持可靠原子替换的服务器明确提示限制。

路径由来源做编码、规范化和 root 策略；每次写入检查最终目标，拒绝路径穿越。远端符号链接与 TOCTOU 不能仅靠字符串 `startsWith` 解决；若服务器无受限目录/可靠句柄能力，只能提供路径检查，不能宣称真正隔离。取消上传清理本次临时文件；清理失败单独报告，不误删目标原文件。

隧道可作为 UI 功能或被其他本地插件申请。SDK 请求绑定 owner、conversation、profile/service、远端 host:port、本地地址和期限；返回可释放的 TunnelHandle，不返回 SSH 密码或客户端对象。SDK 的授权上限沿调用方 scope 检查。

首版仅绑定 loopback，支持本地端口 0 自动分配并返回实际地址。关闭监听后等待活动 sockets 的受控释放；重复 start/stop 幂等。远端断开后本地隧道状态立即失效；自动重建仅在目标和授权未变且产品已明确允许时进行，客户端不可静默继续使用新目标。

## 12. 错误、可观察性与资源预算

统一 PublicError：`code`、用户消息、stage、retryClass、可用 action、correlationId。底层异常仅在脱敏诊断中保留。

| 错误 | 恢复动作 |
| --- | --- |
| CONFIG_INVALID / CONFIG_UNREADABLE | 修改配置或明确选择跳过非必需配置 |
| AUTH_REQUIRED / AUTH_FAILED | 指向确切 hop/authKind 的 challenge |
| HOST_KEY_CHANGED | 展示新旧指纹，由人工核验 |
| TARGET_STALE / TARGET_GONE | 刷新资源列表并重新选择 |
| CAPABILITY_UNAVAILABLE | 隐藏或禁用能力并说明原因 |
| CONNECTION_LOST / TIMEOUT | 查询回执；未派发可重试，已派发按结果处理 |
| LEASE_REVOKED / GENERATION_CHANGED | 重新读当前状态，重新发起操作 |
| REQUEST_CONFLICT / STORE_IN_USE | 修正请求或解决本地实例冲突 |
| STORAGE_UNAVAILABLE / RESULT_NOT_PERSISTED | 恢复存储，重试保存，不重执行 |
| RESOURCE_LIMIT / PORT_IN_USE | 释放资源或改变端口 |

日志关联 conversationId、serviceId、generation、operationId、providerId 和阶段；连接/策略/派发/结果/清理均有可追踪事件。禁止输出密码、私钥、cookie、token、完整环境和未经筛选的配置。远端输出可能自行包含秘密，普通日志默认不复制输出；AI 输出脱敏与人工原始终端显示分开定义。

性能预算需在指定机器测量：首次状态反馈目标 200 ms 内（不含远端认证）；状态事件在本地受控测试 p95 小于 200 ms；10 个终端并行输出时无跨终端阻塞；连续创建/关闭 100 次后 listener/socket/handle 回到基线。命令默认 120 秒、返回 40,000 字符先保持兼容，后续以明确配置演进。

## 13. 目标代码结构与迁移映射

目录按真实职责逐步形成，不为每个名词预建空文件：

```text
src/
  index.ts                         # 仅组装 Host 与兼容入口
  contracts/                       # DTO、错误、能力、操作、协议 schema
  domain/                          # 身份、状态转换、操作结果、控制权规则
  application/
    remote-foundation.ts           # UI/AI/SDK 唯一门面
    connection-coordinator.ts
    operation-service.ts
    batch-service.ts
    tunnel-service.ts
  providers/
    registry.ts
    ssh/                          # config/auth/discovery/terminal/files/tunnel
    docker/                       # local-engine 与 over-ssh 策略，共用目标契约
  infrastructure/
    persistence/                  # 单写入者仓库、迁移、输出存储
    credentials/                  # Vault 与 DPAPI 实现
    trust/                        # SSH 服务端信任
    transports/                   # SSH handshake、Engine、PTY 与 marker
    dsh/                          # 对话解析、approval、准入与插件生命周期
  gateways/
    control/                      # 操作注册、校验、统一回复
    terminal-stream/              # 受控 PTY 快速路径
    tools/                        # 工具 schema 与门面映射
    sdk/                          # 受限能力的 Host 接口
  compatibility/                  # v1 协议、旧工具、overlay 临时桥
  client/
    state/                        # ConversationStore、selectors
    transport/                    # ControlChannelPool、TerminalStreamPool
    host/                         # 原生页签、视口保活、会话解析
    features/                     # connection/terminal/operations/batch/files/tunnel
    providers/                    # 来源表单与挑战 UI
```

| 现有文件 | 处理方式 |
| --- | --- |
| `service.ts` | 先保留 facade，内部委托 Coordinator/OperationService；所有旧入口最终只调用门面，完成后删除过渡写状态 |
| `adapter.ts` | 拆出来源中立契约；SSH connect options 移入 ssh 私有模块；临时转换器承接旧接口 |
| `ssh-transport.ts` / `docker-engine.ts` | 保留经验证的底层行为，转为来源实现依赖；不同时重写协议细节 |
| `pty-stream.ts` / `pty-marker.ts` | 保留共享终端实现，补完成证据和中断/未知语义 |
| `terminal-control.ts` | 保留 lease/接管/读取门槛，迁入明确的唯一控制权服务 |
| `command-policy.ts` / `blacklist-policy.ts` | 保留策略集中入口，修复不确定解析；来源不得另设默认放行器 |
| `command-history.ts` / `agent-trace-store.ts` | 转成 OperationRecord 和人工输入观察的读取投影；purpose/summary 不再独立复制执行状态 |
| `terminal-batch.ts` / `batch-execution.ts` | 合并到 BatchService；保留同终端串行及总并发约束 |
| `visualization.ts` / `protocol.ts` | 迁到契约表与两个 gateway；统一回复和快照版本 |
| `tools.ts` | 工具名先兼容，仅做参数解析、purpose 和宿主调用方绑定 |
| `client/index.ts` | 留插件挂载与功能组装，移出连接、状态归并和操作流程 |
| `terminal-wake.ts` | 唤醒作为共享 ControlChannel 的订阅；替换完成后删除独立 socket 实现 |
| `shell-surface.ts` / `native-panel.ts` | 保留 keyed seat、vault、xterm 保活；删除经引用和集成验证确认不用的旧布局支路 |
| `workspace/tabs.ts` / `client/resource-select.ts` | 先验证公共和可选构建引用，再删除未接入生产的实现及仅测试自身的测试 |
| `overlay-api.ts` | 分别迁移 Host provider 与 Client UI；兼容桥完成迁移后退出 |

核心依赖规则：contracts 不依赖上层；domain 不依赖 I/O；providers 不导入 application 的具体 service；client 不导入 Host 运行代码。用导入检查和来源契约测试约束边界，不只用文件行数约束。

## 14. 对外工具与 SDK

现有工具名 `remote_connect/remote_services/remote_exec/remote_exec_many/remote_terminal/remote_history/remote_trace_summary/docker_*` 首期保留；内部统一转到门面。新增来源优先沿通用工具增加合法目标引用，来源特有 discovery 用明确工具暴露；不堆成接收任意 method/JSON 的万能执行工具。

Host SDK 最小操作：`listCapabilities`、`listProfiles`（按授权过滤）、`resolveTarget`、`openService`、`runOperation`、`getOperation`、`subscribe`、`openTunnel`、`release`。SDK 不导出原始 RemoteExecService、ProviderConnection、ssh2 client、密钥或可越过授权的 exec。

调用方获得由 Host 创建的 scoped client，绑定 owner 与允许能力；不能自行填 scope 冒充另一个对话。调用方卸载释放其句柄，不能关闭其他所有者使用的 service。API version 与 provider configVersion、控制协议版本分别管理。

## 15. 设计验收与完成定义

这项改造完成需要同时满足：

- SSH、Docker 本机、Docker over SSH 通过同一来源生命周期和操作服务，功能及故障回归均通过。
- 新增测试用第三来源时，只增加来源模块、注册和可选 UI，不修改核心的来源分支、通用历史、批次或客户端实体 reducer。该测试证明扩展契约，不能证明真实 Kubernetes/网关可用。
- 同一浏览器插件实例中同一对话只有一个控制连接；多视口共享状态且选中/分屏各自独立。
- 同一 operation 的 Host、AI 返回、批次和 UI 展示来自同一回执；不存在 completed 被不同模块解释为不同结果。
- 审批后换目标、换 generation、人工接管、排队取消、断线及重启均不导致迟到写入或未知操作重放。
- 旧数据迁移有原件、manifest、失败恢复及回滚说明；无凭据错误归并。
- 旧 WorkspaceTabs、独立 wake socket、双状态写入、旧批次执行路径按退出条件删除，而不是永久保留新旧两套。
- `pnpm check` 和补充类型检查通过；公共包与可选构建各自有结果；真实 DSH、SSH 和两种 Docker 路径的验收分别记录。未运行项保留 `NOT_RUN`。

基座首版完成不要求文件能力或真实第三来源全部上线。后续能力只能通过同一契约增加，不得因交付压力新建旁路状态与执行系统。
