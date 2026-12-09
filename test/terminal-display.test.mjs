import assert from 'node:assert/strict'
import test from 'node:test'
import { TerminalDisplay, paintInjectedCommand } from '../src/terminal-display.ts'
import { readFileSync } from 'node:fs'

test('protocol echo and markers are hidden at every frame boundary without losing output', () => {
  const wrapper = "printf '__DSH_BEG_%s__\\n' abc; ls ; printf '__DSH_END_%s__%d__\\n' abc $?\r"
  const raw = wrapper + '\n__DSH_BEG_abc__\r\nbin  home\r\n__DSH_END_abc__127__\r\n# '
  for (let split = 0; split <= raw.length; split++) {
    const display = new TerminalDisplay()
    display.begin(wrapper, 'ls', 'abc')
    assert.equal(display.write(raw.slice(0, split)) + display.write(raw.slice(split)), paintInjectedCommand('ls') + '\r\nbin  home\r\n# ')
  }
  const display = new TerminalDisplay()
  display.begin(wrapper, 'ls', 'abc')
  assert.equal([...raw].map(char => display.write(char)).join(''), paintInjectedCommand('ls') + '\r\nbin  home\r\n# ')
  assert.equal(display.write('user output __DSH_END_other__0__\r\n'), 'user output __DSH_END_other__0__\r\n')
})

const samples = JSON.parse(readFileSync(new URL('./shell-echo-samples.json', import.meta.url), 'utf8').replace(/^\uFEFF/, ''))
for (const sample of samples) test(`real Bash ${sample.cols}-column redraw echo is hidden at every frame boundary`, () => {
  const body = sample.raw.split(`__DSH_BEG_${sample.token}__\r\n`)[1].replace(`__DSH_END_${sample.token}__0__\r\n`, '')
  const expected = '\x1b[?2004l\r' + paintInjectedCommand(sample.command) + '\r\n' + body
  for (let split = 0; split <= sample.raw.length; split++) {
    const display = new TerminalDisplay()
    display.begin(sample.wrapper, sample.command, sample.token)
    assert.equal(display.write(sample.raw.slice(0, split)) + display.write(sample.raw.slice(split)), expected)
  }
  const display = new TerminalDisplay()
  display.begin(sample.wrapper, sample.command, sample.token)
  assert.equal([...sample.raw].map(c => display.write(c)).join(''), expected)
})

test('background lines and ordinary ANSI output remain intact, including protocol-looking words', () => {
  const sample = samples[0], display = new TerminalDisplay()
  display.begin(sample.wrapper, sample.command, sample.token)
  const background = '\x1b[32mbackground printf DSH task\x1b[0m\r\np\r\n'
  const actual = display.write(background + sample.raw)
  assert.ok(actual.startsWith(background))
  assert.equal(display.write("printf '__DSH_END_other__'\r\n"), "printf '__DSH_END_other__'\r\n")
})

test('cancellation clears partial echo; subsequent human input and next execution are visible', () => {
  const sample = samples[0], display = new TerminalDisplay()
  display.begin(sample.wrapper, sample.command, sample.token)
  assert.equal(display.write("printf '__D \rSH_BEG_%s__"), '')
  assert.equal(display.finish(), '')
  assert.equal(display.write('__DSH_END_abc__130__\r\n'), '')
  assert.equal(display.write('^C\r\nfixture$ pwd\r\n/tmp\r\n'), '^C\r\nfixture$ pwd\r\n/tmp\r\n')
  display.begin(sample.wrapper, sample.command, sample.token)
  assert.doesNotMatch(display.write(sample.raw), /__DSH_|printf/)
})

test('no-echo shell displays the actual command once and preserves nonzero results', () => {
  const sample = samples[0], display = new TerminalDisplay()
  display.begin(sample.wrapper, sample.command, sample.token)
  assert.equal(display.write('__DSH_BEG_abc__\n中文\r\n__DSH_END_abc__2__\r\n$ '), paintInjectedCommand('ls -la') + '\r\n中文\r\n$ ')
})

