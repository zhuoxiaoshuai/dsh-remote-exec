import assert from 'node:assert/strict'
import test from 'node:test'
import { advanceAgentLine, compileCommandPolicy, decideCommand } from '../src/command-policy.ts'

const policy = compileCommandPolicy()

test('should deny catastrophic commands without an approval path', () => {
  const commands = [
    'rm -rf /', 'rm -rf /*', 'rm -r -f ~', 'sudo rm -rf /', 'rm -rf $HOME',
    'rm -rf ${HOME:-/tmp}', 'rm -rf --no-preserve-root /', 'rm -fr /',
    'chmod -R 777 /', 'chmod 000 -R /', 'chown root / -R',
    'mkfs.ext4 /dev/sda', 'mkswap /dev/sda', 'wipefs -a /dev/sda', 'blkdiscard /dev/nvme0n1',
    'dd if=/dev/zero of=/dev/sda bs=1M', 'fdisk /dev/sda', 'parted /dev/sda mklabel gpt',
    'nvme format /dev/nvme0n1', 'badblocks -w /dev/sda', 'sgdisk --zap-all /dev/sda',
    'cryptsetup erase /dev/sda', 'hdparm --security-erase NULL /dev/sda', 'mdadm --zero-superblock /dev/sda',
    ':(){ :|:& };:', 'echo hi > /dev/sda', 'find / -delete', 'find / -exec rm {} \\;',
    'echo hi | tee /dev/sda',
    'bash -c "mkfs.ext4 /dev/sda"', 'bash -c "rm -rf /"', 'echo $(rm -rf /)',
    'ls && mkfs /dev/sda', 'cat README.md | dd of=/dev/sdb',
  ]
  for (const command of commands) assert.equal(decideCommand(command, policy), 'deny', command)
})

test('should run ordinary commands without approval', () => {
  const commands = [
    'pwd', 'ls -la', 'cat /var/log/nginx/access.log | grep 500', 'git status --short',
    'chmod 777 /tmp/example', 'chown root /tmp/example',
    'sudo apt install nginx', 'systemctl restart nginx', 'git push --force origin main',
    'docker run --rm alpine echo hi', 'kubectl delete pod web-0', 'python -c "print(1)"',
    'ls -la > /tmp/out', 'ls -la 2>&1 | head -5', 'npm install', 'make clean',
    'dd if=/dev/zero of=/tmp/img bs=1M', 'fdisk -l /dev/sda', 'wipefs -n /dev/sda',
    'mkfs --help', 'chmod -R 755 ./dist', 'find /tmp -name "*.log"',
    "git commit -m 'rm -rf /'", 'echo "mkfs /dev/sda"',
  ]
  for (const command of commands) assert.equal(decideCommand(command, policy), 'run', command)
})

test('should let ordinary deletes through and keep root-level deletes denied', () => {
  const allowed = [
    'rm README.md', 'rm -f /tmp/app.log', 'rm -rf /tmp/example', 'rm -rf build/',
    'rmdir /tmp/example', 'sudo rm -f /var/log/app.log',
    'del C:\\temp\\a.txt', 'erase log.txt', 'unlink /tmp/one', 'remove-item ./dist',
    'find /tmp -name "*.log" -delete', 'docker container rm web-0', 'rm --help',
    'bash -c "rm -rf /tmp/x"',
  ]
  for (const command of allowed) assert.equal(decideCommand(command, policy), 'run', command)
  const denied = [
    'rm /', 'rm /*', 'rmdir /', 'rmdir /*', 'rm -rf ~/', 'rm -rf --no-preserve-root /tmp/x',
    'find ~ -delete', 'del /s /q C:\\*', 'rd /s /q C:\\',
  ]
  for (const command of denied) assert.equal(decideCommand(command, policy), 'deny', command)
})

test('should deny bulk cleanup that destroys a working tree or every image', () => {
  for (const command of [
    'git clean -fd', 'git -C /repo clean -xdf', 'git rm tracked.txt',
    'docker system prune -af', 'docker image prune -a', 'docker volume prune -f',
    'xargs rm', 'xargs -I{} rm -rf /',
  ]) assert.equal(decideCommand(command, policy), 'deny', command)
})

test('should not treat output, echo, comments or queries as delete commands', () => {
  for (const command of [
    'echo "rm -rf /tmp/example"', "printf 'rmdir x\\n'", "git commit -m 'rm old.log'",
    'git log --grep "git clean"', 'grep -r "docker system prune" .', 'cat rm-notes.txt',
    '# rm -rf /tmp/example', 'echo hi # del a.txt', 'docker ps | grep prune',
    'psql -c "select * from rm"',
    'rm --help', 'git clean -n', 'git rm --cached node_modules', 'docker system prune --help', 'command -v rm',
  ]) assert.equal(decideCommand(command, policy), 'run', command)
})

