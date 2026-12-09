# B 方案：关闭只断会话、删除只删记录

## Context

现状（`src/service.ts:1348-1364`）关闭终端时会 `records.delete(id)` + `saveConnections()`，而 `saveConnections()` 会 `treeStore.reconcile(records ids)`，于是「关闭」同时删掉了保存的连接配置和树节点。用户无法只关闭会话而保留连接，也无法在不影响运行中终端的前提下清理连接列表。

目标语义：

- **关闭**：只结束会话，保存的连接保留（树节点保留，可再次打开）。
- **删除**：新增能力，只删保存记录与树节点，运行中的终端继续跑。
- **打开**：纯客户端行为——attach 后聚焦第一个，不新增宿主接口。

关键约束：终端 `open` 帧要求 `service.list()` 命中（`visualization.ts:529-543`），而 `list()` 只遍历 `states`（`service.ts:413-420`）；`st.lifetime` 被 abort 后 `connect()` 会拒绝（`service.ts:498`），`TerminalControl.close()` 会永久 `closed = true`（`terminal-control.ts:51-56`）。因此「关闭后仍可 attach」的唯一可行做法是：**保留记录 + 用一份全新 state 顶替已拆毁的运行态**（与启动恢复 `service.ts:284-292` 同一形态），而不是保留原 state 对象。

## 实现步骤

### 1. `src/service.ts`：关闭语义

改 `closeService(id)` 为 `closeService(id, options?: { discard?: boolean })`：

- 保留现有：`lifetime.abort` → `control.close()` → `await this.close(id)` → 清理 `sshCredentials` / provider drop / `restorePending` / `pendingTrustKey` / `trustChallenges` / `commandRisks` / `traces.remove` / 发 `agent-trace` 与 `roster`。
- `this.states.delete(id)` 保留（必须换新对象）。
- 仅当 `options.discard` 时执行 `records.delete(id)` + `saveConnections()` + `views.prune([...records.keys()])`。
- 非 discard 且 `this.records.has(id)` 时：`this.ensureState(st.spec)` 重新种一份离线 state（新 `lifetime`/`control`，`status: 'offline'`），不发 `recovery`（不要用启动恢复的 `'pending'`，避免未使用的恢复提示）。
- 无保存记录的临时 service（测试里大量 `ensureState` 直建）保持旧行为：state 删除后彻底消失。

`discardCreation`（`service.ts:194`）改为 `this.closeService(id, { discard: true })`，失败创建仍清干净。

### 2. `src/service.ts`：新增只删记录的方法

```ts
async removeConnections(ids: string[]): Promise<TreeSnapshot | undefined>
```

- 去重 `trim`；空数组抛 `请选择要删除的连接`；> 64 抛 `一次最多删除 64 个连接`。
- 对每个 id：`records.has(id)` 才处理，**不存在的 id 静默忽略**（幂等）。
  - 删 `records` 条目。
  - 若存在 state 且 `status` 不是 `online`/`connecting`：拆掉这份离线残留（abort lifetime、`control.close()`、`await this.close(id)`、`states.delete`、清 `recovery`/`restorePending`/`pendingTrustKey`/`trustChallenges`/`commandRisks`/traces）。
  - 若 `online`/`connecting`：**完全不动 state**，终端继续运行。
- 最后 `saveConnections()`（触发 `treeStore.reconcile` 剪树）、`views.prune`、`ctx.emit('remote-exec/roster')`，返回 `this.treeStore?.snapshot()`。

`treeRequest`（`service.ts:167-174`）在 `mutate` 之前拦截：`action === 'removeConnection'` → `this.removeConnections(params.ids)` → 直接返回快照；仍按现有规则 `action !== 'get'` 时广播 roster。

### 3. `src/control-contract.ts`：控制契约

- `ControlResultMap` 增加 `'workspace.tree.removeConnection': ControlResultMap['workspace.tree.get']`。
- `ControlOperationMap` 增加 `'workspace.tree.removeConnection': { ids: string[] }`。
- `CONTROL_DEFINITIONS` 里以**独立 spec** 注册（不放进第 150 行的树操作数组，避免被强制要求 `expectedRevision`——删除记录是幂等操作，重试不应因 revision 冲突失败）：

```ts
{ ...spec('workspace.tree.removeConnection', 'workspace-tree-remove-connection', 'workspace-tree-result', { ids: 'strings' },
  {}, undefined, (params) => { /* 1..64 个非空、≤200 字符 */ }), validateResult: d => validateFields(d, { connectionTree: 'object' }) }
```

- 语义说明（写进代码注释）：调用方是浏览器侧栏（`workspace-tree-remove-connection`），返回最新 `{ connectionTree }`，不存在的 id 视为成功，批量上限 64。
- 协议版本不动：新增控制方法是叠加式，旧客户端只调用 `services.close`，行为按新语义（保留记录）对他们同样安全。

### 4. 客户端：三按钮 + 两套确认文案