test('prompt redraw and backspaces are identified without leaking wrapper fragments', () => {
  const sample = samples[0], display = new TerminalDisplay()
  display.begin(sample.wrapper, sample.command, sample.token)
  const raw = '\r\x1b[K\rfixture$ ' + sample.raw.replace("printf '__D", "printf '\b'__D")
  assert.doesNotMatch([...raw].map(c => display.write(c)).join(''), /__DSH_|printf/)
})

test('a cancelled END marker arriving during the next prelude is still hidden', () => {
  const sample = samples[0], display = new TerminalDisplay()
  display.begin(sample.wrapper, sample.command, sample.token)
  display.write('__DSH_BEG_abc__\n')
  display.finish()
  display.begin(sample.wrapper.replaceAll('abc', 'next'), sample.command, 'next')
  const output = display.write('__DSH_END_abc__130__\r\n' + sample.wrapper.replaceAll('abc', 'next') + '\n__DSH_BEG_next__\r\nresult\r\n__DSH_END_next__0__\r\n')
  assert.doesNotMatch(output, /__DSH_|printf/)
})

test('disconnect discards an incomplete own marker but flushes background output', () => {
  const sample = samples[0], display = new TerminalDisplay()
  display.begin(sample.wrapper, sample.command, sample.token)
  display.write('background\r\n__DSH_BEG_abc__')
  assert.equal(display.finish(), 'background\r\n')
  assert.equal(display.write('manual input\r\n'), 'manual input\r\n')
})

test('a full marker inside a large chunk is still replaced', () => {
  const display = new TerminalDisplay()
  const wrapper = "printf '__DSH_BEG_%s__\\n' abc; ls ; printf '__DSH_END_%s__%d__\\n' abc $?\r"
  display.begin(wrapper, 'ls', 'abc')
  display.write('__DSH_BEG_abc__\n')
  const output = display.write('_'.repeat(20 * 1024) + '__DSH_END_abc__7__\r\n' + 'tail')
  assert.ok(output.endsWith('tail'))
  assert.doesNotMatch(output, /__DSH_END/)
})

test('dense marker-prefix output stays linear and does not freeze the host', () => {
  const wrapper = "printf '__DSH_BEG_%s__\\n' abc; ls ; printf '__DSH_END_%s__%d__\\n' abc $?\r"
  const chunk = 64 * 1024
  const cases = [
    ['underscores', '_'.repeat(chunk)],
    ['base64', 'QUJD'.repeat(chunk / 4)],
  ]
  for (const [label, text] of cases) {
    const display = new TerminalDisplay()
    display.begin(wrapper, 'ls', 'abc')
    display.write('__DSH_BEG_abc__\n')
    const started = performance.now()
    const output = display.write(text)
    const elapsed = performance.now() - started
    assert.ok(elapsed < 50, `${label} 处理 64KB 用了 ${elapsed.toFixed(1)}ms`)
    assert.ok(output.length >= text.length - wrapper.length, `${label} 输出被截断`)
  }
})

test('injected commands use a distinct foreground that does not wrap following output', () => {
  const display = new TerminalDisplay()
  const wrapper = "printf '__DSH_BEG_%s__\\n' abc; ls ; printf '__DSH_END_%s__%d__\\n' abc $?\r"
  display.begin(wrapper, 'ls', 'abc')
  const text = display.write(wrapper + '\n__DSH_BEG_abc__\r\n\x1b[32mok\x1b[0m\r\n__DSH_END_abc__0__\r\n# ')
  assert.equal(text, paintInjectedCommand('ls') + '\r\n\x1b[32mok\x1b[0m\r\n# ')
  assert.match(text, /^\x1b\[38;5;177m/)
  assert.doesNotMatch(text, /\x1b\[38;5;177mok/)
})
