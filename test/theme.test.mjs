import test from 'node:test'
import assert from 'node:assert/strict'
import { pickerStyles } from '../src/client/picker-styles.ts'
import { isHostDark, themeCss, themeVars, xtermTheme } from '../src/client/theme.ts'

const lightDoc = {
  documentElement: { style: { colorScheme: 'light' } },
  body: { hasAttribute: () => false },
  defaultView: { matchMedia: () => ({ matches: true }) },
}

const darkDoc = {
  documentElement: { style: { colorScheme: 'dark' } },
  body: { hasAttribute: name => name === 'data-ds-dark-theme' },
}

test('a written color-scheme treats a missing dark attribute as light', () => {
  assert.equal(isHostDark(lightDoc), false)
  assert.notEqual(xtermTheme(lightDoc).background, '#0b0e14')
})

test('data-ds-dark-theme selects the existing dark terminal palette', () => {
  assert.equal(isHostDark(darkDoc), true)
  assert.equal(xtermTheme(darkDoc).background, '#0b0e14')
})

test('theme variables hang on the shell root and the host dark attribute', () => {
  assert.match(themeCss, /\.remote-shell-root\{/)
  assert.match(themeCss, /body\[data-ds-dark-theme\] \.remote-shell-root\{/)
  assert.match(themeCss, /--re-bg:var\(--dsw-alias-bg-base, #11151d\)/)
  assert.match(themeCss, /--re-accent:#6baaff/)
})

test('inline theme vars follow host tokens so a stripped style tag still paints', () => {
  const light = themeVars(false)
  const dark = themeVars(true)
  assert.equal(light['--re-panel'], 'var(--dsw-alias-bg-layer-1, #ffffff)')
  assert.equal(dark['--re-panel'], 'var(--dsw-alias-bg-layer-1, #1e1e1e)')
  assert.equal(light['--re-text'], 'var(--dsw-alias-label-primary, #283546)')
  assert.equal(dark['--re-accent'], '#6baaff')
})

test('ssh dialog scrim uses the host mask instead of a fixed dark slab', () => {
  assert.equal(pickerStyles.overlay.background, 'var(--dsw-alias-bg-mask-1, #0000003d)')
  assert.equal(pickerStyles.overlay.backdropFilter, 'var(--dsw-mask-blur, none)')
  assert.equal(pickerStyles.panel.background, 'var(--dsw-alias-bg-layer-2, var(--re-panel, #ffffff))')
})
