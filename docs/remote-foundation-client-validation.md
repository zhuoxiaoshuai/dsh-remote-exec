# 基座客户端与控制协议实施证据

日期：2026-10-05。本文记录源码和自动验收，不替代 DSH Desktop / 浏览器实机验证。

| 任务 | 已接入的生产路径 | 自动验收证据 | 实机状态 |
| --- | --- | --- | --- |
| F09 控制协议 | `control-contract.ts` 声明方法映射；`visualization.ts` 协商 controlVersion=2，统一 request/response/progress 信封，v1 兼容桥 | `control-v2.test.mjs` 使用真实 loopback WebSocket，覆盖查询、版本/方法/参数拒绝、私有登录 progress 和错误帧不能流入 PTY | NOT_RUN |
| F09 快照与增量 | 每对话 epoch/sequence；读取持久化操作记录期间缓冲领域事件，归并操作后发送当前 roster/traces/batch/operations/providerCapabilities；缺口请求完整快照 | `control-v2.test.mjs` 快照并发更新；`conversation-control.test.mjs` 事件缺口、epoch 变化、增量暂停、新快照恢复 | NOT_RUN |
| F09 PTY 流 | open 的 streamVersion=2 增量协商；attached 含 generation/cursor/startCursor/truncated，output 含 generation/cursor；旧 generation 与旧 socket 丢弃，缺口暂停输入并 stream-sync；重连重发权威尺寸 | `terminal-stream.test.mjs` 旧帧、游标缺口、输入 generation、Host 重启基线、截断尾部、同尺寸重发；`control-v2.test.mjs` 真实 WebSocket 旧输入拒绝与快照恢复 | NOT_RUN |
| F09 慢消费者 | 每 socket 待发送缓存 + 新帧最大 1 MiB，超过即仅 terminate 此 socket；不关闭远端 PTY；客户端显示恢复回放提示后重连 | `control-v2.test.mjs` 队列满的模拟 socket 终止和健康同级 socket 保持可写；真实网络拥塞压力尚未执行 | NOT_RUN |
| F10 共享控制与状态 | `client/index.ts` 真实使用 ConversationControlPool；当前对话唤醒与多个原生视图引用同一个 channel；status/control/error/risk 写同一个 services 实体 | 共享连接、晚挂载快照、状态漂移、重连、旧 socket 回调、隐藏视图不覆盖可见目标、对话删除清理 | NOT_RUN |
| F11 视图与清理 | 保留 keyed seat/vault 和每 service 的 TerminalStreamPool；删无生产引用的 WorkspaceTabs 与独立 terminal-wake，旧唤醒测试迁至共享 channel | 原生 seat/保活/多视口/终端流回归；`rg --hidden --no-ignore` 确认 WorkspaceTabs 无调用 | NOT_RUN |
| F11 私有来源兼容 | 保留 `resource-select.ts`，FinOS 选择器与 Pod 修复实际引用它；hello 私有字段和 progress 仍经过相同共享 channel | 私有 TypeScript 检查；公开 resource-select 回归与模拟私有登录 progress | FinOS 实机 NOT_RUN |
| 操作结果可见性 | 工具栏“记录”打开 OperationPanel；统一操作投影、unknown 提示、待保存提示；重试仅调用 persistence retry，不重新派发命令 | `operation-panel.test.mjs` 结果未知和仅重试保存；查询/订阅更新使用同一 operations 实体 | NOT_RUN |
| F04 SSH 指纹挑战 | roster 的 trustChallenge 冻结到恢复弹窗；v2 提交 challengeId/serviceId/attempt/generation/fingerprint，由服务比较并拒绝过期挑战 | `control-v2.test.mjs` 缺失/过期绑定拒绝与合法绑定转发；恢复 UI 指纹显示/人工核实复选框 | 真实指纹变化 NOT_RUN |

上述客户端/协议针对性验收共 **71/71 通过**。套件覆盖：control-v2、conversation-control、visualization、operation-panel、terminal-wake、client-resilience、terminal-chrome、shell-surface、terminal-stream、client-requests、resource-select。

兼容约束：v1 请求保持原帧。v2 的 SSH 测试不接受裸 fingerprint 覆盖信任，需对已创建 SSH service 的绑定挑战进行人工确认；v1 的历史 fingerprint 测试比较保留。PTY 流采用独立增量协商，老 Host 忽略 open 附加字段后继续 v1；Host 不把控制信封解释成输入。cursor 使用现有终端字符串的 UTF-16 长度；不声称字节游标。流 generation 是 shellGeneration，新浏览器 socket 的首个快照可以建立 Host 重启后的新基线。

本轮控制事件使用带 epoch/sequence 的 change 投影。来源能力列表来自 ProviderRegistry 的静态能力，不能把它解释为远端能力探测或独立 SDK actor 授权。稳定 SDK 与文件能力属于后续对应任务，本文不声称完成。
