# 指纹变化后的可执行确认（H1 + H2 + 前端面板）

## Context

SSH / Docker 弹窗在已知主机指纹变化时只显示红字「目标指纹已变化，连接已停止」，没有下一步：

- `changedHostError` 把 transport 的详细错误（含新指纹）替换成不带指纹的 `HOST_KEY_CHANGED`，新指纹被丢弃；
- 旧指纹只存在 `SshHostTrust.hosts`（private，无读取方法）；
- 现有 `confirm-ssh-host` 依赖已创建的服务 + v2 challenge 绑定，而表单测试路径在创建服务之前就失败了；
- wire v2 明确拒绝 `ssh.test + fingerprint`。

用户已批准：

1. **H1**：`changedHostError` 附带 `hostKey: { hop, host, port, user, known, received }`；`SshHostTrust` 增加 `trustedFingerprint`。
2. **H2**：新增 `ssh.trustHost` 控制方法，服务端必须校验传入指纹 === 当前 pending，否则拒绝。
3. **首次连接保持 TOFU（静默信任）不变**，因此不做「首次连接」确认 UI。
4. 前端：底栏「红字 + 查看并确认」→ 面板展示新旧完整 `SHA256:`、变化原因、风险、必选勾选框 → 确认成功后自动重跑测试。不提供「忽略」「以后不再问」。

`service.ts` 另一条线已落地的 `cloneConnection` / `updateConnection` / `editableConnections` / `closeService`（B 方案）/ `removeConnections` 必须原样保留。

## 宿主侧（H1 + H2）

### 1. `src/ssh-host-trust.ts`

新增只读访问器（放在 `pendingFingerprint` 旁）：

```ts
trustedFingerprint(key: string): string | undefined { return this.hosts.get(serverKey(key)) }
```

`verify` 的 TOFU 行为不改；在 `verify` 上方补一行中文注释，说明「首次连接静默信任，已知主机变化才走显式确认」。

### 2. `src/service.ts`（最小编辑）

- `prepareSsh` 的 `trustKeys` 元素类型扩为 `{ hop; key; host; port; user }`，jump/target 两处 push 时带上已规范化/已校验的 `host`、`port`、`user`（约 L1266、L1274、L1277）。
- `changedHostError`（约 L1658）在返回的 Error 上挂 `hostKey`：

```ts
const known = this.sshTrust.trustedFingerprint(item.key)
const received = this.sshTrust.pendingFingerprint(item.key)
return Object.assign(new Error(`HOST_KEY_CHANGED: ${hopName} SSH server fingerprint changed。不要另开终端`), {
  hostKey: { hop: item.hop, host: item.host, port: item.port, user: item.user, known, received },
})
```

多个 hop 同时变化时仍只返回第一个（确认并重测后会暴露下一个），保持最小改动。

- 新增方法（放在 `confirmSshHost` 附近）：

```ts
trustSshHost(host: string, port: number, user: string, fingerprint: string): void {
  if (!this.sshTrust) throw new Error('SSH host trust is unavailable')
  const key = trustKey(normalizeSshHost(host), port, user)
  if (this.sshTrust.pendingFingerprint(key) !== fingerprint) {
    throw new Error('HOST_CHALLENGE_STALE: SSH host confirmation has expired')
  }
  this.sshTrust.confirm(key, fingerprint)
}
```

不传 serviceId：表单测试失败时还没有服务记录，信任键本身就是 `host\0port\0user`。
pending 只由真实握手写入，因此「传入伪造/过期指纹」必然不等于 pending 而被拒绝。

- 自查：上述五个 B 方案函数仍在且签名/语义未变。

### 3. `src/visualization.ts`

在 `ssh.confirmHost` 分支旁新增 `ssh.trustHost`：

- `host`：非空字符串、长度 ≤ 255；
- `port`：整数 1–65535；
- `user`：非空字符串、长度 ≤ 128；
- `fingerprint`：`/^SHA256:[A-Za-z0-9+/]{43}$/`；
- 调用 `service.trustSshHost(...)`，返回 `{ success: true }`。

参数校验失败抛 `Invalid ...`，由现有 catch 转成 `request-error`。

### 4. `src/control-contract.ts` + `src/protocol.ts`

按 `ssh.confirmHost` / `confirm-ssh-host` 的现有写法镜像一条：

- method：`ssh.trustHost`
- legacy request：`trust-ssh-host`，字段 `host/port/user/fingerprint`
- legacy response：`ssh-host-trust-result`，字段 `success`
- 在结果字段表、方法参数表、`ControlRequest` / `ControlResponse` 联合类型中登记。

错误 reply 的额外字段不需要改协议：`visualization.ts` 的 catch 已把 Error 自有属性写进 `data`，`readControlReply` 的 v2 错误分支也原样返回 `data`。

### 5. 宿主测试

扩充 `test/ssh-challenge.test.mjs`（复用现有 fake adapter / 临时 trust 文件）：

