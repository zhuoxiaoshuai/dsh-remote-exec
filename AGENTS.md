# Repository Guidelines

## Project Structure & Module Organization

`dsh-remote-exec` is a DSH plugin with host and browser halves. `src/index.ts` registers services and tools; `service.ts` owns shared sessions; `ssh-adapter.ts` handles remote PTY transport; `ssh-transport.ts` is the shared ssh2 handshake, and `docker-adapter.ts` enters a running container with `docker exec` over that SSH session. `visualization.ts` and `protocol.ts` implement the host–browser terminal protocol. `src/client/` contains the React/xterm sidebar. SSH and Docker container terminals are supported in the public tree. Tests live in `test/`; build helpers live in `scripts/`. `lib/` contains generated bundles and declarations. Edit source, not generated bundles or `src/client/xterm-css.ts`.

## Build, Test, and Development Commands

Run commands from this directory. Installation is not version-gated: `engines.node` is a broad lower bound (`>=22.19.0`). The only test/acceptance baseline is the Node 24 that DSH itself runs on: `.nvmrc` pins 24, CI runs 24, and `packageManager` is `pnpm@11.7.0`. A local shell on Node 22 can pass the suite while the authoritative gate is still the Node 24 CI run. Never treat a local green suite as proof the CI contract holds.

- `pnpm install --frozen-lockfile`: install locked dependencies.
- `pnpm test`: run Node's test runner against `test/*.test.mjs`.
- `pnpm typecheck`: validate TypeScript and regenerate declarations.
- `pnpm build`: generate CSS, bundle both halves, wrap the client, and check types/package compatibility.
- `pnpm check`: run tests and the complete build.
- `pnpm dev`: watch bundling only; run a full build before loading into DSH.

### Acceptance Sequence

Run these in order; each gate must pass on its own, so a failure names the layer instead of the whole build:

1. `node ./node_modules/typescript/bin/tsc -b --pretty false --force`
2. `node --experimental-transform-types --test test/layering.test.mjs` — dependency-direction rules from `docs/architecture-layering.md`
3. `node scripts/run-tests.mjs` (optionally export `DSH_TEST_CONCURRENCY=6`)
4. `& ./node_modules/.bin/tsdown.CMD` — rebuild both halves; skip the gen scripts unless CSS or file icons changed
5. `node ./node_modules/typescript/bin/tsc -b --pretty false --force` again — `tsdown` clears `lib/`, so `lib/types/*.d.ts` must be regenerated after bundling
6. `node scripts/check-build.cjs` and `node scripts/check-package.cjs`
7. When `private/` is present, `node scripts/typecheck-overlay.cjs` — the private overlay is outside `tsconfig`'s `include: ["src"]`, so plain `tsc` never checks it

Report automated results separately from real host validation (`scripts/real-host-acceptance.mjs`). A green suite does not prove the plugin runs in a DSH host.

## Coding Style & Naming Conventions

Follow existing TypeScript style: two-space indentation, single quotes, no semicolons, explicit interfaces, and type-only imports. Use kebab-case filenames, PascalCase types/classes, and camelCase functions. Preserve `.ts` extensions in local imports. Browser styles use React style objects. No formatter or lint configuration is currently supplied.

## Functional Quality Standards

Review and implementation prioritize functional correctness, performance, redundancy reduction, extensibility, and interaction quality. Privacy/security hardening is tracked separately; do not expand a functional change into unrelated hardening, and never weaken existing security controls.

### Functional Correctness

- Treat cancellation, reconnect, target replacement, commit, rollback, retry, persistence, and cleanup as one lifecycle. Every path that mutates state must preserve the same invariants.
- Recheck cancellation and target/service generation after the last awaited preparation and immediately before an irreversible action. A check before a long `await` is not sufficient.
- Idempotency must cover both sequential replay and concurrent duplicate requests. Share in-flight creation by request key instead of relying only on persisted receipts or maps.
- Keep remote execution outcome separate from local bookkeeping outcome. A receipt-write failure must not turn a known successful commit into an ambiguous failure or leave an unreachable running task.
- Every error path must converge to a terminal state or an explicitly recoverable state, and must release tickets, listeners, timers, streams, and file handles it owns.
- Capability flags are contracts. If a backend cannot provide the advertised guarantee, either implement it or lower the capability instead of adding a best-effort exception.

