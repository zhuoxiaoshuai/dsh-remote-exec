import assert from 'node:assert/strict'
import test from 'node:test'
import { compileCommandPolicy, decideCommand } from '../src/command-policy.ts'

const policy = compileCommandPolicy()
const decision = (command) => decideCommand(command, policy)

test('should deny drive-root deletes with trailing whitespace or redirected output', () => {
  for (const command of [
    'rd /s /q C:\\ >nul',
    'del /s /q C:\\ >nul',
    'rd /s /q C:\\* >nul 2>&1',
    'rd /s /q "C:\\ "',
  ]) assert.equal(decision(command), 'deny', command)
})

test('should allow ordinary Windows file deletes', () => {
  for (const command of [
    'del C:\\temp\\a.txt',
    'del a.txt',
    'erase log.txt',
    'remove-item ./dist',
    'rd C:\\temp\\build',
    'rmdir /tmp/example',
    'cmd /c "del C:\\temp\\a.txt"',
    'pwsh -c "Remove-Item C:\\Users\\me\\a.txt"',
  ]) assert.equal(decision(command), 'run', command)
})

test('should deny Windows drive-root deletes', () => {
  for (const command of [
    'del /s /q C:\\*',
    'del /f /s /q D:\\',
    'del C:\\*',
    'rd /s /q C:\\',
    'rmdir /s C:\\',
    'remove-item -Recurse -Force C:\\',
    'cmd /c "del /s /q C:\\*"',
    'powershell -Command "Remove-Item -Recurse C:\\"',
    'pwsh -Command "Remove-Item -Recurse -Force D:\\"',
  ]) assert.equal(decision(command), 'deny', command)
})

test('should judge the payload of cmd and powershell', () => {
  for (const command of [
    'cmd /c "rmdir /s /q C:\\"',
    'powershell -Command "rm -rf /"',
  ]) assert.equal(decision(command), 'deny', command)
  for (const command of [
    'cmd /c "dir C:\\"',
    'powershell -Command "Get-ChildItem C:\\"',
  ]) assert.equal(decision(command), 'run', command)
})