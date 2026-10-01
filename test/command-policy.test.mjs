import assert from 'node:assert/strict'
import test from 'node:test'
import { compileCommandPolicy, decideCommand } from '../src/command-policy.ts'

const auto = compileCommandPolicy({ policy: 'auto' })

test('strict auto mode permits only complete diagnostic commands', () => {
  for (const command of ['pwd', 'uptime', 'uname -a', 'free -m', 'df -h', 'ps aux', 'systemctl status nginx']) {
    assert.equal(decideCommand(command, auto), 'run', command)
  }
})

test('known policy bypasses require approval', () => {
  const commands = [
    'python -c 0',
    'find /tmp -delete',
    'curl -X POST https://example.test/action',
    'git status>/tmp/out',
    'pwd\nrm -rf /tmp/example',
    'pwd && touch /tmp/example',
    'echo $(touch /tmp/example)',
    'df --output=/tmp/example',
    'systemctl status nginx --output=json',
  ]
  for (const command of commands) assert.equal(decideCommand(command, auto), 'approve', command)
})

test('network, log and Git mutations cannot use diagnostic allowlists', () => {
  for (const command of [
    'ip link set lo down', 'ip route flush table main', 'ip addr add 192.0.2.1/24 dev eth0',
    'ip rule add table 100', 'ip neigh flush all', 'ifconfig eth0 down', 'ifconfig eth0 192.0.2.1',
    'git branch -D feature', 'git branch new-branch', 'git branch --move renamed',
    'git diff --output=/tmp/review-output', 'git log --output=/tmp/review-output',
    'git --no-pager diff --no-ext-diff --no-textconv --output=/tmp/review-output',
    'git show --ext-diff', 'dmesg -C', 'dmesg --read-clear', 'dmesg --console-off',
    'journalctl --vacuum-time=1s', 'journalctl --rotate', 'journalctl --flush',
  ]) assert.equal(decideCommand(command, auto), 'approve', command)
})

test('explicit network, log and Git diagnostics remain available', () => {
  for (const command of [
    'ip addr', 'ip -br address show', 'ip link show dev eth0', 'ip route show', 'ip rule list',
    'ifconfig', 'ifconfig -a', 'ifconfig eth0', 'journalctl --no-pager -u nginx -n 100',
    'journalctl --disk-usage', 'dmesg -T', 'git status --short', 'git branch --list',
    'git branch -a', 'git remote -v', 'git rev-parse HEAD',
    'git --no-pager diff --no-ext-diff --no-textconv --stat',
  ]) assert.equal(decideCommand(command, auto), 'run', command)
})

test('policy modes retain their public behavior', () => {
  // allow-all skips the allowlists, but never the deny floor.
  assert.equal(decideCommand('rm -rf /tmp/example', { policy: 'allow-all' }), 'run')
  assert.equal(decideCommand('rm -rf /', { policy: 'allow-all' }), 'deny')
  assert.equal(decideCommand('pwd', { policy: 'approve-all' }), 'approve')
})

test('dangerous patterns win and shell composition cannot be custom-whitelisted', () => {
  const policy = compileCommandPolicy({
    policy: 'auto',
    readOnlyPatterns: ['^custom-read$', '^pwd.*$'],
    dangerousPatterns: ['custom-read'],
  })
  assert.equal(decideCommand('custom-read', policy), 'approve')
  assert.equal(decideCommand('pwd; custom-read', policy), 'approve')
})

test('invalid configured regex fails during compilation', () => {
  assert.throws(
    () => compileCommandPolicy({ policy: 'auto', readOnlyPatterns: ['('] }),
    /readOnlyPatterns\[0\].*valid regular expression/,
  )
})

test('compound read-only commands are judged segment by segment', () => {
  for (const command of [
    'ls -la | head -20',
    'cat /var/log/nginx/access.log | grep 500',
    'ps aux | grep nginx | head -5',
    'git status --short && git branch --list',
    'cat foo 2>&1 | head -60',
    'df -h | tail -3',
    'journalctl --no-pager -u nginx -n 100 | tail -20',
    'ls -la || pwd',
  ]) assert.equal(decideCommand(command, auto), 'run', command)
})

test('a single unsafe segment vetoes the whole chain', () => {
  for (const command of [
    'ls -la | rm -rf /tmp/example',
    'cat README.md && sudo whoami',
    'ps aux | grep nginx | xargs kill',
    'ls -la | tee /tmp/out',
    'cat foo | bash',
    'ls && curl https://example.test/x',
    'ls -la | head -20 && chmod 777 /tmp/example',
  ]) assert.equal(decideCommand(command, auto), 'approve', command)
})

test('write redirects and backgrounding are never auto-approved', () => {
  for (const command of [
    'ls -la > /tmp/out',
    'ls -la >> /tmp/out',
    'ps aux | grep nginx > /tmp/result',
    'cat /etc/hostname 2> /tmp/err',
    'ls -la &',
    'sleep 300 &',
  ]) assert.equal(decideCommand(command, auto), 'approve', command)
})

