import assert from 'node:assert/strict'
import test from 'node:test'
import { commonPrefix, directoryMatches, pathContext, tabCompletion } from '../src/client/path-complete.ts'

test('should split an absolute path into directory and typed prefix', () => {
  assert.deepEqual(pathContext('/'), { directory: '/', prefix: '' })
  assert.deepEqual(pathContext('/va'), { directory: '/', prefix: 'va' })
  assert.deepEqual(pathContext('/var/'), { directory: '/var', prefix: '' })
  assert.deepEqual(pathContext('/var/lo'), { directory: '/var', prefix: 'lo' })
  assert.equal(pathContext('var/log'), undefined, 'relative input has no completion context')
  assert.equal(pathContext(''), undefined)
})

test('should keep only directories that match the prefix in name order', () => {
  const entries = [
    { name: 'var', type: 'directory' },
    { name: 'vagrant', type: 'directory' },
    { name: 'vendor', type: 'file' },
    { name: 'venv', type: 'directory' },
    { name: '.', type: 'directory' },
    { name: '..', type: 'directory' },
  ]
  assert.deepEqual(directoryMatches(entries, 'v').map(entry => entry.name), ['vagrant', 'var', 'venv'])
  assert.deepEqual(directoryMatches(entries, 'va').map(entry => entry.name), ['vagrant', 'var'])
  assert.deepEqual(directoryMatches(entries, 'z'), [])
  assert.deepEqual(directoryMatches(entries, '').map(entry => entry.name), ['vagrant', 'var', 'venv'])
})

test('should compute the longest common prefix of candidate names', () => {
  assert.equal(commonPrefix([]), '')
  assert.equal(commonPrefix(['logs']), 'logs')
  assert.equal(commonPrefix(['lib', 'lib64', 'libexec']), 'lib')
  assert.equal(commonPrefix(['local', 'log']), 'lo')
  assert.equal(commonPrefix(['abc', 'xyz']), '')
})

test('should complete tabs to a unique directory or to the shared prefix', () => {
  assert.equal(tabCompletion('/va', ['var']), '/var/')
  assert.equal(tabCompletion('/var/', ['log']), '/var/log/')
  assert.equal(tabCompletion('/var/l', ['lib', 'local', 'log']), undefined, 'shared prefix makes no progress')
  assert.equal(tabCompletion('/var/lo', ['local', 'log']), undefined)
  assert.equal(tabCompletion('/var/lo', ['local', 'localtime']), '/var/local')
  assert.equal(tabCompletion('var', ['log']), undefined)
  assert.equal(tabCompletion('/var/', []), undefined)
})
