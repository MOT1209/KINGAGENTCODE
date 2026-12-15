/** Phase 4 Data & Productivity agent profiles + capability registration.
 * Profiles never grant permissions; parent ceiling remains authority. */
import type { Capability, CapabilityRegistry } from "../core/capabilities";
import { sqliteAvailable } from "./ingest";

export interface Phase4Profile {
  id: string; domain: "data" | "productivity"; role: string;
  responsibilities: string[]; capabilityIds: string[]; treatsExternalContentAsUntrusted: boolean;
}
export const DATA_AGENT_PROFILE: Phase4Profile = {
  id: "data-agent", domain: "data", role: "Data Agent",
  responsibilities: ["inspect datasets", "typed transformations", "statistics from computed results",
    "charts from actual values", "export results", "explain findings without inventing numbers"],
  capabilityIds: ["data.inspect", "data.profile", "data.filter", "data.sort", "data.aggregate",
    "data.join", "data.clean", "data.compare", "data.visualize", "data.export"],
  treatsExternalContentAsUntrusted: true,
};
export const PRODUCTIVITY_AGENT_PROFILE: Phase4Profile = {
  id: "productivity-agent", domain: "productivity", role: "Productivity Agent",
  responsibilities: ["draft emails", "summarize conversations", "prepare calendar events",
    "find available slots", "preview external actions", "execute only approved actions"],
  capabilityIds: ["productivity.search", "productivity.summarize", "productivity.plan",
    "productivity.preview", "email.search", "email.read", "email.draft", "email.send",
    "calendar.search", "calendar.read", "calendar.availability", "calendar.create",
    "calendar.update", "calendar.cancel"],
  treatsExternalContentAsUntrusted: true,
};
export const PHASE4_ROLES = ["data_planner", "data_analyst", "data_validator", "chart_specialist",
  "productivity_planner", "email_assistant", "calendar_assistant", "action_verifier"] as const;
export function phase4Roles(complexity: "low" | "medium" | "high"): string[] {
  if (complexity === "low") return ["data_analyst"];
  if (complexity === "medium") return ["data_planner", "data_analyst", "data_validator"];
  return [...PHASE4_ROLES];
}
const cap = (partial: Partial<Capability> & Pick<Capability, "capabilityId" | "riskLevel" | "approvalPolicy">): Capability => ({
  name: partial.capabilityId, description: partial.capabilityId, domain: "data_analysis",
  inputSchema: { type: "object" }, outputSchema: { type: "object" },
  requiredPermissions: ["readFiles"], executionEnvironment: "builtin",
  availability: "available", supportedPlatforms: ["win32", "darwin", "linux"],
  ...partial,
});
/** Only implemented capabilities; external writes always ask; provider
 * reads are unavailable until a provider is connected and live-verified. */
export function registerPhase4Capabilities(registry: CapabilityRegistry,
  opts: { providerConnected?: boolean } = {}): void {
  const providerAvail = opts.providerConnected ? "available" : "unavailable";
  for (const c of [
    ...DATA_AGENT_PROFILE.capabilityIds.map((id) => cap({
      capabilityId: id, riskLevel: id === "data.export" ? "medium" : "low",
      approvalPolicy: id === "data.export" ? "ask" : "never",
      requiredPermissions: id === "data.export" ? ["writeFiles"] : ["readFiles"],
      ...(id === "data.inspect" && !sqliteAvailable() ? {} : {}),
    })),
    cap({ capabilityId: "productivity.summarize", domain: "automation", riskLevel: "low", approvalPolicy: "never" }),
    cap({ capabilityId: "productivity.plan", domain: "automation", riskLevel: "low", approvalPolicy: "never" }),
    cap({ capabilityId: "productivity.preview", domain: "automation", riskLevel: "low", approvalPolicy: "never" }),
    cap({ capabilityId: "productivity.search", domain: "automation", riskLevel: "low", approvalPolicy: "never", availability: providerAvail }),
    cap({ capabilityId: "email.search", domain: "automation", riskLevel: "low", approvalPolicy: "never", availability: providerAvail }),
    cap({ capabilityId: "email.read", domain: "automation", riskLevel: "low", approvalPolicy: "never", availability: providerAvail }),
    cap({ capabilityId: "email.draft", domain: "automation", riskLevel: "medium", approvalPolicy: "ask", availability: providerAvail }),
    cap({ capabilityId: "email.send", domain: "automation", riskLevel: "high", approvalPolicy: "always_ask", availability: providerAvail }),
    cap({ capabilityId: "calendar.search", domain: "automation", riskLevel: "low", approvalPolicy: "never", availability: providerAvail }),
    cap({ capabilityId: "calendar.read", domain: "automation", riskLevel: "low", approvalPolicy: "never", availability: providerAvail }),
    cap({ capabilityId: "calendar.availability", domain: "automation", riskLevel: "low", approvalPolicy: "never" }),
    cap({ capabilityId: "calendar.create", domain: "automation", riskLevel: "medium", approvalPolicy: "always_ask", availability: providerAvail }),
    cap({ capabilityId: "calendar.update", domain: "automation", riskLevel: "medium", approvalPolicy: "always_ask", availability: providerAvail }),
    cap({ capabilityId: "calendar.cancel", domain: "automation", riskLevel: "high", approvalPolicy: "always_ask", availability: providerAvail }),
  ]) registry.register(c);
}
