# 分层、契约与协议单源化

本轮目标：**在不改功能语义的前提下，让已经存在但没有被强制的架构关系变成可执行约束**，并把 `service.ts` 的枢纽职责拆成三个可独立验证的部件。
全部改动是类型层、依赖方向与模块边界；回退按节末的映射表还原即可。

## 1. 分层规则（已被测试固化）

| 层 | 模块 | 允许依赖 |
|---|---|---|
| 契约层 | `src/contracts.ts` | 只允许 `import type`，零运行时导入 |
| 传输缝 | `src/adapter.ts`、`ssh-*`、`docker-*`、`files/*` | 契约层、`adapter.ts` |
| 基础设施 | `src/foundation/*` | 契约层、`adapter.ts`；不得值依赖 `service.ts` |
| 执行语义 | `src/exec-engine.ts` | 契约层、`adapter.ts`、`foundation/*`、`terminal-control.ts` |
| 编排层 | `src/service.ts` | 以上全部 |
| 对外面 | `src/tools.ts`、`src/visualization.ts`、`src/host/window.ts` | 编排层 + 契约层 |
| 浏览器半 | `src/client/**`、`src/window/**` | 契约层、`protocol.ts`（只读类型）；禁止 `node:*` / `ssh2` / `ws` 值依赖 |

规则的可执行版本是 `test/layering.test.mjs`（7 条：A 值依赖方向、B client 半运行时依赖、C 契约层零运行时导入、D 宿主不得引用 browser half、E 类型引用同样禁止、F 执行/传输层不认识 `RemoteExecService`、G 编排层行数上限）。它先把 `import type`、`export type ... from` 整条语句剥掉再匹配，多行 import 骗不过去；导入说明符一律按导入方目录解析成仓库内路径再比较（否则 `./service.ts` 会被误认成顶层 `service.ts`）；违反时直接打印文件与语句：

```
files/__layering-probe.ts: import { RemoteExecService } from '../service.ts'
```

## 2. 编排层拆分（P1）

`service.ts` 从 2178 行降到 **1178 行**（本轮 P2 继续拆出 `connections/{admin,lifecycle,credentials,creation,tree-ops,validation,row-target}`、`ssh-connect.ts`、`ssh-trust-flow.ts`、`docker-targets.ts`、`files/facade.ts`、`foundation/creation-flow.ts`），剩下的是**装配与快照投影**：路由、连接生命周期、恢复、管理操作、关闭/删除。行数上限由规则 G 守住（超过 1200 行测试失败）。首批部件：

| 模块 | 拥有的状态 | 不做什么 |
|---|---|---|
| `foundation/session-registry.ts` | `states`、`records`、`creating`、`recovery`、`restorePending`、`manualConnect`；`ensureState`/`state`/`statusOf`/`editable`/`markRecovery` | 不连接、不执行、不持久化；广播经 port 回调编排层 |
| `exec-engine.ts` | 每会话 `tail` 串行链、`operationRuns` 去重表；`exec`/`startInteractive`/`readTerminal`/`agentInput`/`interrupt` | 不持有连接记录与持久化；所需能力由 `ExecEnginePort` 注入（16 个方法） |
| `foundation/receipt-journal.ts` | 回执投影：`operations.subscribe` → command history + AI 轨迹 | 不产生回执，回执权威仍是 `OperationStore` |

稳定性保证：`SessionRegistry` 与 `ExecEngine` 的构造注入只改变「谁持有」，不改检查时点 —— `SESSION_RESET` / `TARGET_CHANGED` 的判定位置、租约 acquire/release 配对、`settle` 的 `not-run|unknown|succeeded` 三态、`tail` 串行语义全部原地保留。`service.states` 保留为只读 getter，供运维脚本与私有覆盖层测试按 id 观测。

## 3. 契约层与协议单源化（P2 / P3）

- 12 个共享形状从 `service.ts` 移入 `src/contracts.ts`；`service.ts` 只做同名再导出，既有 importer 零改动。
- `control-contract.ts`：`spec()` 改泛型，`CONTROL_DEFINITIONS` 去掉 `readonly ControlDefinition[]` 注解（该注解会把 `method`/`legacyType` 拓宽成 `string`，让守卫失效）；新增 `ControlLegacyType` 与末尾 `legacyFrameCoverage` 守卫。
- `protocol.ts` 补齐此前根本不在类型里的 13 个旧帧；末尾 `legacyFrameCoverage` 缺项时 `tsc` 直接失败并打印缺失类型名。
- 形状去重：`SshForwardView` 与 `SshForward` 同源；`SshTrustChallenge` 的线上形态由业务形态 `Omit + Partial` 派生 —— 不再有第二份手写字段表。
- **P2 覆盖层收口**：`HostOverlay` 的 11 个 hook 参数从 `RemoteExecService` 改为 `OverlayServicePort`（15 个方法），`foundation/source-definitions.ts` 不再以编排层为参数类型。`OverlayControlContext.service` 仍保留完整类型：控制命令要操作树、文件、批量与控制权，不属于 port。私有覆盖层实现未改动，`scripts/typecheck-overlay.cjs` 通过即证明边界成立。

