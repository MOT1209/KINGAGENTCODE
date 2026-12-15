# Phase 3 Document Agent

Baseline main 8208e43. No REA changes, no version change (0.3.4). Windows/packaged app NOT VERIFIED locally; Windows CI is the deciding check.

Profile `document-agent`; safe editing in `main/documents/editing.ts`: PathGuard workspace roots, isolated working copy under `.kingagent-documents/<uuid>`, preview change summary (added/removed lines, warnings, injection flag), approval before promotion (`document.promote` always_ask), atomic rename promotion, backup + rollback, collision-safe naming, temp cleanup. Original unchanged pre-approval and rejected edits not promoted (tested). Document Workspace UI `renderer/src/documents.tsx` ar RTL/en/de via i18n keys.
