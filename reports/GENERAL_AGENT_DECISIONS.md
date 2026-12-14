# KINGAGENT — Architectural Decisions for the General-Purpose Transformation (Phase 0)

Baseline: `main` at `535004f`, version `0.3.4`. Each decision records the recommendation, rationale grounded in existing code, and alternatives rejected. These are recommendations awaiting user approval; Phase 1 does not start without it.

## D1. How should `AgentManager` evolve?
**Decision:** Keep `AgentManager` (`main/agent/manager.ts`) as the single execution loop for all domains; add `TaskSpec` input, domain prompt blocks, registry-filtered tools, and post-loop verification hooks additively.
**Rationale:** The loop already handles streaming, sequential tool execution with approvals, cancellation, persistence, usage, trimming, and child sessions with permission ceilings (`createChild`/`effective`). Duplicating it per domain would fork the security-critical path.
**Rejected:** Separate agent engines per domain (policy drift, duplicated provider handling); rewriting the loop around a framework (loses tested behavior).

## D2. Extend or separate the Orchestrator?
**Decision:** Extend the existing `Orchestrator` (`main/orchestrator/`). Generalize task nodes to carry `TaskSpec` + artifacts; keep hierarchy, task graph, scheduler, router, run store, dashboard. Git worktree/integration becomes the coding isolation/promotion strategy among several.
**Rationale:** Recovery, permission ceiling, locks, and honest reporting are domain-neutral already; only worktrees/merge/file-ownership are coding-specific.
**Rejected:** A second general-purpose orchestrator (two schedulers/ceilings to keep consistent); removing multi-agent until later (it is the delegation foundation).

## D3. How are general-purpose task types represented?
**Decision:** Add `TaskDomain` + `TaskSpec` (goal, domain, inputs, artifacts, verification, permission profile, budget) in `shared/agents.ts` beside existing `TASK_KINDS`; kinds remain fine-grained, domains route prompts/tools/policy. Workspace root becomes per-task (repo/documents/artifact folder) through existing `resolveInWorkspace`.
**Rationale:** Minimal schema growth; existing kinds/roles keep working; classification output is inspectable data.
**Rejected:** Free-text task typing interpreted by the model (unverifiable, policy cannot key on it); replacing kinds outright (breaks router/roles/tests).

## D4. How are specialized agent roles registered?
**Decision:** Roles stay data (`RoleProfile` in `orchestrator/roles.ts`), extended with domain, tool allowlist (built-ins + named MCP servers/tools), model tier, permission profile. Built-in roles ship in code; user roles are validated data files loaded like custom commands (`attachments.ts` pattern). Unknown roles keep today's safe standard/read-only profile; MCP/computer tools are never granted by default.
**Rationale:** Matches existing least-privilege design; role tools are offered and enforced.
**Rejected:** Roles as code classes/plugins (arbitrary code execution surface); model-invented roles with self-granted tools.

## D5. How are task/tool capabilities declared?
**Decision:** Extend `BuiltinTool` (`toolRegistry.ts`) with capability metadata (domains, side-effect class, data sensitivity, reversibility, approval requirement), enforced at the existing single gate in `tools.ts`. MCP tools get per-server/tool capability records in settings, defaulting most-restrictive; server hints are advisory only. File capabilities keep the `handlers.ts` honesty rule (available only when implemented + tested).
**Rationale:** One enforcement point already exists; metadata makes policy/routing/UI consistent across built-in, MCP, REA, browser, windows, document, and data tools.
**Rejected:** Per-family permission systems; trusting MCP server annotations as policy.

## D6. How do browser and computer tools integrate?
**Decision:** As ordinary tool families through `defineTool` + gate, in new main-process subsystems (`main/research/`, later `main/windows/`). Browser runs in an isolated Electron partition (no preload/Node, downloads denied, form/login default-deny) with source records for citations. Computer control is layered (inventory → screenshot/vision → UIA → input), `system` side-effect, always-approve initially, per-app allowlist, global stop.
**Rationale:** Reuses approvals, audit, cancellation; containment by construction.
**Rejected:** Driving the user's real browser profile by default (session/credential exposure); shelling out to arbitrary automation scripts via `run_command` (unscoped, unaudited); building computer control before policy foundations.

