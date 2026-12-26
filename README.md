# DSH Remote Shell

A DeepSeek Harness plugin that opens SSH and Docker terminals in the conversation sidebar. You and the model share one PTY.

[![DSH plugin](https://img.shields.io/badge/DSH-plugin-5B4CF0?style=flat-square)](cordis.patch.yml)
[![SSH terminal](https://img.shields.io/badge/SSH-terminal-2E7D32?style=flat-square)](#open-an-ssh-terminal)
[![Docker terminal](https://img.shields.io/badge/Docker-exec-2496ED?style=flat-square)](#open-a-docker-terminal)
[![xterm PTY](https://img.shields.io/badge/xterm-PTY-111111?style=flat-square)](#highlights)
[![SFTP files](https://img.shields.io/badge/SFTP-files-0B7285?style=flat-square)](#browse-and-transfer-files)
[![connection tree](https://img.shields.io/badge/connection-tree-6D4AFF?style=flat-square)](#connection-tree-and-multiple-terminals)
[![Node 24](https://img.shields.io/badge/Node-24-339933?style=flat-square)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-source-3178C6?style=flat-square)](tsconfig.json)
[![License](https://img.shields.io/badge/license-Apache--2.0-6b7280?style=flat-square)](LICENSE)

Topics: `dsh-plugin` · `deepseek-harness` · `ssh` · `docker` · `terminal` · `xterm` · `sftp` · `file-transfer` · `connection-tree` · `pty`

[中文](README.zh.md)

![Remote Shell tab, connection tree, and the terminal button beside the composer](docs/images/panel-light.png)

A plugin, not part of `dsh web` itself. Add it to a profile and restart: a **Remote Shell** tab appears in the right sidebar, and a **终端** button sits to the left of the composer. Remove the plugin and `dsh web` is unchanged. This repository was written entirely with AI.

The database workbench is [`dsh-database`](https://github.com/zhuoxiaoshuai/dsh-database). Install both when you need both. An older remote-exec that still ships the database page will clash with it on `/plugins/database/connections`.

## Highlights

- **Terminals belong to the instance, not the conversation.** Every conversation in one DSH data directory shares the same terminals; switching or deleting a conversation does not close a shell. Reopening the tab restores the main terminal, split panes, focus and ratios per viewport. Saved targets connect only on an explicit double-click or **Reconnect**; listing never reconnects behind your back.
- **The tree holds a real environment.** Up to four folder levels, with connections at every level; drag ordering, cross-folder moves, whole-folder moves, multi-select batch moves, a **Move to** menu and search. The tree lives in `remote-exec/workspace/connection-tree.json`, written atomically: concurrent stale edits are rejected, and a corrupt file is preserved with a read-only fallback.
- **Terminal and files share one connection.** SSH uses an independent SFTP channel; Docker uses the local engine or SSH. Directory browsing, recursive upload/download, UTF-8 editing (2 MiB cap), create, rename and recursive delete, with per-item receipts and retry for confirmed failures.
- **The security model does not rely on prompts.** Catastrophic commands are refused with no approval path; everything else runs, including deleting ordinary files and directories. File transfer is the only approval-gated action. Host keys are checked against `~/.ssh/known_hosts` first — a match is trusted, a mismatch is refused; an unknown host follows `hostKeyPolicy` (`tofu` records the fingerprint, `strict` refuses). Browser upgrades are admitted by the host `connection` service, with 401/403 when there is no cookie.
- **You and the model share one PTY.** Model-issued command lines are drawn in magenta, separate from directory colors and your own typing. Your first keystroke takes write access back; after **交还 AI**, the model reads the history and current output again before writing.
- **Batch execution has bounds.** 1–32 terminals per run, SSH and Docker mixed, four in parallel and serial within one terminal. A denied command rejects the whole batch, and every row reports waiting / running / succeeded / failed / cancelled.

## Install

```sh
npm pack
dsh plugin --profile web add ./dsh-remote-exec-*.tgz
```

Restart `dsh web` afterwards. Node 24 is the development and acceptance baseline, because it is the version DSH runs on; the plugin does not gate installation on a version, and `engines.node` only declares a broad lower bound (`>=22.19.0`). There is no npm package yet, so use the tgz from `npm pack`.

Uninstall:

```sh
dsh plugin --profile web remove dsh-remote-exec
```

Do not copy `cordis.patch.yml` into the profile by hand.

On Desktop, `dsh` is not on PATH. Open **DSH Terminal** from the tray and use `--profile desktop` instead of `--profile web`. Same plugin, different profile.

## Quick start

### Open an SSH terminal

1. Click **＋ 新建**, then **SSH 连接**. The host is an IP or DNS name, with no scheme or path. The port defaults to 22, the user to `root`.
2. Pick an entry under **历史连接** to fill host, port and user. The same address can be added more than once; each row is its own shell.
3. Click **测试连接**: it verifies login and the PTY without creating a terminal. With an empty password the plugin tries `~/.ssh/id_ed25519`, `id_ecdsa`, `id_rsa` in the DSH user's home.
4. Click **连接并打开** to create the terminal. `remote_connect` also returns a `serviceId` only after auth and the PTY are ready.
5. Host keys are checked against `~/.ssh/known_hosts` first: a matching entry is trusted and copied into `ssh-hosts.json`; a mismatch is refused outright (`HOST_KEY_MISMATCH`) instead of becoming a confirmation prompt. An unknown host follows `hostKeyPolicy`: `tofu` (default) records the SHA-256 fingerprint for `host + port`, `strict` refuses with `HOST_KEY_UNKNOWN`. A changed key is refused by default; the confirmation panel shows the old and new fingerprints, and the record is overwritten only after you explicitly confirm.
6. **记住密码** is off by default. When enabled and connected, the secret is encrypted with the current Windows user's DPAPI into `ssh-profiles.json`. It never returns to the browser, the model, or the history list.

The form also supports a private key, keyboard-interactive auth and one jump host. Port forwarding lives on the current SSH terminal and does not create a tab; you start forwards by hand, and the model does not create them for you. The remote shell must be POSIX `sh` or `bash`, or the plugin cannot read an exit code.

![SSH dialog fields and inline errors](docs/images/ssh-dialog.png)

### Open a Docker terminal

1. **＋ 新建 → Docker 容器**. A remote host reuses the SSH form: history, **记住密码**, **测试连接**.
2. For Docker Desktop on this machine, switch to **本机**. Leave `host` empty; do not type `127.0.0.1`, and do not open TCP 2375.
3. Click **获取容器**. The list contains running containers only; one is selected for you, several must be picked by hand.
4. Select one and click **连接并打开**. `docker exec` receives the hex id from the list; the name is only a label.
5. Closing the terminal ends that `docker exec`. The container keeps running.

### Browse and transfer files

Switch the terminal toolbar to **文件**, then type a path or double-click into a directory. **上传文件** / **上传目录** ask whether to overwrite, skip or cancel on name conflicts; **下载** streams straight to disk where the browser supports it, and otherwise falls back to a file or ZIP up to 64 MiB. Double-click a UTF-8 text file to edit and save; on conflict or unknown outcome the edit is kept.

Text editing is capped at 2 MiB; recursive operations cover at most 100,000 entries and 128 levels, and do not follow symlinks. Switching between terminal and files keeps transfers running; closing the connection cancels that connection's file jobs.

### Connection tree and multiple terminals

![Connection tree, folders and file icons in dark theme](docs/images/tree-dark.png)

Click **终端列表 · N** to expand the list and filter by name, host, user or port, or by owner under **全部 / AI / 人工**. A single click only changes the visible pane; a double-click on a disconnected row, or **重新连接**, starts a session.

Right-click a row and choose **分屏打开**; **□** leaves the split, and dragging the divider sets the ratio (25%–75%). `Alt+·` and `Alt+Shift+·` cycle terminals, replacing only the current pane when split. **A− / A+** changes the font size (10–24px).

Connections go into up to four folder levels; drag handles order rows, move across folders or move a whole folder, and multi-select rows can be moved in one action or through the **移动到…** menu. The same menu works while searching. The tree is pinned by default at a panel width of 720px or wider and floats below that; each viewport can override this and keeps its own expanded folders. Organizing never opens or closes a shell.

### Batch execution

Click **批量**, select 1–32 terminals (SSH and Docker can be mixed), type one complete command and run it. A denied command rejects the whole batch; each row reports its state and exit code, with output in its own terminal. Only tasks that have not started can be cancelled.

## Tools

`remote_help` with no topic returns the index; pass `ssh`, `docker`, `exec` or a tool name to load that page. Pass the returned `serviceId` as `service`; `current` and **当前终端** mean the visible pane. Do not shell out to `ssh` or `kubectl exec` instead.

`remote_exec_help` is the user-facing help tool: what the plugin is, how a feature works and troubleshooting. Omit arguments for the capability overview, topic list and tool catalog; pass `topic` or `query` for one page. It reads the built-in manual (`docs/操作手册.md`) and never runs commands or opens connections.

| Tool | Notes |
| --- | --- |
| `remote_help` | Call details. Omit `topic` for the index |
| `remote_exec_help` | Plugin help for users: what it is, how to operate, troubleshooting. `topic` or `query` |
| `remote_services` | Terminals in this conversation. `query` and `folder` are optional; each row carries its connection-tree `folder` |
| `remote_connect` | New SSH shell. Only when you asked to connect |
| `remote_remember_password` | Save the password this SSH shell already used |
| `docker_list_containers` | Running containers. Omit `host` on this machine |
| `docker_create_terminal` | `containerId` from the list just returned |
| `remote_exec` | One complete command. `purpose` is required; returns `ok`/`exitCode`/`output` |
| `remote_log` | Remote log aggregation: hit count plus samples. `path` is required |
| `remote_exec_many` | `commands`, or `serviceIds`/`folders` plus one `command`; not both. Targets may be ids, name fragments or folder paths; folders expand to their whole subtree. 1–32 items |
| `remote_terminal` | `open`, `start`, `read`, `input`, `interrupt`, `release` |
| `remote_history` | Shared log, one row per `runId`, updated in place |
| `remote_trace_summary` | A short note on a `runId` |
| `remote_file_upload` | Upload a local file; asks for human approval before it starts |
| `remote_file_download` | Download a remote file; asks for human approval before it starts |
| `remote_file_transfer_status` | Look up a background transfer by `transferId` |

## Security and permissions

Keys you type into the terminal are not classified. Model-initiated text is checked: `remote_exec`, `remote_exec_many`, the command in `remote_terminal` `start`, and the text in `remote_terminal` `input`.

The policy is a short deny-list: `rm -rf /` (including `/*`, `~`, `$HOME`, `${HOME}`, `--no-preserve-root`), Windows drive-root deletes (`del /s /q C:\*`, `rd /s /q C:\`, including trailing spaces or redirected output such as `rd /s /q C:\ >nul`), recursive `chmod`/`chown` of `/`, disk formatting and wiping (`mkfs*`, `wipefs`, `blkdiscard`, `fdisk`/`parted` on a block device, `nvme format`, `cryptsetup erase`, `sgdisk --zap-all`, `badblocks -w`, `hdparm --security-erase`, `mdadm --zero-superblock`), `dd of=` and `tee` against a block device, and redirects that write to one. Delete targets that rely on command substitution or variable expansion (`$(...)`, backticks, `${...}`, `$VAR`; `$HOME` is normalized to `~` first) are refused. `sudo`, `env`, `timeout`, `bash -c`, `cmd /c`, `powershell -Command` and similar wrappers are peeled before the check.

The unit is a shell segment, not a word: newlines, `;`, `&&`, `||` and `&` all split commands, so `echo ok` followed by a newline and `rm -rf /` is judged exactly like the two separate commands. Pipes and input redirection fail closed only for interpreters: `cat x | sh`, `printf ... | bash`, `sh < script` and `sh <<EOF` are refused because the script body is invisible; `sort < f.txt`, `mysql < dump.sql` and `cat <<EOF` run normally. When the interpreter already carries an inline script (`sh -c 'echo hi'`, `python3 -c ...`), stdin is just data and is not refused. `xargs rm` is refused for the same reason — the file list lives on stdin. Commands handed to another process are split and judged too: `find / -exec sh -c 'rm -rf /' \;` and `ssh host rm -rf /` follow the inner command.

Within one command line the policy tracks `cd`/`pushd`: `cd / && rm -rf *` is refused like `rm -rf /`, while `cd /tmp && rm -rf *` runs. When the current directory cannot be determined statically (a fresh command line, or a `cd` with a dynamic target), relative delete targets whose first segment is a wildcard or `.`/`..` (`rm -rf *`, `rm -rf ./*`, `find . -delete`) are refused as a precaution — write `cd <dir> && ...` or use a concrete subdirectory or an absolute path; `rm -rf build/*` and `rm -rf ./dist` are unaffected. Interactive `remote_terminal input` is accumulated into a pending line and re-judged as a whole line before Enter is sent, so splitting `rm -rf ` and `/` across two calls is refused; human input, takeover, `interrupt` or a new execution clears the pending line.

The list covers direct and shell-wrapped forms only. Inline interpreter scripts (`python3 -c`, `perl -e`, `node -e`, `awk`'s `system()`) are not parsed and not blocked: they are yours to confirm. `denyPatterns` adds your own hard refusals, matched against the original text.

Everything else runs without a prompt, including deletes of ordinary files and directories. A hard refusal wins over everything; there is no allow-all mode to lower it.

File transfer is the only approval-gated action. `remote_file_upload` and `remote_file_download` ask the user before they start; a refusal, a cancellation, or a missing approval service aborts the transfer without moving data. Uploads and downloads started from the file panel are user actions and are not prompted.

The default timeout is 120 seconds. Kept output stops at 4,000 characters by default (`maxOutputChars`, minimum 1,000), with the head and newest lines kept and `[truncated]` in between. A one-shot command that reconnects or times out returns `sessionReset: true` and says the working directory is back to the default, so earlier `cd`/`export` no longer apply.

## Implementation and data

The tab is DSH's own right sidebar. The composer button and the start-page card open the same page. Hiding the tab keeps the page and the PTY; closing the tab drops that view only. End a shell from the terminal list.

Terminals are shared across the whole DSH data directory, not per conversation. A saved target opens a session only on an explicit double-click or **Reconnect**; terminals that already connected resume when the view becomes active; listing does not reconnect. Closing a terminal ends the session but keeps the saved connection in the list as offline; deleting removes only the saved record and leaves open terminals running.

The model's command line is drawn in magenta, separate from directory colors and what you typed. The terminal socket is `/plugins/remote-exec`; the host `connection` service admits the upgrade.

Three state files live in `$DSH_HOME/remote-exec/workspace/` (`~/.dsh/` when `DSH_HOME` is unset):

- `connection-tree.json`: folders, ordering and connection membership
- `view-state.json`: main terminal, split panes, focus and ratios
- legacy connections are merged from conversation files and imported on demand at first open

## Limits

- One jump hop only. No ssh-agent, and no MFA beyond a single keyboard-interactive answer
- A non-POSIX shell does not report an exit code
- **记住密码** exists only on Windows (current-user DPAPI)
- Docker lists running containers only. Local mode does not use TCP 2375
- The Docker file page needs GNU coreutils in the container (`mv -T` / `ln -T`); Alpine/BusyBox containers cannot use it
- The public tree ships SSH and Docker sources only

## Troubleshooting

| What you see | What to do |
| --- | --- |
| Host key changed | Treat it as a possible MITM first: compare with `ssh-keyscan`. Only if the machine really changed, clear that row in `ssh-hosts.json` and the matching `known_hosts` line |
| Empty Docker list | Nothing is running, or this user cannot reach docker |
| The tab is gone, the shell is not | Close it in the terminal list |
| `dsh` is missing on Desktop | Open DSH Terminal from the tray |
| Installed, but no tab | Restart the profile, refresh, and do not paste a second patch row |
| `/plugins/database/connections` clash | An old remote-exec still ships the database page. This build can sit next to `dsh-database` |

## Development and verification

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
pnpm check
```

`pnpm build` wraps the client, writes declarations, and checks both halves: the host bundle stays ESM, and the browser bundle is `window.__ModuleLoader__.load`. Edit source, not `lib/` or `src/client/xterm-css.ts`. Layering rules and the acceptance sequence are in [AGENTS.md](AGENTS.md) and [docs/README.md](docs/README.md).

`pnpm test` and `pnpm check` do not stand in for a live SSH host or a Docker engine.

Issues: [github.com/zhuoxiaoshuai/dsh-remote-exec/issues](https://github.com/zhuoxiaoshuai/dsh-remote-exec/issues).

## Compatibility and credits

DSH Desktop / Harness `>=0.2.2-rc.2`. Development dependencies are aligned with `0.3.0-rc.1` (`dsh-tools`, `dsh-host-webserver`, `dsh-settings`, `dsh-user-approval`, `dsh-sandbox-policy`, `dsh-client-*`, `cordis ~4.2.0`); type checking and the full test suite run against that version. There is no `engines.dsh` gate: installation is never blocked by a version, and compatibility is checked after install with a read-only smoke — `node scripts/host-smoke.mjs --profile <profile dir>` verifies the three version sites agree, the profile lists the plugin, schemastery is inlined into the host bundle, `locale/` and `icon.svg` ship with the package, and the client inject packages resolve. Node 24 is the test and acceptance baseline. SSH uses ssh2 1.17.0; Docker is `docker exec` into a running container, on the local engine or over SSH.

Trust checks and the terminal frames started from [dsh-web-shell](https://github.com/JesmonX/dsh-web-shell) 0.1.1 (MIT, © JesmonX).

To list on [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin), add `data/plugins/zhuoxiaoshuai__dsh-remote-exec.yml` and set the `dsh-plugin` topic:

```yaml
url: https://github.com/zhuoxiaoshuai/dsh-remote-exec
name: zhuoxiaoshuai/dsh-remote-exec
category: dev
tarball: https://github.com/zhuoxiaoshuai/dsh-remote-exec/releases/download/v0.2.296/dsh-remote-exec.tgz
description:
  en: SSH and Docker terminals inside DeepSeek Harness. Written entirely with AI.
  zh: DeepSeek Harness 插件，用来开 SSH 和 Docker 终端。全程由 AI 编写。
```

## License

[Apache-2.0](LICENSE) © 2026 刘帅卓
