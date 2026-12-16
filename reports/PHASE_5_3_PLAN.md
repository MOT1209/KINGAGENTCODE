# Phase 5.3 — Computer Agent: faster, safer (ideas from Freefall)

Source: review of https://github.com/walidboulanouar/freefall (MIT). Ideas are ported, not its code
(Python/Swift/Rust vs our TypeScript/Electron). Credit it in `docs/THIRD_PARTY_LICENSES.md` if code is copied.

## Order (value / effort)

| # | Item | Where | Status |
|---|---|---|---|
| 1 | **Risk-tiered approval.** With `computerUse = allow`, low-risk input runs without a prompt: scroll, focus, safe keys, a click on a named non-risky element, one line typed into a named edit field. Risky names (send, delete, pay, submit, confirm, install… in en/de/ar), Enter, paste, cut, save, multi-line text, unnamed elements and screenshots still ask. Default `ask` unchanged. | `windows/policy.ts` (`lowRiskInput`), `session.ts` (approver gets the element), `computerTools.ts`, `permissionPolicy.ts` | done (tests: phase53Computer) |
| 2 | **Global Stop shortcut** Ctrl+Alt+Esc, works from any app, only while the agent controls the desktop. | `main/index.ts` | done (no automated test; needs a manual check in the app) |
| 3 | **Instant commands.** Regex grammar (scroll up/down N, page up/down, top/bottom, next tab, find, undo, redo, select all, copy, focus, `press <allowed key>`) typed in the Computer panel; ordinary actions through the same session (protected checks, verification, Stop); no model call. Refused while an agent task owns the desktop. Previous tab and zoom are not expressible by the current SendKeys mapping. | new `windows/instant.ts` | done: Computer panel input; en/ar/de; tests phase53Computer |
| 4 | **Element re-check before acting.** The UIA helper compares the element's current name and role with the inspection right before click/type and refuses with `element_changed`; the session then drops the old ids. | `uia.ts`, `session.ts` | done: helper refuses `element_changed`; live UIA test 5/5 |
| 5 | **User input wins.** Input that runs without a prompt (low-risk tier) is refused while the user used mouse or keyboard in the last second (Electron `powerMonitor.getSystemIdleTime`, our own injected input excluded for 1.5 s). Prompted actions are not affected: the user just clicked Approve. | helper + `session.ts` | done: unit tests; not exercised live |
| 6 | **Per-action timing.** Approval wait, action and verification durations (`ms`) on each history record, shown in the Computer panel history. | `session.ts`, `toolLog.ts` | done: in history and the Computer panel; no JSONL file |
| 7 | **Native UIA helper** (C#/Rust, COM with cache requests) instead of one PowerShell process per call. Freefall's `clients/windows/src/uia.rs` is the reference. | `windows/adapter.ts` | later; lower value than expected: the helper is already one long-lived process, compiled once |
| 8 | **Guide mode** (point/highlight on an overlay, never act), **local Whisper voice input** (loopback only, Arabic), **per-app notes**. | renderer + main | later |

## Delivery
Items 1–6 merged in PR #59 (`7ff098c`) and released in **0.3.5** (2026-12-16) together with the dependency fixes of PR #60. Items 7–8 are deferred: 7 needs timing data first (item 6 now records it); 8 are separate product decisions.

## Rules kept from Phase 5.2
Protected areas, password fields, target binding, approval TTL, Plan-mode refusal and Stop races are unchanged.
Low risk never overrides a protected match, and it applies only when the user chose `allow`.