test('operators inside quotes stay part of one segment', () => {
  assert.equal(decideCommand("grep -r 'a|b' /tmp/example", auto), 'run')
  assert.equal(decideCommand('grep -r "rm -rf" /tmp/example', auto), 'approve')
  assert.equal(decideCommand("cat 'my file.txt' | head -5", auto), 'run')
})

test('substitution and wrapper constructs are rejected before splitting', () => {
  for (const command of [
    'bash -c "ls -la"',
    'sh -c ls',
    'cat $(ls)',
    'cat <(ls)',
    'ls -la | head -20; rm -rf /tmp/example',
  ]) assert.equal(decideCommand(command, auto), 'approve', command)
})

test('environment assignment prefixes are not auto-approved', () => {
  assert.equal(decideCommand('FOO=bar ls -la', auto), 'approve')
  assert.equal(decideCommand('IFS=x pwd', auto), 'approve')
})

test('version probes and lookup helpers are readable', () => {
  for (const command of [
    'node -v', 'npm --version', 'python3 --version', 'git --version', 'docker -v',
    'which node', 'which -a python3', 'tree -L 2', 'realpath ./src', 'sed -n "5,10p" /tmp/a.log',
  ]) assert.equal(decideCommand(command, auto), 'run', command)
  // `npm version` mutates package.json, unlike `--version`.
  assert.equal(decideCommand('npm version patch', auto), 'approve')
})

test('sensitive paths veto an otherwise read-only pipeline', () => {
  assert.equal(decideCommand('cat .env | head -5', auto), 'approve')
  assert.equal(decideCommand('ls -la ~/.ssh', auto), 'approve')
  assert.equal(decideCommand('cat /tmp/id_rsa | head -3', auto), 'approve')
})

test('custom read-only patterns still work across segments', () => {
  const policy = compileCommandPolicy({ policy: 'auto', readOnlyPatterns: ['^custom-read(?:\\s+\\S+)*$'] })
  assert.equal(decideCommand('custom-read', policy), 'run')
  assert.equal(decideCommand('custom-read --flag | custom-read', policy), 'run')
  // Destruction escalates the whole chain from approve to deny.
  assert.equal(decideCommand('custom-read | rm -rf /', policy), 'deny')
})

test('outright destructive commands are denied without an approval path', () => {
  for (const command of [
    'rm -rf /', 'rm -rf /*', 'rm -r -f ~', 'sudo rm -rf /', 'rm -rf $HOME',
    'rm -rf --no-preserve-root /', 'rm -fr /',
    'mkfs.ext4 /dev/sda', 'wipefs -a /dev/sda', 'blkdiscard /dev/nvme0n1',
    'dd if=/dev/zero of=/dev/sda bs=1M',
    'fdisk /dev/sda', 'parted /dev/sda mklabel gpt',
    'chmod -R 777 /', 'chown -R root /',
    ':(){ :|:& };:',
    'echo hi > /dev/sda',
    // hidden inside a compound chain
    'ls -la && mkfs /dev/sda',
    'cat README.md | dd of=/dev/sdb',
    // wrapped in an opaque shell -c
    'bash -c "mkfs.ext4 /dev/sda"',
  ]) assert.equal(decideCommand(command, auto), 'deny', command)
})

test('merely risky commands still ask instead of deny', () => {
  for (const command of [
    'rm -rf /tmp/example', 'chmod 777 /tmp/example', 'chown root /tmp/example',
    'mkfs', 'dd if=/dev/zero of=/tmp/img bs=1M', 'shutdown -h now',
    'git push --force origin main',
  ]) assert.equal(decideCommand(command, auto), 'approve', command)
})

test('deny survives allow-all and beats custom read-only patterns', () => {
  assert.equal(decideCommand('mkfs /dev/sda', { policy: 'allow-all' }), 'deny')
  assert.equal(decideCommand('rm -rf /', { policy: 'approve-all' }), 'deny')
  const whitelisting = compileCommandPolicy({ policy: 'auto', readOnlyPatterns: ['^mkfs\\b'] })
  // Deny beats a custom read-only pattern, mirroring the strict verdict that
  // tools.ts computes with administrator patterns stripped.
  assert.equal(decideCommand('mkfs /dev/sda', whitelisting), 'deny')
  assert.equal(decideCommand('mkfs /dev/sda', { ...whitelisting, readOnlyPatterns: [] }), 'deny')
  const denying = compileCommandPolicy({ policy: 'auto', denyPatterns: ['^forbidden-cmd$'], readOnlyPatterns: ['^forbidden-cmd$'] })
  assert.equal(decideCommand('forbidden-cmd', denying), 'deny')
})

test('deny patterns compile with the same validation as the other lists', () => {
  assert.throws(
    () => compileCommandPolicy({ policy: 'auto', denyPatterns: ['('] }),
    /denyPatterns\[0\].*valid regular expression/,
  )
})
