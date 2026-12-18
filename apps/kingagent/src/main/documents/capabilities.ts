import type { Capability, CapabilityRegistry } from "../core/capabilities";
import { OCR_ENGINE_AVAILABLE } from "./ocr";

const cap = (partial: Partial<Capability> & Pick<Capability, "capabilityId" | "riskLevel" | "approvalPolicy">): Capability => ({
  name: partial.capabilityId, description: partial.capabilityId, domain: "documents",
  inputSchema: { type: "object" }, outputSchema: { type: "object" },
  requiredPermissions: ["readFiles"], executionEnvironment: "builtin",
  availability: "available", supportedPlatforms: ["win32", "darwin", "linux"],
  ...partial,
});
/** Register Phase 3 document capabilities with honest availability. Only reading is exposed to the agent
 * (`read_document`, `inspect_file`); the others have code in `documents/` but no tool or IPC yet (Phase 6 audit). */
export function registerDocumentCapabilities(registry: CapabilityRegistry): void {
  const noExecutor = { availability: "foundation_only" } as const;
  for (const c of [
    cap({ capabilityId: "document.read", riskLevel: "low", approvalPolicy: "never" }),
    cap({ capabilityId: "document.create", riskLevel: "medium", approvalPolicy: "ask", requiredPermissions: ["writeFiles"], ...noExecutor }),
    cap({ capabilityId: "document.edit", riskLevel: "medium", approvalPolicy: "ask", requiredPermissions: ["writeFiles"], ...noExecutor }),
    cap({ capabilityId: "document.preview", riskLevel: "low", approvalPolicy: "never", ...noExecutor }),
    cap({ capabilityId: "document.convert", riskLevel: "medium", approvalPolicy: "ask", requiredPermissions: ["writeFiles"], ...noExecutor }),
    cap({ capabilityId: "document.validate", riskLevel: "low", approvalPolicy: "never", ...noExecutor }),
    cap({ capabilityId: "document.promote", riskLevel: "high", approvalPolicy: "always_ask", requiredPermissions: ["writeFiles"], ...noExecutor }),
    cap({ capabilityId: "document.ocr.detect", riskLevel: "low", approvalPolicy: "never", ...noExecutor }),
    cap({ capabilityId: "document.ocr.extract", riskLevel: "medium", approvalPolicy: "ask",
      availability: OCR_ENGINE_AVAILABLE ? "available" : "unavailable" }),
  ]) registry.register(c);
}
