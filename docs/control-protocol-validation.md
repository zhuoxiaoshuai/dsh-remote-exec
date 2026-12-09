# 控制协议迁移回归与 FinOS 验收

本次验收将控制协议元数据和业务参数分离。Kubernetes `kind`、文件 `version` 和嵌套目标标识必须完整到达业务服务；错误信封不得进入 PTY。公开与私有功能共用操作注册表、编码器、宿主路由和请求生命周期。

## 可复现命令

从仓库根目录运行。测试需要 loopback TCP；Windows 沙盒拒绝 `127.0.0.1` 时，应在已获批准的沙盒外执行。

```powershell
node --experimental-strip-types --test private/test/finos-control-integration.test.mjs
$env:DSH_ACCEPT_PLAYWRIGHT='C:/Users/Administrator/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs'
node --experimental-strip-types private/scripts/finos-cascade-acceptance.mjs
node --experimental-strip-types private/scripts/finos-login-acceptance.mjs
node --experimental-strip-types private/scripts/shell-surface-acceptance.mjs
```

浏览器脚本必须先完成当前源码构建，使用生产 `lib/client.js`。三份脚本均使用 `createFinosOverlay`、`RemoteExecService` 和 `registerVisualization`；当前原生右侧栏宿主接口由 `private/scripts/native-control-fixture.mjs` 提供。报告记录客户端 SHA-256、插件版本和执行时间，输出到 `artifacts/finos-cascade/`、`artifacts/finos-login/`、`artifacts/shell-surface/`。

## 验证边界

控制集成测试经过生产 `ConversationControl`、`ClientRequests`、WebSocket、宿主私有 handler、`FinosApi` 和 `FinosAdapter`。替换的是外部平台 HTTP/WS、认证交互和远端 Shell。v1、v2 均覆盖 Deployment、StatefulSet、级联查询、创建就绪、`cd`/`pwd`、中文、Ctrl+C、克隆、关闭及显式重连；另覆盖 Pod UID 替换和修复、容器丢失、Pending Pod、HTTP 403/503、认证失效、错误 HTML、错误后重试及跨对话实际服务 ID 拒绝。

登录浏览器验收使用生产 `FinosAuth` 与隔离 Chrome/CDP、临时用户数据目录和 loopback 登录页，验证缓存、成功、重置、取消、断线恢复和界面加载锁。控制集成测试补充登录启动关联、失败和取消最终响应。

`browser-picker-acceptance.mjs` 使用桩控制响应，仅属于浏览器选择界面测试，不计入完整生产 handler 验收。原 `shell-surface-acceptance.mjs` 已改为当前原生 keyed seat 的 hide/show 保活验证。

## 当前结果

2026-10-09 最终工作区验证完成，完整逻辑验收通过。插件版本 `0.2.5`，Git 基准 `2f6d7cc65978318b6d17f6a4ffebe67c4cf9b58e` 加当前未提交工作区；未创建提交、发布、安装或重启现有服务。

| 门禁 | 结果 | 证据 |
| --- | --- | --- |
| `pnpm check`（全部公共及私有测试 + 完整构建） | 485 项，480 PASS，0 FAIL，5 SKIP | `artifacts/control-protocol-check.log` |
| `pnpm typecheck` | PASS，公共及 overlay 类型检查 | `artifacts/control-protocol-typecheck.log` |
| FinOS 生产控制集成 | 5/5 PASS，含 v1/v2、Deployment/StatefulSet、异常及登录 | `artifacts/control-finos-integration.log` |
| 生产资源级联浏览器 | 49 项 PASS，包含创建、UID 修复、HTTP 失败后重试、StatefulSet、克隆、Ctrl+C；运行异常和控制台错误为 0 | `artifacts/finos-cascade/report.json` |
| 生产登录浏览器 | 21 项 PASS，隔离 Chrome/CDP + 生产 FinosAuth | `artifacts/finos-login/report.json` |
| 原生侧栏表单与 PTY DOM 保活 | 6 项 PASS，hide/show 保留相同 DOM、React 状态和 Shell；客户端卸载不关闭 Host Shell | `artifacts/shell-surface/report.json` |
| 不含 private 的公开构建 | 407 项，402 PASS，0 FAIL，5 SKIP；构建及打包检查 PASS | `artifacts/control-public-bf7c7fca6c524db2a38892644dd9a998/public-test.log`、`public-build.log`、`public-pack-dry-run.json` |
| 真实 FinOS 内网、真实 DSH Desktop/Web | NOT_RUN | 本机无法访问真实 FinOS，未执行真实安装验收 |

三个最终浏览器报告均使用同一客户端 SHA-256：`053a6192db6dd4943bf0686aeafa9e7081872900d88cb38a817aec52261dbbfa`。含 overlay 的 Host SHA-256：`1ed3e23876cecb6f4d71e900d6a7f3c3611bdeb35bad176333b3e4c625421fb3`。

公开验证使用上述隔离副本，原工作区 `private/` 保留。打包预检列出 170 个文件，无 `private/` 条目；公开客户端 SHA-256：`47e617640399d1a0f21caeaa8b71bac97d3a2b98bfe7b53cb1b17206d72ce456`，Host SHA-256：`3ffcd1e2c59d4720d2008dd12041d9d8d585ccd49f21340a67890aacabcc393a`。

5 个跳过项分别为本机 Docker Engine pipe 探测、Windows 不可运行的 POSIX Docker 执行器测试、真实 GNU Docker、真实 BusyBox Docker、真实 OpenSSH 文件验收。其真实环境结果保持 NOT_RUN，本轮未以模拟通过替代。

## 验收中发现并修复的问题

1. v2 信封元数据与业务字段冲突，及 v1 使用业务 kind/version 被误识别为信封：使用 meta/params 分离和协商后的编解码器修复，固定历史扁平帧与完整文件链路覆盖。
2. FinOS 创建后 roster-update 不含能力字段，清除了菜单：只在字段存在且类型正确时更新能力。创建后重新打开、跨对话打开均实际点击通过。
3. 登录启动进度缺少 operationId 被校验器丢弃：转换为关联的协议失败，使请求立即结束并可重试；保留超时、取消和迟到结果测试。
4. Pod 修复已成功但首次重连的客户端错误仍遮住成功提示：修复成功后清除该操作错误；终端成功回放后清除恢复前的显示告警。浏览器 UID 修复用例复验通过。
5. WebSocket 打开到 hello 之间可能向旧 Host 抢先发 v2：等待有效协商再允许业务调用；旧响应业务 kind 为 snapshot 时仍按 v1 关联解码。
6. 动态登录按钮混用 CSS 简写与分项属性产生 React 控制台警告：统一 picker 按钮属性；资源级联报告确认无控制台错误。

验收脚本使用当前 overlay 注册和生产构造参数。历史选择恢复后触发异常请求必须实际切换父级；Shell DOM 身份比较先等待真实 xterm 初始化。未通过的用例均定位后复验，未删减失败场景。

受控环境通过不代表真实平台接口、浏览器信任上下文和安装版本已验收。真实环境验收需使用同一构建，登录实际平台后重复资源级联、终端创建、目标变化和错误恢复。
