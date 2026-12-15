# Phase 3 Research Agent

Baseline main 8208e43. No REA changes, no version change (0.3.4). Windows/packaged app NOT VERIFIED locally; Windows CI is the deciding check.

Profile `research-agent` in `main/documents/agents.ts` on existing registry/orchestrator abstractions; responsibilities plan/collect/compare/contradictions/verified-vs-uncertain/handoff. Roles scale by complexity (`phase3Roles`): low 2, medium 4, high 6 (planner, source researcher, evidence analyst, fact checker, document writer, validator). Parent permission ceiling via existing gateway; external content untrusted. Citations resolve to Phase 2 source records or are rejected (tested).
