# 远程服务连接基座：实施证据

日期：2026-10-05—2026-10-06。当前分支 `main`，实施起点 `2f6d7cc65978318b6d17f6a4ffebe67c4cf9b58e`；起点已有用户未提交的 SSH 配置、跳板、转发及打包修改。本次保留这些修改，没有提交或安装插件。

## 实际架构

```mermaid
flowchart TD
  Browser[浏览器共享 ConversationControl] --> Protocol[v2 控制信封 / v1 兼容转换]
  AI[AI 工具与审批] --> Facade[RemoteExecService 门面]
  Protocol --> Facade
  Facade --> Registry[ProviderRegistry / SourceDefinition]
  Facade --> Coordinator[ConnectionCoordinator]
  Facade --> Operations[OperationStore 统一回执]
  Facade --> Scheduler[Host OperationScheduler]
  Registry --> SSH[SSH]
  Registry --> Docker[本机 Docker / SSH Docker]
  Registry --> Overlay[现有私有 overlay 兼容桥]
  Coordinator --> Session[每 service 一个共享 PTY]
  Operations --> Projection[批次 / 历史 / AI 记录 / 客户端投影]
  Session --> Tunnel[TunnelService]
```

三个 agent 分别处理客户端与协议、SSH 身份与来源及隧道、操作存储与调度；主 agent 处理策略、AI 审批入口、批次和记录投影、集成与证据。

## 已接入生产调用链的变更

- `ConnectionCoordinator` 统一 connect 的单次请求、generation、旧回调过滤、失效与关闭；`RemoteExecService` 保留共享 PTY 和控制权。
- `ProviderRegistry` 注册能力；`SourceDefinition` 统一配置恢复、修复、快照、克隆和删除。SSH、Docker、私有 overlay 使用同一入口。第三测试来源通过真实门面的存储恢复与完整调用链验证，不代表真实第三协议实现。
- `OperationStore` 保存请求摘要和结果，不保存执行参数正文。派发前保存 attempted，派发后无法确认时记 unknown；重启不重放。最终结果保存失败保留内存结果，只重试保存。容量满时拒绝新增，保留去重记录。
- AI 单命令、交互 start、批量和页面批量使用统一回执；历史与 AI 记录附带同一 runId/outcome。旧 status 字段仍作为显示兼容字段，结果判断使用 outcome。
- 克隆和打开转发也使用同一持久化回执；重启后重复克隆读取原实体，原实体已经删除或结果 unknown 时拒绝重新创建。自动分配的转发端口保存实际端口。
- 共享 Host 调度限制总并发和队列长度；同 service 继续串行。批次取消仅取消未派发成员，已派发结果按实际证据归类。
- `ConversationControl` 每对话共享控制连接、恢复、实体状态、批次、操作和 AI 记录；终端流仍按 service 共享。移除独立 wake socket 和无生产引用的 WorkspaceTabs。私有组件依赖的 resource-select 保留。
- v2 协议使用 request/response/progress/snapshot/event；快照含 epoch/sequence，缺口请求快照；旧 v1 和私有进度帧通过兼容入口。
- PTY 流协商 v2，携带 Shell generation 与 UTF-16 cursor；旧代输入/输出拒绝，游标缺口重取有界快照。每 socket 待发送数据和帧合计超过 1 MiB 时断开该 socket，不关闭共享会话。
- SSH profile 保存解析后的目标身份，目标和跳板秘密分别绑定；jump-only 修复不改变目标凭据。主机信任按 host/port 共享，冲突的旧记录不静默接受。新确认挑战绑定 service/attempt/generation/指纹和期限。
- Docker 恢复不自动替换成同名新容器；必须明确选择。
- 来源可注册明确的配置 encode/decode。SSH/Docker 已有白名单；未知旧 overlay 的字段过滤保留为兼容路径，尚未退出。
- 策略对无法确定
- 的 shell 结构要求审批，毁灭性重定向硬拒绝；AI 分片输入每次接受独立授权，不能通过分片获得自动执行许可。
- `TunnelService` 持有每连接的转发定义、待监听请求和句柄；关闭/停止先取消，迟到 listener/channel 立即释放。同端口同目标请求共享一次 bind，不同目标必须先停止。
- 提供显式备份、版本迁移、中断重入、回滚归档和死进程锁恢复；操作限定目录与文件映射，原件散列校验。[使用与边界](remote-foundation-migration.md)。

## 任务状态与剩余工作

状态区分源码完成、受控验证和真实验收。目标计划不能由单次测试替代。

