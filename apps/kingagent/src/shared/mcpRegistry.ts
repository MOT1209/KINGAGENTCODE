// MCP Registry (registry.modelcontextprotocol.io, API v0.1): the subset of its
// server.json format KingAgent reads, and how an entry becomes a server config.
// Everything here is pure so the UI and tests share it; the main process fetches.
import type { McpServerConfig } from "./types";

export const DEFAULT_MCP_REGISTRY_URL = "https://registry.modelcontextprotocol.io";

export interface RegistryInput {
  name?: string;
  description?: string;
  isRequired?: boolean;
  isSecret?: boolean;
  default?: string;
  value?: string;
  /** Arguments: "positional" or "named". */
  type?: string;
  valueHint?: string;
}

export interface RegistryPackage {
  registryType?: string;
  identifier?: string;
  version?: string;
  runtimeHint?: string;
  transport?: { type?: string };
  runtimeArguments?: RegistryInput[];
  packageArguments?: RegistryInput[];
  environmentVariables?: RegistryInput[];
}

export interface RegistryRemote {
  type?: string;
  url?: string;
  headers?: RegistryInput[];
}

export interface RegistryServer {
  name: string;
  title?: string;
  description?: string;
  version?: string;
  websiteUrl?: string;
  repository?: { url?: string; source?: string };
  packages?: RegistryPackage[];
  remotes?: RegistryRemote[];
}

/** One search result as the UI shows it. */
export interface RegistryEntry {
  server: RegistryServer;
  /** How it can be installed here; empty when KingAgent cannot run it (e.g. only a NuGet package). */
  installs: RegistryInstall[];
}

export interface RegistrySearchResult {
  entries: RegistryEntry[];
  nextCursor?: string;
}

export interface RegistryInstall {
  kind: "remote" | "npm" | "pypi" | "oci";
  /** Short label such as "Remote (Streamable HTTP)" or "npm · @scope/pkg@1.2.3". */
  label: string;
  /** Names of values the user still has to fill in (environment variables, headers, arguments). */
  needs: string[];
  /** A secret is expected in one of those values. */
  needsSecret: boolean;
  config: Omit<McpServerConfig, "id" | "enabled" | "disabledTools" | "toolPermissions" | "startupTimeoutMs">;
}

const str = (v: unknown, max = 2000): string | undefined => (typeof v === "string" && v.length <= max ? v : undefined);
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** Keep only the fields KingAgent uses, with types checked (registry data is third-party input). */
export function sanitizeRegistryServer(raw: unknown): RegistryServer | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const name = str(r.name, 300);
  if (!name) return null;
  const input = (x: unknown): RegistryInput => {
    const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    return {
      name: str(o.name, 200),
      description: str(o.description, 1000),
      isRequired: o.isRequired === true,
      isSecret: o.isSecret === true,
      default: str(o.default, 2000),
      value: str(o.value, 2000),
      type: str(o.type, 40),
      valueHint: str(o.valueHint, 200),
    };
  };
  const repo = r.repository && typeof r.repository === "object" ? (r.repository as Record<string, unknown>) : undefined;
  return {
    name,
    title: str(r.title, 200),
    description: str(r.description, 2000),
    version: str(r.version, 100),
    websiteUrl: str(r.websiteUrl, 2000),
    repository: repo ? { url: str(repo.url, 2000), source: str(repo.source, 50) } : undefined,
    packages: arr<Record<string, unknown>>(r.packages)
      .slice(0, 20)
      .map((p) => ({
        registryType: str(p.registryType, 40),
        identifier: str(p.identifier, 300),
        version: str(p.version, 100),
        runtimeHint: str(p.runtimeHint, 40),
        transport: p.transport && typeof p.transport === "object" ? { type: str((p.transport as Record<string, unknown>).type, 40) } : undefined,
        runtimeArguments: arr(p.runtimeArguments).slice(0, 50).map(input),
        packageArguments: arr(p.packageArguments).slice(0, 50).map(input),
        environmentVariables: arr(p.environmentVariables).slice(0, 50).map(input),
      })),
    remotes: arr<Record<string, unknown>>(r.remotes)
      .slice(0, 10)
      .map((x) => ({ type: str(x.type, 40), url: str(x.url, 2048), headers: arr(x.headers).slice(0, 20).map(input) })),
  };
}

/** Safe for argv: package names and versions from the registry may not carry shell or option tricks. */
const PACKAGE_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;
const VERSION = /^[\w.+-]{1,100}$/;
const OCI_IMAGE = /^[a-z0-9][a-z0-9._\/:-]*$/i;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

function argValues(args: RegistryInput[] | undefined, needs: string[]): string[] {
  const out: string[] = [];
  for (const a of args ?? []) {
    const value = a.value ?? a.default;
    if (a.type === "named") {
      if (!a.name) continue;
      if (value !== undefined) out.push(a.name, value);
      else if (a.isRequired) {
        out.push(a.name, `<${a.valueHint ?? a.name.replace(/^-+/, "")}>`);
        needs.push(a.name);
      }
    } else if (value !== undefined) out.push(value);
    else if (a.isRequired) {
      const hint = a.valueHint ?? a.name ?? "value";
      out.push(`<${hint}>`);
      needs.push(hint);
    }
  }
  return out;
}

