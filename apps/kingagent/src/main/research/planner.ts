import { DEFAULT_RESEARCH_LIMITS, type ResearchLimits, type ResearchPlan } from "../../shared/research";

const CURRENT = /\b(latest|today|current|news|recent|أحدث|اليوم|أخبار|aktuell|heute|neueste)\b/i;
const COMPARE = /\b(compare|versus|vs\.?|difference|قارن|مقارنة|الفرق|vergleiche|unterschied)\b/i;

/** Deterministic research plan; model assistance may refine queries later. */
export function planResearch(objective: string, limits: Partial<ResearchLimits> = {}): ResearchPlan {
  const clean = objective.trim();
  if (!clean) throw new Error("Research objective is required.");
  const merged = { ...DEFAULT_RESEARCH_LIMITS, ...limits };
  for (const k of Object.keys(merged) as Array<keyof ResearchLimits>)
    if (!(merged[k] > 0)) throw new Error(`Research limit ${k} must be positive.`);
  const questions = clean.split(/[?؟]/).map((q) => q.trim()).filter(Boolean);
  const base = questions[0] ?? clean;
  const queries = [...new Set([base, `${base} official documentation`, `${base} evidence`])]
    .slice(0, merged.maxIterations * 2);
  return {
    objective: clean,
    questions: questions.length ? questions : [clean],
    queries,
    requiredSourceTypes: ["primary", "secondary"],
    expectedEvidence: ["Direct statements or data from collected sources, with dates where available."],
    freshness: CURRENT.test(clean) ? "current" : "any",
    comparisonCriteria: COMPARE.test(clean) ? ["features", "evidence quality", "recency", "limitations"] : [],
    completionConditions: [
      `At least 2 independent sources or ${merged.maxIterations} iterations reached.`,
      "Every cited claim traces to a collected source.",
    ],
    limits: merged,
  };
}
