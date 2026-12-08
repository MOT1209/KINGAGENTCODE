// Search the MCP Registry (official, or a sub-registry with the same API) from the main process.
import { DEFAULT_MCP_REGISTRY_URL, parseRegistryPage, type RegistrySearchResult } from "../../shared/mcpRegistry";
import { getJson } from "../httpJson";
import { tm } from "../i18n";

export const REGISTRY_PAGE_SIZE = 30;

/** The registry base URL: https only (http only on this computer), no credentials, no query. */
export function registryBase(raw: string | undefined): string {
  const value = (raw ?? "").trim() || DEFAULT_MCP_REGISTRY_URL;
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new Error(tm("main.registry.badUrl"));
  }
  const local = u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if ((u.protocol !== "https:" && !local) || u.username || u.password) throw new Error(tm("main.registry.badUrl"));
  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
}

export async function searchRegistry(
  baseUrl: string | undefined,
  query: string,
  cursor?: string,
  signal?: AbortSignal,
): Promise<RegistrySearchResult> {
  const url = new URL(`${registryBase(baseUrl)}/v0.1/servers`);
  url.searchParams.set("limit", String(REGISTRY_PAGE_SIZE));
  if (query.trim()) url.searchParams.set("search", query.trim().slice(0, 200));
  if (cursor) url.searchParams.set("cursor", cursor.slice(0, 500));
  const { body } = await getJson(url.toString(), { headers: { Accept: "application/json" }, timeoutMs: 20_000, signal, label: "MCP Registry" });
  return parseRegistryPage(body);
}
