# DSH 远程终端

[![MIT](https://img.shields.io/badge/license-MIT-0B7285?style=flat-square)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-Web-5B4CF0?style=flat-square)](cordis.patch.yml)
![全程由 AI 编写](https://img.shields.io/badge/全程由_AI_编写-555?style=flat-square)
[![stars](https://img.shields.io/github/stars/zhuoxiaoshuai/dsh-remote-exec?style=flat-square)](https://github.com/zhuoxiaoshuai/dsh-remote-exec)

这是 DeepSeek Harness 的插件，不是 `dsh web` 自带的功能。装进 web profile 并重启后，会话右侧会多一个「远程终端」页签，输入框左侧会多一个「终端」按钮。用来开 SSH，以及本机或 SSH 主机上的 Docker 容器。你和模型共用同一条 PTY。卸掉插件，`dsh web` 还是原来的样子。

这份仓库全程由 AI 编写。

数据库工作台在 [`dsh-database`](https://github.com/zhuoxiaoshuai/dsh-database)。两边都要就两个都装。旧版 remote-exec 如果还带着数据库页面，会和它抢 `/plugins/database/connections`。

[English](README.md)

## 安装

```sh
npm pack
dsh plugin --profile web add ./dsh-remote-exec-0.2.2.tgz
```

装完后重启 `dsh web`。需要 Node.js `^22.19.0` 或 `>=24.0.0`。目前没有发到 npm，只能用上面打出来的 tgz。

卸载：

```sh
dsh plugin --profile web remove dsh-remote-exec
```

不要把 `cordis.patch.yml` 再抄进 profile。不需要 `dsh-better-sidebar`。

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

你在终端里打的字不走策略。只有模型下发的命令看 `commandPolicy`。默认是 `blacklist`。

`blacklist` 下，查看、改权限、启停、部署、`python -c` 都会直接跑。删一个具体的文件、目录或容器也会直接跑，`kubectl delete` 删一个具名对象同样如此。递归删除、通配符、一次多个目标、`find -delete`、`git clean`、`kubectl delete --all`、`docker system prune` 会问一次。`rm -rf /`（含 `/*`、`~`、`$HOME`、`--no-preserve-root`）直接拒绝，没有审批通道。

`denyPatterns` 硬拒绝。`dangerousPatterns` 要审批。两者都按原文匹配。`readOnlyPatterns` 盖不过黑名单。这个模式下模型的 `risk` 字段无效。

`auto` 是旧的白名单：先拒绝，再审批，只读才放行，其余都要审批。`approve-all` 和 `allow-all` 语义不变。硬拒绝仍然压过一切，包括 `allow-all`。

默认超时 120 秒。保留的输出停在 40,000 字符。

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
| `remote_exec` | 一条完整命令。`purpose` 必填 |
| `remote_exec_many` | 用 `commands`，或 `serviceIds` 加一条 `command`。不能混用。1–32 条，同时最多 4 条，同一终端串行 |
| `remote_terminal` | `open`、`start`、`read`、`input`、`interrupt`、`release` |
| `remote_history` | 共用记录。人打的那几行是回显，不是核对过的命令行 |
| `remote_trace_summary` | 可选。把短结论写到某个 `runId` |

之后把返回的 `serviceId` 填到 `service`。`current` 和「当前终端」都是当前可见窗格。不要改用宿主去跑 `ssh` 或 `kubectl exec`。

## 实现

页签挂在 DSH 自带的右侧栏。输入框按钮和开始页卡片打开的是同一页。切走页签时页面和 PTY 都还在；关掉页签只卸这个视口。结束 Shell 用终端列表里的关闭。

连接按对话分开。切换对话会留着后台 Shell；删掉对话会关掉它的连接。保存过的目标只在打开这个对话时重连。只查列表不会重连。

模型下发的命令行是红色的，和目录颜色、你打的字分开。

终端走 `/plugins/remote-exec`，升级由宿主 `connection` 准入。没有 cookie，或升级被拒绝，是 401 或 403。

信任检查和终端帧改编自 [dsh-web-shell](https://github.com/JesmonX/dsh-web-shell) 0.1.1（MIT，© JesmonX）。

## 限制

- 没有 SFTP、跳板机、MFA，也不能解开加密私钥
- 非 POSIX shell 拿不到退出码
- 「记住密码」只有 Windows（当前用户 DPAPI）
- Docker 只列出正在运行的容器；本机模式不走 TCP 2375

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

可选的 `private/` overlay 不进 git。本机有 `private/host.ts` 和 `private/client.ts` 时，本地 `pnpm build` 会把它们编进 `lib/`，并合并 `private/cordis.patch.yml`。公开源码在没有这个目录时也能 typecheck、测试和打包。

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

DSH Desktop 0.8.2 / Harness `0.1.2-rc.1`。Node `^22.19.0` 或 `>=24.0.0`。SSH 用 ssh2 1.17.0。Docker 是对正在运行的容器做 `docker exec`，本机引擎或经 SSH。

`pnpm test` 和 `pnpm check` 不能代替一台真的 SSH 主机或 Docker 引擎。

## 许可证

[MIT](LICENSE)
