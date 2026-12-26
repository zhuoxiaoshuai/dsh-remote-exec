# Changelog

## 0.2.308

- 帮助：新增只读 AI 工具 `remote_exec_help`（内嵌「远程终端助手」白名单同步加入），回答插件是什么、每项功能怎么操作与常见问题排查；内容来自 `src/ai-help.ts`，与新增的 `docs/操作手册.md` 同步维护。`remote_help` 继续只负责 AI 调用细则，并在描述与目录里指向 `remote_exec_help`。

## 0.2.296

- 命令门禁：修复 4 条绕过——删除目标含命令替换、反引号或变量展开（`$(...)`、`${...}`、`$VAR`，`$HOME` 先归一为 `~`）时拒绝；
  同一条命令行内跟踪 `cd`/`pushd` 后按实际目录判定（`cd / && rm -rf *` 拒绝）；
  当前目录无法静态确定时，相对目标首段为通配符或 `.`/`..` 的删除与 `find . -delete` 从宽拒绝（`rm -rf build/*` 不受影响）；
  Windows 盘根判定先 trim 并折叠斜杠（`rd /s /q C:\ >nul`）；交互输入累计未提交行，回车前整行复判，人类输入 / 接管 / `interrupt` / 新命令清空累计行。
- 文档：`README.zh.md` 许可证徽章与正文改为 Apache-2.0；中英文 README 的 tarball 示例更新为 `v0.2.296`；策略矩阵补充新规则。

## 0.2.294

- 顶栏与连接树交互改版，终端批量历史落盘。
- 主机概览面板与终端导出；批量片段 / 目标集合与洪峰韧性加固。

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