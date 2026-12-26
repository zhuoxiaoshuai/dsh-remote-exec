# DSH 远程终端

DeepSeek Harness 的插件：在会话右侧开 SSH 和 Docker 终端，你和模型共用一条 PTY。

[![DSH 插件](https://img.shields.io/badge/DSH-plugin-5B4CF0?style=flat-square)](cordis.patch.yml)
[![SSH 终端](https://img.shields.io/badge/SSH-terminal-2E7D32?style=flat-square)](#开一个-ssh-终端)
[![Docker 终端](https://img.shields.io/badge/Docker-exec-2496ED?style=flat-square)](#开一个-docker-终端)
[![xterm PTY](https://img.shields.io/badge/xterm-PTY-111111?style=flat-square)](#亮点)
[![SFTP 文件](https://img.shields.io/badge/SFTP-files-0B7285?style=flat-square)](#浏览与传输文件)
[![连接树](https://img.shields.io/badge/connection-tree-6D4AFF?style=flat-square)](#连接树与多终端)
[![Node 24](https://img.shields.io/badge/Node-24-339933?style=flat-square)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-source-3178C6?style=flat-square)](tsconfig.json)
[![Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-6b7280?style=flat-square)](LICENSE)

Topics: `dsh-plugin` · `deepseek-harness` · `ssh` · `docker` · `terminal` · `xterm` · `sftp` · `file-transfer` · `connection-tree` · `pty`

[English](README.md)

![远程终端页签、连接树与输入框左侧的终端按钮](docs/images/panel-light.png)

不是 `dsh web` 自带的功能。装进 profile 并重启后，会话右侧多一个「远程终端」页签，输入框左侧多一个「终端」按钮。卸掉插件，`dsh web` 恢复原样。仓库全程由 AI 编写。

数据库工作台在 [`dsh-database`](https://github.com/zhuoxiaoshuai/dsh-database)，两边都要就两个都装。旧版 remote-exec 如果还带数据库页面，会和它抢 `/plugins/database/connections`。

## 亮点

- **终端是实例级的。** 同一 DSH 数据目录下的所有对话共享终端：切换、删除对话都不会关掉 Shell；重开页签按视口恢复主终端、分屏、焦点和比例。连接列表按需建立会话，查列表不会偷偷重连。
- **连接树能装下真实环境。** 最多四级文件夹，连接可以放在任意一级；拖拽排序、跨组移动、整组移动、勾选批量移动、移动到菜单和搜索都在。树写在 `remote-exec/workspace/connection-tree.json`，原子写入，并发冲突拒绝，文件损坏时保留原文件并降级只读。
- **终端和文件是同一条连接。** SSH 走独立 SFTP，Docker 走本机 Engine 或 SSH；目录浏览、递归上传下载、UTF-8 编辑（2 MiB 上限）、创建、重命名、递归删除，每一步都有逐项回执，失败项可以单独重试。
- **安全策略不靠弹窗。** 灾难命令硬拒绝，没有审批通道；其余命令直接执行，包括删除普通文件和目录。唯一需要确认的是 AI 发起的文件传输。主机密钥优先比对 `~/.ssh/known_hosts`：一致即信任，不一致直接拒绝；未记录时按 `hostKeyPolicy` 处理（默认 `tofu` 记录指纹，`strict` 直接拒绝）。浏览器升级由宿主 `connection` 准入，没有 cookie 是 401/403。
- **人和模型共用一个 PTY。** 模型代发的命令行显示为品红色，和 `ls` 的目录色、你打的字分开。你按下的第一颗键就收回写权限；点「交还 AI」后，它先读命令记录和当前输出再继续。
- **批量执行有边界。** 一次 1–32 台，SSH 与 Docker 可以混选，最多 4 路并行、同一终端内串行；命中毒性命令整批拒绝，结果逐项给出等待中 / 执行中 / 成功 / 失败 / 已取消。

## 安装

```sh
npm pack
dsh plugin --profile web add ./dsh-remote-exec-*.tgz
```

装完重启 `dsh web`。开发和验收基准是 DSH 要求的 Node 24；插件不强制安装版本，`engines.node` 只是 `>=22.19.0` 的宽松下限。目前没有发到 npm，只能用上面打出来的 tgz。

卸载：

```sh
dsh plugin --profile web remove dsh-remote-exec
```

不要把 `cordis.patch.yml` 再抄进 profile。

桌面版的 PATH 里没有 `dsh`。从托盘打开 **DSH 终端**，把 `--profile web` 换成 `--profile desktop`。插件是同一份，只是 profile 不同。

## 快速开始

### 开一个 SSH 终端

1. 点 **＋ 新建**，选 **SSH 连接**。主机只写 IP 或域名，不带协议和路径；端口默认 22，用户默认 `root`。
2. 「历史连接」里选成功连过的条目，地址、端口、用户名自动回填。同一地址可以加多次，每次都是独立会话。
3. 点 **测试连接**：只验证登录和 PTY，不创建终端。密码留空时，按运行 DSH 的用户家目录依次试 `~/.ssh/id_ed25519`、`id_ecdsa`、`id_rsa`。
4. 确认无误后点 **连接并打开**，新终端进入终端列表。`remote_connect` 也要等认证和 PTY 就绪才返回 `serviceId`。
5. 主机密钥先查 `~/.ssh/known_hosts`：命中且指纹一致就直接信任并记进 `ssh-hosts.json`；命中但指纹不同直接拒绝（`HOST_KEY_MISMATCH`），不会当成「待确认」。没命中时按 `hostKeyPolicy` 处理：默认 `tofu` 记录 `host + port` 的 SHA-256 指纹，`strict` 直接拒绝（`HOST_KEY_UNKNOWN`）。已记录的主机换钥匙默认拒绝；确认面板会同时列出新旧指纹，只有你显式确认后才覆盖记录。
6. 「记住密码」默认不勾；勾选并成功连接后用当前 Windows 账户的 DPAPI 加密，密文在 `ssh-profiles.json`。密码不回浏览器、不回模型、不进历史列表。

表单还支持私钥、键盘交互和一级跳板。端口转发挂在当前 SSH 终端上，不新建页签；转发由你手工开启，AI 不会替你建。远端必须是 POSIX `sh` 或 `bash`，否则拿不到退出码。

![新建 SSH 终端的表单与错误位](docs/images/ssh-dialog.png)

### 开一个 Docker 终端

1. **＋ 新建 → Docker 容器**。远程主机复用 SSH 那一套：历史、记住密码、测试连接。
2. 本机 Docker Desktop 切到 **本机**，不要填 `host`，不要写 `127.0.0.1`，也不要开 TCP 2375。
3. 点 **获取容器**。列表只含正在运行的容器；只有一个时自动选中，多个必须手选。
4. 选中后点 **连接并打开**。`docker exec` 用的是列表返回的十六进制 id，名字只用于显示。
5. 关掉终端只结束这次 `docker exec`，容器继续运行。

### 浏览与传输文件

在终端工具栏切到 **文件**，输入目录或双击进入。**上传文件** / **上传目录** 遇到同名文件时可选覆盖、跳过或取消；**下载** 在支持的浏览器里直接写盘，其他浏览器回退到不超过 64 MiB 的文件或 ZIP。双击 UTF-8 文本可编辑并保存，冲突或结果未知时保留编辑内容。

文本编辑上限 2 MiB；递归操作最多 10 万条目、128 层；不跟随符号链接。切换终端和文件视图会保留进行中的传输，显式关闭连接才会取消该连接的文件任务。

### 连接树与多终端

![深色主题下的连接树、分组与文件图标](docs/images/tree-dark.png)

点标题栏 **终端列表 · N** 展开列表，按名称、地址、用户名、端口过滤，也可按 **全部 / AI / 人工** 筛选控制方。单击条目只切换显示，双击未连接条目或点 **重新连接** 才建立会话。

右键条目选 **分屏打开**；分屏后点 **□** 退出，拖动中间分隔条调整比例（25%–75%），`Alt+·` 切换下一个终端，`Alt+Shift+·` 切换上一个，分屏时只替换当前窗格。**A− / A+** 调字号（10–24px）。

连接可以放进最多四级文件夹；拖拽手柄调整顺序、跨组移动或移动整个文件夹，勾选多条后批量移动，也可以用「移动到…」菜单。搜索期间同样能用菜单整理。面板宽度达到 720px 默认固定连接树，否则悬浮；每个视口可以单独覆盖这个偏好并记住展开状态。目录操作不会建立或断开终端。

### 批量执行

点工具栏 **批量**，勾选 1–32 个终端（SSH 与 Docker 可以混选），填一条完整命令后执行。命中毒性黑名单整批拒绝；结果逐项显示状态和退出码，详细输出回各终端查看。只能取消还没开始的任务。

## 工具

`remote_help` 不带 topic 返回目录；带 `ssh`、`docker`、`exec` 或工具名，只加载那一页。返回的 `serviceId` 填到 `service`；`current` 和「当前终端」都是当前可见窗格。不要改用宿主去跑 `ssh` 或 `kubectl exec`。

`remote_exec_help` 是面向用户的帮助工具：回答这个插件是什么、某项功能怎么操作以及常见问题排查。省略参数返回能力概览、主题列表与工具目录；传 `topic` 或 `query` 查看单个主题。它读取内置操作手册（`docs/操作手册.md`），不执行命令、不连接终端。

| 工具 | 说明 |
| --- | --- |
| `remote_help` | 调用细则。省略 `topic` 看目录 |
| `remote_exec_help` | 插件帮助：是什么、怎么操作、常见问题排查；`topic` 或 `query` |
| `remote_services` | 本对话已有终端。`query`、`folder` 可选；每项带连接树里的 `folder` 路径 |
| `remote_connect` | 新建 SSH。只在你要求连接时调用 |
| `remote_remember_password` | 保存这条 SSH 已经用过的密码 |
| `docker_list_containers` | 正在运行的容器。本机省略 `host` |
| `docker_create_terminal` | `containerId` 必须来自刚返回的列表 |
| `remote_exec` | 一条完整命令。`purpose` 必填。返回 `ok`/`exitCode`/`output` |
| `remote_log` | 远端日志聚合，回命中数与少量样本。`path` 必填 |
| `remote_exec_many` | 用 `commands`，或 `serviceIds`/`folders` 加一条 `command`，不能混用。目标可写 id、名称片段或目录路径，目录展开整棵子树。1–32 条 |
| `remote_terminal` | `open`、`start`、`read`、`input`、`interrupt`、`release` |
| `remote_history` | 共用记录，每条 `runId` 一行、状态原地更新 |
| `remote_trace_summary` | 把短结论写到某个 `runId` |
| `remote_file_upload` | 上传本地文件，启动前需人工确认 |
| `remote_file_download` | 下载远端文件，启动前需人工确认 |
| `remote_file_transfer_status` | 按 `transferId` 查后台传输状态 |

## 安全与权限

你在终端里手敲的按键不走策略。模型下发的文本会被检查：`remote_exec`、`remote_exec_many`、`remote_terminal` 的 `start` 命令和 `input` 文本。

策略是一份很短的黑名单：`rm -rf /`（含 `/*`、`~`、`$HOME`、`${HOME}`、`--no-preserve-root`）、Windows 盘根删除（`del /s /q C:\*`、`rd /s /q C:\`，含尾随空格或重定向输出的 `rd /s /q C:\ >nul`）、对 `/` 递归 `chmod`/`chown`、磁盘格式化与擦写（`mkfs*`、`wipefs`、`blkdiscard`、对块设备执行 `fdisk`/`parted`、`nvme format`、`cryptsetup erase`、`sgdisk --zap-all`、`badblocks -w`、`hdparm --security-erase`、`mdadm --zero-superblock`）、`dd of=` 与 `tee` 写块设备，以及把输出重定向到块设备。删除目标依赖命令替换或变量展开（`$(...)`、反引号、`${...}`、`$VAR`，`$HOME` 先归一到 `~`）时直接拒绝。`sudo`、`env`、`timeout`、`bash -c`、`cmd /c`、`powershell -Command` 等包装器会先剥掉再判定。

判定单位是 shell 的「段」：换行、`;`、`&&`、`||`、`&` 都会分隔命令，所以 `echo ok` 换行再写 `rm -rf /` 与直接写两遍等价。管道和输入重定向只对解释器 fail-closed：`cat x | sh`、`printf ... | bash`、`sh < script`、`sh <<EOF` 一律拒绝，因为这些脚本内容看不见；`sort < f.txt`、`mysql < dump.sql`、`cat <<EOF` 照常执行。解释器已经带内联脚本（`sh -c 'echo hi'`、`python3 -c ...`）时 stdin 只是数据，不拒。`xargs rm` 这类删除同样拒绝，理由一样：文件列表在 stdin 里。转发给别的进程执行的命令会先拆开再判：`find / -exec sh -c 'rm -rf /' \;`、`ssh host rm -rf /` 都按内层命令处理。

同一条命令行内会跟踪 `cd`/`pushd`：`cd / && rm -rf *` 与 `rm -rf /` 同等拒绝，`cd /tmp && rm -rf *` 照常放行。当前目录无法静态确定时（新起一行命令，或 `cd` 目标含动态展开），相对删除目标的首段是通配符或 `.`/`..`（`rm -rf *`、`rm -rf ./*`、`find . -delete`）会从宽拒绝，需写成 `cd <目录> && ...` 或改用具体子目录 / 绝对路径；`rm -rf build/*`、`rm -rf ./dist` 不受影响。交互输入 `remote_terminal input` 会累计成待提交行，回车前按完整行复判，拆两次输入 `rm -rf ` 和 `/` 会被拒绝；人类输入、接管、`interrupt` 或新的命令执行会清空累计行。

黑名单只覆盖直接形态和 shell 包装后的形态。解释器内联脚本（`python3 -c`、`perl -e`、`node -e`、`awk` 的 `system()`）不解析，也不拦截，由你人工把关；`denyPatterns` 可以追加自己的硬拒绝规则，按原文匹配。

其余命令一律直接执行，不弹审批，包括删除普通文件和目录。硬拒绝压过一切，没有可以降低它的放行档位。

唯一保留的审批是文件传输：`remote_file_upload` 和 `remote_file_download` 启动前请用户确认；拒绝、取消或宿主没有审批服务时不传输。文件面板里由你发起的上传下载属于人工操作，不弹审批。

默认超时 120 秒。保留输出默认停在 4,000 字符（`maxOutputChars` 可调，下限 1,000），保留开头和最后几行，中间用 `[truncated]` 标记。一次性命令触发重连或超时后带 `sessionReset: true`，提示工作目录已回到默认，之前的 `cd`/`export` 不再有效。

## 实现与数据

页签挂在 DSH 自带的右侧栏，输入框按钮和开始页卡片打开的是同一页。切走页签时界面保活、PTY 继续；关掉页签只卸这个视口。结束 Shell 用终端列表里的关闭。

终端按 DSH 数据目录共享，不按对话隔离。保存过的目标需要双击或点「重新连接」才建立会话；已连接过的终端随视口激活自动恢复；只查列表不会重连。关闭终端结束会话，保存的连接仍留在列表里显示为未连接；删除只移除保存记录，不影响已经打开的终端。

模型代发的命令行用品红色显示；命令输出保持原色。终端走 `/plugins/remote-exec`，升级由宿主 `connection` 服务准入。

三个状态文件都在 `$DSH_HOME/remote-exec/workspace/`（未设 `DSH_HOME` 时是 `~/.dsh/`）：

- `connection-tree.json`：分组、顺序与连接归属
- `view-state.json`：主终端、分屏、焦点与比例
- 旧连接从历史对话文件汇总，首次打开时按需导入

## 限制

- 只支持单跳跳板机；不支持 ssh-agent，也不支持除一次 keyboard-interactive 之外的 MFA 流程
- 非 POSIX shell 拿不到退出码
- 「记住密码」只有 Windows（当前用户 DPAPI）
- Docker 只列出正在运行的容器；本机模式不走 TCP 2375
- Docker 文件页要求容器内有 GNU coreutils（`mv -T` / `ln -T`），Alpine/BusyBox 容器用不了
- 公开仓库只包含 SSH 与 Docker 两种来源

## 出问题

| 看到什么 | 怎么办 |
| --- | --- |
| 服务器指纹变了 | 先确认不是 MITM：`ssh-keyscan` 对不上就别连。确实换过机器，再清掉 `ssh-hosts.json` 里那一行和 `known_hosts` 里对应条目 |
| Docker 列表是空的 | 没有正在运行的容器，或当前用户碰不到 docker |
| 页签关了，Shell 还在 | 到终端列表里关 |
| 桌面版找不到 `dsh` | 从托盘打开 DSH 终端 |
| 装了，但是没有页签 | 重启这个 profile，刷新页面，不要再贴一行 patch |
| `/plugins/database/connections` 冲突 | 旧版 remote-exec 还带着数据库页面；这一版可以和 `dsh-database` 一起装 |

## 开发与验证

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
pnpm check
```

`pnpm build` 会包装客户端、写出声明，并检查两边：宿主包保持 ESM，浏览器包是 `window.__ModuleLoader__.load`。改源码，不要改 `lib/` 或 `src/client/xterm-css.ts`。分层约束和验收顺序见 [AGENTS.md](AGENTS.md) 与 [docs/README.md](docs/README.md)。

`pnpm test` 和 `pnpm check` 不能代替一台真的 SSH 主机或 Docker 引擎。

问题提到 [Issues](https://github.com/zhuoxiaoshuai/dsh-remote-exec/issues)。

## 兼容与致谢

DSH Desktop / Harness `>=0.2.2-rc.2`。开发依赖已对齐 `0.3.0-rc.1`（`dsh-tools`、`dsh-host-webserver`、`dsh-settings`、`dsh-user-approval`、`dsh-sandbox-policy`、`dsh-client-*`、`cordis ~4.2.0`），类型检查与全量测试都在这个版本下跑。不写 `engines.dsh` 门禁：安装不被版本卡住，兼容性靠装完后跑一次只读冒烟核对——`node scripts/host-smoke.mjs --profile <profile 目录>` 检查版本三处一致、`bundles` 含插件、schemastery 已内联进宿主包、`locale/` 与 `icon.svg` 随包、client inject 可解析。Node 24 是测试与验收基准。SSH 用 ssh2 1.17.0；Docker 是对正在运行的容器做 `docker exec`，本机引擎或经 SSH。

信任检查和终端帧改编自 [dsh-web-shell](https://github.com/JesmonX/dsh-web-shell) 0.1.1（MIT，© JesmonX）。

要出现在 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 里，提交 `data/plugins/zhuoxiaoshuai__dsh-remote-exec.yml`，仓库 topic 加上 `dsh-plugin`：

```yaml
url: https://github.com/zhuoxiaoshuai/dsh-remote-exec
name: zhuoxiaoshuai/dsh-remote-exec
category: dev
tarball: https://github.com/zhuoxiaoshuai/dsh-remote-exec/releases/download/v0.2.296/dsh-remote-exec.tgz
description:
  en: SSH and Docker terminals inside DeepSeek Harness. Written entirely with AI.
  zh: DeepSeek Harness 插件，用来开 SSH 和 Docker 终端。全程由 AI 编写。
```

## 许可证

[Apache-2.0](LICENSE)
