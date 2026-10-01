import path from 'node:path'
import { existsSync } from 'node:fs'
import { defineConfig } from 'tsdown'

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
 *  - client 半侧（lib/client.js）：必须产出 **CJS factory 体**，再由
 *    scripts/wrap-client.cjs 包成 __ModuleLoader__.load({ id, factory }) 形式。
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
  id === 'schemastery' ||
  id === 'ws'

// ssh2 的两个可选原生加速器都在 try/catch 里 require：
//   cpu-features                          -> lib/protocol/constants.js
//   ./crypto/build/Release/sshcrypto.node -> lib/protocol/crypto.js
// 把它们解析到一个加载即 throw 的真实桩文件（不能用 \0 前缀的虚拟模块 ID：
// rolldown 的 copy-module 插件会把 ID 交给 WinAPI，含 NULL 的路径直接报错）。
const STUB = path.resolve('scripts/stubs/ssh2-native-unavailable.cjs')
const overlayHost = existsSync(path.resolve('private/host.ts'))
  ? path.resolve('private/host.ts')
  : path.resolve('src/overlay.ts')
const overlayClient = existsSync(path.resolve('private/client.ts'))
  ? path.resolve('private/client.ts')
  : path.resolve('src/client/overlay.ts')

const optionalOverlay = {
  name: 'optional-overlay',
  resolveId(source: string): string | null {
    if (source === '#overlay') return overlayHost
    if (source === '#overlay/client') return overlayClient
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
    plugins: [optionalOverlay, stubSsh2Native],
    deps: {
      neverBundle,
      alwaysBundle: [/^ssh2$/, /^asn1/, /^bcrypt-pbkdf/],
    },
  }),
  defineConfig({
    entry: {
      client: 'src/client/index.ts',
    },
    format: ['cjs'],
    dts: false,
    outDir: 'lib',
    outExtensions: () => ({ js: '.js' }),
    sourcemap: true,
    // xterm lives in `dependencies`, which tsdown externalises by default. The
    // browser module graph only seeds react and @deepseek-ai/*, so the terminal
    // has to be inlined — the same call dsh-web-shell makes (its bundle is
    // ~700 kB for this reason). `noExternal` is what actually overrides the
    // default; `deps.onlyBundle` looks like the right knob but does not.
    deps: { neverBundle },
    noExternal: [/^@xterm\//],
    plugins: [optionalOverlay],
  }),
]
