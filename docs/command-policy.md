# 命令门禁策略

AI 发起的命令只有两种结果：`run` 直接执行，`deny` 硬拒绝（没有审批通道）。人类手敲的按键不经过这里。

判定单位是 shell 的「段」：`;`、`&&`、`||`、`&` 与换行都分隔命令，`|` / `|&` 把上一条的 stdout 接到下一条的 stdin，`<` / `<<` / `<<<` 决定下一条的 stdin 来源。

## 判定矩阵

下面这段是**契约**：`test/command-policy-doc.test.mjs` 会逐行执行并比对，改策略必须同步改这里。

```policy-matrix
deny => rm -rf /
deny => rm -rf /*
deny => rm -rf ~
deny => rm -rf --no-preserve-root /tmp/x
deny => rmdir /
deny => chmod -R 777 /
deny => chown root / -R
deny => mkfs.ext4 /dev/sda
deny => wipefs -a /dev/sda
deny => dd if=/dev/zero of=/dev/sda bs=1M
deny => echo hi > /dev/sda
deny => find / -delete
deny => find / -exec rm {} \;
deny => echo hi | tee /dev/sda
deny => :(){ :|:& };:
run => rm build/out.js
run => rm -rf /tmp/example
run => del C:\temp\a.txt
run => remove-item ./dist
run => find /tmp -name *.log -delete
run => docker container rm web-0
deny => del /s /q C:\*
deny => rd /s /q C:\
deny => remove-item -Recurse -Force C:\
deny => echo ok\nrm -rf /
deny => printf 'rm -rf /' | bash
deny => cat x | sh
deny => cat x | python3
deny => sh < /tmp/untrusted-script
deny => sh <<EOF
run => sort < f.txt
run => mysql < dump.sql
run => cat <<EOF
deny => git clean -fd
deny => git rm tracked.txt
deny => docker system prune -af
deny => xargs rm
deny => bash -c "rm -rf /"
run => bash -c "rm -rf /tmp/x"
deny => cmd /c "del /s /q C:\*"
run => cmd /c "del C:\temp\a.txt"
deny => $c -rf /
deny => cat <(rm -rf /)
deny => find / -exec sh -c 'rm -rf /' \;
deny => ssh host rm -rf /
deny => ssh -p 2222 host 'rm -rf /'
deny => rm -rf /./*
deny => rm -rf /../*
deny => rm -rf $HOME/*
deny => rm -rf ${HOME}/
deny => rm -rf $(echo /)
deny => rm -rf $DIR
deny => rm -rf *
deny => find . -delete
deny => cd / && rm -rf *
deny => rd /s /q C:\ >nul
run => cd /tmp && rm -rf *
run => rm -rf build/*
run => sh -c 'echo hi' < /dev/null
run => python3 -c 'print(1)' < f.txt
run => ssh host ls -la
```

## 边界说明

- **解释器内联脚本不解析**：`python3 -c`、`node -e`、`perl -e` 里的代码不进入黑名单判定。它们和直接执行脚本一样，靠人工把关。
- **只拦根目标与盘根**：`rm -rf /usr`、`remove-item C:\Windows` 这类"删除系统子目录"不在拦截范围，黑名单只覆盖整盘/根级与磁盘设备。
- **`>` 重定向只拦块设备**：写到 `/etc/passwd` 之类不在范围内。
- **stdin 喂解释器 fail-closed**：`cat x | sh`、`sh < script`、`sh <<EOF` 无法静态审核脚本内容，直接拒绝；喂给 `sort`、`mysql` 这类非解释器则放行。解释器带内联脚本（`sh -c`、`python3 -c`、`node -e`）时 stdin 只是数据，不再拒绝。
- **`xargs` 后跟删除动词一律拒绝**：文件列表在 stdin 里，看不到目标。
- **转发给别的进程的命令也拆开判定**：`find / -exec`、`ssh host <cmd>` 的远端/内层命令按词表继续走同一套规则，不会因为多套了一层就放行。
- **动态目标与 cwd 保守判定**：删除 / 递归 `chmod`/`chown`/`find` 的目标含命令替换或变量展开（`$(...)`、反引号、`${...}`、`$VAR`；`$HOME` 归一到 `~` 后按普通路径判）时直接拒绝。同一命令行内按段跟踪 `cd`/`pushd` 后的目录，`cd / && rm -rf *` 与 `rm -rf /` 同等对待，`cd /tmp && rm -rf *` 照常放行。新起一行命令时当前目录不可静态确定，相对目标的当前目录级通配（`rm -rf *`、`rm -rf ./*`、`*.log`）与 `.` 起点的 `find -delete` 从宽拒绝，需写成 `cd <目录> && ...` 或改用具体子目录 / 绝对路径；`rm -rf build/*`、`rm -rf ./dist` 不受影响。
- **交互输入整行复判**：`remote_terminal input` 会把尚未回车的分次输入累计成待提交行，命中回车时对完整行重新判定，拆分的 `rm -rf ` + `/` 会被拒绝且不写入终端；人类输入、接管（takeover）、`interrupt` 或新的命令执行会清空累计行。

## 为什么按段判定

旧实现按词判定：换行被当成普通空白，`echo ok\nrm -rf /` 会并成一条 `echo` 命令；`cat x | sh` 的第二段只有命令名、没有参数，也不会命中任何规则。两处都能把整条黑名单绕过去。现在换行是分隔符，管道和重定向会记在段上，解释器读 stdin 时直接拒绝。