### Performance And Resource Bounds

- Bound queues, retained tasks, buffered output, disk usage, and fan-out. Pagination, throttling, and backpressure must have explicit limits.
- Avoid repeated full scans, repeated metadata calls, and per-item broadcasts in hot paths. Batch work only when ordering and cancellation semantics remain clear.
- Resume paused producers and close resources on success, failure, cancellation, and invalidation. A paused stream must never depend on a later user action to recover from an internal error.
- Prefer simple bounded data structures and direct cleanup over speculative caching or background workers.

### Redundancy Reduction

- Compare sibling backends and alternate mutation paths against the same capability and lifecycle matrix; fix divergent semantics at the shared boundary when they are truly the same contract.
- Keep one authoritative source for derived state. Refs may mirror state only when required to avoid stale closures, not as a second independently mutable model.
- Remove dead code, duplicate state machines, and compatibility branches that no supported runtime needs. Extract a helper only when it removes a real divergence or maintenance burden; three similar lines are preferable to a premature abstraction.

### Extensibility

- Put backend-specific behavior behind narrow adapters and keep cancellation, error mapping, receipts, and UI state machines backend-independent.
- A new SSH, Docker, FinOS, host, or browser transport must reuse the existing lifecycle contracts rather than fork them.
- Preserve the public/private overlay and host/browser build boundaries. Do not leak private implementation details into public APIs or generated bundles.

### Interaction Quality

- Every asynchronous surface must define loading, empty, success, error, stale, cancelled, and progress states. Late responses must never overwrite a newer navigation, expansion, filter, or service generation.
- Report success only after the irreversible commit succeeds. Progress must reflect completed bytes/items, and cancellable actions must stop both work and UI activity.
- Errors must be actionable and use stable machine-readable codes. Preserve user focus, selection, scroll position, and unsaved input across refreshes whenever the operation does not invalidate them.
- Bulk operations must not block rendering or input; use bounded batches, pagination, or incremental updates.

### Review Method

- Build a cross-path matrix before reviewing: normal, failure, cancellation, reconnect, concurrent duplicate, stale response, cleanup, and restart/recovery.
- Use failure injection and interleaving tests for lifecycle claims. Include A→B→A navigation, alternate mutation paths such as append versus flush, and producer/consumer boundary cases.
- Separate mock validation from real DSH, browser, SSH, Docker, FinOS, target-server, and packed-package validation. Do not infer one from the other.

## Testing Guidelines

Use `node:test` and `node:assert/strict`; name tests `test/<feature>.test.mjs` with behavior-focused descriptions. Add regression coverage for changed session, protocol, or file-transfer approval behavior. Use ephemeral loopback ports and close sockets during cleanup. No numeric coverage threshold exists. Report automated checks separately from actual DSH/browser/container validation; probe scripts can execute real commands.

## Commit & Pull Request Guidelines

Use concise imperative commit subjects. PRs should describe behavior changes, relevant issues, validation results, and limitations; include screenshots for UI changes. Avoid unrelated edits.

## Code Review Contract

### Review Background

- This repository has separate host and browser halves. A change can pass browser-side checks while the running DSH host still executes an older or incompatible bundle.
- The public tree supports SSH and Docker terminals. A gitignored `private/` overlay may add FinOS behavior and can be part of the shipped runtime; absence from `git status` does not mean absence from the product.
- `package.json`, the lockfile, and the actually loaded DSH host are separate version facts. Verify the runtime contract instead of inferring it from local dependencies or another plugin.
- System-browser window routes use a plugin-issued one-shot token in addition to DSH admission. Workbench-only routes use the host's default authentication. Do not collapse these into one model.
- Remote deployment targets may differ from the local workstation. Never infer target topology, ports, filesystem sharing, or network reachability from the local environment.

### Review Boundaries

- Review is read-only unless the user explicitly asks for implementation. Do not edit source, tests, dependencies, configuration, generated bundles, or documentation during a review-only task.
- Do not install or upgrade packages, restart services, execute remote commands, delete files, overwrite user changes, or touch credentials as part of routine review.
- Do not perform drive-by refactors, formatting, API redesigns, dependency upgrades, generated-file edits, or unrelated cleanup.
- Do not weaken authentication, browser trust checks, the catastrophic-command deny policy, file-transfer approval, sandbox policy, or host admission to make a test pass.
- Do not copy a fix from another plugin until its runtime contract and product semantics have been independently verified.

