# Gate 4 — Prompt & Workspace

`systemPrompt.ts`: domain blocks + capability list appended only for non-coding domains; coding prompt byte-identical to before (tested). `main/core/workspaces.ts`: `WorkspaceManager` over existing PathGuard — typed roots (code/document/data/research/artifact/general), configurable, symlink-safe canonicalization, sensitive-root refusal (.ssh/.aws/.gnupg/AppData/Windows/System32), clear outside-workspace errors.
