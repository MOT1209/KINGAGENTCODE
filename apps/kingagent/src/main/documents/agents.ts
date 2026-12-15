/** Specialized Research & Document agent profiles (Phase 3) on the existing
 * registry/orchestrator abstractions. Profiles describe roles and required
 * capabilities; they never grant permissions — the permission gateway and
 * parent ceiling remain the authority. */
import type { ResearchReport } from "../../shared/research";
import type { DocumentModel } from "../../shared/documents";

export interface AgentProfile {
  id: string; domain: "research" | "documents"; role: string;
  responsibilities: string[]; capabilityIds: string[];
  treatsExternalContentAsUntrusted: boolean;
}
export const RESEARCH_AGENT_PROFILE: AgentProfile = {
  id: "research-agent", domain: "research", role: "Research Agent",
  responsibilities: ["plan research", "collect source records", "compare sources",
    "identify contradictions", "distinguish verified facts from uncertain claims",
    "pass findings and citations to the Document Agent"],
  capabilityIds: ["research.plan", "research.search", "research.extract",
    "research.compare", "research.verify", "research.report"],
  treatsExternalContentAsUntrusted: true,
};
export const DOCUMENT_AGENT_PROFILE: AgentProfile = {
  id: "document-agent", domain: "documents", role: "Document Agent",
  responsibilities: ["create documents", "read and edit existing documents",
    "convert supported formats", "validate generated files",
    "preview changes and request approval before promotion"],
  capabilityIds: ["document.read", "document.create", "document.edit",
    "document.preview", "document.convert", "document.validate", "document.promote",
    "document.ocr.detect", "document.ocr.extract"],
  treatsExternalContentAsUntrusted: true,
};
export const PHASE3_ROLES = ["research_planner", "source_researcher", "evidence_analyst",
  "fact_checker", "document_writer", "document_validator"] as const;
export function phase3Roles(complexity: "low" | "medium" | "high"): string[] {
  if (complexity === "low") return ["research_planner", "document_writer"];
  if (complexity === "medium") return ["research_planner", "source_researcher", "document_writer", "document_validator"];
  return [...PHASE3_ROLES];
}

/** Research-to-document handoff: every citation must resolve to a Phase 2
 * source record; invented citations are rejected, never inserted. */
export function researchReportToDocument(report: ResearchReport): DocumentModel {
  const byId = new Map(report.sources.map((s) => [s.sourceId, s]));
  const blocks: DocumentModel["blocks"] = [
    { kind: "heading", level: 1, text: report.title },
    { kind: "paragraph", text: report.objective },
    { kind: "heading", level: 2, text: "Methodology" },
    { kind: "paragraph", text: report.methodology },
    { kind: "heading", level: 2, text: "Findings" },
  ];
  for (const finding of report.findings) {
    for (const id of finding.sourceIds)
      if (!byId.has(id)) throw new Error(`Citation ${id} does not resolve to a collected source record.`);
    const cites = finding.sourceIds.map((id) => `[${id}]`).join(" ");
    blocks.push({ kind: "paragraph", text: `${finding.claim} ${cites}`.trim() });
  }
  if (report.contradictions.length) {
    blocks.push({ kind: "heading", level: 2, text: "Contradictions" });
    blocks.push({ kind: "list", ordered: false, items: report.contradictions });
  }
  if (report.limitations.length) {
    blocks.push({ kind: "heading", level: 2, text: "Limitations" });
    blocks.push({ kind: "list", ordered: false, items: report.limitations });
  }
  blocks.push({ kind: "heading", level: 2, text: "Sources" });
  blocks.push({ kind: "list", ordered: true, items: report.sources.map((s) =>
    `[${s.sourceId}] ${s.title} — ${s.url} (accessed ${s.accessedAt})`) });
  return { title: report.title, blocks, pageNumbers: true };
}
