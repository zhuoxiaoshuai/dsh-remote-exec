# 连接行（链接）补重命名入口

## Context

用户反馈「我链接咋不能编辑呢」。经静态核对：连接行当前没有任何重命名/编辑入口。连接显示名来自宿主 roster（`connections.json` 中 `SavedConnection.name` → `st.spec.name`），`connection-tree.json` 的连接节点只存 `serviceId`，没有名称字段。

因此采用「重命名真实连接名」而不是「树节点别名」：树行与终端标签同源，不会出现两个名字。就地编辑完全复用文件夹行的机制，不新建组件。

## 现状清单

| 状态 | 连接行 | 文件夹行 |
| --- | --- | --- |
| hover | 「关闭连接」图标 + 「⋯」 | 「新建子项」「重命名」「关闭分组终端」+「⋯」 |
| 选中（`data-checked="true"`，操作区常显） | 同 hover：关闭 + ⋯ | 同 hover：三个图标 + ⋯ |
| 「⋯」浮框 | 分屏、关闭 | 新建子文件夹、重命名、关闭分组终端、删除空文件夹 |

根因：`ConnectionTreeRow` 只在 `folder` 时传 `onRename`；`menuFor('connection')` 没有 rename 项；`submitEdit` 固定调用 `renameFolder`。

## 改动

### 1. `src/service.ts`
- `treeRequest(action, params)` 增加分支：`action === 'renameConnection'` → `this.renameConnection(String(params.id), String(params.name))`，随后照旧 `emit('remote-exec/roster')`，返回 `this.treeStore.snapshot()`。
- 新增 `renameConnection(id, name)`：
  - 校验：`trim().normalize('NFC')` 后非空、≤80 码点，否则 `TREE_INVALID_NAME`；`records` 无此 id → `TREE_NODE_NOT_FOUND`。
  - 更新 `records` 的 `name`；在线会话同步 `state.spec.name`；`saveConnections()`；`emit('remote-exec/roster')`。
  - `baseName` 保持不变（克隆仍按原 baseName 生成名称），`name` 会在恢复时经 `hydrate → common()` 原样保留。

### 2. `src/control-contract.ts`
- `ControlResultMap` / `ControlOperationMap` 增加 `workspace.tree.renameConnection`（`{ expectedRevision, id, name }`，结果同 `workspace.tree.get`）。
- 生成 action 列表中加入 `renameConnection`，校验复用 `name` + `id` 两条规则（与 `renameFolder` 同一套）。

### 3. `src/client/connection-tree-model.ts`
- `menuFor('connection')` 首项新增 `{ id: 'rename', label: '重命名', icon: 'pencil', disabled: !options.writable }`。
- `TREE_ERROR_TEXT` 补 `TREE_NODE_NOT_FOUND` 的中文提示。

### 4. `src/client/connection-tree-row.ts`
- 铅笔图标的渲染逻辑已存在，连接行传 `onRename` 即出现；不用改显示规则。
- `InlineFolderEditRow` 增加可选 `kind?: 'folder' | 'connection'`（默认 folder）与 `label?`：连接时用 `IconTerminal`、`aria-label="连接名称"`，其余交互不变。

### 5. `src/client/connection-drawer.ts`
- `InlineEdit` 增加 `kind`；`beginRename` 增加 kind 参数。
- `submitEdit`：文件夹 → `renameFolder`；连接 → `run('renameConnection', { id, parentId, name })`，沿用同一 `expectedRevision`、错误映射与编辑行保留逻辑。
- 渲染连接行时传 `onRename`，`actions.rename = writable`；重命名编辑行按 `kind` 匹配连接节点插入（与文件夹行同位置）。

### 6. 测试
- `test/control-contract.test.mjs`：samples 增加 `workspace.tree.renameConnection`。
- `test/connection-tree-model.test.mjs`：连接菜单包含「重命名」，`writable=false` 时禁用。
- `test/connection-tree-ui.test.mjs`：连接行的就地编辑行使用终端图标与「连接名称」标签。
- 服务层：重命名后 snapshot 名称变化、NFC 归一、超长/空名拒绝、未知连接报 `TREE_NODE_NOT_FOUND`。

## 约束

- 行内图标继续 hover / focus-within 才显示，CSS 不改。
- 不新增组件或抽象层，不引入「移动到…」。
- 不改 `dialog-kit.ts`、`ui.ts`、`terminal-chrome.ts`、`private/client/*`。
- 只跑 `pnpm test`，不跑 `pnpm build` / `pnpm typecheck`；不提交 git。

## 验证

1. `pnpm test` 全绿，报告通过/失败数量。
2. 行为核对：hover 连接行 → 铅笔 → 就地输入（Enter 提交 / Esc 取消 / blur 提交 / 80 码点截断提示 / NFC 归一）→ 树行与终端标签同步改名；「⋯」浮框同样出现「重命名」。
3. 说明与文件夹行的差异：连接不做同级重名冲突校验（重名连接是合法场景）。
