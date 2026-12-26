import path from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { defineConfig } from 'tsdown'

const PLUGIN_VERSION_DEFINE = {
  __PLUGIN_VERSION__: JSON.stringify(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version),
}

/**
 * DSH 双面包构建规范（定版前必须满足，详见 scripts/check-build.cjs）：
 *
 *  - host 半侧（lib/index.js、lib/invariant.js）：ESM。整个 @deepseek-ai 树、
 *    schemastery、ws 保持 external，运行时从 profile 的 hoisted node_modules 解析。
 *    **ssh2 例外：整体打进 bundle（deps.alwaysBundle）**——安装时不必再解析 nan@2.29.0
 *    （ssh2 optionalDependencies 声明 ^2.23.0 范围，必解析到最新），内联后 ssh2/nan/
 *    cpu-features 彻底不进依赖图，与安装方式无关。两个可选原生加速器（cpu-features、
 *    sshcrypto.node）由下方 stub 插件指向加载即 throw 的桩文件，ssh2 自己的
 *    try/catch 接住后走完整纯 JS 路径（与"缺原生模块"的机器语义一致）。
 *  - client 半侧（lib/client.js）：必须产出 **CJS factory 体**，由 tsdown banner
 *    直接包成 __ModuleLoader__.load({ id, factory }) 形式。
 *    react/react-dom/@deepseek-ai/* 保持 external（由浏览器端平台 seed / 模块图提供）；
 *    @xterm/* 打进 bundle（不在 seed 里）。
 *    绝对不能出现顶层 `export`/`import` —— 那会让整个前端组合脚本解析失败，
 *    导致 DSH Web GUI "Failed to load plugins"（本次事故根因）。
 */
const neverBundle = (id: string): boolean =>
  id.startsWith('@deepseek-ai/') ||
  id === 'react' ||
  id === 'react-dom' ||
  id.startsWith('react/') ||
  id.startsWith('react-dom/') ||
  id === 'ws'

// ssh2 的两个可选原生加速器都在 try/catch 里 require：
//   cpu-features                          -> lib/protocol/constants.js
//   ./crypto/build/Release/sshcrypto.node -> lib/protocol/crypto.js
// 把它们解析到一个加载即 throw 的真实桩文件（不能用 \0 前缀的虚拟模块 ID：
// rolldown 的 copy-module 插件会把 ID 交给 WinAPI，含 NULL 的路径直接报错）。
const STUB = path.resolve('scripts/stubs/ssh2-native-unavailable.cjs')
interface OverlayManifest {
  kind: string
  host: string
  client: string
}
function overlayEntries(): { host: string; client: string } {
  const manifestPath = path.resolve('private/overlay.json')
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as OverlayManifest
    if (!manifest.kind || !manifest.host?.startsWith('private/') || !manifest.client?.startsWith('private/')) throw new Error('Invalid private overlay manifest')
    return { host: path.resolve(manifest.host), client: path.resolve(manifest.client) }
  }
  return {
    host: existsSync(path.resolve('private/host.ts')) ? path.resolve('private/host.ts') : path.resolve('src/overlay.ts'),
    client: existsSync(path.resolve('private/client.ts')) ? path.resolve('private/client.ts') : path.resolve('src/client/overlay.ts'),
  }
}
const overlay = overlayEntries()

const optionalOverlay = {
  name: 'optional-overlay',
  resolveId(source: string): string | null {
    if (source === '#overlay') return overlay.host
    if (source === '#overlay/client') return overlay.client
    return null
  },
}

const stubSsh2Native = {
  name: 'ssh2-native-stub',
  resolveId(source: string): string | null {
    if (source === 'cpu-features' || source.endsWith('sshcrypto.node')) {
      return STUB
    }
    return null
  },
}

export default [
  defineConfig({
    entry: {
      index: 'src/index.ts',
      invariant: 'src/invariant.ts',
    },
    format: ['esm'],
    dts: false,
    outDir: 'lib',
    outExtensions: () => ({ js: '.js' }),
    sourcemap: true,
    // ssh2 的 CJS 代码使用 __dirname（如 lib/util/pagent.js 解析 ../util/pagent.exe），
    // ESM 产物里没有 shim 会直接 ReferenceError；shim 会固化"原始模块目录"，
    // 与外置安装时的路径语义完全一致。
    shims: true,
    define: PLUGIN_VERSION_DEFINE,
    plugins: [optionalOverlay, stubSsh2Native],
    deps: {
      neverBundle,
      // schemastery 只有几 KB，内联后插件自带 schema 实现：安装不依赖宿主
      // node_modules，也不会和宿主的 @deepseek-ai/schemastery 形成两套实例。
      alwaysBundle: [/^ssh2$/, /^asn1/, /^bcrypt-pbkdf/, /^schemastery$/],
    },
  }),
  defineConfig({
    entry: {
      client: 'src/client/index.ts',
    },
    format: ['cjs'],
    platform: 'browser',
    dts: false,
    outDir: 'lib',
    outExtensions: () => ({ js: '.js' }),
    sourcemap: true,
    // xterm lives in `dependencies`, which tsdown externalises by default. The
    // browser module graph only seeds react and @deepseek-ai/*, so the terminal
    // has to be inlined — the same call dsh-web-shell makes (its bundle is
    // ~700 kB for this reason). alwaysBundle keeps xterm in the client while
    // neverBundle preserves the Host-provided module-table externals.
    deps: { neverBundle, alwaysBundle: [/^@xterm\//, /^lucide-react$/] },
    define: PLUGIN_VERSION_DEFINE,
    plugins: [optionalOverlay],
    // Emit the official ModuleLoader closure during bundling so source-map
    // mappings include the factory prefix.
    outputOptions: {
      banner: [
        'window.__ModuleLoader__.load({',
        '\tid: "dsh-remote-exec",',
        '\tfactory: (require) => {',
        '\t\tvar module = { exports: {} };',
        '\t\tvar exports = module.exports;',
        '\t\tObject.defineProperty(exports, Symbol.toStringTag, { value: "Module" });',
      ].join('\n'),
      footer: '\t\treturn module.exports;\n\t}\n});',
    },
  }),
  // 独立窗口页：没有宿主模块图，react/react-dom 与 xterm 全部内联成自包含 ESM。
  defineConfig({
    entry: {
      'window/page': 'src/window/page.tsx',
    },
    format: ['esm'],
    dts: false,
    outDir: 'lib',
    outExtensions: () => ({ js: '.js' }),
    sourcemap: true,
    platform: 'browser',
    // 部署环境仍有旧版浏览器；默认 target 会把新语法原样输出，旧浏览器解析失败即白屏。
    target: 'chrome80',
    define: PLUGIN_VERSION_DEFINE,
    // 窗口页没有宿主模块图：react/react-dom 与 xterm 必须整体内联成自包含 ESM。
    // 这里不能配置 `deps.neverBundle`（否则 React 会变成 external）；
    // alwaysBundle 明确内联全部浏览器依赖，避免产物残留 bare import。
    deps: { alwaysBundle: [/^@xterm\//, /^react$/, /^react\//, /^react-dom$/, /^react-dom\//, /^lucide-react$/] },
    // 宿主只为 `/plugins/remote-exec/window/page.js` 注册路由，同目录兄弟 chunk 不可达：
    // 代码分割产出的 `../react-*.js` 动态导入在浏览器里必然 404（窗口页白屏）。
    // 单入口整包内联，动态导入仍保留惰性求值，兼容层先于业务模块执行。
    outputOptions: { codeSplitting: false },
    plugins: [optionalOverlay],
  }),
]