`src/client/connection-drawer.ts`

- Props 增加 `deleteConnections(ids: string[], names: string[]): void`。
- `selected` 过滤条件补上「树里仍有该连接节点」（用已有 `index` + `nodeKey`），避免删除后残留选中态。
- 工具条（约 606 行）改为：`打开` / `关闭` / `删除` / `移动选中` / `取消`。
  - 打开：`disabled: !p.connected || !selected.some(id => rows.has(id))`；点击取第一个仍在 roster 的连接 `p.select(id)`（其余页签本就随 roster 挂载并 attach，符合「批量 attach 后聚焦第一个」）。
  - 关闭：沿用 `p.closeTerminals(selected)`。
  - 删除：`disabled: !writable || selected.length > 64`，点击 `p.deleteConnections(selected, names)`，`names` 取 `rows.get(id)?.name || id`。
- 作用范围：只对连接节点生效；文件夹不进入 `picked`（现状如此），混合选择不会把文件夹带进删除。

`src/client/terminal-chrome.ts`

- 改 `closeTerminalMessage`：去掉「此页签也会从其他浏览器移除」，改为「会话立即结束；保存的连接仍保留在连接列表，可再次打开」。
- 新增 `deleteConnectionMessage(names)`：单条 `移除“X”的保存记录，操作不可撤销；已打开的终端不受影响。`，多条 `移除这 N 条保存的连接记录，操作不可撤销；已打开的终端不受影响。`
- 新增 `DeleteConnectionDialog`（照 `CloseTerminalDialog` 的焦点/Esc/危险按钮模式，`aria-label: '删除连接'`，按钮文案「删除」/「删除中…」）。

`src/client/index.ts`

- 新 state `deleting?: { ids: string[]; names: string[] }`。
- 给 `ConnectionDrawer` 传 `deleteConnections: (ids, names) => { setDeleting({ ids, names }); drawerController.close() }`。
- 渲染 `DeleteConnectionDialog`，确认后 `query('workspace-tree-remove-connection', { ids })`，成功关弹窗、失败显示错误；busy 由请求维度控制。
- 未保存文件校验只属于关闭链路（`closeTerminals`），删除不触发。

### 5. README

- `README.zh.md:183` 段落末尾补一句：关闭终端只断开会话、保存的连接仍在连接列表；删除只移除保存记录，不影响已打开的终端。
- `README.md` 对应段落补同义英文一句。

### 6. 测试（只跑相关文件）

- `test/close-queued.test.mjs`：现有两条（无保存记录）应保持 `list().length === 0` 不变；新增带 `ConnectionStore` 临时目录的用例：
  - `should keep the saved connection offline when a saved connection is closed`
  - `should remove only the saved record without stopping a running session`
  - `should ignore an unknown id when removing connections`
  - `should reject more than 64 connections when removing`
- `test/control-contract.test.mjs`：注册存在性 + `ids` 非数组/空/超 64/超长被拒。
- `test/terminal-chrome.test.mjs`：更新关闭文案断言；新增删除文案单条/多条。
- `test/connection-tree-ui.test.mjs`：选中连接后工具条出现 打开/关闭/删除，并验证禁用态。
- 视运行结果微调 `test/connection-restore.test.mjs`、`test/management-operations.test.mjs`（它们依赖 close 后 roster 为空）。

## 行为变化（报告单列一节）

| 场景 | 改前 | 改后 |
| --- | --- | --- |
| `services.close` 关闭有保存记录的连接 | 结束会话 + 删记录 + 剪树节点 + 页签消失 | 结束会话，保留记录与树节点，连接转离线可再次打开 |
| 关闭无保存记录的临时 service | 彻底移除 | 不变（彻底移除） |
| 创建失败清理 `discardCreation` | 走关闭链路顺带删记录 | 显式 `{ discard: true }`，行为不变 |
| 多选工具条 | 移动/关闭/取消 | 打开/关闭/删除/移动/取消 |
| 关闭文案 | 页签从其他浏览器移除 | 会话立即结束、连接保留 |
| 删除（新） | 不存在 | 只删记录与树节点；运行中终端不受影响；离线残留页签一并消失 |
| 控制协议 | 无该方法 | 新增 `workspace.tree.removeConnection`，版本号不变 |

## 验证

```powershell
pnpm typecheck
node --test test/close-queued.test.mjs test/control-contract.test.mjs test/terminal-chrome.test.mjs test/connection-tree-ui.test.mjs test/connection-tree.test.mjs test/connection-tree-model.test.mjs test/connection-restore.test.mjs test/service.test.mjs test/management-operations.test.mjs
```

**本轮不跑** `pnpm build` 与完整 `pnpm test`（另一会话正在改弹窗文件，会抢 `lib/` 与缓存）。

不提交 git、不碰 `~/.dsh`、不重启宿主、不改 `dialog-kit.ts` / `session-picker.ts` / `docker-picker.ts` / 弹窗表单组件。
