# DSH Remote Shell

SSH and Docker share a file workspace with recursive upload/download, UTF-8 editing, directory operations, conflict checks and per-item receipts. SSH uses an independent SFTP channel; Docker shares one filesystem backend over local Engine or SSH exec. FinOS files await a native platform API. See [file contracts and acceptance](docs/remote-files.md).

[![MIT](https://img.shields.io/badge/license-MIT-0B7285?style=flat-square)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-Web-5B4CF0?style=flat-square)](cordis.patch.yml)
![written entirely with AI](https://img.shields.io/badge/written-entirely%20with%20AI-555?style=flat-square)
[![stars](https://img.shields.io/github/stars/zhuoxiaoshuai/dsh-remote-exec?style=flat-square)](https://github.com/zhuoxiaoshuai/dsh-remote-exec)

A DeepSeek Harness plugin, not part of `dsh web` itself. After you add it to the web profile and restart, a **Remote Shell** tab appears in the conversation’s right sidebar, and a **终端** button sits to the left of the composer. It opens SSH shells, and Docker shells on this machine or on an SSH host. You and the model share one PTY. Remove the plugin and `dsh web` is unchanged.

This repository was written entirely with AI.

The database workbench is [`dsh-database`](https://github.com/zhuoxiaoshuai/dsh-database). Install both when you need both. An older remote-exec that still ships the database page will clash with it on `/plugins/database/connections`.

[中文](README.zh.md)

## Install

```sh
npm pack
dsh plugin --profile web add ./dsh-remote-exec-0.2.2.tgz
```

Restart `dsh web` afterwards. Node 24 is the development and acceptance baseline, because it is the version DSH runs on. The plugin does not gate installation on a version: `engines.node` only declares a broad lower bound (`>=22.19.0`). There is no npm package yet, so use the tgz from `npm pack`.

To uninstall:

```sh
dsh plugin --profile web remove dsh-remote-exec
```

Do not copy `cordis.patch.yml` into the profile by hand.

On Desktop, `dsh` is not on PATH. Open **DSH Terminal** from the tray and use `--profile desktop` instead of `--profile web`. It is the same plugin on a different profile.

## SSH

Open **＋ 新建 → SSH 连接**. The host is an IP or a DNS name, with no scheme. The port defaults to 22. The user defaults to `root`. The same address can be added more than once. Each row is its own shell.

```sh
uname -a
```

**测试连接** logs in, opens a PTY, and closes. It does not add a terminal. **连接并打开** creates one.

Password auth is supported. An empty password tries the DSH user’s `~/.ssh/id_ed25519`, then `id_ecdsa`, then `id_rsa`. The remote shell must be POSIX `sh` or `bash`, or the plugin cannot read an exit code.

The first success for a `host + port + user` stores a SHA-256 fingerprint in `$DSH_HOME/remote-exec/ssh-hosts.json` (`~/.dsh/remote-exec/` when `DSH_HOME` is unset). Later connects compare that public fingerprint. A change is refused. The plugin does not overwrite it.

**记住密码** is off. On Windows it uses the current user’s DPAPI. The secret goes over stdin, not the command line, and the ciphertext stays in `$DSH_HOME/remote-exec/ssh-profiles.json`. The password is not sent back to the browser, the model, or the history list. History keeps 50 hosts. **忘记密码** drops the secret. **删除记录** drops the row. Changing the host, port, or user does not reuse the old secret.

`remote_connect` returns a `serviceId` only after auth and the PTY are ready. Reconnect uses that same id and starts a new shell. The working directory, processes, and scrollback are gone.

## Docker

Open **＋ 新建 → Docker 容器**. A remote host reuses the SSH form: history, **记住密码**, and **测试连接**. For Docker Desktop on this machine, switch to **本机**. Leave `host` empty. Do not type `127.0.0.1`, and do not open TCP 2375.

**获取容器** lists running containers. One running container is selected for you. Several must be picked by hand. `docker exec` receives the hex id from that list. The name is only a label.

Closing the terminal ends that `docker exec`. The container keeps running.

On this machine, call `docker_list_containers({})`, then `docker_create_terminal({containerId})`. On a remote host, pass the SSH `host` (and port, user, and password when you have them) on both calls. Do not guess a container name.

## Command policy

Keys you type into the terminal are not classified. Model-initiated text is checked: `remote_exec`, `remote_exec_many`, the command in `remote_terminal` `start`, and the text in `remote_terminal` `input`.

The policy is a short deny-list. Catastrophic operations are refused with no approval path: `rm -rf /` (including `/*`, `~`, `$HOME`, `${HOME}`, and `--no-preserve-root`), recursive `chmod`/`chown` of `/`, disk formatting and wiping (`mkfs*`, `wipefs`, `blkdiscard`, `fdisk`/`parted` on a block device, `nvme format`, `cryptsetup erase`, `sgdisk --zap-all`, `badblocks -w`, `hdparm --security-erase`, `mdadm --zero-superblock`), `dd of=` a block device, and redirects that write to one. `sudo`, `env`, `timeout`, `bash -c`, and similar wrappers are peeled before the check.

The list covers direct and shell-wrapped forms only. Inline interpreter scripts (`python3 -c`, `perl -e`, `node -e`, `awk`'s `system()`) are not parsed: treat them as outside the deny list and confirm by hand.

Everything else runs without a prompt, including deletes of ordinary files and directories and any interactive input that is not itself a denied command. `denyPatterns` adds your own hard refusals, matched against the original text.

There is no command approval prompt. Interactive input is not a separate approval step either: it is written to the PTY after the same hard-deny check, with no `effectivePolicy`/`danger-full-access` exception.

File transfer is the only approval-gated action. `remote_file_upload` and `remote_file_download` ask the user before they start; a refusal, a cancellation, or a missing approval service aborts the transfer without moving data. Uploads and downloads started from the file panel are user actions and are not prompted.

A hard refusal wins over everything; there is no allow-all mode to lower it.

Deleting ordinary files and directories is not gated.

The default timeout is 120 seconds. Kept output stops at 4,000 characters by default (set `maxOutputChars` to change it, minimum 1,000), with the head and the newest lines kept and `[truncated]` in between.

A one-shot command that reconnects or times out returns `sessionReset: true` and says the working directory is back to the default, so earlier `cd`/`export` no longer apply. A command that fails while running comes back as `ok:false` with the output already produced.

The first keystroke takes write access back. The plugin does not send Ctrl+C. After **交还 AI**, the model reads `remote_history` and the current output before it writes again.

## Tools

`remote_help` with no topic returns the index. Pass `ssh`, `docker`, `exec`, or a tool name to load that page.

| Tool | Notes |
| --- | --- |
| `remote_help` | Call details. Omit `topic` for the index |
| `remote_services` | Terminals in this conversation. `query` is optional |
| `remote_connect` | New SSH shell. Only when you asked to connect |
| `remote_remember_password` | Save the password this SSH shell already used |
| `docker_list_containers` | Running containers. Omit `host` on this machine |
| `docker_create_terminal` | `containerId` from the list just returned |
| `remote_exec` | One complete command. `purpose` is required. Returns `ok`/`exitCode`/`output`; an exec-time failure is `ok:false` with partial output |
| `remote_log` | Remote log aggregation: hit count plus a few samples. `path` is required; `grep`/`level`/`tail`/`maxSamples` are optional. `ok:false` means nothing matched, not that the command never ran |
| `remote_exec_many` | `commands`, or `serviceIds` plus one `command`. Not both. 1–32 items, 4 at a time, one terminal stays serial |
| `remote_terminal` | `open`, `start`, `read`, `input`, `interrupt`, `release`; `read` returns `ok` and `instruction` |
| `remote_history` | Shared log, one row per `runId` updated in place. Human rows are echoed text, not a verified command line |
| `remote_trace_summary` | Optional short note on a `runId` |
| `remote_file_upload` | Upload a local file; asks for human approval before it starts, and moves nothing when refused or cancelled |
| `remote_file_download` | Download a remote file; asks for human approval before it starts, and moves nothing when refused or cancelled |
| `remote_file_transfer_status` | Look up a background transfer by `transferId` |

Pass the returned `serviceId` as `service`. `current` and **当前终端** mean the visible pane. Do not shell out to `ssh` or `kubectl exec` instead.

## Implementation

The tab is DSH’s own right sidebar. The composer button and the start-page card open the same page. Hiding the tab keeps the page and the PTY. Closing the tab drops that view only. End a shell from the terminal list.

Terminals are shared across the whole DSH data directory, not per conversation: switching or deleting a conversation does not close an open shell. A saved target opens a session only on an explicit double-click or Reconnect; terminals that already connected still resume when the view becomes active. Listing terminals does not reconnect. Closing a terminal ends the session but keeps the saved connection in the list as offline; deleting removes only the saved record and leaves open terminals running.

The model’s command line is drawn in red, separate from a directory listing and from what you typed.

The terminal socket is `/plugins/remote-exec`. The host `connection` service admits the upgrade. No cookie, or a rejected upgrade, is 401 or 403.

Trust checks and the terminal frames started from [dsh-web-shell](https://github.com/JesmonX/dsh-web-shell) 0.1.1 (MIT, © JesmonX).

## Limits

- One jump hop only. No ssh-agent, and no MFA beyond a single keyboard-interactive answer
- A non-POSIX shell does not report an exit code
- **记住密码** exists only on Windows (current-user DPAPI)
- Docker lists running containers only. Local mode does not use TCP 2375
- The Docker file page needs GNU coreutils in the container (`mv -T` / `ln -T`); Alpine/BusyBox containers cannot use it

## Troubleshooting

| What you see | What to do |
| --- | --- |
| Host key changed | Confirm the server, then clear that row in `ssh-hosts.json` |
| Empty Docker list | Nothing is running, or this user cannot reach docker |
| The tab is gone, the shell is not | Close it in the terminal list |
| `dsh` is missing on Desktop | Open DSH Terminal from the tray |
| Installed, but no tab | Restart the profile, refresh, and do not paste a second patch row |
| `/plugins/database/connections` clash | An old remote-exec still ships the database page. This build can sit next to `dsh-database` |

## Development

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
pnpm check
```

`pnpm build` wraps the client, writes declarations, and checks the split: the host bundle stays ESM, and the browser bundle is `window.__ModuleLoader__.load`. Edit source, not `lib/` or `src/client/xterm-css.ts`.

Issues: [github.com/zhuoxiaoshuai/dsh-remote-exec/issues](https://github.com/zhuoxiaoshuai/dsh-remote-exec/issues).

To list on [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin), add `data/plugins/zhuoxiaoshuai__dsh-remote-exec.yml` and set the `dsh-plugin` topic:

```yaml
url: https://github.com/zhuoxiaoshuai/dsh-remote-exec
name: zhuoxiaoshuai/dsh-remote-exec
category: dev
tarball: https://github.com/zhuoxiaoshuai/dsh-remote-exec/releases/download/v0.2.2/dsh-remote-exec.tgz
description:
  en: SSH and Docker terminals inside DeepSeek Harness. Written entirely with AI.
  zh: DeepSeek Harness 插件，用来开 SSH 和 Docker 终端。全程由 AI 编写。
```

## Tried on

DSH Desktop / Harness `>=0.2.2-rc.2 <0.3.0` (verified against `0.2.3-alpha.2`). Tested on Node 24, the version DSH runs on. SSH uses ssh2 1.17.0. Docker is `docker exec` into a running container, on the local engine or over SSH.

`pnpm test` and `pnpm check` do not stand in for a live SSH host or a Docker engine.

## License

[MIT](LICENSE)


### Shared workspace terminals / 实例共享终端

Terminals are shared by all conversations in one DSH data directory. Switching or deleting a conversation does not close terminals. Saved connections are merged from legacy conversation files and opened on demand. With no `service` given, the target resolves to the terminal the user is looking at; when that is ambiguous the call fails and lists the candidates. Shell processes and working directories are not restored after restart.

同一 DSH 数据目录的全部对话共享终端。旧连接自动汇总、按需连接；未指定 `service` 时默认解析到用户当前可见终端，含糊时报错并列出候选。旧操作历史保留原文件，新操作写入 remote-exec/workspace。


终端重启恢复：按视口保存主终端、分屏、焦点及比例，页签 ID 改变时使用最近布局；面板显示时不自动建立首次连接，已连接过的终端仍自动恢复。旧连接迁移提示集中为摘要，可查看详情并独立重试导入。状态文件位于 remote-exec/workspace/view-state.json。


Connections can be organized into up to four manual folder levels, with connections at every level. A FinOS connection creates two automatic folders on first entry—data center / cluster, then project / namespace. Those folders are thereafter ordinary: rename, move, delete, or add subfolders, and move classified connections out. Later connections with the same cluster and namespace reuse the existing folders; sync never moves, renames, or recycles existing nodes, and empty folders stay. Drag handles support ordering, cross-folder moves, whole-folder moves, and selected-connection moves; a Move to menu provides an alternative. Search and organization never open or disconnect shells.

The list defaults to pinned at a panel width of 720px or wider, and floating below that. Each viewport can override this preference and keeps its own expanded folders. The shared tree is atomically stored in `remote-exec/workspace/connection-tree.json`. Corrupt files are preserved with a read-only fallback; concurrent stale edits are rejected.
