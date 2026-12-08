// Ready-made integrations (Settings → MCP servers → Integrations).
// Every entry is the vendor's own hosted MCP server; KingAgent only fills in the
// URL and the kind of sign-in. Tools still go through KingAgent's permissions.
import type { McpServerConfig } from "./types";

/**
 * oauth:        one click; the server registers KingAgent itself (dynamic client registration).
 * oauth-client: the provider has no dynamic registration (Google, Slack): the user pastes the
 *               client ID (and secret) of an OAuth app they created with the provider.
 * token:        a personal token sent in a header.
 * url:          the user's own MCP URL (Composio).
 */
export type ConnectorAuth = "oauth" | "oauth-client" | "token" | "url";

export type ConnectorCategory = "popular" | "developer" | "design" | "automation";

export interface Connector {
  id: string;
  name: string;
  /** i18n key of a one-line description. */
  descKey: string;
  categories: ConnectorCategory[];
  /** Monogram and tile colour for the icon (no vendor artwork is shipped). */
  mark: string;
  tint: string;
  /** Apps reachable through it, shown as chips (Composio covers many). */
  apps?: string[];
  url: string;
  auth: ConnectorAuth;
  /** token: the header to put it in and how the value is written ({token} is replaced). */
  tokenHeader?: { name: string; template: string };
  /** oauth-client: scopes to request, and a fixed redirect port when the provider needs the exact URL registered. */
  scope?: string;
  callbackPort?: number;
  /** Where to create the token, the OAuth client, or find the URL. */
  helpUrl?: string;
  /** i18n key of a setup hint shown in the expanded row. */
  hintKey?: string;
  placeholder?: string;
}

const GOOGLE_HELP = "https://developers.google.com/workspace/guides/configure-mcp-servers";

export const CONNECTORS: Connector[] = [
  {
    id: "gmail",
    name: "Gmail",
    descKey: "connectors.gmail",
    categories: ["popular"],
    mark: "M",
    tint: "#EA4335",
    url: "https://gmailmcp.googleapis.com/mcp/v1",
    auth: "oauth-client",
    scope: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose",
    helpUrl: GOOGLE_HELP,
    hintKey: "connectors.hint.google",
  },
  {
    id: "google-drive",
    name: "Google Drive",
    descKey: "connectors.drive",
    categories: ["popular"],
    mark: "D",
    tint: "#1FA463",
    url: "https://drivemcp.googleapis.com/mcp/v1",
    auth: "oauth-client",
    scope: "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file",
    helpUrl: GOOGLE_HELP,
    hintKey: "connectors.hint.google",
  },
  {
    id: "google-calendar",
    name: "Google Calendar",
    descKey: "connectors.calendar",
    categories: ["popular"],
    mark: "31",
    tint: "#4285F4",
    url: "https://calendarmcp.googleapis.com/mcp/v1",
    auth: "oauth-client",
    scope:
      "https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.freebusy https://www.googleapis.com/auth/calendar.events",
    helpUrl: GOOGLE_HELP,
    hintKey: "connectors.hint.google",
  },
  {
    id: "slack",
    name: "Slack",
    descKey: "connectors.slack",
    categories: ["popular"],
    mark: "S",
    tint: "#611F69",
    url: "https://mcp.slack.com/mcp",
    auth: "oauth-client",
    callbackPort: 3118,
    helpUrl: "https://docs.slack.dev/ai/slack-mcp-server/",
    hintKey: "connectors.hint.slack",
  },
  { id: "notion", name: "Notion", descKey: "connectors.notion", categories: ["popular"], mark: "N", tint: "#37352F", url: "https://mcp.notion.com/mcp", auth: "oauth" },
  { id: "linear", name: "Linear", descKey: "connectors.linear", categories: ["popular", "developer"], mark: "L", tint: "#5E6AD2", url: "https://mcp.linear.app/mcp", auth: "oauth" },
  {
    id: "github",
    name: "GitHub",
    descKey: "connectors.github",
    categories: ["developer"],
    mark: "GH",
    tint: "#24292F",
    url: "https://api.githubcopilot.com/mcp/",
    auth: "token",
    tokenHeader: { name: "Authorization", template: "Bearer {token}" },
    helpUrl: "https://github.com/settings/personal-access-tokens/new",
    placeholder: "github_pat_…",
  },
  { id: "sentry", name: "Sentry", descKey: "connectors.sentry", categories: ["developer"], mark: "S", tint: "#362D59", url: "https://mcp.sentry.dev/mcp", auth: "oauth" },
  { id: "supabase", name: "Supabase", descKey: "connectors.supabase", categories: ["developer"], mark: "S", tint: "#3ECF8E", url: "https://mcp.supabase.com/mcp", auth: "oauth" },
  { id: "vercel", name: "Vercel", descKey: "connectors.vercel", categories: ["developer"], mark: "▲", tint: "#000000", url: "https://mcp.vercel.com/", auth: "oauth" },
  {
    id: "posthog",
    name: "PostHog",
    descKey: "connectors.posthog",
    categories: ["developer"],
    mark: "P",
    tint: "#F54E00",
    url: "https://mcp.posthog.com/mcp",
    auth: "token",
    tokenHeader: { name: "Authorization", template: "Bearer {token}" },
    helpUrl: "https://app.posthog.com/settings/user-api-keys",
    placeholder: "phx_…",
  },
  { id: "gitlab", name: "GitLab", descKey: "connectors.gitlab", categories: ["developer"], mark: "GL", tint: "#FC6D26", url: "https://gitlab.com/api/v4/mcp", auth: "oauth" },
  { id: "figma", name: "Figma", descKey: "connectors.figma", categories: ["design"], mark: "F", tint: "#A259FF", url: "https://mcp.figma.com/mcp", auth: "oauth" },
  { id: "canva", name: "Canva", descKey: "connectors.canva", categories: ["design"], mark: "C", tint: "#00C4CC", url: "https://mcp.canva.com/mcp", auth: "oauth" },
  {
    id: "composio",
    name: "Composio",
    descKey: "connectors.composio",
    categories: ["automation"],
    mark: "Co",
    tint: "#6D28D9",
    apps: ["Gmail", "Google Drive", "YouTube", "Google Calendar", "Google Sheets", "Slack", "1,000+"],
    url: "",
    auth: "url",
    helpUrl: "https://docs.composio.dev",
    placeholder: "https://…",
  },
];

