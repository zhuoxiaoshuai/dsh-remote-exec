# 连接行图标语义修复计划

## Context

用户真机反馈两点：

1. 连接行最右 `✕` 看起来是「删除」而非「关闭」。
2. 复制图标「没用」。

要求先给出「图标 → 方法 → 实际效果」清单与证据，再动手改；不改
`connection-tree-model.ts`、`connection-tree-drag.ts`、`dialog-kit.ts`，不跑
`pnpm build`，不提交 git，不碰 `~/.dsh`，不重启宿主。

## 已查明的事实（只读证据）

### 图标清单

顺序来自 [connection-tree-row.ts](g:/ai/DSH/dsh-remote-exec/src/client/connection-tree-row.ts#L204-L214)。

| 图标 | data-row-action / aria-label | 调用链 | 实际效果 |
| --- | --- | --- | --- |
| 分屏 | `split` / 分屏 | `onSplit` → drawer `p.split(id)` → index `setSplitId/focusTerminal` → 关闭抽屉 | 同一连接在分屏区再开一个视图，不新建 service |
| 铅笔 | `edit` / 编辑连接 | `onEdit` → drawer `p.onEdit(id)` → index `openConnectionEditor` → `workspace-tree-get` 取 `connections` → `ConnectionEditDialog` | 打开「编辑连接」弹窗并预填；保存走 `workspace-tree-update-connection`（当前名字错误，见下）→ `service.updateConnection` 原地更新记录 |
| 复制 | `clone` / 克隆连接 | `onClone` → drawer `p.onClone(id)` → index `cloneConnection` → `workspace-tree-clone-connection` | **当前无效**：宿主契约注册的 legacy 类型是 `workspace-tree-cloneConnection`，kebab 名没有匹配 spec，请求被拒/丢弃，画面无变化 |
| T 形 | `rename` / 重命名 | `onRename` → drawer `beginRename('connection', …)` → `InlineFolderEditRow` → `run('renameConnection')` → `workspace-tree-renameConnection` | 行内改名，只改 `name/baseName`，不动主机/端口/认证 |
| ✕ | `close` / 关闭连接 | `onCloseRow` → drawer `closeNode` → `terminalsIn(node)` → `p.closeTerminals` → index `setClosing` → `CloseTerminalDialog` → `sendAction('close-service')` → `services.close` → `service.closeServices` → `closeService` | 关闭语义：断开会话、保留 records 与树节点、`ensureState` 生成离线占位，重开复用同一 id |

### 「复制没用」根因（已证实）

- 客户端发送：[index.ts](g:/ai/DSH/dsh-remote-exec/src/client/index.ts#L432-L440) 使用
  `workspace-tree-clone-connection`、`workspace-tree-update-connection`。
- 宿主注册：[control-contract.ts](g:/ai/DSH/dsh-remote-exec/src/control-contract.ts#L159-L191)
  对 `cloneConnection` 由 `workspace-tree-${action}` 生成 → `workspace-tree-cloneConnection`；
  编辑则是 `workspace-tree-updateConnection`。
- 安装包 0.2.79 的 `lib/client.js` 与 `lib/index.js` 存在同样的不一致，所以真机点击复制没有任何反应，
  属于**请求名对不上**，不是实现缺失：`service.cloneConnection` 与 `updateConnection` 都已存在。

### `✕` 的语义（源码与安装包一致）

- [service.ts](g:/ai/DSH/dsh-remote-exec/src/service.ts#L1517-L1529)：`closeService` 在有保存记录时
  只 `releaseService` 后 `ensureState(spec)`，不删 records；删除只在
  [removeConnections](g:/ai/DSH/dsh-remote-exec/src/service.ts#L1535-L1548)，
  客户端仅由多选工具栏「删除」触发 `workspace-tree-remove-connection`。
- 0.2.79 安装包 `lib/index.js` 的 `closeService` 同样是保留记录分支。

结论：源码中 `✕` 已是关闭语义，没有 `✕ → 删除` 的路径；真机若看到整行消失，需核对
运行中的包版本（当前 inbox 已有 0.2.80，但宿主进程启动早于它）。本次不改语义，
只补回归测试把「关闭不删记录」钉住。

## 改动

### 1. 修正请求名（核心修复）

文件：`src/client/index.ts`

- `workspace-tree-clone-connection` → `workspace-tree-cloneConnection`
- `workspace-tree-update-connection` → `workspace-tree-updateConnection`

与宿主 `workspace-tree-${action}` 的既有约定保持一致（改名/新建/移动都用 camelCase action）。

### 2. 补测试

文件：`test/connection-edit.test.mjs`

- `should keep the saved record and tree row when closing a connection`：
  用 fixture provider（同 `test/source-service.test.mjs` 的写法）建立有保存记录的连接 →
  `closeService('one')` → 断言 `connectionOf('one')` 仍在、树 roots 仍含该连接节点、
  `statusOf('one') === 'offline'`；再 `connect('one')` → 断言仍是同一个 id、records 与树节点均不重复。
- `should clone a local Docker connection and a Docker-over-SSH connection`：
  engine 行与 docker-ssh 行各克隆一次，断言新 id、名称后缀、容器字段与父分组位置、离线状态。

文件：`test/connection-tree-ui.test.mjs`

- 断言连接行 `close` 按钮 aria-label 为「关闭连接」，点击只回调 `onCloseRow`，
  不触发删除回调（行级接线）。

文件：`test/control-contract.test.mjs`

- 断言 `CONTROL_OPERATIONS['workspace.tree.cloneConnection'] === 'workspace-tree-cloneConnection'`
  与 `updateConnection` 的 legacy 名，防止再次与客户端漂移。

### 3. 不改的部分

- `connection-tree-model.ts`、`connection-tree-drag.ts`、`dialog-kit.ts` 不动。
- `connection-drawer.ts` 头部原生「跟随宽度」下拉保持现状，仅在报告中说明。

## 验证

- `pnpm typecheck`
- `pnpm test`（全量，退出码 0）
- 报告：图标清单、复制根因证据、`✕` 调用链与测试结果、改动文件列表。
- 不执行 `pnpm build`，不提交 git，不重启宿主。