function envFor(vars: RegistryInput[] | undefined, needs: string[]): { env: Record<string, string>; secret: boolean } {
  const env: Record<string, string> = {};
  let secret = false;
  for (const v of vars ?? []) {
    if (!v.name || !ENV_NAME.test(v.name)) continue;
    const value = v.value ?? v.default;
    if (value !== undefined) env[v.name] = value;
    else if (v.isRequired) {
      env[v.name] = "";
      needs.push(v.name);
    } else continue;
    if (v.isSecret) secret = true;
  }
  return { env, secret };
}

/** The ways an entry can be installed in KingAgent, best first (remote before local packages). */
export function installsFor(server: RegistryServer): RegistryInstall[] {
  const out: RegistryInstall[] = [];
  const name = server.title || server.name.split("/").pop() || server.name;
  const remotes = [...(server.remotes ?? [])].sort((a, b) => (a.type === "streamable-http" ? -1 : 0) - (b.type === "streamable-http" ? -1 : 0));
  for (const remote of remotes) {
    if (!remote.url || (remote.type !== "streamable-http" && remote.type !== "sse")) continue;
    const needs: string[] = [];
    const headers: Record<string, string> = {};
    let secret = false;
    for (const h of remote.headers ?? []) {
      if (!h.name) continue;
      const value = h.value ?? h.default;
      if (value !== undefined && !/\{[^}]+\}/.test(value)) headers[h.name] = value;
      else if (h.isRequired) {
        headers[h.name] = value ?? "";
        needs.push(h.name);
      } else continue;
      if (h.isSecret) secret = true;
    }
    if (/\{[^}]+\}/.test(remote.url)) needs.push("URL");
    out.push({
      kind: "remote",
      label: remote.type === "sse" ? "Remote (SSE)" : "Remote (Streamable HTTP)",
      needs,
      needsSecret: secret,
      config: {
        name,
        transport: "http",
        command: "",
        args: [],
        url: remote.url,
        ...(Object.keys(headers).length ? { headers } : {}),
        oauth: true,
        source: { kind: "registry", id: server.name, ...(server.version ? { version: server.version } : {}) },
      },
    });
  }
  for (const pkg of server.packages ?? []) {
    if (pkg.transport?.type && pkg.transport.type !== "stdio") continue;
    const id = pkg.identifier;
    if (!id) continue;
    const version = pkg.version && VERSION.test(pkg.version) ? pkg.version : undefined;
    const needs: string[] = [];
    const { env, secret } = envFor(pkg.environmentVariables, needs);
    const runtimeArgs = argValues(pkg.runtimeArguments, needs);
    const packageArgs = argValues(pkg.packageArguments, needs);
    const source = { kind: "registry" as const, id: server.name, ...(server.version ? { version: server.version } : {}) };
    const base = { name, args: [] as string[], ...(Object.keys(env).length ? { env } : {}), source };
    if (pkg.registryType === "npm" && PACKAGE_NAME.test(id)) {
      const spec = version ? `${id}@${version}` : id;
      out.push({
        kind: "npm",
        label: `npm · ${spec}`,
        needs,
        needsSecret: secret,
        config: { ...base, command: "npx", args: ["-y", ...runtimeArgs, spec, ...packageArgs] },
      });
    } else if (pkg.registryType === "pypi" && PACKAGE_NAME.test(id)) {
      const spec = version ? `${id}==${version}` : id;
      out.push({ kind: "pypi", label: `PyPI · ${spec}`, needs, needsSecret: secret, config: { ...base, command: "uvx", args: [...runtimeArgs, spec, ...packageArgs] } });
    } else if (pkg.registryType === "oci" && OCI_IMAGE.test(id)) {
      const image = version && !id.includes(":") ? `${id}:${version}` : id;
      const envArgs = Object.keys(env).flatMap((k) => ["-e", k]);
      out.push({
        kind: "oci",
        label: `Docker · ${image}`,
        needs,
        needsSecret: secret,
        config: { ...base, command: "docker", args: ["run", "-i", "--rm", ...envArgs, ...runtimeArgs, image, ...packageArgs] },
      });
    }
  }
  return out;
}

/** A server id derived from the registry name, unique among `taken`. */
export function serverIdFor(registryName: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = (registryName.split("/").pop() || "server").toLowerCase().replace(/[^a-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "server";
  let id = base;
  for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
  return id;
}

/** Parse one page of `GET /v0.1/servers`; only the latest version of each server is kept. */
export function parseRegistryPage(json: unknown): RegistrySearchResult {
  const j = (json && typeof json === "object" ? json : {}) as { servers?: unknown; metadata?: { nextCursor?: unknown } };
  const entries: RegistryEntry[] = [];
  const seen = new Set<string>();
  for (const item of arr<Record<string, unknown>>(j.servers)) {
    const meta = (item._meta as Record<string, { isLatest?: unknown; status?: unknown }> | undefined)?.["io.modelcontextprotocol.registry/official"];
    if (meta && (meta.isLatest === false || (typeof meta.status === "string" && meta.status !== "active"))) continue;
    const server = sanitizeRegistryServer(item.server ?? item);
    if (!server || seen.has(server.name)) continue;
    seen.add(server.name);
    entries.push({ server, installs: installsFor(server) });
  }
  const next = j.metadata?.nextCursor;
  return { entries, ...(typeof next === "string" && next ? { nextCursor: next.slice(0, 500) } : {}) };
}
