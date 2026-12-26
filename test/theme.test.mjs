import test from 'node:test'
import assert from 'node:assert/strict'
import { findDecor, isHostDark, themeCss, themeVars, treeColors, xtermTheme } from '../src/client/theme.ts'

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

test('terminal find decorations use theme-specific opaque backgrounds and visible borders', () => {
  const light = findDecor(false)
  const dark = findDecor(true)
  assert.notDeepEqual(light, dark, '明暗主题不得共用同一套高亮色')
  for (const decor of [light, dark]) {
    for (const key of ['matchBackground', 'activeMatchBackground', 'matchBorder', 'activeMatchBorder']) {
      // xterm decoration 背景会整块替换单元格底色，必须是不透明 #RRGGBB；描边让命中边界更清晰。
      assert.match(decor[key], /^#[0-9a-f]{6}$/i, `${key} 应为不透明 #RRGGBB`)
    }
    assert.match(decor.matchOverviewRuler, /^#[0-9a-f]{8}$/i)
    assert.match(decor.activeMatchColorOverviewRuler, /^#[0-9a-f]{6}$/i)
  }
})

test('log search highlight tokens distinguish hit line, hit word and active word', () => {
  for (const dark of [false, true]) {
    const vars = themeVars(dark)
    for (const token of ['--re-hit', '--re-hit-strong', '--re-hit-active']) {
      assert.match(vars[token], /^rgba\(/, `${token} 应为具体 rgba，避免旧内核不解析 color-mix`)
    }
    assert.notEqual(vars['--re-hit'], vars['--re-hit-strong'])
    assert.notEqual(vars['--re-hit-strong'], vars['--re-hit-active'])
  }
  assert.notEqual(themeVars(false)['--re-hit-active'], themeVars(true)['--re-hit-active'])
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

test('line tokens are plain colors so old engines keep drawing borders', () => {
  // 旧内核对 color-mix 的计算值无效会让 border 简写整条变 unset，线（1px + solid）一起丢。
  const lightLines = {'--re-line': '#e6eaef', '--re-group-line': '#d3dae3', '--re-field-line': '#dfe5ec', '--re-border-soft': '#e9edf2'}
  const darkLines = {'--re-line': '#2b2f34', '--re-group-line': '#464b52', '--re-field-line': '#3a3f45', '--re-border-soft': '#33373c'}
  for (const [name, value] of Object.entries(lightLines)) {
    assert.match(themeCss, new RegExp(`\\.remote-shell-root\\{[^}]*${name}:${value}`), `${name} 浅色应为纯色`)
    assert.equal(themeVars(false)[name], value, `${name} 内联值应为纯色`)
  }
  for (const [name, value] of Object.entries(darkLines)) {
    assert.match(themeCss, new RegExp(`body\\[data-ds-dark-theme\\] \\.remote-shell-root\\{[^}]*${name}:${value}`), `${name} 深色应为纯色`)
    assert.equal(themeVars(true)[name], value, `${name} 深色内联值应为纯色`)
  }
  assert.doesNotMatch(themeCss, /--re-(?:line|group-line|field-line|border-soft):color-mix/)
})

test('folder icon colors follow the host theme and stay muted in dark mode', () => {
  assert.equal(treeColors.folderFill, 'var(--re-folder-fill, #FBE3B4)')
  assert.equal(treeColors.folderStroke, 'var(--re-folder-stroke, #D9952F)')
  assert.equal(themeVars(false)['--re-folder-fill'], '#FBE3B4')
  assert.equal(themeVars(false)['--re-folder-stroke'], '#D9952F')
  assert.equal(themeVars(true)['--re-folder-fill'], '#3a3223')
  assert.equal(themeVars(true)['--re-folder-stroke'], '#a58b5c')
  assert.match(themeCss, /\.remote-shell-root\{[^}]*--re-folder-fill:#FBE3B4/)
  assert.match(themeCss, /body\[data-ds-dark-theme\] \.remote-shell-root\{[^}]*--re-folder-fill:#3a3223/)
  assert.match(themeCss, /body\[data-ds-dark-theme\] \.remote-shell-root\{[^}]*--re-folder-stroke:#a58b5c/)
})
