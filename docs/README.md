# 文档索引

仓库的入口是 [README](../README.md)。这里只做导航：先看哪篇、每篇解决什么问题、哪些是过程记录。

## 使用与接口

现行有效，改行为时要一起改。

| 文档 | 内容 |
| --- | --- |
| [统一远程文件组件](remote-files.md) | 终端与文件共用连接身份；SFTP / Docker 两种后端、目录操作、递归上下传、编辑与冲突、逐项回执和验收边界 |
| [命令门禁策略](command-policy.md) | 判定矩阵（文档即测试）、按段判定的原因、解释器与 stdin 的 fail-closed 边界 |
| [控制协议与提供方扩展](control-protocol.md) | hello/snapshot 协商、v1 与 v2 信封、操作契约注册、版本兼容与验证边界 |
| [模型上下文预算](context-budget.md) | 工具返回、终端输出和历史记录如何控制上下文占用，截断与摘要规则 |

## 架构与评审

解释代码为什么这么分层，以及当前工程质量基线。

| 文档 | 内容 |
| --- | --- |
| [分层、契约与协议单源化](architecture-layering.md) | 目录依赖方向、契约层、宿主与浏览器两半的边界，layering 测试的规则来源 |
| [架构与工程打分](architecture-engineering-scorecard.md) | 按维度打分（v0.2.233 基线），列出扣分项与验证方式 |
| [远程服务连接基座设计](remote-foundation-design.md) | 连接、会话、操作账本、调度器与状态存储的整体设计 |

## 实施与迁移记录

带日期的过程材料，记录当时的决定和证据，不保证与当前代码逐行一致。

| 文档 | 内容 |
| --- | --- |
| [基座实施、迁移与验收计划](remote-foundation-implementation-plan.md) | 分阶段拆分、迁移步骤与验收口径 |
| [基座实施证据](remote-foundation-execution.md) | 各阶段落地了哪些文件、跑了哪些验证 |
| [基座客户端与控制协议实施证据](remote-foundation-client-validation.md) | 浏览器半与控制协议的实测记录 |
| [存储迁移与回滚](remote-foundation-migration.md) | 旧会话数据如何汇总进 `remote-exec/workspace`，失败时怎么回滚 |
| [终端与数据库共用插件：源码核对与集成建议](database-integration-plan.md) | 与 `dsh-database` 并存时的路由冲突与拆分建议 |
| [数据库集成实施记录](database-integration-progress.md) | 上述拆分的执行记录 |
| [SSH 密码记忆补齐](remember-password-validation.md) | DPAPI 保存密码的字段、边界与验证 |
| [SSH AI 包装指令回显修复](ssh-echo-fix.md) | 分片输入、窄终端与 ANSI 重绘导致的回显泄漏，以及过滤策略 |

## 交互设计笔记

单次改造的设计稿，写清了当时的约束、取舍和验收截图位置。截图在本地 `artifacts/`，该目录不入库。

| 文档 | 内容 |
| --- | --- |
| [连接列表交互改造：操作方图标、断开连接按钮、双击连接](design/连接列表操作方图标与手动连接.md) | 行首图标语义、断连与双击连接的边界 |
| [文件列表：类型图标 + 连接树式缩进/展开交互](design/文件列表图标与连接树交互统一.md) | 文件页与连接树的交互统一 |
| [新建浮层：锚定当前行 + 高度跟随内容](design/新建浮层锚定与自适应高度.md) | 浮层定位、最大高度与滚动策略 |
| [B 方案：关闭只断会话、删除只删记录](design/B方案-关闭保留连接与删除记录.md) | 关闭与删除的语义拆分 |
| [连接行图标语义修复计划](design/connection-row-icon-semantics.md) | 图标与状态、控制方的对应关系 |
| [连接行补重命名入口](design/connection-row-rename.md) | 行内重命名的触发、提交与冲突 |
| [指纹变化后的可执行确认](design/ssh-host-key-change-confirmation.md) | 主机指纹变化时的确认面板与重试条件 |

## 不在仓库里的材料

- `docs/01_最终系统方案与一个月实施计划.md` 是本地草案，被 `.gitignore` 排除，克隆后没有这个文件。
- `artifacts/` 是真机与隔离宿主的验收截图、报告，整目录不入库；需要时按文档里的路径在本机跑验收脚本重新生成。
- `private/` 是私有覆盖层，同样不入库；公开树不依赖它，缺失时相关验收步骤自动跳过。

## 验收脚本

`scripts/` 下的脚本需要在真实 DSH 宿主或本机 Docker / SSH 夹具上跑，和 `pnpm test` 的单元回归不是一回事：

| 脚本 | 用途 |
| --- | --- |
| `real-host-acceptance.mjs` | 真实宿主里的面板、连接树、终端与主题截图 |
| `dialogs-real-host.mjs` | 新建 / 关闭 / 修复弹窗的真机几何与状态 |
| `connection-tree-acceptance.mjs` | 分组、拖拽、搜索与原子写入 |
| `host-smoke.mjs` | 已安装 profile 的只读冒烟：版本三处一致、bundles 含插件、schemastery 内联、locale/icon 随包 |
| `repair-dialog-acceptance.mjs` | 容器修复弹窗的隔离渲染验收 |
