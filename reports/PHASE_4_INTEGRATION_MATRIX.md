# Phase 4 Integration Matrix
| Provider | Auth | Scopes | Operations | Read/Write | Verification |
|---|---|---|---|---|---|
| Gmail | oauth-client (MCP) | gmail.readonly + gmail.compose | search/read/draft | read-write | NOT_LIVE_VERIFIED |
| Google Drive | oauth-client (MCP) | drive.readonly + drive.file | search/read | read-write | NOT_LIVE_VERIFIED |
| Google Calendar | oauth-client (MCP) | calendar (see connectors.ts) | search/read/create | read-write | NOT_LIVE_VERIFIED |
| Slack | oauth-client (MCP) | provider-managed | search/read | unknown | NOT_LIVE_VERIFIED |
| Notion | oauth (MCP) | provider-managed | search/read | unknown | NOT_LIVE_VERIFIED |
| GitHub | oauth/token (MCP) | provider-managed | search/read | unknown | NOT_LIVE_VERIFIED |
No provider was live-tested in Phase 4; none is marked LIVE_VERIFIED. Provider capabilities register as unavailable until connected.
