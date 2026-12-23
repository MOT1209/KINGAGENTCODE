/**
 * Web search through the service the user chose in Settings. The service address is the
 * user's own choice (a SearXNG server may run on this computer), so it is not restricted
 * like pages the agent opens.
 */
import { decodeEntities } from "./text";

export type SearchProvider = "none" | "brave" | "tavily" | "searxng";
export interface SearchConfig {
  provider: SearchProvider;
  apiKey?: string;
  /** SearXNG server; tests also use it for the other services. */
  baseUrl?: string;
}
export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

/** Plain text: highlight tags removed, and no angle bracket is left that could form one. */
const clean = (s: unknown, max: number) => decodeEntities(String(s ?? "").replace(/<\/?(?:strong|em|b|i)>/gi, "")).replace(/[<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Works without any setup: the encyclopedia's own search, in Arabic or English. */
async function searchWikipedia(cfg: SearchConfig, query: string, signal: AbortSignal | undefined, count: number): Promise<SearchHit[]> {
  const lang = /[\u0600-\u06ff]/.test(query) ? "ar" : "en";
  const root = (cfg.baseUrl || `https://${lang}.wikipedia.org`).replace(/\/+$/, "");
  const timeout = AbortSignal.timeout(20_000);
  const res = await fetch(`${root}/w/api.php?${new URLSearchParams({ action: "query", list: "search", format: "json", srlimit: String(count), srsearch: query })}`, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { "user-agent": "KingAgent/1.0", accept: "application/json" },
    redirect: "manual",
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Wikipedia answered HTTP ${res.status}. A full web search can be set up in Settings → Agent.`);
  }
  const data = (await res.json()) as { query?: { search?: Array<{ title?: unknown; snippet?: unknown }> } };
  return (data.query?.search ?? []).slice(0, count).map((r) => ({
    title: clean(r.title, 200),
    url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(String(r.title).replace(/ /g, "_"))}`,
    snippet: clean(String(r.snippet ?? "").replace(/<\/?span[^>]*>/g, ""), 500),
  }));
}

export async function searchWeb(cfg: SearchConfig, query: string, signal?: AbortSignal, count = 8): Promise<SearchHit[]> {
  if (cfg.provider === "none") return searchWikipedia(cfg, query, signal, count);
  if (cfg.provider !== "searxng" && !cfg.apiKey) throw new Error(`No API key is saved for ${cfg.provider}. The user adds it in Settings → Agent.`);
  if (cfg.provider === "searxng" && !cfg.baseUrl) throw new Error("No SearXNG server address is set in Settings → Agent.");
  const timeout = AbortSignal.timeout(20_000);
  const init: RequestInit = { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: "manual" };
  const root = (fallback: string) => (cfg.baseUrl || fallback).replace(/\/+$/, "");
  let url: string;
  if (cfg.provider === "brave") {
    url = `${root("https://api.search.brave.com")}/res/v1/web/search?${new URLSearchParams({ q: query, count: String(count) })}`;
    init.headers = { accept: "application/json", "x-subscription-token": cfg.apiKey! };
  } else if (cfg.provider === "tavily") {
    url = `${root("https://api.tavily.com")}/search`;
    init.method = "POST";
    init.headers = { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` };
    init.body = JSON.stringify({ query, max_results: count });
  } else {
    url = `${root("")}/search?${new URLSearchParams({ q: query, format: "json" })}`;
  }
  const res = await fetch(url, init);
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`The search service answered HTTP ${res.status}.`);
  }
  const data = (await res.json().catch(() => {
    throw new Error("The search service did not answer with JSON (SearXNG needs the json format enabled).");
  })) as { web?: { results?: unknown }; results?: unknown };
  const raw = cfg.provider === "brave" ? data.web?.results : data.results;
  if (!Array.isArray(raw)) return [];
  return (raw as Array<Record<string, unknown>>)
    .filter((r) => /^https?:\/\//i.test(String(r.url)))
    .slice(0, count)
    .map((r) => ({ title: clean(r.title, 200), url: String(r.url).slice(0, 2000), snippet: clean(r.description ?? r.content, 500) }));
}