## 4. ADR

### ADR-001 共享单 PTY + 标记切分执行（沿用）

- 决策：一个 service 一条长生命 PTY；`exec` 往同一 shell 写 `__DSH_BEG_<token>__ ... __DSH_END_<token>__$?`。
- 收益：agent 与人类共享同一终端，浏览器实时可见，无需镜像通道。
- 代价：执行模型锁死 POSIX；提示符/人类按键进同一 transcript，只能靠 `terminal-display.ts` 折叠。

### ADR-002 引入契约层

- 决策：共享形状进 `contracts.ts`，编排层只再导出。
- 收益：`foundation/`、`files/`、`client/` 依赖从「编排层」降到「数据形状」。
- 代价：同一形状两处可见，靠 `test/layering.test.mjs` 防止被反向填回去。

### ADR-003 注册表单源 + 编译期覆盖守卫

- 决策：`CONTROL_DEFINITIONS` 是唯一操作清单，`ControlRequest` 必须覆盖其 legacyType。
- 收益：协议漂移从「靠测试偶然发现」变成「编译不过」，错误直接给出缺失类型名。
- 代价：注册表不能加宽泛注解；私有覆盖层动态类型在守卫之外（有意为之）。

### ADR-004 状态所有权下沉到 SessionRegistry

- 决策：map 的创建与摘除只在 registry 内发生，编排层通过方法与只读 getter 访问。
- 收益：`close`/`remove`/`restore` 三个路径不再各自维护六张表；测试可直接构造 registry。
- 代价：`service.states` 这个只读 getter 成为对外观测面，新增写入必须走 registry。

### ADR-005 执行语义与回执投影分离

- 决策：`exec` 只在 `ExecEngine` 内实现，回执投影只在 `ReceiptJournal` 内实现，两者通过 port/回执订阅衔接。
- 收益：串行链、去重、接管、超时集中在一处；投影失败不会反过来影响执行结果。
- 代价：`ExecEnginePort` 有 16 个方法，新增执行期依赖需显式加进契约；port 变宽是可见成本。

### ADR-006 覆盖层走窄 port

- 决策：覆盖层 hook 只拿 `OverlayServicePort`；完整编排 API 只留给控制命令上下文。
- 收益：私有覆盖层不再需要认识会话表、回执、调度器。
- 代价：覆盖层需要新的宿主能力时必须先扩 port，而不是直接摸 service。

### ADR-007 编排层只做装配，行数上限进测试

- 决策：`service.ts` 只保留装配（port 组装、快照投影、路由），领域流程按其生命周期归属拆到 `connections/`（管理面）、`foundation/`（操作记录驱动的长流程）、`files/facade.ts`（文件门面）；`test/layering.test.mjs` 规则 G 断言不超过 1200 行。
- 收益：行数上限让「再堆一点逻辑」必须在评审里显式解释，而不是悄悄发生；新建/克隆/管理/凭据/树操作各自有唯一归属，测试可直接构造 port。
- 代价：port 数量增加（`ConnectionAdmin`、`ConnectionLifecycle`、`CredentialsPort`、`CreationPort`、`TreeOpsPort`、`CreationFlow`、`FileFacadeHost`），新增依赖需先扩 port；port 变宽是可见成本。

### ADR-008 单实例共享工作区终端

- 决策：一个插件进程只装配一个 `RemoteExecService`（`index.ts` 的 `serviceFor` 恒返回同一实例）。所有对话共享 roster、PTY 与 operation 账本；隔离靠宿主注入的 `actorKey`（含会话 id）与 `requestKey`，工具参数不参与身份判定。
- 收益：切换或删除对话不断链；agent 与人类共用同一 transcript；连接与内存随终端数线性，不随对话数增长。
- 代价：一个对话的长任务会占用共享调度槽位（`OperationScheduler` 全局并发 4，属 §5 已明确排除的公平性改造）；身份校验成为唯一隔离面，任何绕过 `actorKey` 的新入口都是安全缺口。
- 验收：`test/conversation-isolation.test.mjs`（工具参数不能改变作用域）、`test/workspace-sharing.test.mjs`。

### ADR-009 命令门禁模型与覆盖边界

