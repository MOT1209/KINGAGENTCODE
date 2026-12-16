# Phase 5.2 — Shared CapabilityRegistry Integration (Gate B)

## Problem (audit A1, A2)

There was no app-wide CapabilityRegistry instance. `ComputerService` owned a private `new CapabilityRegistry()`; the other phases' `register*Capabilities` functions ran only in tests. `fromToolRegistry` would have described `computer_observe`/`computer_act` as coding tools with file permissions.

## Change

| File | Change |
| --- | --- |
| `main/agent/toolRegistry.ts` | `BuiltinTool.capability?: ToolCapabilityMeta` (domain, risk, permissions, approval policy, platforms), passed through by `defineTool`. Type-only import of `Capability`: no import cycle. |
| `main/core/capabilities.ts` | `fromToolRegistry(registry, out = new CapabilityRegistry())`: can fill an existing registry; a tool's own `capability` metadata replaces the file-tool defaults. |
| `main/agent/builtins/computerTools.ts` | `computer_observe`: `computer_use`, risk high, `computerUse`, approval `ask` (inventory follows the setting; screenshots always ask in `decide()`), `win32`. `computer_act`: same with `always_ask`. |
| `main/windows/service.ts` | The registry is injected (new last constructor parameter, default: a private one for tests/fallback). The isolated field is gone. Existing call sites keep working. |
| `main/index.ts` | One registry at startup: `CapabilityRegistry.fromToolRegistry(BUILTIN_TOOLS)` + `registerDocumentCapabilities` + the Computer Agent's `computer.*` capabilities (via `ComputerService`). |

Research (`registerResearchCapabilities`) and data (`registerPhase4Capabilities`) need runtime facts (search MCP connected, data provider connected) that are not known at startup; they are not registered yet rather than registered with guessed availability. Recorded as a remaining limitation.

Metadata only restricts: `evaluateCapability` still takes the most restrictive of the user's mode, the parent ceiling and the policy, and `decide()` stays the authority for every call. MCP/REA adapters (`registerExternalTool`) are unchanged.

## Discovery and execution through the normal path

- The orchestrator's Computer role lists `computer_observe`/`computer_act` (`roles.ts`); a delegated agent gets them through `allowedTools`, which `executeTool` enforces.
- Test `phase52Computer › a delegated Computer Agent discovers and runs its tools through executeTool; read-only cannot act`: the full role runs select + focus through `executeTool`; the read-only role's `computer_act` is refused and nothing reaches the desktop.
- Test `phase52Computer › one registry holds the built-in tools, documents and the Computer Agent with accurate metadata`: injection (same object), metadata of both tools, `computer.*` entries, other tools keep their defaults, `evaluateCapability` cannot elevate.
- Gate D ran the tools in the packaged app through `sessions.send → AgentManager → executeTool → decide()/ApprovalBroker` (see `PHASE_5_2_WINDOWS_E2E_VALIDATION.md`).
