# Gate 5 — Capability Registry

`main/core/capabilities.ts`: capability metadata (id/name/description/domain/schemas/risk/permissions/approvalPolicy/environment/availability/platforms), adapters from `ToolRegistry` and MCP/REA tool names without duplicating implementations, central `evaluateCapability` gateway: most restrictive of user mode, parent ceiling and approval policy; MCP without metadata defaults to high risk + always_ask. Metadata/classification can only restrict.