- 决策：模型发起的命令只过一份灾难性黑名单（命中即拒、无审批通道、无 allow-all 档位）；人类按键不进分类器；文件上传/下载是唯一审批门，审批不可用、拒绝或取消一律 fail-closed。`command-policy.ts` 负责剥壳与递归判定。
- 覆盖范围（已实现）：`rm -rf /` 及 `/*`、`~`、`$HOME`、`${HOME}`、`--no-preserve-root`；对 `/` 递归 `chmod`/`chown`；格式化和块设备擦写（`mkfs*`、`wipefs`、`blkdiscard`、`fdisk`/`parted`、`nvme format`、`cryptsetup erase`、`sgdisk` zap、`badblocks -w`、`hdparm --security-erase`、`mdadm --zero-superblock`、`shred` 块设备）；`dd of=` 块设备与写块设备重定向。包装器（`sudo`/`env`/`timeout`/`bash -c`/`su|ssh -c`/`busybox` 跳转/`xargs`）、`eval`、`$()`、反引号、进程替换、输入重定向与 `find -exec` 都会被展开后再判定。
- 明确不覆盖（需人工确认）：解释器内联脚本（`python3 -c`、`perl -e`、`node -e`、`awk` 的 `system()`）、经远端脚本文件间接执行、目标机内部其他进程发起的动作。黑名单只挡已知灾难形态，**不是安全边界**。
- 代价：常规运维零摩擦，但完备性取决于这份清单；新增形态以「能否静态证明」为准，不靠堆正则。
- 验收：`test/command-policy.test.mjs`、`test/agent-command-gate.test.mjs`、`test/ai-discovery-risk.test.mjs`。

## 5. 未做（明确排除）

| 项 | 原因 |
|---|---|
| `OperationScheduler` 按会话公平配额 | 属行为变更（改变所有 exec 的调度顺序），需单独授权 + 两会话争抢验证脚本 |
| 协议 v1 退役 | 私有覆盖层与旧客户端仍在用；仅新增类型守卫，不删帧 |
| Windows 远端支持 | POSIX 执行模型是 ADR-001 的既成取舍 |
| 性能调优（并发/上限常量） | 无 profile 证据，避免按猜测改动 |

## 6. 验证

| 门 | 命令 | 结果 |
|---|---|---|
| 类型 | `tsc -b --force` | 0 error |
| 依赖方向 | `test/layering.test.mjs` | 7/7 |
| 回归 | `node scripts/run-tests.mjs`（并发 6） | 1310 例：1305 通过 / 0 失败 / 5 跳过 |
| 私有覆盖层类型 | `scripts/typecheck-overlay.cjs` | 0 error |
| 双包构建 | `tsdown` | host ESM 1.31 MB + client `__ModuleLoader__` CJS factory + window bundle |
| 规范 | `check-build.cjs`、`check-package.cjs` | OK |
| 打包 | `npm pack --dry-run` | 424 files，`lib/index.js` 含 `PLUGIN_VERSION` |

基线纠偏：`test/dialog-fit.test.mjs` 原先 9 例长期失败，根因不是几何断言，而是 harness 的 importmap 只映射 `react` 与 `react-dom/client`，而 `src/client/connection-dialog.ts` 值导入 `react-dom` 的 `createPortal`，整张浏览器模块图加载失败、`.re-dialog` 永不出场。补齐 `/vendor/react-dom-esm.js` 与映射后 27/27 通过；同时给该用例加了「页面侧 404/pageerror」诊断，后续同类失败会直接给出缺失模块名而不是只有超时。

## 7. 回退映射

| 改动 | 回退方式 |
|---|---|
| P1a 会话注册表 | 删除 `foundation/session-registry.ts`，把 `this.sessions.*` 还原为本地 map（`git diff` 可逐项对照） |
| P1b 执行引擎 | 删除 `exec-engine.ts`，把五个转发方法体还原；`truncate/timedOutError/attachRunId` 回 `service.ts` |
| P1c 回执投影 | 删除 `foundation/receipt-journal.ts`，恢复构造里的 `operations.subscribe` |
| P2 覆盖层 port | `overlay-api.ts`/`source-definitions.ts` 的 `OverlayServicePort` 还原为 `RemoteExecService` |
| P3 形状去重 | `protocol.ts` 恢复两份本地 interface |
| P2 续：管理/凭据/树/SSH/文件门面 | 逐个删除 `connections/{admin,lifecycle,credentials,creation,tree-ops,row-target}.ts`、`ssh-connect.ts`、`ssh-trust-flow.ts`、`docker-targets.ts`、`files/facade.ts`、`foundation/creation-flow.ts`，把 `this.x.delegate(...)` 还原为原方法体（`git diff` 可逐项对照） |
| P0 测试夹具 | `dialog-fit.test.mjs` 撤回 importmap 与诊断即可回到原有失败 |

三类改动互不依赖，可分层回退；`lib/` 是生成物，重新 `tsdown && tsc -b --force` 即可重建。
