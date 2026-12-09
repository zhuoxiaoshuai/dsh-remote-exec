import assert from 'node:assert/strict'
import test from 'node:test'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { homeFromModuleUrl, remoteExecSessionDir, resolveDshHome } from '../src/dsh-home.ts'

function moduleUrlUnderHome(home, segments) {
  return pathToFileURL(join(home, 'profiles', 'desktop', 'node_modules', 'dsh-remote-exec', 'lib', ...segments)).href
}

test('resolveDshHome prefers $DSH_HOME and expands tilde', () => {
  assert.equal(resolveDshHome({ DSH_HOME: join(tmpdir(), 'custom-home') }, 'file:///nowhere/index.js'), join(tmpdir(), 'custom-home'))
  assert.equal(resolveDshHome({ DSH_HOME: '~/dsh-alt' }, 'file:///nowhere/index.js'), join(homedir(), 'dsh-alt'))
})

test('resolveDshHome derives the host home from the installed profile path', () => {
  const home = join(tmpdir(), 'host-home')
  const url = moduleUrlUnderHome(home, ['index.js'])
  assert.equal(homeFromModuleUrl(url), home)
  assert.equal(resolveDshHome({ APPDATA: join(tmpdir(), 'appdata') }, url), home)
})

test('resolveDshHome falls back to ~/.dsh outside a profile', () => {
  const url = pathToFileURL(join(tmpdir(), 'plain-src', 'index.js')).href
  assert.equal(homeFromModuleUrl(url), undefined)
  assert.equal(resolveDshHome({ APPDATA: join(tmpdir(), 'appdata') }, url), join(homedir(), '.dsh'))
})

test('remoteExecSessionDir keeps workspace in a fixed subdirectory', () => {
  const dir = remoteExecSessionDir('workspace', 'connections')
  assert.equal(dir.endsWith(join('remote-exec', 'workspace')), true)
  assert.equal(remoteExecSessionDir('session-1', 'operations').endsWith(join('remote-exec', 'operations')), true)
})

test('homeFromModuleUrl ignores unparsable urls', () => {
  assert.equal(homeFromModuleUrl('not-a-file-url'), undefined)
})
