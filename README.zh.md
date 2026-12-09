# DSH 远程终端

[![MIT](https://img.shields.io/badge/license-MIT-0B7285?style=flat-square)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-Web-5B4CF0?style=flat-square)](cordis.patch.yml)
![全程由 AI 编写](https://img.shields.io/badge/全程由_AI_编写-555?style=flat-square)
[![stars](https://img.shields.io/github/stars/zhuoxiaoshuai/dsh-remote-exec?style=flat-square)](https://github.com/zhuoxiaoshuai/dsh-remote-exec)

这是 DeepSeek Harness 的插件，不是 `dsh web` 自带的功能。装进 web profile 并重启后，会话右侧会多一个「远程终端」页签，输入框左侧会多一个「终端」按钮。用来开 SSH，以及本机或 SSH 主机上的 Docker 容器。你和模型共用同一条 PTY。卸掉插件，`dsh web` 还是原来的样子。

这份仓库全程由 AI 编写。

数据库工作台在 [`dsh-database`](https://github.com/zhuoxiaoshuai/dsh-database)。两边都要就两个都装。旧版 remote-exec 如果还带着数据库页面，会和它抢 `/plugins/database/connections`。

[English](README.md)

## 远程文件

连接工作区支持统一的「终端 / 文件」视图：SSH 使用独立 SFTP 通道，Docker 支持本机 Engine 和 SSH 两种入口。包含目录浏览、递归上传下载、UTF-8 文本编辑、创建、重命名、递归删除和逐项任务记录。终端与文件共用连接身份，使用独立数据通道。

文本编辑上限 2 MiB，递归操作最多 10 万条目、128 层；不跟随符号链接。浏览器支持文件选择器时流式保存，否则回退到不超过 64 MiB 的文件或 ZIP 下载。FinOS 等待原生文件接口，当前文件页显示未接入。

接口、扩展步骤和验收边界见 [统一文件组件说明](docs/remote-files.md)。

## 安装

```sh
npm pack
dsh plugin --profile web add ./dsh-remote-exec-0.2.2.tgz
```

装完后重启 `dsh web`。开发和验收基准是 DSH 要求的 Node 24；插件不强制安装版本，`engines.node` 只是 `>=22.19.0` 的宽松下限。目前没有发到 npm，只能用上面打出来的 tgz。

卸载：

```sh
dsh plugin --profile web remove dsh-remote-exec
```

不要把 `cordis.patch.yml` 再抄进 profile。

桌面版的 PATH 里没有 `dsh`。从托盘打开 **DSH 终端**，把 `--profile web` 改成 `--profile desktop`。插件是同一份，只是 profile 不同。

## SSH

点 **＋ 新建 → SSH 连接**。主机只填 IP 或域名，不要带协议。端口默认 22，用户默认 `root`。同一地址可以加多次，每次都是独立 Shell。

```sh
uname -a
```

「测试连接」只验证登录和 PTY，随后关掉，不新增终端。确认后再点「连接并打开」。

支持密码。密码留空时，按运行 DSH 的用户家目录依次试 `~/.ssh/id_ed25519`、`id_ecdsa`、`id_rsa`。远端必须是 POSIX `sh` 或 `bash`，否则拿不到退出码。

某个 `host + port + user` 第一次连成功，会把 SHA-256 指纹写到 `$DSH_HOME/remote-exec/ssh-hosts.json`（没设 `DSH_HOME` 时是 `~/.dsh/remote-exec/`）。以后只比对这份公钥指纹。指纹变了会拒绝连接，插件不会盖掉旧记录。

「记住密码」默认不勾。目前只有 Windows 能用（当前用户 DPAPI，密钥走 stdin）。密文在 `$DSH_HOME/remote-exec/ssh-profiles.json`。密码不会回到浏览器、模型或历史列表。历史最多 50 条。「忘记密码」只删密文，「删除记录」连这一条历史一起删。改了主机、端口或用户之后，旧密码不再复用。

`remote_connect` 要等认证和 PTY 都就绪才返回 `serviceId`。断线后仍用这个 id。重连是新 Shell，工作目录、进程和输出都不会留下来。

## Docker

点 **＋ 新建 → Docker 容器**。远程主机复用 SSH 那一套：历史、「记住密码」、「测试连接」。本机 Docker Desktop 切到「本机」，不要填 `host`，不要写 `127.0.0.1`，也不要开 2375。

「获取容器」只列出正在运行的。只有一个会自动选中，多个必须手选。`docker exec` 用的是列表里的十六进制 id，名字只用来显示。

关掉终端只结束这次 `docker exec`，容器还在。

本机先 `docker_list_containers({})`，再用返回的 `containerId` 调 `docker_create_terminal`。远程主机两次调用都带上 SSH 的 `host`，有端口、用户、密码也一起带上。不要猜容器名。

## 命令策略

你在终端里手敲的按键不走策略。模型下发的文本会被检查：`remote_exec`、`remote_exec_many`、`remote_terminal` 的 `start` 命令，以及 `remote_terminal` 的 `input` 文本。

策略就是一份很短的黑名单。以下灾难性操作直接拒绝，没有审批通道：`rm -rf /`（含 `/*`、`~`、`$HOME`、`${HOME}`、`--no-preserve-root`）、对 `/` 递归 `chmod`/`chown`、磁盘格式化与擦写（`mkfs*`、`wipefs`、`blkdiscard`、对块设备执行 `fdisk`/`parted`、`nvme format`、`cryptsetup erase`、`sgdisk --zap-all`、`badblocks -w`、`hdparm --security-erase`、`mdadm --zero-superblock`）、`dd of=` 写块设备，以及把输出重定向到块设备。`sudo`、`env`、`timeout`、`bash -c` 等包装器会先剥掉再判定。

这份清单只覆盖直接形态和 shell 包装后的形态。解释器内联脚本（`python3 -c`、`perl -e`、`node -e`、`awk` 的 `system()`）不解析：视为黑名单之外，需要人工确认。

其余命令一律直接执行，不再弹窗，包括删除普通文件和目录，以及不属于灾难命令的交互输入。`denyPatterns` 用于追加你自己的硬拒绝规则，按原文匹配。

命令没有审批弹窗。交互输入也不是单独的审批环节：它先经过同一条硬拒绝检查，通过后直接写入 PTY；不存在 `effectivePolicy`/`danger-full-access` 之类的放行例外。

唯一保留的审批是文件传输。`remote_file_upload` 和 `remote_file_download` 启动前会请用户确认；拒绝、取消或宿主没有审批服务时不传输。文件面板里由你发起的上传、下载属于人工操作，不弹审批。

硬拒绝压过一切，没有可以降低它的放行档位。

删除普通文件和目录不在门禁范围。

默认超时 120 秒。保留的输出默认停在 4,000 字符（用 `maxOutputChars` 调整，下限 1,000），保留开头和最后几行，中间用 `[truncated]` 标记。

一次性命令触发重连或超时后会带 `sessionReset: true`，并提示工作目录已回到默认，之前的 `cd`/`export` 不再有效。执行期失败返回 `ok:false`，同时带上已经产生的输出。

第一下按键就收回写权限。插件不会替你发 Ctrl+C。点「交还 AI」之后，模型必须先读 `remote_history` 和当前输出，才能再写。

## 工具

`remote_help` 不带 topic 返回目录。带 `ssh`、`docker`、`exec` 或工具名，只加载那一页。

| 工具 | 说明 |
| --- | --- |
| `remote_help` | 调用细则。省略 `topic` 看目录 |
| `remote_services` | 本对话已有终端。`query` 可选 |
| `remote_connect` | 新建 SSH。只在你要求连接时调用 |
| `remote_remember_password` | 保存这条 SSH 已经用过的密码 |
| `docker_list_containers` | 正在运行的容器。本机省略 `host` |
| `docker_create_terminal` | `containerId` 必须来自刚返回的列表 |
| `remote_exec` | 一条完整命令。`purpose` 必填。返回 `ok`/`exitCode`/`output`；执行期失败也是 `ok:false` 带部分输出 |
| `remote_log` | 远端聚合日志，回命中数与少量样本。`path` 必填，可选 `grep`/`level`/`tail`/`maxSamples`。`ok:false` 只表示没查到，不代表命令没执行 |
| `remote_exec_many` | 用 `commands`，或 `serviceIds` 加一条 `command`。不能混用。1–32 条，同时最多 4 条，同一终端串行 |
| `remote_terminal` | `open`、`start`、`read`、`input`、`interrupt`、`release`；`read` 返回 `ok` 与 `instruction` |
| `remote_history` | 共用记录，每条 `runId` 一行、状态原地更新。人打的那几行是回显，不是核对过的命令行 |
| `remote_trace_summary` | 可选。把短结论写到某个 `runId` |
| `remote_file_upload` | 上传本地文件到远端，启动前需人工确认；拒绝或取消即不传输 |
| `remote_file_download` | 下载远端文件，启动前需人工确认；拒绝或取消即不传输 |
| `remote_file_transfer_status` | 按 `transferId` 查后台传输状态 |

之后把返回的 `serviceId` 填到 `service`。`current` 和「当前终端」都是当前可见窗格。不要改用宿主去跑 `ssh` 或 `kubectl exec`。

## 实现

页签挂在 DSH 自带的右侧栏。输入框按钮和开始页卡片打开的是同一页。切走页签时页面和 PTY 都还在；关掉页签只卸这个视口。结束 Shell 用终端列表里的关闭。

终端按 DSH 数据目录共享，不按对话隔离：切换或删除对话都不会关掉已经打开的 Shell。保存过的目标需要双击连接行或点「重新连接」才建立会话；已连接过的终端仍随视口激活自动恢复。只查列表不会重连。关闭终端只结束会话，保存的连接仍留在连接列表里（显示为未连接）；删除只移除保存记录，不影响已经打开的终端。

模型下发的命令行是红色的，和目录颜色、你打的字分开。

终端走 `/plugins/remote-exec`，升级由宿主 `connection` 准入。没有 cookie，或升级被拒绝，是 401 或 403。

信任检查和终端帧改编自 [dsh-web-shell](https://github.com/JesmonX/dsh-web-shell) 0.1.1（MIT，© JesmonX）。

## 限制

- 只支持单跳跳板机；不支持 ssh-agent，也不支持除一次 keyboard-interactive 之外的 MFA 流程
- 非 POSIX shell 拿不到退出码
- 「记住密码」只有 Windows（当前用户 DPAPI）
- Docker 只列出正在运行的容器；本机模式不走 TCP 2375
- Docker 文件页要求容器内有 GNU coreutils（`mv -T` / `ln -T`），Alpine/BusyBox 容器用不了

## 出了问题

| 看到什么 | 怎么办 |
| --- | --- |
| 服务器指纹变了 | 确认机器确实换过，再清掉 `ssh-hosts.json` 里那一行 |
| Docker 列表是空的 | 没有正在运行的容器，或当前用户碰不到 docker |
| 页签关了，Shell 还在 | 到终端列表里关 |
| 桌面版找不到 `dsh` | 从托盘打开 DSH 终端 |
| 装了，但是没有页签 | 重启这个 profile，刷新页面，不要再贴一行 patch |
| `/plugins/database/connections` 冲突 | 旧版 remote-exec 还带着数据库页面。这一版可以和 `dsh-database` 一起装 |

## 开发

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
pnpm check
```

`pnpm build` 会包装客户端、写出声明，并检查两边：宿主包保持 ESM，浏览器包是 `window.__ModuleLoader__.load`。改源码，不要改 `lib/` 或 `src/client/xterm-css.ts`。

问题提到 [Issues](https://github.com/zhuoxiaoshuai/dsh-remote-exec/issues)。

要出现在 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 里，提交 `data/plugins/zhuoxiaoshuai__dsh-remote-exec.yml`，仓库 topic 加上 `dsh-plugin`：

```yaml
url: https://github.com/zhuoxiaoshuai/dsh-remote-exec
name: zhuoxiaoshuai/dsh-remote-exec
category: dev
tarball: https://github.com/zhuoxiaoshuai/dsh-remote-exec/releases/download/v0.2.2/dsh-remote-exec.tgz
description:
  en: SSH and Docker terminals inside DeepSeek Harness. Written entirely with AI.
  zh: DeepSeek Harness 插件，用来开 SSH 和 Docker 终端。全程由 AI 编写。
```

## 试过的环境

DSH Desktop / Harness `>=0.2.2-rc.2 <0.3.0`（已验证 `0.2.3-alpha.2`）。在 Node 24 上测试与验收，也就是 DSH 运行的版本。SSH 用 ssh2 1.17.0。Docker 是对正在运行的容器做 `docker exec`，本机引擎或经 SSH。

`pnpm test` 和 `pnpm check` 不能代替一台真的 SSH 主机或 Docker 引擎。

## 许可证

[MIT](LICENSE)


### Shared workspace terminals / 实例共享终端

Terminals are shared by all conversations in one DSH data directory. Switching or deleting a conversation does not close terminals. Saved connections are merged from legacy conversation files and opened on demand. With no `service` given, the target resolves to the terminal the user is looking at; when that is ambiguous the call fails and lists the candidates. Shell processes and working directories are not restored after restart.

同一 DSH 数据目录的全部对话共享终端。旧连接自动汇总、按需连接；未指定 `service` 时默认解析到用户当前可见终端，含糊时报错并列出候选。旧操作历史保留原文件，新操作写入 remote-exec/workspace。


终端重启恢复：按视口保存主终端、分屏、焦点及比例，页签 ID 改变时使用最近布局；面板显示时不自动建立首次连接，已连接过的终端仍自动恢复。旧连接迁移提示集中为摘要，可查看详情并独立重试导入。状态文件位于 remote-exec/workspace/view-state.json。


连接列表支持最多四级手工文件夹，每级可直接放置连接。FinOS 连接首次进入列表时按「数据中心 / 集群」和「项目 / 命名空间」自动建两层目录；之后目录就是普通文件夹，可改名、移动、删除或新建子目录，已归类连接也可以移走。同一集群 + 命名空间的后续连接沿用已有目录，同步不会搬动、改名或回收已有节点，空目录也不会自动删除。通过拖拽手柄调整顺序、跨组移动或移动整个文件夹；勾选多个连接后可批量移动，也可使用“移动到…”菜单。搜索期间使用菜单整理，目录操作不会建立或断开终端连接。

面板宽度达到 720px 默认固定连接树，否则默认悬浮；可手动选择固定、悬浮或跟随宽度。分组与顺序保存在当前 DSH 数据目录的 `remote-exec/workspace/connection-tree.json`，各视口分别保存展开与显示偏好。损坏目录会保留原文件并降级为只读列表；并发修改冲突时需刷新后重新操作。
