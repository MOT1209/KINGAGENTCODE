/**
 * Deterministic task classification (Phase 1). Keyword scoring in Arabic, English and
 * German; an optional small-model fallback may be injected for ambiguous requests.
 * Classification never executes tools and never grants permissions.
 */
import { DOMAIN_WORKSPACE, type TaskDomain, type TaskSpec } from "./task";

export interface Classification {
  domain: TaskDomain;
  secondaryDomains: TaskDomain[];
  confidence: number;
  scores: Partial<Record<TaskDomain, number>>;
  missingRequirements: string[];
  source: "deterministic" | "model" | "user" | "fallback";
  userRequest: string;
}

const KEYWORDS: Record<Exclude<TaskDomain, "general">, string[]> = {
  coding: ["bug", "code", "react", "typescript", "function", "compile", "repository", "git", "refactor", "test fail",
    "أصلح", "كود", "برمجة", "خطأ برمجي", "مستودع", "دالة",
    "fehler im code", "programmieren", "funktion", "repository", "kompilieren"],
  research: ["research", "competitors", "market", "compare sources", "investigate", "literature",
    "ابحث", "بحث", "منافسين", "سوق", "قارن المصادر", "دراسة",
    "recherchieren", "wettbewerber", "markt", "quellen vergleichen", "untersuchen"],
  documents: ["pdf", "summarize this document", "word document", "docx", "presentation", "slides",
    "لخص", "مستند", "ملف pdf", "عرض تقديمي", "وثيقة",
    "zusammenfassen", "dokument", "präsentation", "folien"],
  data_analysis: ["spreadsheet", "excel", "csv", "analyze data", "chart", "statistics", "dataset",
    "جدول بيانات", "حلل البيانات", "إحصائيات", "رسم بياني", "اكسل",
    "tabelle", "daten analysieren", "statistik", "diagramm", "datensatz"],
  browser: ["website", "websites", "browse", "web page", "open the site", "compare these websites",
    "موقع", "مواقع", "تصفح", "صفحة ويب",
    "webseite", "webseiten", "browser", "website öffnen"],
  computer_use: ["open the app", "click", "desktop", "window", "mouse", "keyboard", "install the program",
    "افتح التطبيق", "انقر", "سطح المكتب", "نافذة", "ثبت البرنامج",
    "app öffnen", "klicken", "desktop", "fenster", "programm installieren"],
  automation: ["organize these files", "schedule", "every day", "workflow", "automate", "rename files", "reminder",
    "نظم الملفات", "جدولة", "كل يوم", "أتمتة", "أعد تسمية", "تذكير",
    "dateien organisieren", "zeitplan", "jeden tag", "automatisieren", "erinnerung"],
};

const MISSING_HINTS: Array<{ domain: TaskDomain; pattern: RegExp; need: string }> = [
  { domain: "documents", pattern: /(summarize|لخص|zusammenfassen)/i, need: "document path or attachment" },
  { domain: "data_analysis", pattern: /(analyze|حلل|analysieren)/i, need: "data file (CSV/Excel) or database" },
  { domain: "browser", pattern: /(website|موقع|webseite)/i, need: "website URL" },
  { domain: "research", pattern: /(research|ابحث|recherchieren)/i, need: "research topic scope" },
];

export function classifyDeterministic(userRequest: string): Classification {
  const text = userRequest.toLowerCase();
  const scores: Partial<Record<TaskDomain, number>> = {};
  for (const [domain, words] of Object.entries(KEYWORDS) as Array<[TaskDomain, string[]]>) {
    let score = 0;
    for (const w of words) if (text.includes(w.toLowerCase())) score += w.includes(" ") ? 2 : 1;
    if (score > 0) scores[domain] = score;
  }
  const ranked = (Object.entries(scores) as Array<[TaskDomain, number]>).sort((a, b) => b[1] - a[1]);
  const missingRequirements = MISSING_HINTS
    .filter((h) => h.pattern.test(userRequest) && !/(https?:\/\/|\.[a-z]{2,4}\b|\/|\\)/i.test(userRequest))
    .map((h) => h.need);
  if (!ranked.length)
    return { domain: "general", secondaryDomains: [], confidence: 0, scores, missingRequirements, source: "fallback", userRequest };
  const [top, second] = ranked;
  const secondary = ranked.slice(1).filter(([, s]) => s >= Math.max(1, top![1] * 0.5)).map(([d]) => d);
  const confidence = Math.min(1, top![1] / (top![1] + (second?.[1] ?? 0) + 1));
  return { domain: top![0], secondaryDomains: secondary, confidence, scores, missingRequirements, source: "deterministic", userRequest };
}

export interface ModelClassifier {
  classify(userRequest: string): Promise<{ domain: TaskDomain; secondaryDomains?: TaskDomain[] } | null>;
}

/** Deterministic first; the optional model only sees ambiguous requests and may be absent. */
export async function classifyTask(userRequest: string, model?: ModelClassifier): Promise<Classification> {
  const det = classifyDeterministic(userRequest);
  if (det.confidence >= 0.5 || !model) return det;
  try {
    const r = await model.classify(userRequest);
    if (!r) return det;
    return { ...det, domain: r.domain, secondaryDomains: r.secondaryDomains ?? [], confidence: 0.6, source: "model" };
  } catch {
    return det; // model unavailable: deterministic result stands
  }
}

/** User correction always wins and is recorded as the source. */
export function correctClassification(c: Classification, domain: TaskDomain): Classification {
  return { ...c, domain, secondaryDomains: c.secondaryDomains.filter((d) => d !== domain), confidence: 1, source: "user" };
}

let counter = 0;
export function buildTaskSpec(
  c: Classification,
  opts: { workspaceRoot?: string; constraints?: string[]; expectedOutputs?: string[]; requiredCapabilities?: string[]; now?: Date } = {},
): TaskSpec {
  const mixed = c.secondaryDomains.length > 0;
  const risky = c.domain === "computer_use" || c.secondaryDomains.includes("computer_use");
  return {
    taskId: `task-${(opts.now ?? new Date()).getTime().toString(36)}-${++counter}`,
    domain: c.domain,
    secondaryDomains: c.secondaryDomains,
    objective: c.userRequest.trim().slice(0, 300),
    userRequest: c.userRequest,
    constraints: opts.constraints ?? [],
    expectedOutputs: opts.expectedOutputs ?? [],
    workspace: opts.workspaceRoot ? { type: DOMAIN_WORKSPACE[c.domain], root: opts.workspaceRoot } : null,
    requiredCapabilities: opts.requiredCapabilities ?? [],
    riskLevel: risky ? "high" : mixed ? "medium" : "low",
    approvalRequirements: { required: risky, reasons: risky ? ["computer interaction requires explicit approval"] : [] },
    executionStrategy: mixed ? "multi_step" : "single_agent",
    status: "classified",
    createdAt: (opts.now ?? new Date()).toISOString(),
  };
}
