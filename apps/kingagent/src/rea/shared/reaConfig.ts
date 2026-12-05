// Everything KingAgent knows about REA lives under src/rea/.
import type { McpServerConfig } from "../../shared/types";

export const REA_SERVER_ID = "rea";
export const REA_PACKAGE = "rea-agents";
export const REA_VERSION = "7.0.0";

/**
 * Sentinel command: the main process replaces it with Electron's own Node
 * runtime running the bundled `rea-agents` package (see reaLauncher.ts).
 */
export const REA_BUNDLED_COMMAND = "kingagent:bundled-rea";

export function defaultReaServer(): McpServerConfig {
  return {
    id: REA_SERVER_ID,
    name: "REA — Reverse Engineer Anything",
    command: REA_BUNDLED_COMMAND,
    args: ["mcp"],
    enabled: true,
    builtin: true,
    disabledTools: [],
    toolPermissions: {},
    startupTimeoutMs: 180_000,
  };
}

/**
 * REA exposes ~270 tools. Providers without server-side tool search get this
 * entry-point subset (guidance, triage and the main analyzers) when the full
 * catalog would flood the context; REA's guidance tools point onward.
 */
export const REA_CORE_TOOLS = [
  "guided_workflows",
  "search_guidance",
  "read_guidance_section",
  "inspect_artifact",
  "extract_artifact",
  "inspect_desktop_application",
  "analyze_javascript_application",
  "trace_application_feature",
  "trace_feature",
  "binary_overview",
  "open_binary",
  "analyze_function",
  "search_procedures",
  "search_strings",
  "procedure_pseudo_code",
  "inspect_pe_imports",
  "inspect_managed_artifact",
  "inspect_android_package",
  "inspect_web_page",
  "analyze_web_bundle",
  "list_unknowns",
  "get_evidence_bundle",
];

/** Above this many MCP tools, non-Anthropic providers get the core subset. */
export const MCP_TOOL_BUDGET = 40;

export interface ReaQuickAction {
  id: string;
  label: string;
  description: string;
  /** What the user must supply. */
  target: "file" | "folder" | "url" | "text";
  prompt: (target: string) => string;
}

const EVIDENCE =
  "Use the REA MCP tools (names start with mcp__rea__). Separate observations, derivations, inferences and unknowns, cite the evidence REA returns, and say what could not be determined.";

export const REA_QUICK_ACTIONS: ReaQuickAction[] = [
  {
    id: "overview",
    label: "Analyze application",
    description: "Identify the target's format, runtime and structure.",
    target: "file",
    prompt: (t) =>
      `Analyze the application at "${t}" with REA. Identify its format, platform, runtime/framework, main modules and notable libraries, then summarize its structure. ${EVIDENCE}`,
  },
  {
    id: "electron",
    label: "Inspect Electron / JS app",
    description: "Unpack the app bundle and map its main and renderer code.",
    target: "folder",
    prompt: (t) =>
      `Use REA's JavaScript/Electron analysis on "${t}". Map the main process, preload scripts, renderer entry points, IPC channels and the most important features. ${EVIDENCE}`,
  },
  {
    id: "feature",
    label: "Explain a feature",
    description: "Trace how one feature or UI behavior works.",
    target: "text",
    prompt: (t) =>
      `Investigate how this feature works: ${t}. Use REA to locate the code paths, UI handlers and data flow behind it, then explain the workflow step by step. ${EVIDENCE}`,
  },
  {
    id: "website",
    label: "Analyze a website",
    description: "Inspect a site's bundles, routes and network behavior.",
    target: "url",
    prompt: (t) =>
      `Use REA to analyze the website ${t}: its JavaScript bundles, frameworks, routes, API calls and notable behaviors. Only analyze software you are authorized to examine. ${EVIDENCE}`,
  },
  {
    id: "reimplement",
    label: "Reimplement in my project",
    description: "Turn findings into a plan for the open workspace.",
    target: "text",
    prompt: (t) =>
      `Using REA findings about ${t}, produce an implementation plan for an independent version of the same behavior in the current workspace. Do not copy proprietary code or assets; describe behavior and design your own implementation. ${EVIDENCE}`,
  },
];

export const REA_USAGE_NOTE =
  "REA is for lawful research, education, interoperability, preservation, and analysis of software you own or are authorized to examine.";
