import type { ResearchSource } from "../../shared/research";

const TRACKING = /^(utm_|fbclid|gclid|mc_|ref$|source$)/i;
/** Normalize a URL for dedupe; returns null for non-http(s) or invalid URLs. */
export function normalizeUrl(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  u.hash = "";
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  u.searchParams.sort();
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, "");
  return u.toString();
}
export function domainOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}
let seq = 0;
export function makeSource(partial: Partial<ResearchSource> & { url: string }): ResearchSource | null {
  const url = normalizeUrl(partial.url);
  if (!url) return null;
  return {
    sourceId: partial.sourceId ?? `src-${++seq}`,
    title: partial.title?.trim() || domainOf(url),
    url, domain: domainOf(url),
    sourceType: partial.sourceType ?? "unknown",
    publishedAt: partial.publishedAt ?? null,
    accessedAt: partial.accessedAt ?? new Date().toISOString(),
    author: partial.author ?? null,
    excerpt: partial.excerpt ?? "",
    extractedContent: partial.extractedContent ?? "",
    relevance: partial.relevance ?? "medium",
    reliabilityAssessment: partial.reliabilityAssessment ??
      (partial.sourceType === "primary" ? "Primary source; verify against its own provenance."
        : partial.sourceType === "secondary" ? "Secondary source; cross-check key claims."
        : "Unclassified source; treat claims as unverified until cross-checked."),
    verificationStatus: partial.verificationStatus ?? "unverified",
  };
}
export class SourceStore {
  private readonly byUrl = new Map<string, ResearchSource>();
  add(source: ResearchSource): { source: ResearchSource; duplicate: boolean } {
    const existing = this.byUrl.get(source.url);
    if (existing) return { source: existing, duplicate: true };
    this.byUrl.set(source.url, source);
    return { source, duplicate: false };
  }
  list(): ResearchSource[] { return [...this.byUrl.values()]; }
  get(id: string): ResearchSource | undefined { return this.list().find((s) => s.sourceId === id); }
  remove(id: string): boolean {
    const s = this.get(id); if (!s) return false;
    return this.byUrl.delete(s.url);
  }
}
