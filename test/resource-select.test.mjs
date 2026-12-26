import test from 'node:test'
import assert from 'node:assert/strict'
import { filterResourceRows, resourceMatchMode, resourceMatchScore, fuzzyResourceMatch, firstEnabledResourceIndex, nextEnabledResourceIndex } from '../src/client/resource-select.ts'

// Labels are `kind · name` for workloads, `name · state` for pods.
const SEP = ' · '
const opt = label => ({ value: label, label })
const wl = (kind, name) => opt(`${kind}${SEP}${name}`)
const labels = rows => rows.map(row => row.label)

const workloads = [
  wl('Deployment', 'monitor-service'),
  wl('StatefulSet', 'monitor-config'),
  wl('StatefulSet', 'notification-service'),
  wl('StatefulSet', 'sonic-db'),
  wl('Deployment', 'user-center'),
  wl('StatefulSet', 'sonic-db-backup'),
  wl('Deployment', 'config-service'),
  wl('Deployment', 'my-sonic-proxy'),
]

test('sonic matches only real sonic workloads, not loose subsequences', () => {
  // Regression: the old character-subsequence match also returned
  // monitor-config (StatefulSet → monitor-config → config) and
  // notification-service (StatefulSet → notification → notification).
  assert.deepEqual(labels(filterResourceRows(workloads, 'sonic')), [
    `StatefulSet${SEP}sonic-db`,
    `StatefulSet${SEP}sonic-db-backup`,
    `Deployment${SEP}my-sonic-proxy`,
  ])
})

test('the kind prefix can never rescue a name that does not contain the query', () => {
  assert.equal(resourceMatchScore(`StatefulSet${SEP}monitor-config`, ['sonic']), -1)
  assert.equal(resourceMatchScore(`Deployment${SEP}notification-service`, ['sonic']), -1)
})

test('a name prefix outranks a mid-name hit', () => {
  const rows = [wl('StatefulSet', 'sonic-db'), wl('Deployment', 'db-console'), wl('StatefulSet', 'sonic-db-backup')]
  assert.deepEqual(labels(filterResourceRows(rows, 'db')), [
    `Deployment${SEP}db-console`,
    `StatefulSet${SEP}sonic-db`,
    `StatefulSet${SEP}sonic-db-backup`,
  ])
  assert.ok(resourceMatchScore(`Deployment${SEP}db-console`, ['db'])
    < resourceMatchScore(`StatefulSet${SEP}sonic-db`, ['db']))
  assert.deepEqual(labels(filterResourceRows(workloads, 'sonic-db')), [
    `StatefulSet${SEP}sonic-db`,
    `StatefulSet${SEP}sonic-db-backup`,
  ])
})

test('highlight mode distinguishes contiguous, fuzzy fallback and blank queries', () => {
  assert.equal(resourceMatchMode(workloads, ''), 'none')
  assert.equal(resourceMatchMode(workloads, '   '), 'none')
  assert.equal(resourceMatchMode(workloads, 'sonic'), 'contiguous')
  assert.equal(resourceMatchMode(workloads, 'monitor config'), 'contiguous')
  assert.equal(resourceMatchMode(workloads, 'sonicc'), 'fuzzy')
  assert.equal(resourceMatchMode(workloads, 'zzzq'), 'none')
})

test('a misspelled query still falls back to the loose subsequence pass', () => {
  assert.deepEqual(labels(filterResourceRows(workloads, 'sonicc')), [`StatefulSet${SEP}sonic-db-backup`])
  assert.equal(filterResourceRows(workloads, 'zzzq').length, 0)
})

test('a blank query keeps every row in the order the API returned', () => {
  for (const query of ['', '   ']) {
    assert.deepEqual(filterResourceRows(workloads, query), workloads)
  }
})

test('multi-word queries require every word and rank by the weakest one', () => {
  assert.deepEqual(labels(filterResourceRows(workloads, 'monitor config')), [`StatefulSet${SEP}monitor-config`])
  assert.deepEqual(labels(filterResourceRows(workloads, 'sonic nothing')), [])
})

test('pod labels match on the name segment even though state comes last', () => {
  const pods = [
    opt(`sonic-db-7f9c${SEP}Running`),
    opt(`sonic-db-0${SEP}Pending`),
    opt(`monitor-5b2${SEP}Running`),
    opt(`other-sonic-1${SEP}Running`),
  ]
  assert.deepEqual(labels(filterResourceRows(pods, 'sonic')), [
    `sonic-db-7f9c${SEP}Running`,
    `sonic-db-0${SEP}Pending`,
    `other-sonic-1${SEP}Running`,
  ])
  assert.deepEqual(labels(filterResourceRows(pods, 'pending')), [`sonic-db-0${SEP}Pending`])
})

test('single-segment labels such as namespaces and containers still rank prefixes first', () => {
  assert.deepEqual(labels(filterResourceRows(['prod', 'dev', 'staging', 'prod-legacy'].map(opt), 'prod')), ['prod', 'prod-legacy'])
  assert.deepEqual(labels(filterResourceRows(['app', 'istio-proxy', 'app-sidecar'].map(opt), 'app')), ['app', 'app-sidecar'])
})

test('matching is case-insensitive', () => {
  assert.deepEqual(labels(filterResourceRows(workloads, 'SONIC')), labels(filterResourceRows(workloads, 'sonic')))
})

test('the loose fallback is scoped to one segment, so the kind prefix cannot fabricate a hit', () => {
  // Old whole-label behaviour: "sonic" subsequence-matched
  // StatefulSet(**s**) · m**o**nitor-co**n**f**i**g(**c**) and surfaced a ghost
  // row even in a namespace with no sonic workload at all.
  assert.ok(!fuzzyResourceMatch(`StatefulSet${SEP}monitor-config`, 'sonic'))
  assert.ok(!fuzzyResourceMatch(`StatefulSet${SEP}notification-service`, 'sonic'))
  assert.ok(fuzzyResourceMatch(`StatefulSet${SEP}sonic-db-backup`, 'sonicc'))
  assert.ok(!fuzzyResourceMatch(`Deployment${SEP}user-center`, 'sonic'))
})

test('a namespace without any sonic workload shows no matches instead of ghosts', () => {
  const rows = [
    wl('Deployment', 'monitor-service'),
    wl('StatefulSet', 'monitor-config'),
    wl('StatefulSet', 'notification-service'),
    wl('Deployment', 'user-center'),
    wl('Deployment', 'config-service'),
  ]
  assert.deepEqual(filterResourceRows(rows, 'sonic'), [])
})

test('keyboard navigation skips disabled resources in both directions and wraps', () => {
  const rows = [
    { value: 'disabled-first', label: 'first', disabled: true },
    { value: 'one', label: 'one' },
    { value: 'disabled-middle', label: 'middle', disabled: true },
    { value: 'two', label: 'two' },
    { value: 'disabled-last', label: 'last', disabled: true },
  ]
  assert.equal(firstEnabledResourceIndex(rows), 1)
  assert.equal(nextEnabledResourceIndex(rows, 1, 1), 3)
  assert.equal(nextEnabledResourceIndex(rows, 3, 1), 1)
  assert.equal(nextEnabledResourceIndex(rows, 1, -1), 3)
  assert.equal(nextEnabledResourceIndex(rows, 0, 1), 1, 'a stale disabled index recovers forward')
  assert.equal(nextEnabledResourceIndex(rows.filter(row => row.disabled), 0, 1), -1)
})