### Evidence And Findings

- Every finding must include a file/line reference, a concrete trigger, expected versus actual behavior, severity, confidence, and the smallest safe correction.
- Separate observed facts from hypotheses. A failed search, a passing unit test, or a plausible stack trace is not by itself proof of root cause.
- Host/version claims require evidence from the actual host package or runtime. Cross-project comparisons must identify which parts are shared and which are product-specific.
- Report automated checks separately from real DSH, browser, SSH, Docker, FinOS, and target-server validation. Mocks validate the assumed contract, not the host's real contract.
- Do not update tests merely to make changed code green. State the intended behavior and add a regression that would fail against the previous defect.
- Rank findings as blocker, high, medium, or low. Omit speculative nits and style preferences that do not affect correctness, security, compatibility, or operability.

### Review Delivery

Start with scope and assumptions, then list findings by severity. For each finding, provide evidence, impact, confidence, and a minimal recommendation. End with validation performed, validation gaps, and an explicit statement that no files were changed when the review was read-only.

If implementation is requested afterward, keep one issue per patch, preserve unrelated work, add focused regression coverage, and validate the real runtime path affected by the change before calling it fixed.

## Host Route & Admission Conventions (dsh ≥ 0.2.2-rc.2)

dsh 0.2.2-rc.2 moved authentication from plugin handlers into the webServer: `connection.requestRejection` was removed (replaced by `connection.admit`), and every route defaults to `auth: 'required'` with the admitted `peer` passed to the handler. All host routes follow four rules — keep them consistent with sibling plugins (dsh-database et al.):

1. Handlers take the peer from webServer, never look it up themselves: HTTP `(req, res, peer)`, WS upgrade `(req, socket, head, peer)`. Ignoring `peer` is fine; re-fetching it is not.
2. Workbench-only routes declare no `auth` (the default `required` admits them uniformly). This includes the file-transfer WS.
3. Routes reachable from a system browser (no DSH session): `auth: 'anonymous'` plus an in-handler dual check — `ctx.get('connection')?.admit(req)` returns `{ peer }` (DSH session) or `{ rejection: 401|403|503 }`; otherwise a plugin-issued one-shot window token must be valid. `admit` does not recognize plugin tokens and `authenticate` does not recognize DSH cookies, so the two checks are `||`, never either alone. Token-issuing routes (`window-open`) stay `required`.
4. `package.json` declares **no** `engines.dsh` and **no** `@deepseek-ai/dsh*` peer ranges: the host then never version-gates installation or startup. An unsuitable environment may disable some features at runtime instead of blocking the install. `connection` is injectable again (the service exists in 0.2.x); keep it out of `inject` only if late availability is a concern.
5. Nested services are host-version-specific. `connection.authentication` existed when the API was 0.2.2-rc.2 and cordis 4.2, so declaring it in `inject` was once required to read `connection` at all; **dsh 0.2.2-rc.5 removed it** (`HostConnectionService` exposes `admit` directly, with `browserAuth` held internally). A hard `inject: ['connection.authentication']` then never resolves, so cordis keeps the whole host half inactive and every plugin route returns 404 (client half still loads). Read services that may be absent with `ctx.get('<service>')` (no inject check) and keep `inject` to services the composition guarantees. When a refusal does reach the client, carry a machine-readable `detail` field (`admit-throw:<message> @ <stack frame>` / `rejection:<status>` / `no-token`) — one reproduction with `detail` beats a round of guessing.

## Architecture & Configuration Constraints

Preserve one shared session per service, the catastrophic-command deny list, and AI file-transfer approval. Keep browser trust checks. Host bundles must remain ESM; the client must use `__ModuleLoader__.load` wrapping. Retain pinned DSH dependency versions unless upgrading intentionally. Never introduce credentials or restart running services as part of routine checks.

Command execution is deny-only: model commands and AI terminal input are checked against the catastrophic deny list, everything else runs without a prompt, and human keystrokes bypass classification. AI file upload/download is the only approval-gated action; it must fail closed when approval is unavailable, rejected, or cancelled. Browser file operations are user actions and are not prompted.