## D7. How does document editing fit the file architecture?
**Decision:** Readers stay untouched; writers are added beside them (`main/files/write/`) behind the same detection/capability declarations. Edits happen on working copies with backup, preview/diff, approval, then validated promotion; creation starts from structured specs. OCR is an isolated worker step.
**Rationale:** The read side is strong and worker-isolated; capability flags already prevent claiming unimplemented edit/convert/validate.
**Rejected:** In-place binary editing by the model via shell tools; adopting a heavy office suite dependency without license/size review.

## D8. How is memory persisted and searched?
**Decision:** Four separate stores — temporary context, session history (existing), project memory, persistent user memory — in `main/memory/`, local-first. Memory writes are visible, gated tool calls with provenance; everything is inspectable/correctable/deletable; project boundaries enforced. Document indexing reuses readers; vector search optional and only after an embedding-transport decision (embedding models are currently unusable in catalogs).
**Rationale:** Prevents silent learning and cross-project leakage; matches existing local-secrets posture.
**Rejected:** Cloud memory by default; automatic memory extraction from external content; one undifferentiated vector store for everything.

## D9. How does model routing handle domains? (HYBRID)
**Decision:** Manual selection stays authoritative; automatic routing recommends or, only if enabled, selects among configured + verified models. Extend `ModelRouter` to capability matching (tools/vision/audio/context/latency/cost evidence/availability/user hints) over existing `fast`/`balanced`/`strong` tiers and fallbacks. Pricing stays evidence-based (Unknown default, never name-inferred); unverified models routable only when user-pinned.
**Rationale:** Router, scheduler, discovery tests, and pricing classes already exist; this adds inputs, not a new system.
**Rejected:** Fully automatic routing overriding the user; name-based free/capability guessing (explicitly against project rules); per-domain provider stacks.

## D10. How do permissions work across agents and integrations? (SUPERVISED)
**Decision:** One deterministic policy engine (`permissionPolicy.decide`) extended with side-effect classes and scopes (domain, integration, device, agent ceiling). Always-approve: external send/publish, financial, important deletion, installs, system settings, sharing private data, uploads, external account changes, computer input. Auto may auto-run only none/read and narrow allowlisted workspace writes. Approvals show real-world previews, are single-action, audit-logged, cancellable, with recovery (checkpoints/backups/undo where possible).
**Rationale:** Extends the proven model (modes, ceilings, remote scopes) instead of inventing a parallel one; the model never judges its own safety.
**Rejected:** Model-based risk classification; "always allow" remembered approvals without explicit settings; per-integration bespoke dialogs bypassing the broker.

## D11. How do future web/mobile clients reuse the desktop backend?
**Decision:** Desktop main process remains the backend (providers, tools, permissions, memory, secrets). Clients connect through the existing remote model (`main/remote/`: pairing, device scopes, fixed RPC allowlist, audit) expanded method-by-method. No client receives secrets or direct tool access.
**Rationale:** The phone remote already proves the pattern with least-privilege scopes.
**Rejected:** Cloud-hosted agent backend (secrets/data leave the machine, contradicts local-first posture); exposing IPC wholesale to clients.

## Cross-cutting decisions
- **No rewrite, REA unmodified, providers preserved** — transformation is additive on `AgentManager` + `ToolRegistry` + `Orchestrator` + MCP.
- **Verification honesty** — implemented/configured/authenticated/live-verified are distinct states everywhere (integrations, providers, tests); NOT VERIFIED is a first-class label, as in this audit's validation record.
- **Documentation corrections** listed in the capability matrix should land with PR #40's refresh or immediately after, verified against code — not copied from either stale docs or unverified claims.
