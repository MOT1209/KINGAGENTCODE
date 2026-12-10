# File intelligence (Gate 4O)

How KingAgent identifies files and decides what it can do with them. Support per format: [FILE_FORMAT_SUPPORT_MATRIX.md](FILE_FORMAT_SUPPORT_MATRIX.md).

## Layers

```
agent tool  inspect_file            (src/main/agent/builtins/fileTools.ts)
   │  permission gate: read rule; credential files always ask
   ▼
inspectFile(root, path)             (src/main/files/inspect.ts)
   │  workspace confinement (pathGuard), bounded read: first + last 64 KB, or whole file ≤ 2 MB
   ▼
detectFileType(head, name)          (src/main/files/detect.ts)    signature bytes → extension → content
   ▼
handlerFor(type)                    (src/main/files/handlers.ts)  capabilities, limitations, metadata
```

- **Detection** is pure and dependency-free. Signature bytes decide; the extension refines containers (ZIP → DOCX/XLSX/PPTX/ODF, OLE2 → DOC/XLS/PPT) or names text formats. `detectedBy` records which evidence was used, and `extensionMismatch` flags a misleading name.
- **Handlers** declare five capabilities — `read`, `visualPreview`, `edit`, `convert`, `validate` — each `available` or `unavailable` with a note. A capability is `available` only when a tool implements it in this build; tests enforce that PDF, Office and image reading are not declared available before they exist.
- **Adding a format** means adding (or extending) one entry in `HANDLERS`. Nothing else changes.

## Built-in tool registry

Since Gate 4O every built-in tool is one definition (`defineTool`) in `src/main/agent/builtins/*`: spec, zod schema, `read`/`write` access, optional Plan-mode spec or refusal, and a handler. `src/main/agent/tools.ts` owns execution: schema validation, the single permission gate (`gate()` → `permissionPolicy.decide()`), the activity log and output truncation. Handlers receive gate helpers (`gate`, `gateRead`, `proposeWrite`) instead of calling the policy themselves, so every operation still passes through one place, and a tool module never imports `tools.ts` at runtime.

The read/write role lists of the multi-agent system (`orchestrator/roles.ts`) are checked against the registry by `tests/toolRegistry.test.ts`.

## Not yet implemented

PDF and Office content, archive listing, image input to models, OCR, previews, binary editing with working copies and backups. Their order and the dependencies they need: [GATE4O_DEPENDENCY_DECISION.md](archive/GATE4O_DEPENDENCY_DECISION.md) and §11 of [GATE4O_AGENT_TOOLS_AUDIT.md](archive/GATE4O_AGENT_TOOLS_AUDIT.md).
