// Research & browser shared types (Phase 2). Web content is untrusted data:
// it never becomes instructions and never grants permissions.
export type SourceType = "primary" | "secondary" | "unknown";
export type VerificationStatus = "unverified" | "verified" | "contradicted" | "unreachable";
export interface ResearchSource {
  sourceId: string; title: string; url: string; domain: string;
  sourceType: SourceType; publishedAt: string | null; accessedAt: string;
  author: string | null; excerpt: string; extractedContent: string;
  relevance: "high" | "medium" | "low";
  /** Qualitative, method-defined assessment; never an arbitrary score. */
  reliabilityAssessment: string;
  verificationStatus: VerificationStatus;
}
export interface ResearchLimits {
  maxIterations: number; maxSources: number; maxConcurrent: number;
  maxExecutionMs: number; maxContextChars: number;
}
export const DEFAULT_RESEARCH_LIMITS: ResearchLimits = {
  maxIterations: 3, maxSources: 12, maxConcurrent: 4,
  maxExecutionMs: 120_000, maxContextChars: 60_000,
};
export interface ResearchPlan {
  objective: string; questions: string[]; queries: string[];
  requiredSourceTypes: SourceType[]; expectedEvidence: string[];
  freshness: "any" | "recent" | "current";
  comparisonCriteria: string[]; completionConditions: string[];
  limits: ResearchLimits;
}
export interface ResearchFinding {
  claim: string; sourceIds: string[]; kind: "fact" | "interpretation";
}
export interface ResearchReport {
  title: string; objective: string; methodology: string;
  findings: ResearchFinding[]; contradictions: string[];
  limitations: string[]; sources: ResearchSource[]; markdown: string;
}
