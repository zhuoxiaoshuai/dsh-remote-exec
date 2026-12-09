import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// terminal-pane.ts pulls in xterm, which is not loadable under the Node test runner.
const source = readFileSync(new URL('../src/client/terminal-pane.ts', import.meta.url), 'utf8')

function humanInputEvents() {
  const match = source.match(/export const HUMAN_TERMINAL_INPUT_EVENTS = \[([^\]]+)\]/)
  assert.ok(match, 'HUMAN_TERMINAL_INPUT_EVENTS export missing')
  return [...match[1].matchAll(/'([^']+)'/g)].map(item => item[1])
}

test('human input events include pointer events that xterm turns into PTY data', () => {
  const events = humanInputEvents()
  for (const name of ['keydown', 'input', 'paste', 'compositionend', 'wheel', 'mousedown', 'mouseup']) {
    assert.ok(events.includes(name), name)
  }
  assert.equal(events.includes('mousemove'), false)
  assert.match(source, /for \(const event of HUMAN_TERMINAL_INPUT_EVENTS\) host\.addEventListener\(event, markHuman, true\)/)
  assert.match(source, /for \(const event of HUMAN_TERMINAL_INPUT_EVENTS\) host\.removeEventListener\(event, markHuman, true\)/)
})

test('first fit retries until xterm geometry is ready and focus forces a fresh resize', () => {
  assert.match(source, /retryFitWhenReady/)
  assert.match(source, /proposeDimensions: \(\) => fit\.proposeDimensions\(\)/)
  assert.match(source, /sizedRef\.current = true/)
  assert.match(source, /scheduleFit\(\)/)
  assert.match(source, /stream\.focus\(viewer, term\.cols, term\.rows, force\)/)
  assert.match(source, /window\.addEventListener\('focus', claim\)/)
  assert.match(source, /claimFocusRef\.current\(true\)/)
})

test('window refocus reasserts through the authoritative viewport instead of force-claiming every pane', () => {
  assert.match(source, /const claim = \(\): void => reassertFocus\(\)/)
  assert.match(source, /stream\.reassert\(viewer, term\.cols, term\.rows\)/)
  assert.match(source, /reassertOnFitRef\.current = true/)
})