export const CONNECTOR_CATEGORIES: ConnectorCategory[] = ["popular", "developer", "design", "automation"];

/** What the user typed in an expanded row. */
export interface ConnectorInput {
  token?: string;
  url?: string;
  clientId?: string;
  clientSecret?: string;
}

/** True when the row has what this connector needs to be added. */
export function connectorReady(c: Connector, v: ConnectorInput): boolean {
  if (c.auth === "token") return !!v.token?.trim();
  if (c.auth === "url") return !!v.url?.trim();
  if (c.auth === "oauth-client") return !!v.clientId?.trim();
  return true;
}

/**
 * The server entry an integration adds. It starts enabled once it has what it
 * needs; OAuth integrations sign in from the MCP panel after saving.
 */
export function serverFromConnector(c: Connector, id: string, v: ConnectorInput = {}): McpServerConfig {
  const token = v.token?.trim() ?? "";
  const headers: Record<string, string> = {};
  if (c.auth === "token" && c.tokenHeader && token) headers[c.tokenHeader.name] = c.tokenHeader.template.replace("{token}", token);
  const server: McpServerConfig = {
    id,
    name: c.name,
    transport: "http",
    command: "",
    args: [],
    url: c.auth === "url" ? (v.url?.trim() ?? "") : c.url,
    ...(Object.keys(headers).length ? { headers } : {}),
    // A pasted URL (Composio) may also ask for sign-in; a token integration never does.
    oauth: c.auth !== "token",
    enabled: connectorReady(c, v),
    disabledTools: [],
    toolPermissions: {},
    startupTimeoutMs: 60_000,
    source: { kind: "connector", id: c.id },
  };
  if (c.auth === "oauth-client") {
    if (v.clientId?.trim()) server.oauthClientId = v.clientId.trim();
    if (v.clientSecret?.trim()) server.oauthClientSecret = v.clientSecret.trim();
    if (c.scope) server.oauthScope = c.scope;
    if (c.callbackPort) server.oauthCallbackPort = c.callbackPort;
  }
  return server;
}