test('should reject dynamic command names, shell payloads and process substitution', () => {
  for (const command of [
    '$c -rf /', '`printf rm` -rf /', 'busybox rm -rf /',
    "sh -c'mkfs.ext4 /dev/sda'", 'bash -lc "rm -rf /"',
    'env -S "rm -rf /"', 'env --split-string="rm -rf /"', 'find /tmp -exec rm -rf / \\;',
    'find /tmp -okdir rm -rf / \\;', 'cat <(rm -rf /)',
    'sh <<EOF\nrm -rf /\nEOF', 'sh < /tmp/untrusted-script',
  ]) assert.equal(decideCommand(command, policy), 'deny', command)
})

test('should peel wrappers before judging the inner command', () => {
  for (const command of [
    'sudo -u root rm -rf /', 'sudo -E rm -rf /', 'env FOO=bar rm -rf /',
    'timeout 5 rm -rf /', 'xargs -I{} rm -rf /', 'su -c "rm -rf /"',
    "ssh host 'rm -rf /'", 'nohup rm -rf /',
  ]) assert.equal(decideCommand(command, policy), 'deny', command)
})

test('should treat redirects to a block device as catastrophic', () => {
  assert.equal(decideCommand('echo hi > /dev/sda', policy), 'deny')
  assert.equal(decideCommand("echo hi > '/dev/sda'", policy), 'deny')
  assert.equal(decideCommand('echo hi > /dev/null', policy), 'run')
  assert.equal(decideCommand('echo hi 2>&1', policy), 'run')
})

test('should deny delete targets that rely on dynamic expansion', () => {
  for (const command of [
    'rm -rf $(echo /)', 'rm -rf "$(printf /)"', 'rm -rf `echo /`', 'rm -rf $DIR', 'rm -rf ${DIR}', 'rm -rf "$DIR/*"',
    'chmod -R 777 $DIR', 'find $(echo /) -delete',
  ]) assert.equal(decideCommand(command, policy), 'deny', command)
  for (const command of ['rm -rf $HOME/.cache', 'rm -rf "${HOME}/.cache"', 'rm -rf build/*', 'rm -rf ./dist', 'echo $(date)']) {
    assert.equal(decideCommand(command, policy), 'run', command)
  }
})

test('should track cd before judging later segments in the same command line', () => {
  for (const command of [
    'cd / && rm -rf *', 'cd / && rm -rf ./*', 'cd ~ && rm -rf *', 'cd / && cd .. && rm -rf *',
    'cd / && find . -delete', 'cd / && find . -name "*.log" -delete', 'cd C:\\ && rd /s /q *',
    'cd /tmp && cd / && rm -rf *', 'cd && rm -rf *',
  ]) assert.equal(decideCommand(command, policy), 'deny', command)
  for (const command of [
    'cd /tmp/x && rm -rf *', 'cd /tmp && find . -name "*.log" -delete', 'cd /tmp && rm -rf build/*',
    'cd ~/project && rm -rf *',
  ]) assert.equal(decideCommand(command, policy), 'run', command)
})

test('should refuse relative wildcard deletes when the current directory is not statically known', () => {
  for (const command of [
    'rm -rf *', 'rm -rf ./*', 'rm -rf *.log', 'find . -delete', 'find . -name "*.log" -delete', 'chmod -R 777 *',
  ]) assert.equal(decideCommand(command, policy), 'deny', command)
  for (const command of [
    'rm -rf build/*', 'rm -rf ./dist', 'rm -rf dist', 'rm -rf build/', 'find /tmp -name "*.log" -delete', 'find ./logs -delete',
  ]) assert.equal(decideCommand(command, policy), 'run', command)
})

test('should accumulate interactive input lines across chunks', () => {
  assert.deepEqual(advanceAgentLine('rm -rf ', '/', true), { completed: ['rm -rf /'], pending: '' })
  assert.deepEqual(advanceAgentLine('', 'echo hi', false), { completed: [], pending: 'echo hi' })
  assert.deepEqual(advanceAgentLine('echo hi', '\nls -la', false), { completed: ['echo hi'], pending: 'ls -la' })
  assert.deepEqual(advanceAgentLine('', 'a\r\nb\r\n', true), { completed: ['a', 'b'], pending: '' })
  assert.deepEqual(advanceAgentLine('ab', '\rcd', false), { completed: ['ab'], pending: 'cd' })
})

test('should keep quoted text from being mistaken for a command', () => {
  assert.equal(decideCommand("git commit -m 'mkfs /dev/sda'", policy), 'run')
  assert.equal(decideCommand('grep -r "rm -rf /" /tmp/example', policy), 'run')
})

test('should add configured deny patterns without lowering built-in denial', () => {
  const custom = compileCommandPolicy({ denyPatterns: ['^forbidden-cmd$'] })
  assert.equal(decideCommand('forbidden-cmd', custom), 'deny')
  assert.equal(decideCommand('pwd', custom), 'run')
  assert.equal(decideCommand('rm -rf /', custom), 'deny')
})

test('should fail early when a configured deny pattern is invalid', () => {
  assert.throws(() => compileCommandPolicy({ denyPatterns: ['('] }), /denyPatterns\[0\].*valid regular expression/)
})

test('should run an empty or blank command without crashing', () => {
  assert.equal(decideCommand('', policy), 'run')
  assert.equal(decideCommand('   ', policy), 'run')
})