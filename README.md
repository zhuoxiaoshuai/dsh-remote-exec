# DSH Remote Shell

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

Restart `dsh web` afterwards. Node.js `^22.19.0` or `>=24.0.0` is required. There is no npm package yet, so use the tgz from `npm pack`.

To uninstall:

```sh
dsh plugin --profile web remove dsh-remote-exec
```

Do not copy `cordis.patch.yml` into the profile by hand. You do not need `dsh-better-sidebar`.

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

What you type in the terminal is not classified. Only the model’s commands go through `commandPolicy`. The default is `blacklist`.

On `blacklist`, reads, chmod, start and stop, deploy, and `python -c` run. Deleting one concrete file, directory, or container also runs, and so does `kubectl delete` of one named object. A recursive delete, a glob, several targets, `find -delete`, `git clean`, `kubectl delete --all`, or `docker system prune` asks once. `rm -rf /` (including `/*`, `~`, `$HOME`, and `--no-preserve-root`) is refused, with no approval path.

`denyPatterns` refuse. `dangerousPatterns` ask. Both match the original text. `readOnlyPatterns` do not override the blacklist. The model’s `risk` field is ignored in this mode.

`auto` is the older fail-closed whitelist: refuse, then ask, then allow a read-only match, otherwise ask. `approve-all` and `allow-all` keep that meaning. A hard refusal still wins, including over `allow-all`.

The default timeout is 120 seconds. Kept output stops at 40,000 characters.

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
| `remote_exec` | One complete command. `purpose` is required |
| `remote_exec_many` | `commands`, or `serviceIds` plus one `command`. Not both. 1–32 items, 4 at a time, one terminal stays serial |
| `remote_terminal` | `open`, `start`, `read`, `input`, `interrupt`, `release` |
| `remote_history` | Shared log. Human rows are echoed text, not a verified command line |
| `remote_trace_summary` | Optional short note on a `runId` |

Pass the returned `serviceId` as `service`. `current` and **当前终端** mean the visible pane. Do not shell out to `ssh` or `kubectl exec` instead.

## Implementation

The tab is DSH’s own right sidebar. The composer button and the start-page card open the same page. Hiding the tab keeps the page and the PTY. Closing the tab drops that view only. End a shell from the terminal list.

Each conversation owns its connections. Switching conversations leaves background shells up. Deleting a conversation closes them. A saved target reconnects only when that conversation is shown. Listing terminals does not reconnect.

The model’s command line is drawn in red, separate from a directory listing and from what you typed.

The terminal socket is `/plugins/remote-exec`. The host `connection` service admits the upgrade. No cookie, or a rejected upgrade, is 401 or 403.

Trust checks and the terminal frames started from [dsh-web-shell](https://github.com/JesmonX/dsh-web-shell) 0.1.1 (MIT, © JesmonX).

## Limits

- No SFTP, jump host, MFA, or encrypted-key passphrase
- A non-POSIX shell does not report an exit code
- **记住密码** exists only on Windows (current-user DPAPI)
- Docker lists running containers only. Local mode does not use TCP 2375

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

A gitignored `private/` overlay is optional. When `private/host.ts` and `private/client.ts` exist, a local `pnpm build` inlines them into `lib/` and merges `private/cordis.patch.yml`. The public tree typechecks, tests, and packs without it.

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

DSH Desktop 0.8.2 / Harness `0.1.2-rc.1`. Node `^22.19.0` or `>=24.0.0`. SSH uses ssh2 1.17.0. Docker is `docker exec` into a running container, on the local engine or over SSH.

`pnpm test` and `pnpm check` do not stand in for a live SSH host or a Docker engine.

## License

[MIT](LICENSE)