1. `should include both fingerprints when a known key changes`
   - trust 先种 `SHA256:old`；adapter 调 `verifyHostKey('SHA256:new')` 返回 false 后抛 `HOST_KEY_UNTRUSTED`；
   - `assert.rejects(service.testSsh({host,user}), err => err.message 匹配 HOST_KEY_CHANGED && err.hostKey 深等于 { hop:'target', host, port:22, user, known:'SHA256:old', received:'SHA256:new' })`。
2. `should reject a fingerprint that is not the current pending value`
   - 失败后先 `assert.throws(() => service.trustSshHost(host, 22, user, 'SHA256:forged'), /HOST_CHALLENGE_STALE/)`；
   - 再断言 trust 仍不认 `SHA256:forged`。
3. `should persist the confirmed fingerprint and clear pending`
   - `trustSshHost(..., 'SHA256:new')` 后 `trust.verify(key, 'SHA256:new') === true`，`pendingFingerprint` 为 undefined。
4. `should reject confirmation for a host that was never challenged`
   - 对未握手过的 host 调用 → `HOST_CHALLENGE_STALE`。

`test/control-contract.test.mjs` 补一条：`trust-ssh-host` 正确映射到 `ssh.trustHost` 且结果字段校验通过。

## 前端

### 6. `src/client/protocol-guard.ts`

新增 `safeHostKeyChange(value: unknown): SshHostKeyChange | undefined`：

- 对象、`hop ∈ {'jump','target'}`、`host` 非空字符串、`port` 整数、`user` 非空字符串；
- `known` / `received` 若存在必须是 `SHA256:` 开头的字符串；
- 类型 `SshHostKeyChange` 在此定义并导出。

### 7. `src/client/ui.ts`

`FormResult` 增加可选 `hostKey?: SshHostKeyChange`。`errorSummary` 不变。

### 8. `src/client/index.ts`

测试/创建失败时把 `hostKey: safeHostKeyChange(reply.hostKey)` 一并写入 `setFormResult`；成功态清空（不设该字段即可）。

### 9. `src/client/dialog-kit.ts`

新增：

- `HostKeyPanel`：标题「确认新的主机指纹」；身份行 `user@host:port`，`hop === 'jump'` 时加「跳板机」标记；变化原因说明（重装系统 / 更换机器或实例 / 跳板机或端口转发后端换机）；「旧指纹」「新指纹」两行等宽、`word-break: break-all`、可换行、**不截断、无 ellipsis**；风险说明（仅在确认服务器确实被重装/替换时才继续，否则可能是中间人攻击）；勾选框「我已核对新指纹与服务器实际指纹一致」；确认按钮「确认并重试」在勾选且非 busy 前 disabled；内联错误；「取消」。
- 不渲染「忽略」「以后不再询问」。
- 面板挂载时 `scrollIntoView({ block: 'nearest' })` 并聚焦容器（`tabIndex={-1}`），`role="group"`。
- `useHostKeyConfirmation({ change, request, retest })`：管理 `open / busy / error`，`confirm()` 调 `request('trust-ssh-host', {host, port, user, fingerprint: change.received})`，成功后关闭并 `retest()`，失败保留面板并显示 `errorSummary`。`change` 消失或 `received` 变化时自动关闭。
- CSS：`.re-hostkey*` 系列，沿用现有 token（`--re-danger`、`--re-faint`、圆角/描边与 `DialogNote` 一致）。

### 10. `src/client/session-picker.ts` 与 `docker-picker.ts`

两个弹窗都走同一套：

- `const hostKey = props.result.kind === 'error' ? props.result.hostKey : undefined`；
- 底栏 secondary 尾部追加 `TextButton`「查看并确认 / 收起确认」，与红字同处 footer；
- 红字 `TestResult` 的 `detail` 在存在 `hostKey` 时留空（详情由面板承担）；
- body 顶部渲染 `HostKeyPanel`；
- `retest = () => props.onTest(draft.values)`（Docker 同）；
- footer 高度保持 46px。

## 验证

1. `pnpm test`（重点 `ssh-challenge`、`control-contract`、`dialog-fit`、`dialog-layout`）。
2. `pnpm exec tsc --noEmit`（不跑 `pnpm build`）。
3. Playwright 截图（现有 `artifacts/ui-redesign/connection-form/advanced/`）：
   - 指纹变化：浅色 / 深色面板，含新旧完整指纹；
   - 未勾选时确认按钮禁用；
   - 勾选后按钮可用、点击后触发 `trust-ssh-host` 并自动重测；
   - 错误指纹被拒绝时的内联错误（可选，用 mock）。
4. 人工确认：不自动接受；无「忽略/不再询问」；跳板机变化显示「跳板机」标记。

## 明确不做

- 不改首次连接 TOFU，不做首次连接确认 UI；
- 不放宽 wire v2 的 `ssh.test + fingerprint`；
- 不动 `connection-tree-*.ts`，不跑 `pnpm build`，不提交 git，不碰 `~/.dsh`。
