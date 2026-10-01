// Wrap the tsdown CJS client body into the __ModuleLoader__.load({ id, factory })
// factory form that the dsh client-modules loader requires — the exact shape the
// official @deepseek-ai client bundles ship:
//
//   window.__ModuleLoader__.load({
//     id: "<package name>",
//     factory: (require) => {
//       var module = { exports: {} };
//       var exports = module.exports;
//       Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
//       ...CJS body...
//       return module.exports;
//     }
//   });
//
// Idempotent: re-running over an already-wrapped file first peels the wrapper,
// so `pnpm build` and repeated manual runs never nest wrappers.
'use strict'
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const id = pkg.name
const file = path.join(root, 'lib', 'client.js')

if (!fs.existsSync(file)) {
  console.error(`[wrap-client] ${file} not found — run tsdown first`)
  process.exit(1)
}

const WRAP_START = 'window.__ModuleLoader__.load({'
const PREAMBLE_LINE = '\t\tObject.defineProperty(exports, Symbol.toStringTag, { value: "Module" });'

let src = fs.readFileSync(file, 'utf8').replace(/\s+$/, '')

// keep the trailing sourcemap comment outside the wrapper
let mapLine = ''
const mapMatch = src.match(/\n?\/\/# sourceMappingURL=.*$/)
if (mapMatch) {
  mapLine = mapMatch[0].replace(/^\n/, '')
  src = src.slice(0, mapMatch.index).replace(/\s+$/, '')
}

// idempotent unwrap: peel ONE wrapper layer (prefix through the interop line,
// then the `return module.exports; } });` tail).
while (src.startsWith(WRAP_START)) {
  const at = src.indexOf(PREAMBLE_LINE)
  if (at === -1) break
  src = src.slice(at + PREAMBLE_LINE.length)
  src = src.replace(/\n\t\treturn module\.exports;\n\t\}\n\}\);?$/, '')
  src = src.replace(/\s+$/, '')
}

// tsdown CJS output emits its own interop preamble; drop any leftover so the
// wrapper's single defineProperty stays canonical.
src = src.replace(/Object\.defineProperty\(exports, Symbol\.toStringTag, \{ value: "Module" \}\);\n?/g, '')

const wrapped = [
  WRAP_START,
  `\tid: ${JSON.stringify(id)},`,
  `\tfactory: (require) => {`,
  `\t\tvar module = { exports: {} };`,
  `\t\tvar exports = module.exports;`,
  PREAMBLE_LINE,
  src,
  '',
  `\t\treturn module.exports;`,
  `\t}`,
  `});`,
].join('\n')

fs.writeFileSync(file, mapLine ? `${wrapped}\n${mapLine}\n` : `${wrapped}\n`)
console.log(`[wrap-client] lib/client.js wrapped as __ModuleLoader__.load(${JSON.stringify(id)})`)
