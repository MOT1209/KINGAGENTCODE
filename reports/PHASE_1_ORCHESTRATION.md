# Gate 6 — Orchestration & Model Routing

`main/core/taskPipeline.ts`: classify → TaskSpec → workspace → capabilities → permission decisions → strategy → injected AgentManager executor → output validation → report; approval gate for computer_use, cancellation, progress callback, persistent spec status transitions. `modelRouter.ts`: `routeForDomain` — domain/complexity/context/declared-capability routing over configured providers only; undeclared capabilities are treated as absent; no invented pricing; no unconfigured provider switching.
