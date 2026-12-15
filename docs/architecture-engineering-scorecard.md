# dsh-remote-exec 架构与工程打分（v0.2.233）

> 评审范围：公开树 `src/`（24,883 行 / 118 文件）、`test/`（18,113 行 / 111 文件）、`docs/`、`scripts/`、CI、打包配置；私有覆盖层只做类型门验证，不评功能。
> 评审方式：静态阅读 + 实跑质量门 + 关键路径逐段核对。**未改动任何源文件**；构建只重新生成 `lib/`（已 gitignore，`git diff` 为空）。

## 一、结论：87 / 100

| 口径 | 分数 | 一句话判断 |
|---|---|---|
| **功能分** | **88 / 100** | 能力面已到"生产可用"档：SSH（含跳板机、指纹钉扎、DPAPI 凭据）、Docker（本机 engine / SSH 远端）、共享 PTY、SFTP 文件工作区、批量、隧道、日志聚合、14 个工具 + 审批门、覆盖层扩展点，闭环完整。 |
| **工程分** | **87 / 100** | 依赖方向、协议单源、生命周期、幂等、有界资源都有**可执行断言**而不是文档承诺；扣分集中在编排层残余领域逻辑、文档常量漂移和 v1 协议债。 |
| **综合** | **87 / 100** | 显著高于普通 DSH 插件水平；不是"看起来规范"，而是"规则跑不过就红"。 |

最有说服力的两点：1310 例回归 **0 失败**、7 条分层规则 **7/7**、`tsc -b` + 覆盖层类型门 **0 error**、双包构建与包规范全绿——这四项在同一个提交上同时成立。

## 二、系统架构（实际部署形态）

```mermaid
graph TD
  Browser["浏览器半 client/ 66 文件<br/>terminal-pane / files-panel / connection-tree / dialog-kit"]
  WS["WS 协议 visualization.ts<br/>v1 帧 + v2 ControlRegistry"]
  Win["独立窗口路由 host/window.ts<br/>一次性 token + peer 限流"]
  Tools["工具面 tools.ts<br/>14 个工具 · 文件传输唯一审批门"]
  Orch["编排层 RemoteExecService<br/>service.ts 1,089 行 · 装配与投影"]
  Engine["执行语义 ExecEngine<br/>会话串行链 · 回执去重 · 接管/超时"]
  Reg["SessionRegistry<br/>会话/记录/recovery 唯一归属"]
  Coord["ConnectionCoordinator<br/>单飞连接 · generation 丢弃陈旧回调"]
  Ops["OperationStore<br/>回执 + 墓碑账本 · 原子写 · 进程锁"]
  Sched["OperationScheduler<br/>并发 4 · 上限 512 · 同 key 串行"]
  Files["FileFacade → FileService<br/>任务/票据/删除计划 · 全部有界"]
  Ad["适配器缝 adapter.ts"]
  Far["远端：SSH jump→target / docker exec / FinOS"]
  Disk[("DSH_HOME/remote-exec<br/>connections.json · workspace · receipts")]

  Browser -- "WebSocket" --> WS
  Browser -. "系统浏览器" .-> Win
  WS --> Orch
  Win --> WS
  Tools --> Orch
  Orch --> Engine
  Orch --> Reg
  Orch --> Coord
  Orch --> Files
  Engine --> Ops
  Engine --> Sched
  Files --> Ops
  Orch --> Ad
  Ad --> Far
  Ops -. "原子写/锁/降级" .-> Disk
```

分层是被测试强制的（`test/layering.test.mjs` 7 条）：契约层零运行时导入、`foundation`/`files`/`client` 不得值依赖编排层、宿主不得引用浏览器半、执行/传输层不得认识 `RemoteExecService`、编排层 ≤1200 行。

## 三、打分模型

