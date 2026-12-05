# KingAgent — Gate 4A: Repository and Dependency Audit

Audited revision: `db3c5f9` (main, https://github.com/MOT1209/KINGAGENTCODE), 2026-12-05, Windows 11 Pro 10.0.26200, git 2.45.1, Node 24.19.0, npm 11.17.0. Every result below comes from a command that was actually run; clean-clone tests used fresh clones from GitHub in a scratch folder.

Status words: **PASS**, **FAIL**, **BLOCKED**, **NOT TESTED**.

## 1. Repository layout

| Item | Finding |
|---|---|
| Root `package.json` | None. The only npm project is `apps/kingagent/` (by design). |
| App `package.json` | `apps/kingagent/package.json`, version 0.1.0, `allowScripts: { "frida@17.23.2": true }`, no `engines` field. |
| Lockfile | `apps/kingagent/package-lock.json` present and tracked. |
| `.gitmodules` | One submodule: `rea` → `https://github.com/morluto/rea.git`, pinned at `ee740b5` (tag `rea-agents-7.0.0-1579`). |
| REA's own submodules | `rea/.gitmodules` adds five nested submodules under `rea/third_party/` (jadx-headless-mcp, binwalk, unblob, ghidra-nativeaot, wakaru). KingAgent uses none of them. |
| TypeScript config | `apps/kingagent/tsconfig.json`, strict; type check passes (Gate 3). |
| Build scripts | `build` (electron-vite), `dist:win` (build + electron-builder NSIS), `test` (vitest), `typecheck`. No `lint` script. |

## 2. What REA provides at runtime vs. build time

- **Runtime:** KingAgent runs REA from the npm package `rea-agents@7.0.0` (exact version, in `dependencies`), resolved from `node_modules` by `src/rea/main/reaLauncher.ts`. The `rea/` submodule is **not** used at runtime.
- **Build time:** `electron-builder.yml` copies `../../rea/LICENSE` and `../../rea/THIRD_PARTY_NOTICES.md` into the installer. Building the installer therefore **requires the `rea/` submodule to be initialized** (top level only).

## 3. Clean-clone tests

| Procedure | Result | Evidence |
|---|---|---|
| `git clone --recurse-submodules https://github.com/MOT1209/KINGAGENTCODE.git` | **FAIL on Windows** | `error: invalid path 'tests/integration/archive/ar/__output__/a1x01.ar_extract/…'` → `fatal: Unable to checkout '1fcc7a0…' in submodule path 'rea/third_party/unblob'` → `fatal: Failed to recurse into submodule path 'rea'`. The `rea/` checkout itself completed (LICENSE and notices present), but the command exits with errors. Cause: a file name in REA's nested `unblob` submodule is not valid on Windows file systems. |
| `git submodule update --init --recursive` (suggested recovery) | Not recommended — recurses into the same nested submodule and hits the same error. |
| `git clone https://github.com/MOT1209/KINGAGENTCODE.git` then `git submodule update --init rea` | **PASS** | clone exit 0, submodule exit 0, `rea/LICENSE` and `rea/THIRD_PARTY_NOTICES.md` present. |
| `npm ci --prefer-offline` in `apps/kingagent` of the clean clone | **PASS (install) with a defect** | exit 0, 475 packages in 17 min 46 s. |
| Electron binary after `npm ci` | **PASS (downloaded on first use)** | Right after `npm ci`, `node_modules/electron/dist/` does not exist. This is by design in Electron 45: its `package.json` has **no install scripts**; `require('electron')` downloads the binary on first use (`index.js → getElectronPath() → install.js`). Verified in the clean clone: `node -e "require('electron')"` printed "Downloading Electron binary..." and produced `dist/electron.exe` (250 MB). `npm run dev`/`start` trigger the same download; `electron-builder` downloads its own copy. *Correction:* an earlier version of this report blamed npm 11 for skipping the script; that was wrong. |
| Frida native binding after `npm ci` | **PASS** | `rea-agents/node_modules/frida/build/frida_binding.node` present (approved in `allowScripts`). |
| Remaining unapproved install script | Informational | `electron-winstaller@5.4.0` (Squirrel target, not used by the NSIS build). |

## 4. Dependency declaration

Runtime `require`s in the built main process (`out/main/index.js`) and dynamic loads:

| Module | Declared in `dependencies` |
|---|---|
| `@anthropic-ai/sdk` | yes |
| `@modelcontextprotocol/sdk` (client/index.js, client/stdio.js) | yes |
| `cross-spawn` | yes (7.1.2, exact) |
| `diff` | yes |
| `zod` | yes |
| `@lydell/node-pty` (loaded with `createRequire`) | yes (1.1.0, exact) |
| `rea-agents` (resolved with `createRequire`) | yes (7.0.0, exact) |
| `electron` | provided by the Electron runtime (devDependency, correct) |

React, xterm.js and other renderer libraries are bundled by Vite into `out/renderer` and are correctly devDependencies. **Result: PASS — every runtime import is declared.**

## 5. Local paths and production independence

| Check | Result |
|---|---|
| Absolute or machine-specific paths in tracked files (`C:\Users`, user folder names) | **PASS** — none found (`git grep` over `apps`, `docs`, `README.md`). |
| Production code paths depend on the source checkout | **PASS** — main resolves REA and node-pty from the installed `node_modules`; the renderer loads from `out/`. |
| Packaged app contents (from the Gate 4 build `release/win-unpacked`) | **PASS** — `KingAgent.exe`, `resources/app/out/main/index.js`, `rea-agents/scripts/rea.mjs`, node-pty `conpty.node`, Frida binding (hoisted to `node_modules/frida/build/frida_binding.node`), and the three license files under `resources/licenses/`. No electron/vite/vitest/typescript/electron-builder in the packaged `node_modules`. |

## 6. Licenses

| File | Present |
|---|---|
| `rea/LICENSE` (MIT, © morluto) — requires submodule | yes after `git submodule update --init rea` |
| `rea/THIRD_PARTY_NOTICES.md` — requires submodule | yes after init |
| `docs/THIRD_PARTY_LICENSES.md` | yes |
| `node_modules/rea-agents/LICENSE` and `licenses/` | yes (ships inside the npm package, so the same notices are available without the submodule) |
| `apps/kingagent/build/installer-license.txt` | yes |

## 7. Findings to fix in Gate 4B (not changed in this gate)

| # | Severity | Finding | Recommended fix |
|---|---|---|---|
| D1 | — (withdrawn) | ~~A clean `npm ci` does not download the Electron binary.~~ Not a defect: Electron 45 downloads it on first use (verified). An `allowScripts` entry was tried and reverted because Electron has no script to allow. | Document that the first `npm run dev`/`start` downloads Electron (~100 MB). |
| D2 | High | The README's clone instructions and the commonly suggested `--recurse-submodules` / `--init --recursive` fail on Windows because of REA's nested `unblob` submodule. | Document `git clone …` + `git submodule update --init rea` (non-recursive) for Windows, and explain why. |
| D3 | Medium | Building the installer needs the `rea/` submodule only for two license files, although the same REA license ships in `node_modules/rea-agents/`. | Optionally take the license files from `node_modules/rea-agents/` so the installer builds without the submodule; keep the submodule as the source reference. |
| D4 | Low | No `engines` field: the supported Node/npm versions for building are undocumented (built here with Node 24.19, npm 11.17). | Document the tested toolchain in the build guide (or add `engines`). |
| D5 | Low | No lint script/config. | Out of scope for release; record as a known limitation. |

## 8. Gate 4A result

The repository and dependencies are correctly declared and production does not depend on local paths, but **the documented recursive clone fails on Windows** (D2). The Electron download concern (D1) was withdrawn after verification. D2 is fixed in the README in Gate 4B. REA itself is available both from the submodule (for licenses) and from the npm package (for runtime).
