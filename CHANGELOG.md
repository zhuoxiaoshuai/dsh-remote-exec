# Changelog

## 0.2.265

- 开发依赖对齐 DSH `0.3.0-rc.1`：`dsh-tools`、`dsh-host-webserver`、`dsh-settings`、`dsh-user-approval`、
  `dsh-sandbox-policy`、`dsh-client-*` 全部升到 `0.3.0-rc.1`，`@deepseek-ai/cordis` 升到 `~4.2.0`。
  类型检查、1,385 例测试、构建与打包校验均在 0.3.0-rc.1 依赖下通过，无源码改动。

## 0.2.264

- 命令门禁：`find -exec`、`ssh host <cmd>` 的内层命令改为按词表继续判定，`ssh` 支持跳过带值选项；
  `sh -c`/`python -c` 这类已带内联脚本时，stdin/重定向不再误判为「从 stdin 读脚本」。
- 根目标判定收敛 `~`、`$HOME`、`.`、`..`：`/./*`、`/../*`、`$HOME/*`、`${HOME}/` 与 `/*` 同等对待。
- 后台作业：执行结果 `unknown` 时 detail 明确写「结果未知，不要重放」，不再和确定失败混在一起。
- 文档：README 更正主机密钥身份（`host + port`）与「确认后才覆盖」的语义；策略矩阵补齐 ssh/find/内联脚本用例。
- 新增 `CHANGELOG.md` 并纳入发布清单。

## 0.2.261

- 命令门禁按 shell 段重建：换行/`;`/`&&` 分段，管道与 stdin 喂解释器 fail-closed，heredoc 正文跳过；
  普通文件删除与输入重定向恢复放行，只拦根目标、Windows 盘根与批量销毁。
- 主机密钥：先比 `~/.ssh/known_hosts`（含 `|1|` 哈希主机名与 `@revoked`），不一致直接拒绝；
  新增 `hostKeyPolicy`（`tofu`/`strict`）；没有校验器时默认拒绝。
- schemastery 内联进宿主包；React peer 放宽到 `^18 || ^19`。
- 发布元数据：`locale/en.json`、`locale/zh.json`、`icon.svg` 随包，`check-package.cjs` 增加校验。
- 客户端：拖拽光标恢复改为引用计数句柄；xterm 样式优先 `adoptedStyleSheets`。
- 新增 `docs/command-policy.md`（文档即测试）与 `scripts/host-smoke.mjs`。