| 维度 | 权重 | 分数 | 关键证据 | 扣分原因 |
|---|---|---|---|---|
| 功能完整度 | 20% | 9.0 | README 能力面与 `tools.ts` 注册表由 `docs-contract.test.mjs` 双向对齐；SSH 跳板/指纹/DPAPI、Docker 双模式、SFTP 文件、隧道、批量、日志、共享终端 | Windows 远端不支持（POSIX 执行模型的既成取舍） |
| 架构与分层 | 15% | 8.8 | 8 条 ADR；契约层 + 窄 port（`ExecEnginePort` 16 方法、`OverlayServicePort` 15 方法）；7 条可执行规则 | `service.ts` 1,089/1,200 行仍含重连状态机；客户端 3 个 ~950 行文件 |
| 生命周期与可靠性 | 15% | 9.2 | 单飞连接 + generation 双检；dispatch 前重查取消/租约/目标指纹（`exec-engine.ts:152-158`）；失败三态 `succeeded/failed/unknown`；回执原子写 + 进程锁 + 降级不覆盖原文件 | 调度器无跨会话公平；性能预算未测 |
| 安全 | 15% | 9.0 | 灾难命令硬拒绝（`command-policy.ts` 按段判定：换行/`;`/`&&` 分段，管道与 stdin 喂解释器 fail-closed，`find -exec`/`ssh host <cmd>` 内层命令递归判定，剥壳 + `$()`/`eval`/`sh -c`/`cmd /c`）；根目标收敛 `~`/`$HOME`/`.`/`..`；策略矩阵由 `command-policy-doc.test.mjs` 反向校验；主机密钥先比 `~/.ssh/known_hosts`（含 `|1|` 哈希主机名），不一致直接 `HOST_KEY_MISMATCH`，未知主机按 `hostKeyPolicy` 走 TOFU 或 `strict`，没有校验器就 `HOST_KEY_UNVERIFIED` 拒绝；指纹变化走一次性 challenge；凭据只走 stdin + DPAPI，不回传浏览器/模型；窗口一次性 token + peer 限流 | 解释器内联脚本与 `>` 写任意路径不在覆盖内（已在 `docs/command-policy.md` 声明）；命令无审批是设计取舍 |
| 测试与验证 | 10% | 9.4 | 122 文件 / 1,163 个顶层 `test()` / 实跑 1,385 例 0 失败；layering 7 条；UI 几何用真实 chromium（`dialog-fit`）；专项覆盖 `lease-release`/`close-queued`/`session-reset`/`failed-creation`/known_hosts 命中与吊销/后台作业 unknown | 无覆盖率门槛；无性能回归 |
| 可维护性与冗余 | 10% | 7.6 | 全库仅 2 处 TODO/`as any`；契约单源 + `legacyFrameCoverage` 编译期守卫 | 死代码（`service.ts:83`）、空方法（`:425`）、v1 协议共存、文档常量漂移 |
| 工程化与交付 | 8% | 8.6 | CI 四门（类型→依赖方向→回归→构建+包规范）；`check-build`/`check-package` 守 host ESM 与 client `__ModuleLoader__`；安装不做 DSH 版本门禁（`check-package.cjs:12` 断言不写 `engines.dsh`） | Node 22/24 契约未覆盖；无 release/npm 发布流程 |
| 交互与可观测 | 7% | 8.6 | 加载/空/错误/陈旧/取消/进度态齐；快照降级按字段隔离并留文件名；command-risk、agent-trace、operation 回执 | 队列水位（running/queued）未上抛到 UI |

加权：`9.0·.20 + 8.8·.15 + 9.2·.15 + 9.0·.15 + 9.4·.10 + 7.6·.10 + 8.6·.08 + 8.6·.07 = 8.84` → 88/100。

## 四、发现（按严重度；无 blocker）

### 中

**F1 文档输出上限与实现差 10 倍**
- 证据：`README.md:81`、`README.zh.md:87` 写"保留输出 40,000 字符"；实际默认 `maxOutputChars = 4_000`（`src/index.ts:48`、`src/service.ts:85`），另有第三处默认 `40_000`（`src/pty-marker.ts:306`）。
- 触发：任何按 README 校准上下文的模型或按 README 调参的运维。
- 影响：模型误判可用输出预算（4k 就截断却以为是 40k），运维按错量级配置。
- 置信度：高（三处源码可复核）。最小修正：改两处 README 数字；把 `pty-marker` 的兜底默认改为必传，避免第二份权威。

**F2 Node 版本契约自相矛盾**
- 证据：`package.json:7` `engines.node = ">=24"` 且 `scripts/check-package.cjs:9` 强制该字面量；`README.md:26` 宣称支持 `^22.19.0`。本机实测 `v22.23.2` 下 1,310 例全绿。
- 影响：22.x 用户 `npm add` 被 engines 拒绝；用 `--ignore-engines` 绕过则进入 CI 从未验证的组合。
- 最小修正：统一为 `>=24`，或恢复 22 支持并在 CI 加 22 矩阵（二者取一，不要两份说法）。

**F3 入口注释与实现相反**
- 证据：`src/index.ts:54` 注释 "isolated conversation services"；`:84` `const serviceFor = (_sessionId?) => service` 返回**同一个**共享实例。
- 影响：维护者按注释推断多会话隔离；真实隔离靠 `actorKey`/`requestKey`（`conversation-isolation.test.mjs` 已验证作用域取自宿主身份而非工具参数）。
- 最小修正：改注释为"单实例共享工作区"，并把这条语义写进 ADR（见 F4）。

