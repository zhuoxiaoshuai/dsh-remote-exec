import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SearchHighlight, searchSegments } from '../src/client/search-highlight.ts'

const hits = (segments) => segments.filter(segment => segment.hit).map(segment => segment.text)
const joined = (segments) => segments.map(segment => segment.text).join('')

test('phrase highlight is literal, case-insensitive and highlights every occurrence', () => {
  const text = 'Prod-api-prod'
  const segments = searchSegments(text, 'prod')
  assert.equal(joined(segments), text)
  assert.deepEqual(hits(segments), ['Prod', 'prod'])
  assert.deepEqual(searchSegments('a.b(c)+[x]', 'a.b(').filter(segment => segment.hit).map(segment => segment.text), ['a.b('])
  assert.deepEqual(searchSegments('alpha beta', '   '), [{ text: 'alpha beta', hit: false }])
  assert.deepEqual(searchSegments('alpha beta', ''), [{ text: 'alpha beta', hit: false }])
  assert.deepEqual(searchSegments('', 'a'), [{ text: '', hit: false }])
})

test('words mode highlights each word and merges overlapping ranges without nesting', () => {
  const merged = searchSegments('db2 prod', 'db db2', 'words')
  assert.equal(joined(merged), 'db2 prod')
  assert.deepEqual(hits(merged), ['db2'])

  const segmented = 'Deployment · gateway-api'
  const words = searchSegments(segmented, 'gateway api', 'words')
  assert.equal(joined(words), segmented)
  assert.deepEqual(hits(words), ['gateway', 'api'])
})

test('fuzzy mode highlights greedy subsequence per segment and prefers contiguous words', () => {
  const label = 'Deployment · gateway-api'
  const fuzzy = searchSegments(label, 'gwapi', 'fuzzy')
  assert.equal(joined(fuzzy), label)
  assert.deepEqual(hits(fuzzy), ['g', 'wa', 'pi'])
  assert.equal(hits(fuzzy).join(''), 'gwapi')

  const mixed = searchSegments(label, 'gw api', 'fuzzy')
  assert.equal(joined(mixed), label)
  assert.deepEqual(hits(mixed), ['g', 'w', 'api'])

  const scoped = searchSegments('StatefulSet · monitor-config', 'sonic', 'fuzzy')
  assert.deepEqual(scoped, [{ text: 'StatefulSet · monitor-config', hit: false }])

  const multi = searchSegments('StatefulSet · monitor-config', 'mon config', 'fuzzy')
  assert.equal(joined(multi), 'StatefulSet · monitor-config')
  assert.deepEqual(hits(multi), ['mon', 'config'])
})

test('SearchHighlight renders semantic marks with theme tokens and dark-block text', () => {
  const plain = renderToStaticMarkup(React.createElement(SearchHighlight, { text: 'prod-api', query: '  ' }))
  assert.equal(plain, 'prod-api')

  const marked = renderToStaticMarkup(React.createElement(SearchHighlight, { text: 'prod-api-prod', query: 'prod' }))
  assert.equal(marked.match(/<mark data-search-hit=""/g)?.length, 2)
  assert.match(marked, /<mark data-search-hit="" style="[^"]*background:var\(--re-hit-strong\)[^"]*color:var\(--re-text\)[^"]*padding:0;margin:0;box-shadow:inset 0 -1\.6px 0 var\(--re-hit-active\)/)
  assert.match(marked, />prod<\/mark>-api-<mark/)

  const onDark = renderToStaticMarkup(React.createElement(SearchHighlight, { text: 'df -h /data', query: 'data', onDark: true }))
  assert.match(onDark, /<mark data-search-hit="" style="[^"]*color:#f8fafc[^"]*">data<\/mark>/)

  const literal = renderToStaticMarkup(React.createElement(SearchHighlight, { text: 'src/a.b(c)', query: 'a.b(' }))
  assert.match(literal, />a\.b\(<\/mark>/)
  assert.equal(renderToStaticMarkup(React.createElement(SearchHighlight, { text: 'src/a.b(c)', query: 'zzz' })), 'src/a.b(c)')
})