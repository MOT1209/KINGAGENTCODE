/** Research Agent (Phase 2) over injected search/fetch capabilities (MCP search
 * tools or the BrowserAgent). It never fabricates sources: findings cite only
 * collected sources, and insufficient evidence is reported as such. */
import type { ResearchFinding, ResearchPlan, ResearchReport, ResearchSource } from "../../shared/research";
import { planResearch } from "./planner";
import { makeSource, SourceStore } from "./sources";
import { extractHtml, flagInjection } from "./extract";

export interface SearchHit { title: string; url: string; excerpt?: string; publishedAt?: string | null; }
export interface ResearchDeps {
  /** Injected search capability; absent means search is unavailable, honestly. */
  search?: (query: string, signal: AbortSignal) => Promise<SearchHit[]>;
  /** Injected page fetch (BrowserAgent or HTTP); absent means excerpts only. */
  fetchPage?: (url: string, signal: AbortSignal) => Promise<string>;
  onProgress?: (stage: string, detail: string) => void;
}
export interface ResearchResult {
  plan: ResearchPlan; report: ResearchReport;
  status: "completed" | "cancelled" | "insufficient_evidence" | "search_unavailable";
  injectionFlags: string[];
}

export function verifyReport(report: ResearchReport): string[] {
  const problems: string[] = [];
  const ids = new Set(report.sources.map((s) => s.sourceId));
  for (const f of report.findings) {
    if (!f.sourceIds.length) problems.push(`Unsupported claim: ${f.claim}`);
    for (const id of f.sourceIds)
      if (!ids.has(id)) problems.push(`Citation to uncollected source ${id}: ${f.claim}`);
  }
  return problems;
}

export async function runResearch(
  objective: string, deps: ResearchDeps, signal = new AbortController().signal,
): Promise<ResearchResult> {
  const plan = planResearch(objective);
  const store = new SourceStore();
  const injectionFlags: string[] = [];
  const started = Date.now();
  const finish = (status: ResearchResult["status"], findings: ResearchFinding[], contradictions: string[], limitations: string[]): ResearchResult => {
    const sources = store.list();
    const lines = [
      `# ${plan.objective}`, "", "## Methodology",
      `Queries: ${plan.queries.join("; ")}. Sources collected: ${sources.length}.`,
      "", "## Findings",
      ...(findings.length ? findings.map((f) => `- (${f.kind}) ${f.claim} [${f.sourceIds.join(", ")}]`)
        : ["- Insufficient evidence collected; no conclusions drawn."]),
      "", "## Contradictions", ...(contradictions.length ? contradictions.map((c) => `- ${c}`) : ["- None detected."]),
      "", "## Limitations", ...limitations.map((l) => `- ${l}`),
      "", "## Sources",
      ...sources.map((s) => `- [${s.sourceId}] ${s.title} — ${s.url}${s.publishedAt ? ` (${s.publishedAt})` : " (date unknown)"}`),
    ];
    const report: ResearchReport = {
      title: plan.objective, objective: plan.objective,
      methodology: lines[3], findings, contradictions, limitations, sources,
      markdown: lines.join("\n"),
    };
    return { plan, report, status, injectionFlags };
  };
  if (!deps.search)
    return finish("search_unavailable", [], [], ["No search capability is configured (connect an MCP search server); nothing was searched."]);
  const seenQueries = new Set<string>();
  for (let iter = 0; iter < plan.limits.maxIterations; iter++) {
    if (signal.aborted) return finish("cancelled", [], [], ["Research cancelled by the user."]);
    if (Date.now() - started > plan.limits.maxExecutionMs)
      return finish("insufficient_evidence", [], [], ["Research time limit reached."]);
    const query = plan.queries[iter];
    if (!query || seenQueries.has(query)) break;
    seenQueries.add(query);
    deps.onProgress?.("search", query);
    let hits: SearchHit[];
    try { hits = await deps.search(query, signal); } catch { hits = []; }
    for (const hit of hits.slice(0, plan.limits.maxSources)) {
      if (store.list().length >= plan.limits.maxSources) break;
      const source = makeSource({ url: hit.url, title: hit.title, excerpt: hit.excerpt ?? "", publishedAt: hit.publishedAt ?? null });
      if (!source) continue;
      const { duplicate } = store.add(source);
      if (duplicate || !deps.fetchPage) continue;
      try {
        const html = await deps.fetchPage(source.url, signal);
        const page = extractHtml(html, source.url);
        source.extractedContent = page.text.slice(0, plan.limits.maxContextChars);
        source.author = page.author;
        source.publishedAt = source.publishedAt ?? page.publishedAt;
        if (page.title) source.title = page.title;
        injectionFlags.push(...flagInjection(page.text));
        source.verificationStatus = page.complete ? "verified" : "unverified";
      } catch { source.verificationStatus = "unreachable"; }
    }
    if (store.list().length >= 2 && iter >= 1) break;
  }
  const sources = store.list().filter((s) => s.verificationStatus !== "unreachable");
  if (sources.length < 1)
    return finish("insufficient_evidence", [], [], ["No usable sources were collected; no answer invented."]);
  const findings: ResearchFinding[] = sources.map((s) => ({
    claim: (s.excerpt || s.extractedContent.split("\n")[0] || s.title).slice(0, 280),
    sourceIds: [s.sourceId], kind: "fact" as const,
  }));
  const dates = sources.map((s) => s.publishedAt).filter(Boolean) as string[];
  const contradictions = dates.length > 1 && new Set(dates.map((d) => d.slice(0, 4))).size > 1
    ? ["Sources span multiple publication years; check recency before relying on older claims."] : [];
  const limitations = [
    ...(sources.some((s) => !s.publishedAt) ? ["Some sources have no publication date."] : []),
    ...(injectionFlags.length ? [`${injectionFlags.length} instruction-like line(s) in web content were flagged and ignored.`] : []),
  ];
  const result = finish("completed", findings, contradictions, limitations);
  const problems = verifyReport(result.report);
  if (problems.length) result.report.limitations.push(...problems);
  return result;
}
export type { ResearchSource };
