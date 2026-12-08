# KingAgent — CI Validation (Gate 4G, Phase 6)

Date: 2026-12-06.

## 1. Workflow

`.github/workflows/ci.yml` (new). Triggers: push to `main`, pull requests to `main`, manual run. Permissions: `contents: read`. Runner: `windows-latest` (KingAgent is Windows-only; node-pty, the PowerShell command tests and REA's bridges are Windows-specific).

| # | Step | Notes |
|---|---|---|
| 1 | Checkout, `submodules: false` | Recursive checkout fails on Windows (REA's nested `rea/third_party/unblob` has a file name invalid on NTFS — `GATE4_DEPENDENCY_AUDIT.md` §3) |
| 2 | `git submodule update --init --depth 1 rea` | Top level of REA only, never recursive. Needed for the installer's license files, not for the build or tests |
| 3 | Node.js 24 with npm cache (`apps/kingagent/package-lock.json`) | Matches the tested toolchain (Node 24.19.0) |
| 4 | `npm ci` | npm 11 `allowScripts` permits only `frida@17.23.2` |
| 5 | `npm run typecheck` | |
| 6 | `npm test` | Default suite; opt-in suites skip themselves |
| 7 | `npm run build` | |
| 8 | `node -e "require('electron')"` | Electron 45 downloads its binary on first use; the REA runtime tests start REA on it |
| 9 | `KINGAGENT_REA_TEST=1 npx vitest run tests/rea.runtime.test.ts` | Real bundled REA server (Windows runner supports it) |

Not in CI by design: the live provider tests (`providers.live.test.ts`, need credentials — never stored in the repository or in CI secrets by this gate) and the installer build (`npm run dist:win`, 200 MB, unsigned; no binaries are uploaded).

## 2. Evidence

| Check | Result | Status |
|---|---|---|
| YAML parses (`js-yaml`), 1 job, 9 steps | OK | PASS (local) |
| Steps 2, 5–9 run locally in order on Windows 11 (REA submodule already at `ee740b5`) | typecheck exit 0; tests 108 total — 100 passed, 0 failed, 8 skipped (before the Phase 9 correction; now 106 — 98 passed); build exit 0; Electron binary present; REA runtime 4/4 passed | PASS (local) |
| Step 4 `npm ci` | not re-run locally in Gate 4G (≈17 min on this connection); clean-clone `npm ci` passed in Gate 4A | PASS (historical) |
| **Workflow run on GitHub Actions** | run [47667606497](https://github.com/MOT1209/KINGAGENTCODE/actions/runs/47667606497) on push of `d529471` (pushed with the owner's authorization), `windows-latest`, 2026-12-06 15:33–15:35 UTC: **all 9 steps succeeded**. `npm ci`: 475 packages in 51 s. Default tests: **108 — 100 passed, 8 skipped** (4 live-provider + 4 REA runtime, opt-in). REA runtime step: **4 passed**. (Counts before the Phase 9 correction removed 2 unit tests.) | **PASS** |

## 3. Lint (ESLint) — added in 0.4

`apps/kingagent/eslint.config.mjs`, run by `npm run lint` and in CI. The notes below record the earlier Gate 4G evaluation.

### Gate 4G evaluation (historical)

- No lint configuration exists. TypeScript runs with `strict: true` and `noUnusedLocals: true`, which already catches unused code and most type errors.
- Adding ESLint needs at least `eslint`, `typescript-eslint` and `eslint-plugin-react-hooks` as new devDependencies and a lockfile update, and a first run would likely require many unrelated edits. The gate rules ask not to add unnecessary dependencies or start a large lint migration.
- Recommendation: add a minimal flat config (`typescript-eslint` recommended + `react-hooks`) in a separate change, as a non-blocking CI step first.

## 4. Tests added for Gate 4G fixes

| Fix | Tests |
|---|---|
| ~~REA backslash paths (Phase 4)~~ | withdrawn in Phase 9 (false finding); the real-REA guard test `rea.runtime.test.ts` "accepts a native Windows path with backslashes" remains |
| AI-provider credentials removed from child processes (Phase 5) | `core.test.ts` ×2 (filter; real command) |
| MCP environment encryption and migration (Phase 5) | `core.test.ts` ×3 |
| Live provider harness (Phase 3) | `providers.live.test.ts` ×4 (opt-in) |
| DevTools hidden in packaged builds (Phase 5) | none — packaging-only; to verify in a rebuilt installer |
