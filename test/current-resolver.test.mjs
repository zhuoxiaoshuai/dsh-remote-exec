import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveCurrentConversationId } from '../src/client/current-resolver.ts'

const BY_ID = { 'sess-a': {}, 'sess-b': {} }

// 表驱动用例：[用例名, 输入, 期望]
const cases = [
  [
    '旧版 current 命中',
    { sessionList: { current: 'sess-a', byId: BY_ID } },
    'sess-a',
  ],
  [
    '新版无 current 时取 uiSession key',
    { sessionList: { byId: BY_ID }, uiCurrent: { key: 'sess-b' } },
    'sess-b',
  ],
  [
    '前两源缺失时取组件 prop',
    { sessionList: { byId: BY_ID }, propSessionId: 'sess-a' },
    'sess-a',
  ],
  [
    'current 失效时回退 uiSession key',
    { sessionList: { current: 'sess-gone', byId: BY_ID }, uiCurrent: { key: 'sess-b' } },
    'sess-b',
  ],
  [
    'uiSession key 失效时回退组件 prop',
    { sessionList: { byId: BY_ID }, uiCurrent: { key: 'sess-gone' }, propSessionId: 'sess-a' },
    'sess-a',
  ],
  [
    'current 优先于 uiSession key 与 prop',
    { sessionList: { current: 'sess-a', byId: BY_ID }, uiCurrent: { key: 'sess-b' }, propSessionId: 'sess-b' },
    'sess-a',
  ],
  [
    'byId 为 Map 形态时正常校验',
    { sessionList: { byId: new Map([['sess-a', {}]]) }, uiCurrent: { key: 'sess-a' } },
    'sess-a',
  ],
  [
    '无 byId 时信任 uiSession key',
    { sessionList: {}, uiCurrent: { key: 'sess-trust' } },
    'sess-trust',
  ],
  [
    '所有来源缺失',
    { sessionList: { byId: BY_ID } },
    undefined,
  ],
  [
    '来源值为空白串',
    { sessionList: { current: ' ', byId: BY_ID }, uiCurrent: { key: '' } },
    undefined,
  ],
  [
    'sessionList 为 null 但有 prop',
    { sessionList: null, propSessionId: 'sess-trust' },
    'sess-trust',
  ],
  [
    'byId 为空记录且来源不可验证',
    { sessionList: { byId: {} }, uiCurrent: { key: 'sess-x' } },
    undefined,
  ],
]

for (const [name, inputs, expected] of cases) {
  test(`resolveCurrentConversationId should return ${expected ?? 'undefined'} when ${name}`, () => {
    assert.equal(resolveCurrentConversationId(inputs), expected)
  })
}
