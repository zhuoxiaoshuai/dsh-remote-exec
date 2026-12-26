# 模型上下文预算

本文件是工具返回值的唯一预算清单。任何新增工具或改变输出字段，都必须同步这里的上限。

## 总原则

- 预算只在**工具边界**生效。远端 transcript（每服务 200k）、命令历史存储（每服务 200k）、执行轨迹（每条 4k）仍按各自上限保留。
- 超出预算一律用 `truncated: true` + `omittedChars` 标记，并给出下一跳（`cursor` 或 `next`），不静默丢内容。
- 批量路径必须同时满足**单行预算**与**总量预算**，不允许随行数线性膨胀。

## 各出口

| 工具 | 单次预算 | 截断/续读 |
|---|---|---|
| `remote_exec` | 4000 字符（配置 `maxOutputChars`，硬顶 32000） | `truncated` / `omittedChars`，提示收窄命令或改用 `remote_log` |
| `remote_exec_many` | 总量 24000 字符；单行 800–4000 字符（按行数摊平） | 每行 `truncated` / `omittedChars`；`operation` 只保留 id/phase/outcome/dispatch/taskId |
| `remote_history` | 普通 12000 字符；带 taskId 时默认 10 条、preview 合计 8000 字符 | `cursor` / `revision` 续读；`omitted` 表示未返回条数 |
| `remote_terminal`（read） | 12000 字符；引擎侧最多取 16000 | `truncated` / `omittedChars`；带 `cursor` 与 `next` |
| `remote_log` | 回执 2048 字节；样本 ≤ 50 条 | `samplesTruncated`；扩大 `tail` 或收窄 `grep` |
| `remote_services` | 20 条摘要 + 20 个目录 | `truncated` + `next`，用 `query` 或 `folder` 收窄 |
| `remote_trace_summary` | summary ≤ 2000 字符 | 超出直接拒绝 |
| `remote_help` | 按 topic 返回，单 topic 一段 | 省略 topic 只返回目录 |
| `remote_exec_help` | 按 topic 返回，单 topic 一段；省略参数返回能力概览 + 工具目录 + 主题列表 | 无远端内容；query 未命中时返回工具目录与提示 |
| `remote_connect` | 单条服务摘要 | 不返回密码与连接细节 |
| `docker_list_containers` | 运行中容器列表（容器名 + 64 位 id） | 只返回运行态容器 |
| `docker_create_terminal` | 单条服务摘要 | 不返回密码与连接细节 |
| `remote_file_upload` | 传输回执 ≤ 200 条 items | 分页 `offset` / `limit` |
| `remote_file_download` | 传输回执 ≤ 200 条 items | 分页 `offset` / `limit` |
| `remote_remember_password` | 单条布尔结果 | 无 |
| `remote_file_transfer_status` | 单个传输任务摘要 | 完成会主动通知，不必轮询 |

## 最坏值

- `remote_exec_many`：32 × 800 + 固定元数据 ≈ **26k 字符**（原实现约 157k）。
- `remote_history`：≤ **12k 字符**（原实现 50k）。
- `remote_terminal` read：单次 ≤ **12k 字符**；连续轮询由模型自行控制，每跳都带 cursor。
- 单服务执行轨迹：100 条 × 4k 命令 ≈ **400k 字符**（原实现约 4M）。

## 变更纪律

1. 新增会返回远端内容的工具，先在 `src/context-budget.ts` 加常量与收口函数，再写工具。
2. 批量工具必须调用 `batchRowBudget(rows)`，不得直接把 N 条原始输出拼进一个返回值。
3. 任何放宽上限的改动都要在评审里给出“为什么单轮不会吃满上下文”的计算。