**F4 关键架构/安全决策缺 ADR**
- 证据：`docs/architecture-layering.md` 有 ADR-001~007，覆盖分层、契约、拆分；**没有**记录"所有对话共享单实例终端"（只在 README 文本里）和"命令门禁=仅灾难黑名单、无审批通道；文件传输是唯一审批门"。
- 影响：安全语义无法按 ADR 追溯；新人容易把"无审批"理解成漏做而非取舍。
- 最小修正：补两份短 ADR（模板如下）。

**F5 编排层仍含领域流程，规则 G 只测行数**
- 证据：`src/service.ts` 1,089/1,200 行；`restartConnection`/`runRestart`（`:142-196`）是完整的 epoch 重连状态机（while + 显式重试分支）。
- 影响：行数上限只剩 111 行余量，后续功能要么挤占余量要么漂移；"超限就解释"挡不住"职责回灌"。
- 最小修正：把自动重连下沉 `connections/lifecycle.ts` 或新建 `foundation/reconnect-flow.ts`；给规则 G 追加结构断言（编排层不得出现 `while` 循环与私有状态 `Map` 声明），而不只是行数。

**F6 无跨会话调度公平**
- 证据：`foundation/operation-scheduler.ts:26`（并发 4、上限 512）、`:89`（全局单例）；按 key 串行但不按会话轮转。文档"未做"表已明确排除该改动。
- 触发：一个对话提交 32 条批量命令可占满 4 个槽位。
- 影响：其他对话命令延迟（不超时、不失败）。属于已知取舍，不建议此刻改行为。
- 最小修正：把 `snapshot()`（running/queued）上抛到 hello/状态条，让排队可见。

### 低

**F7 性能预算只在文档里**：`docs/remote-foundation-design.md:496` 承诺 200ms 状态反馈、10 终端并发、100 次开关回基线，但仓库无对应基准脚本或测试。修正：加非阻塞 `scripts/bench-terminal.mjs`，文档标注最近测量时间。

**F8 死代码与空实现**：`service.ts:83` `INTERNAL_AGENT` 未使用（只有 `exec-engine.ts` 的同名符号在用）；`service.ts:425` `activate()` 空方法。修正：删除或注明保留原因。

**F9 客户端三个 ~950 行文件**：`dialog-kit.ts` 970、`connection-drawer.ts` 953、`client/index.ts` 950。功能有测试兜底，但评审与合并成本偏高。修正：按弹窗/抽屉/会话控制拆子模块，不阻塞发布。

**F10 v1 协议长期共存**：`protocol.ts:33-99` 旧帧 + `control-contract` 的 `legacyType` 全覆盖守卫；私有覆盖层仍依赖 v1。修正：给 v1 标弃用时间表，v2 全量后再删帧。

**F11 分发体积**：host bundle 1.34MB、window page 1.94MB、tgz 3.34MB、`lib/` 12.4MB；window 页重复打包 xterm。修正：评估 window 页按需加载或共享 chunk，非阻塞。

**F12 解释器绕过边界未文档化**：`command-policy.ts` 已覆盖 `eval`、`sh -c`、`su/ssh -c`、`busybox` 跳转、`find -exec`、`$(...)`/反引号、进程替换、输入重定向，但 `python3 -c`、`perl -e` 这类内联脚本不解析。触发：模型被诱导用解释器执行危险动作。影响：灾难保护并非全覆盖，README 的表述容易被读成全覆盖。修正：**不改解析器**（继续加规则会变成军备竞赛），在 README/ADR 明确覆盖边界并要求人工确认。

## 五、建议补齐的两份 ADR

### ADR-008: 单实例共享工作区终端

- **Context**：DSH 的对话是可切换、可删除的；用户期望"开着的 shell 不因切对话而断"，而每会话一实例会导致重复 PTY 与状态分裂。
- **Decision**：一个插件进程内只装配一个 `RemoteExecService`，所有对话共享 roster 与 PTY；隔离下沉到 `actorKey`（宿主注入的会话身份）与 `requestKey`，工具参数不参与身份判定。
- **Alternatives**：每对话一实例（隔离强、但 shell 随对话消失、内存随对话数线性增长）；每浏览器一实例（更难与 agent 共享）。
- **Consequences**：正面——切换/删除对话不断链，agent 与人类共用同一 transcript；负面——一个对话的长任务会占用共享调度槽位（F6），身份校验成为唯一隔离手段。
- **Trade-offs**：可用性与"终端生命周期跟对话走"的直觉之间，选择可用性。

### ADR-009: 命令门禁 = 仅灾难黑名单，文件传输是唯一审批门

