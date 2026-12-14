# Gate 7 — UI & Settings

Composer shows live task-domain badge with secondary domains, workspace type and a correction select (`renderer/src/taskDomain.tsx`, wired in `chat.tsx`); foundation-only domains are labelled not-yet-available. Strings in EN/AR/DE (`task.*` keys); Arabic uses the existing RTL app direction. Settings: `core` section (classificationEnabled, showTaskDomain, workspaceRoots) with backward-compatible `normalizeCoreSettings` migration from 0.3.4; unknown fields tolerated; no permission expansion (tested).
