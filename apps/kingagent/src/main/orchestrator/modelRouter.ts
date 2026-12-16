/**
 * ModelRouter: picks a provider/model for an agent from the providers that are *already
 * configured* in KingAgent. No new provider system and no model names in the code.
 *
 * A task kind needs a capability tier (fast < balanced < strong). A configured provider's
 * tier is the user's hint when there is one, else a conservative guess from its own
 * settings (reasoning effort, context size). The router drops providers that are disabled,
 * not allowed by the user's restriction, have no credential, or were reported unavailable
 * (rate limit / outage, until a time), then ranks the rest:
 *   - needs "fast": the cheapest tier that is good enough comes first;
 *   - otherwise: the closest tier at or above the need, then stronger ones.
 * The result lists fallbacks in order, so a failing model can be replaced without asking
 * the model again. Routing is advisory: only the main orchestrator applies it.
 */
import type { ProviderConfig } from "../../shared/types";
import type { TaskKind } from "../../shared/agents";
import type { TaskDomain } from "../../shared/task";

export type Tier = "fast" | "balanced" | "strong";
const TIER_RANK: Record<Tier, number> = { fast: 0, balanced: 1, strong: 2 };

/** Capability each kind of task needs. */
export const TIER_FOR_TASK: Record<TaskKind, Tier> = {
  research: "fast",
  documentation: "fast",
  coding: "balanced",
  refactoring: "balanced",
  debugging: "balanced",
  testing: "balanced",
  "ui-ux": "balanced",
  "computer-use": "balanced",
  "repo-analysis": "strong",
  "code-review": "strong",
  architecture: "strong",
  security: "strong",
};

export interface RouterInput {
  providers: ProviderConfig[];
  /** User restriction: when non-empty only these provider ids may be used. */
  allowedProviderIds?: string[];
  /** User-defined tier per provider id; overrides the guess. */
  tierHints?: Record<string, Tier>;
  /** Whether the provider can run right now (a credential is stored, a local server answers…). */
  isUsable?: (p: ProviderConfig) => boolean;
}

export interface Route {
  providerId: string;
  model: string;
  tier: Tier;
  /** Same shape, best first; the next entry is the fallback. */
  fallbacks: Array<{ providerId: string; model: string; tier: Tier }>;
}

export class NoModelAvailable extends Error {
  constructor(
    readonly kind: TaskKind,
    readonly need: Tier,
  ) {
    super(`No configured model is available for a "${kind}" task (needs ${need} capability).`);
  }
}

/** Conservative guess when the user gave no hint. Never looks at the model's name. */
export function guessTier(p: ProviderConfig): Tier {
  if (p.effort === "high" || p.effort === "xhigh" || p.effort === "max") return "strong";
  if (p.effort === "low" || (p.contextLimit > 0 && p.contextLimit < 32_000)) return "fast";
  return "balanced";
}

export class ModelRouter {
  private readonly unavailable = new Map<string, number>();

  constructor(private readonly clock: () => number = Date.now) {}

  /** A provider hit a rate limit or outage: skip it until `untilMs` (absolute time). */
  markUnavailable(providerId: string, untilMs: number): void {
    this.unavailable.set(providerId, untilMs);
  }

  clearUnavailable(providerId: string): void {
    this.unavailable.delete(providerId);
  }

  isTemporarilyUnavailable(providerId: string): boolean {
    const until = this.unavailable.get(providerId);
    if (until === undefined) return false;
    if (until <= this.clock()) {
      this.unavailable.delete(providerId);
      return false;
    }
    return true;
  }

  route(kind: TaskKind, input: RouterInput, exclude: ReadonlySet<string> = new Set()): Route {
    const need = TIER_FOR_TASK[kind];
    const allowed = input.allowedProviderIds?.length ? new Set(input.allowedProviderIds) : null;
    const usable = input.providers
      .filter((p) => !p.disabled && p.model.trim() !== "")
      .filter((p) => !allowed || allowed.has(p.id))
      .filter((p) => !exclude.has(p.id))
      .filter((p) => !this.isTemporarilyUnavailable(p.id))
      .filter((p) => (input.isUsable ? input.isUsable(p) : true))
      .map((p) => ({ p, tier: input.tierHints?.[p.id] ?? guessTier(p) }));
    if (!usable.length) throw new NoModelAvailable(kind, need);

    const want = TIER_RANK[need];
    // Prefer the closest tier at or above the need (cheapest sufficient); weaker tiers are a last resort.
    const score = (tier: Tier): number => {
      const r = TIER_RANK[tier];
      return r >= want ? r - want : 10 + (want - r);
    };
    const ranked = usable.sort((a, b) => score(a.tier) - score(b.tier));
    const [first, ...rest] = ranked;
    return {
      providerId: first!.p.id,
      model: first!.p.model,
      tier: first!.tier,
      fallbacks: rest.map((r) => ({ providerId: r.p.id, model: r.p.model, tier: r.tier })),
    };
  }
}

/* ---- Phase 1: domain-aware routing over the same configured providers ---- */

export type TaskComplexity = "low" | "medium" | "high";
export interface DomainRouteInput extends RouterInput {
  complexity?: TaskComplexity;
  /** Capabilities the model must support, as declared by the user/catalog (never invented). */
  requiredModelCapabilities?: string[];
  /** Declared model capabilities per provider id; missing means unknown, not capable. */
  modelCapabilities?: Record<string, string[]>;
  minContextLimit?: number;
}
const DOMAIN_KIND: Record<TaskDomain, TaskKind> = {
  coding: "coding", research: "research", documents: "documentation", data_analysis: "repo-analysis",
  browser: "research", computer_use: "coding", automation: "coding", general: "documentation",
};
const COMPLEXITY_TIER: Record<TaskComplexity, Tier> = { low: "fast", medium: "balanced", high: "strong" };

/**
 * Hybrid routing: deterministic rules over already-configured providers only.
 * Never switches to an unconfigured provider, never invents pricing/capabilities:
 * a provider whose declared capabilities do not cover the requirement is excluded.
 */
export function routeForDomain(router: ModelRouter, domain: TaskDomain, input: DomainRouteInput): Route {
  const required = input.requiredModelCapabilities ?? [];
  const filtered: DomainRouteInput = {
    ...input,
    providers: input.providers.filter((p) => {
      if (input.minContextLimit && p.contextLimit > 0 && p.contextLimit < input.minContextLimit) return false;
      if (required.length) {
        const declared = input.modelCapabilities?.[p.id];
        if (!declared || !required.every((c) => declared.includes(c))) return false;
      }
      return true;
    }),
  };
  if (!filtered.providers.length) throw new NoModelAvailable(DOMAIN_KIND[domain], COMPLEXITY_TIER[input.complexity ?? "medium"]);
  return router.route(DOMAIN_KIND[domain], filtered);
}
