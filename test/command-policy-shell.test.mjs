import assert from 'node:assert/strict'
import test from 'node:test'
import { compileCommandPolicy, decideCommand } from '../src/command-policy.ts'

const policy = compileCommandPolicy()
const decision = (command) => decideCommand(command, policy)

test('should treat a newline as a command separator', () => {
  for (const command of [
    'echo ok\nrm -rf /',
    'echo ok\nrm -rf / --no-preserve-root',
    'echo ok\r\nrm -rf /',
    'ls\nmkfs.ext4 /dev/sda',
    'echo ok\n\nrm -rf /*',
    'echo hi > /tmp/x\nrm -rf /',
  ]) assert.equal(decision(command), 'deny', command)
  for (const command of ['echo ok\nls -la', 'pwd\r\nwhoami', 'cat a\ncat b']) {
    assert.equal(decision(command), 'run', command)
  }
})

test('should fail closed when a pipe feeds a shell or interpreter', () => {
  for (const command of [
    "printf 'rm -rf /' | bash",
    'cat x | sh',
    'cat x | sh -s',
    'cat x | dash',
    'cat x | python3',
    'cat x | python',
    'cat x | node',
    'cat x | perl',
    'cat x | ruby',
    'cat x | sudo bash',
    'cat x | busybox sh',
    'echo "rm -rf /" | bash -e',
  ]) assert.equal(decision(command), 'deny', command)
  for (const command of [
    'cat access.log | grep 500',
    'ls | head -5',
    'cat x | python3 script.py',
    'cat x | node build.js',
    'cat x | awk \'{print $1}\'',
    'cat x | tee /tmp/out',
  ]) assert.equal(decision(command), 'run', command)
})

test('should only reject input redirection that feeds a script to an interpreter', () => {
  for (const command of [
    'sh < /tmp/untrusted-script',
    'bash < /tmp/untrusted-script',
    'python3 < /tmp/untrusted-script',
    'sh <<EOF\nrm -rf /\nEOF',
  ]) assert.equal(decision(command), 'deny', command)
  for (const command of [
    'sort < f.txt',
    'wc -l < file.log',
    'mysql < dump.sql',
    'cat <<EOF\nrm -rf /\nEOF',
    'cat > /tmp/note <<EOF\nrm -rf /\nEOF',
    'ssh-keygen -f key < /dev/null',
  ]) assert.equal(decision(command), 'run', command)
})

test('should keep every separator kind from hiding a second command', () => {
  for (const command of [
    'echo ok; rm -rf /',
    'echo ok && rm -rf /',
    'echo ok || rm -rf /',
    'echo ok & rm -rf /',
    'rm -rf / | cat',
    'cat file | dd of=/dev/sda',
    'sudo rm -rf /\n',
    '(echo ok) && rm -rf /',
  ]) assert.equal(decision(command), 'deny', command)
})

test('should not let heredoc bodies or quotes create false positives', () => {
  for (const command of [
    'cat <<EOF\nrm -rf / is documented here\nEOF',
    "printf '%s' 'rm -rf /'",
    'echo "sh <<EOF"',
    'grep -n "| sh" notes.md',
  ]) assert.equal(decision(command), 'run', command)
})