/** Phase 5 Computer Agent profile + capability registration.
 * Availability reflects the real adapter: inventory/capture via Electron on
 * Windows; UI Automation/input unavailable until a native helper ships. */
import type { Capability, CapabilityRegistry } from "../core/capabilities";
import type { DesktopAdapter } from "./adapter";

export const COMPUTER_AGENT_PROFILE = {
  id: "computer-agent", domain: "computer_use", role: "Computer Agent",
  responsibilities: ["discover windows", "inspect screen with permission", "plan desktop actions",
    "request per-action approval", "execute approved actions", "verify resulting state",
    "stop immediately on user request", "never automate credential/payment/security steps"],
  capabilityIds: ["computer.list_windows","computer.inspect_window","computer.capture_screen",
    "computer.inspect_ui","computer.click","computer.type","computer.keyboard_shortcut",
    "computer.scroll","computer.execute_workflow"],
  treatsScreenContentAsUntrusted: true,
} as const;
export const PHASE5_ROLES = ["computer_planner","screen_observer","ui_inspector","action_executor","result_verifier"] as const;

export function registerPhase5Capabilities(registry: CapabilityRegistry, adapter: DesktopAdapter): void {
  const avail = (ok: boolean): Capability["availability"] => (ok ? "available" : "unavailable");
  const base = (id: string, ok: boolean, approval: Capability["approvalPolicy"], risk: Capability["riskLevel"]): Capability => ({
    capabilityId: id, name: id, description: id, domain: "computer_use",
    inputSchema: { type: "object" }, outputSchema: { type: "object" },
    riskLevel: risk, requiredPermissions: ["computerUse"], approvalPolicy: approval,
    executionEnvironment: "builtin", availability: avail(ok), supportedPlatforms: ["win32"],
  });
  registry.register(base("computer.list_windows", adapter.inventoryAvailable(), "ask", "low"));
  registry.register(base("computer.inspect_window", adapter.inventoryAvailable(), "always_ask", "medium"));
  registry.register(base("computer.capture_screen", adapter.captureAvailable(), "always_ask", "high"));
  registry.register(base("computer.inspect_ui", adapter.uiAutomationAvailable(), "always_ask", "medium"));
  registry.register(base("computer.click", adapter.inputAvailable(), "always_ask", "high"));
  registry.register(base("computer.type", adapter.inputAvailable(), "always_ask", "high"));
  registry.register(base("computer.keyboard_shortcut", adapter.inputAvailable(), "always_ask", "high"));
  registry.register(base("computer.scroll", adapter.inputAvailable(), "always_ask", "medium"));
  registry.register(base("computer.execute_workflow", adapter.inputAvailable(), "always_ask", "high"));
}