- **Context**：逐条审批会让 agent 的常规运维不可用；完全放行又违背最小安全底线。
- **Decision**：模型发起的命令只过一份灾难性操作黑名单（命中即拒、无审批通道、无 allow-all），其余直接执行；人类手敲不进分类器；文件上传/下载是唯一审批门，审批不可用/拒绝/取消一律 fail-closed。
- **Alternatives**：全量审批（体验崩坏）；白名单（维护不可持续）；`danger-full-access` 开关（会把硬拒绝降级，已明确不做）。
- **Consequences**：正面——常规运维零摩擦、灾难操作有底线，且换行、管道喂 shell、stdin 脚本已 fail-closed；负面——解释器内联脚本等间接形态仍不在覆盖内（F12），安全责任部分回到使用者，边界见 `docs/command-policy.md`。
- **Trade-offs**：可操作性优先，接受"黑名单只挡已知灾难形态"的不完备性，但必须把边界写在用户能读到的地方。

## 六、验证状态

| 门 | 命令 | 实测结果 |
|---|---|---|
| 类型 | `tsc -b --pretty false --force` | 0 error（exit 0，无输出） |
| 覆盖层类型 | `node scripts/typecheck-overlay.cjs` | 0 error（exit 0） |
| 依赖方向 | `node --experimental-transform-types --test test/layering.test.mjs` | 7/7 通过，251ms |
| 全量回归 | `node scripts/run-tests.mjs` | 1,310 例：1,305 通过 / 0 失败 / 5 跳过，61.2s |
| 双包构建 | `gen-xterm-css + gen-file-icons + tsdown` | host `lib/index.js` 1.34MB（ESM）+ window page 1.94MB，构建 3.5s |
| 规范 | `check-build.cjs`、`check-package.cjs` | 均 OK（host ESM / client `__ModuleLoader__` / exports / engines） |
| 仓库卫生 | `git ls-files` | tgz、`*.log`、`private/`、`lib/` 均未入库；最大跟踪文件为 `pnpm-lock.yaml` 80KB |

**未验证项（不要用上表推断）**：
1. **Node 24 未实跑**：本机 v22.23.2，CI 契约是 24 —— 按 AGENTS 的结论，本地绿灯不等于 CI 契约成立。
2. **真实 DSH 宿主未验证**：`scripts/real-host-acceptance.mjs` 未执行，插件在运行中的 dsh 里的装配、准入、窗口路由未实证。
3. **真实 SSH / Docker 目标未验证**：无真实跳板机、容器、FinOS 网关；`docs` 里的"真实宿主"结论本轮不背书。
4. 私有覆盖层只过了类型门，功能未评审。

## 七、下一步优先级（建议）

1. 先修 F1/F2（纯文档，成本最低、误导最大）。
2. 补 ADR-008/009 并改 F3 注释（把已成立的决策写成可追溯资产）。
3. 把自动重连下沉 + 规则 G 加结构断言（F5），这是唯一会持续恶化的项。
4. F6/F7 只在有真实排队或延迟证据时动，避免按猜测改调度顺序（与仓库既有"未做"口径一致）。

## 八、修订记录

### 2026-12-06 · P0 收口

只改文档、契约口径、注释与死代码，不动执行语义；分数不变（87/100）。

| 项 | 状态 | 落地方式 |
|---|---|---|
| F1 输出上限 | **已收口** | 两份 README 的 40,000 改为默认 4,000（可配，下限 1,000）；新增 `DEFAULT_MAX_OUTPUT_CHARS` 于 `adapter.ts`，`index.ts`/`service.ts`/`pty-marker.ts` 共用 |
| F2 Node 口径 | **已收口** | `engines.node` 改为 `>=22.19.0`（安装不设版本门）；CI 与 `.nvmrc` 保持 Node 24 作唯一测试基准；README 两份、`AGENTS.md`、`check-package.cjs` 及其用例同步 |
| F3 入口注释 | **已收口** | `index.ts` 注明单实例共享工作区，隔离靠宿主注入的 `actorKey`/`requestKey` |
| F4 决策缺 ADR | **已收口** | `docs/architecture-layering.md` 追加 ADR-008（单实例共享终端）、ADR-009（命令门禁模型与覆盖边界） |
| F8 死代码 | **已收口** | 删除未使用的 `INTERNAL_AGENT`；`activate()` 保留并注明为何是 no-op（websocket 生命周期仍在调用） |
| F12 解释器边界 | **已文档化** | ADR-009 与两份 README 的命令策略段明确：`python3 -c`/`perl -e`/`node -e`/`awk system()` 不在黑名单覆盖内 |
| F5/F6/F7/F9/F10/F11 | 未动 | 属 P1/P2，需单独授权 |

验收（2026-12-06 实跑，Node 22.23.2 本机；CI 基准仍为 Node 24）：`tsc -b` 0 error · 分层 7/7 · `docs-contract` 2/2 · 回归 1,310 例 / 1,305 通过 / 0 失败 / 5 跳过 · 覆盖层类型 0 error · 双包构建 + `check-build`/`check-package` OK。