| 任务 | 当前状态 | 剩余退出条件 |
| --- | --- | --- |
| F01 基线 | 已记录 | 最终 gate 结果补充在下表 |
| F02 关键缺陷 | 已修复并增加回归 | 安装环境验收 |
| F03 身份与配置 | 部分实现 | profile/binding 独立 Repository；全部旧来源显式 codec |
| F04 凭据与信任 | 已加固现有实现 | 独立 CredentialVault 抽象和所有挑战类型统一；v1 兼容退出 |
| F05 连接核心 | 核心及独立终端/文件/隧道资源归属已接入 | open/reconnect 持久化去重 |
| F06 来源迁移 | 已接入来源 hooks | 私有来源 UI/tool 扩展仍使用旧 ABI 兼容桥 |
| F07 操作回执 | 执行、克隆、打开隧道及文件任务已接入 | 其他管理操作同一回执；历史旧记录迁移 |
| F08 授权 | 命令与输入授权已加固 | 细粒度 foreground 输入 grant；独立 AuthorizationService |
| F09 控制协议 | v2 已接入并保留 v1 | 支持的安装版本兼容验收与 v1 退出时间 |
| F10 共享客户端状态 | 已迁移 | Desktop 多窗口真实验收 |
| F11 视口与冗余 | 已迁移并删除无引用模块 | 安装后的隐藏/显示/唤醒验收 |
| F12 隧道 | 生命周期已加固；loopback 通过 | 真实来源验收；非 terminal 能力消费者 |
| F13 迁移 | SSH profile 兼容迁移及通用迁移/回滚工具已实现；10 项演练通过 | 各历史格式的正式 recipe、安装目录迁移验收 |
| F14 文件能力 | 本轮已实现公共组件、SSH SFTP、Docker 双入口 | 详见 remote-files.md；DSH 浏览器实机验收及 FinOS 原生接口待完成 |
| F15 扩展契约 | 第三测试来源已验证 | 全能力契约 suite |
| F16 真实验收 | 本轮隔离 OpenSSH、GNU/BusyBox 的本机 Docker 与 SSH Docker 文件验收通过 | DSH Web/Desktop/AI、用户外部目标及 FinOS 文件接口独立验收 |
| F17 包与发布 | 检查中 | 安装验收；本次不发布 |
| F18 稳定 SDK | 后续阶段 NOT_STARTED | 真实消费者与版本承诺 |
| F19 真实第三来源 | 后续阶段 NOT_STARTED | 实际协议接入与验收 |

## 检查证据

| 检查 | 实际结果 | 边界 |
| --- | --- | --- |
| 实施前全量测试 | 324 项：307 pass、16 fail、1 skipped | 16 项均是 SSH config 读取权限失败 |
| 第一轮集成全量测试 | 358 项：352 pass、5 fail、1 skipped | 失败已定位并继续修复，不作为最终 gate |
| 定向连接/策略回归 | 10/10 pass | 受控数据与 fake session |
| 来源生产门面测试 | 3/3 pass | 第三测试来源、缺失密钥恢复、容器身份固定 |
| SSH profile/trust/配置 | agent 定向检查通过 | 包含隔离目录 DPAPI 和 loopback ssh2；没有读取真实秘密 |
| 协议与共享控制 | agent 18/18 pass | loopback WebSocket 与受控浏览器 socket |
| 最终全量/构建/包 | `pnpm check` PASS：407 项，406 pass、0 fail、1 skipped；build/package 通过 | 跳过项是本机 Docker Engine pipe 不可用；不是真实容器验收 |
| 公共与私有 overlay 类型 | `pnpm typecheck` PASS | 包含 private 全部类型，不代表私有协议实机通过 |
| 管理操作重启/去重 | 3/3 pass | 磁盘重建、unknown 克隆、自动端口及停止后不重开 |
| 存储迁移/回滚 | 10/10 pass | 临时目录；非真实用户数据 |
| 公共构建 | `node scripts/public-pack.cjs` PASS | 公共 overlay 分支和敏感配置排除检查；没有发布或安装 |
| 本地生成文件恢复 | `node scripts/public-pack.cjs restore` | 恢复私有 overlay 本地构建；不修改源码 |
| diff 格式 | `git diff --check` PASS | Git 的 LF/CRLF 提示不属于格式错误 |
| 已安装 DSH、真实目标 | NOT_RUN | 本次没有安装或重启宿主，没有对实际远端执行命令 |

## 架构评审后的保留边界

核心连接、执行结果、共享客户端状态已形成实际共用入口。仍有需要逐步退出的兼容代码：来源专属工具/表单注册、旧 overlay ABI、旧历史 status 字段、v1 控制帧、未知来源的字段名秘密过滤。它们在本次源码中可定位，不能宣称已完成全部设计任务。

完整 V1 退出仍按实施计划的 M0–M5 案例执行，尤其是迁移/回滚和安装环境验收。SFTP 已在本轮文件组件中实现；稳定 SDK、真实第三来源继续保留后续验收边界。文件组件的新增证据见 [统一文件组件](remote-files.md)，本表旧检查证据保留原运行时点。
