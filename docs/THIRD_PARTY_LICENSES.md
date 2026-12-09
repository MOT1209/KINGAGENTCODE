# KingAgent — Third-Party Licenses

KingAgent is © 2026 Alking.ai, developed by Rashid, and is proprietary software (all rights reserved, see [`LICENSE`](../LICENSE)). It includes the third-party software below. Each component remains under its own license; the full license texts ship inside each package in the KingAgent installation directory (`resources/app/node_modules/<package>/LICENSE`) and under `resources/licenses/`.

## Runtime components shipped with KingAgent

| Component | Version | License | Source |
|---|---|---|---|
| REA (`rea-agents`) | 7.0.0 | MIT, © 2026 morluto | https://github.com/morluto/rea |
| Electron (incl. Chromium and Node.js) | 45.6.1 | MIT (Chromium/Node notices in `LICENSES.chromium.html`) | https://github.com/electron/electron |
| pdf.js (`pdfjs-dist`) | 6.5.438 | Apache-2.0, © Mozilla Foundation | https://github.com/mozilla/pdf.js |
| fflate | 0.8.4 | MIT, © Arjun Barrett | https://github.com/101arrowz/fflate |
| `@napi-rs/canvas` (optional dependency of pdf.js, not used for text) | ^1.0.13 | MIT | https://github.com/Brooooooklyn/canvas |
| Anthropic TypeScript SDK (`@anthropic-ai/sdk`) | 1.17.0 | Apache-2.0 | https://github.com/anthropics/anthropic-sdk-typescript |
| Model Context Protocol SDK (`@modelcontextprotocol/sdk`) | 1.32.2 | MIT | https://github.com/modelcontextprotocol/typescript-sdk |
| node-pty (`@lydell/node-pty`) | 1.1.0 | MIT | https://github.com/lydell/node-pty |
| jsdiff (`diff`) | 9.0.0 | BSD-3-Clause | https://github.com/kpdecker/jsdiff |
| Zod | 4.6.7 | MIT | https://github.com/colinhacks/zod |
| React / React DOM | 19.3.1 | MIT | https://github.com/react/react |
| xterm.js (`@xterm/xterm`, `@xterm/addon-fit`) | 6.0.0 / 0.11.0 | MIT | https://github.com/xtermjs/xterm.js |

Transitive dependencies are listed in `apps/kingagent/package-lock.json`; their license files are included in their package folders.

## REA's own third-party material

REA bundles or references further components (for example Ghidra notices, Frida, .NET runtime, GPL-3.0 and LGPL-2.0 tools). Their notices are in REA's `THIRD_PARTY_NOTICES.md` and `licenses/` folder, shipped as `resources/licenses/REA-THIRD_PARTY_NOTICES.md` and inside `node_modules/rea-agents/licenses/`.

Commercial analysis tools that REA can drive — IDA Pro, Hopper, JEB — are **not** included and must be obtained and licensed separately. Ghidra and IDA are bring-your-own.

## Build-time tools (not shipped)

electron-builder (MIT), electron-vite (MIT), Vite (MIT), Vitest (MIT), TypeScript (Apache-2.0).

## Trademarks

"Claude" and "Claude Code" are trademarks of Anthropic. KingAgent is not affiliated with or endorsed by Anthropic; it uses Anthropic's public API and the documented headless mode of the Claude Code CLI only when the user configures them. Other product names belong to their owners.
