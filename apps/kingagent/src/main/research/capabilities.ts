import type { Capability, CapabilityRegistry } from "../core/capabilities";

const cap = (partial: Partial<Capability> & Pick<Capability, "capabilityId" | "domain" | "riskLevel" | "approvalPolicy">): Capability => ({
  name: partial.capabilityId, description: partial.capabilityId,
  inputSchema: { type: "object" }, outputSchema: { type: "object" },
  requiredPermissions: ["readFiles"], executionEnvironment: "builtin",
  availability: "available", supportedPlatforms: ["win32", "darwin", "linux"],
  ...partial,
});
/** Register Phase 2 capabilities with honest availability. */
export function registerResearchCapabilities(registry: CapabilityRegistry, opts: { searchAvailable: boolean }): void {
  const searchAvailability = opts.searchAvailable ? "available" : "unavailable";
  for (const c of [
    cap({ capabilityId: "research.search", domain: "research", riskLevel: "medium", approvalPolicy: "ask", availability: searchAvailability, requiredPermissions: ["mcpTools"] }),
    cap({ capabilityId: "research.plan", domain: "research", riskLevel: "low", approvalPolicy: "never" }),
    cap({ capabilityId: "research.extract", domain: "research", riskLevel: "low", approvalPolicy: "never" }),
    cap({ capabilityId: "research.compare", domain: "research", riskLevel: "low", approvalPolicy: "never" }),
    cap({ capabilityId: "research.verify", domain: "research", riskLevel: "low", approvalPolicy: "never" }),
    cap({ capabilityId: "research.report", domain: "research", riskLevel: "low", approvalPolicy: "never" }),
    cap({ capabilityId: "browser.open", domain: "browser", riskLevel: "medium", approvalPolicy: "ask", requiredPermissions: ["mcpTools"] }),
    cap({ capabilityId: "browser.navigate", domain: "browser", riskLevel: "medium", approvalPolicy: "ask", requiredPermissions: ["mcpTools"] }),
    cap({ capabilityId: "browser.read", domain: "browser", riskLevel: "low", approvalPolicy: "never" }),
    cap({ capabilityId: "browser.extract", domain: "browser", riskLevel: "low", approvalPolicy: "never" }),
    cap({ capabilityId: "browser.screenshot", domain: "browser", riskLevel: "medium", approvalPolicy: "always_ask" }),
    cap({ capabilityId: "browser.download", domain: "browser", riskLevel: "high", approvalPolicy: "always_ask", requiredPermissions: ["writeFiles"] }),
  ]) registry.register(c);
}

export type ResearchRole = "planner" | "discovery" | "technical" | "evidence" | "fact_checker" | "writer";
/** Roles scale with complexity; subagents inherit the parent ceiling via the
 * existing permission gateway, so roles never widen authority. */
export function researchRoles(complexity: "low" | "medium" | "high"): ResearchRole[] {
  if (complexity === "low") return ["planner", "writer"];
  if (complexity === "medium") return ["planner", "discovery", "evidence", "writer"];
  return ["planner", "discovery", "technical", "evidence", "fact_checker", "writer"];
}
