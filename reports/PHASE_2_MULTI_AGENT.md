# Phase 2 Multi-Agent Research
researchRoles(complexity): low=planner+writer, medium=+discovery+evidence, high=+technical+fact_checker. Roles run through existing Orchestrator/AgentManager; subagents inherit parent permission ceiling via evaluateCapability (tested: deny ceiling wins). Source attribution preserved in findings; contradictions reported; cancellation via AbortSignal in runResearch.
