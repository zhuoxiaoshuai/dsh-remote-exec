# Repository Guidelines

## Project Structure & Module Organization

`dsh-remote-exec` is a DSH plugin with host and browser halves. `src/index.ts` registers services and tools; `service.ts` owns shared sessions; `ssh-adapter.ts` handles remote PTY transport; `ssh-transport.ts` is the shared ssh2 handshake, and `docker-adapter.ts` enters a running container with `docker exec` over that SSH session. A gitignored `private/` directory, when present, is inlined only by a local `pnpm build`. `visualization.ts` and `protocol.ts` implement the host–browser terminal protocol. Upgrade admission uses the host `connection` service. `src/client/` contains the React/xterm sidebar. SSH and Docker container terminals are supported in the public tree. Tests live in `test/`; build helpers live in `scripts/`. `lib/` contains generated bundles and declarations. Edit source, not generated bundles or `src/client/xterm-css.ts`.

## Build, Test, and Development Commands

Use Node.js `^22.19.0 || >=24.0.0` and run commands from this directory.

- `pnpm install --frozen-lockfile`: install locked dependencies.
- `pnpm test`: run Node's test runner against `test/*.test.mjs` (and `private/test` when that overlay is present).
- `pnpm typecheck`: validate TypeScript and regenerate declarations.
- `pnpm build`: generate CSS, bundle both halves, wrap the client, and check types/package compatibility.
- `pnpm check`: run tests and the complete build.
- `pnpm dev`: watch bundling only; run a full build before loading into DSH.

## Coding Style & Naming Conventions

Follow existing TypeScript style: two-space indentation, single quotes, no semicolons, explicit interfaces, and type-only imports. Use kebab-case filenames, PascalCase types/classes, and camelCase functions. Preserve `.ts` extensions in local imports. Browser styles use React style objects. No formatter or lint configuration is currently supplied.

## Testing Guidelines

Use `node:test` and `node:assert/strict`; name tests `test/<feature>.test.mjs` with behavior-focused descriptions. Add regression coverage for changed session, protocol, or approval behavior. Use ephemeral loopback ports and close sockets during cleanup. No numeric coverage threshold exists. Report automated checks separately from actual DSH/browser/container validation; probe scripts can execute real commands.

## Commit & Pull Request Guidelines

Use concise imperative commit subjects. PRs should describe behavior changes, relevant issues, validation results, and limitations; include screenshots for UI changes. Avoid unrelated edits.

## Architecture & Configuration Constraints

Preserve one shared session per service and AI command approval. Keep browser trust checks. Host bundles must remain ESM; the client must use `__ModuleLoader__.load` wrapping. Retain pinned DSH dependency versions unless upgrading intentionally. Never introduce credentials or restart running services as part of routine checks.
