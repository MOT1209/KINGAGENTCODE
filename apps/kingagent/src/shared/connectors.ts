// Ready-made connections to apps (Settings → MCP servers → Connections).
// Every entry is the vendor's own hosted MCP server; KingAgent only fills in the
// URL and the kind of sign-in. Tools still go through KingAgent's permissions.
import type { McpServerConfig } from "./types";

export type ConnectorAuth = "oauth" | "token" | "url";

export interface Connector {
  id: string;
  name: string;
  /** i18n key of a one-line description. */
  descKey: string;
  /** Apps reachable through it, shown as chips (Composio covers many). */
  apps?: string[];
  url: string;
  auth: ConnectorAuth;
  /** token: the header to put it in and how the value is written ({token} is replaced). */
  tokenHeader?: { name: string; template: string };
  /** Where to create the token or find the URL. */
  helpUrl?: string;
  /** Text shown inside the token/URL field. */
  placeholder?: string;
}

export const CONNECTORS: Connector[] = [
  {
    id: "github",
    name: "GitHub",
    descKey: "connectors.github",
    url: "https://api.githubcopilot.com/mcp/",
    auth: "token",
    tokenHeader: { name: "Authorization", template: "Bearer {token}" },
    helpUrl: "https://github.com/settings/personal-access-tokens/new",
    placeholder: "github_pat_…",
  },
  {
    id: "composio",
    name: "Composio",
    descKey: "connectors.composio",
    apps: ["Gmail", "Google Drive", "YouTube", "Google Calendar", "Google Sheets", "Slack", "1,000+"],
    url: "",
    auth: "url",
    helpUrl: "https://docs.composio.dev",
    placeholder: "https://…",
  },
  { id: "notion", name: "Notion", descKey: "connectors.notion", url: "https://mcp.notion.com/mcp", auth: "oauth" },
  { id: "linear", name: "Linear", descKey: "connectors.linear", url: "https://mcp.linear.app/mcp", auth: "oauth" },
  { id: "figma", name: "Figma", descKey: "connectors.figma", url: "https://mcp.figma.com/mcp", auth: "oauth" },
  { id: "canva", name: "Canva", descKey: "connectors.canva", url: "https://mcp.canva.com/mcp", auth: "oauth" },
];

/**
 * The server entry a connection card adds. OAuth connections start enabled (the
 * user signs in from the MCP panel after saving); token and URL connections start
 * disabled until their value is filled in.
 */
export function serverFromConnector(c: Connector, id: string, value = ""): McpServerConfig {
  const v = value.trim();
  const headers: Record<string, string> = {};
  if (c.auth === "token" && c.tokenHeader && v) headers[c.tokenHeader.name] = c.tokenHeader.template.replace("{token}", v);
  const url = c.auth === "url" ? v : c.url;
  return {
    id,
    name: c.name,
    transport: "http",
    command: "",
    args: [],
    url,
    ...(Object.keys(headers).length ? { headers } : {}),
    // A pasted URL (Composio) may also ask for sign-in; a token connection never does.
    oauth: c.auth !== "token",
    enabled: c.auth === "oauth" || v !== "",
    disabledTools: [],
    toolPermissions: {},
    startupTimeoutMs: 60_000,
    source: { kind: "connector", id: c.id },
  };
}
