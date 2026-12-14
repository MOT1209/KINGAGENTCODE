# Gate 1 — Architecture Mapping

Existing components reused: `AgentManager` (execution), `Orchestrator`+`TaskGraph`+`RequestScheduler` (multi-agent), `ModelRouter`, `ToolRegistry`+`permissionPolicy`+`ApprovalBroker`, `pathGuard`, MCP manager/OAuth/registry, REA launcher, `SettingsStore` (DPAPI secrets), `SessionStore`, remote pairing/scopes. New Phase 1 layer sits above them: `shared/task.ts`, `shared/classifier.ts`, `main/core/{capabilities,workspaces,taskPipeline}.ts`. No competing engine; pipeline executor is an adapter interface over AgentManager.
