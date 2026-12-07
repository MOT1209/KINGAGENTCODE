import { fetchFreeLlmModels } from "./freellmapi";
import { PROVIDER_PRESETS } from "../shared/providerCatalog";
import type { ProviderConfig } from "../shared/types";
import { discoverModels } from "./modelDiscovery";

export interface DetectedServer {
  presetId: string;
  name: string;
  baseUrl: string;
  models: string[];
}

const MODEL_CAP = 2000;

/** Model ids from an OpenAI-style `{data:[{id}]}` or Ollama-style `{models:[{name}]}` body. */
export function parseModelList(body: unknown): string[] {
  const b = body as { data?: Array<{ id?: string }>; models?: Array<{ name?: string; model?: string; id?: string }> };
  const ids = [
    ...(b?.data ?? []).map((m) => m.id),
    ...(b?.models ?? []).map((m) => m.id ?? m.model ?? m.name),
  ].filter((x): x is string => typeof x === "string" && x.length > 0);
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b)).slice(0, MODEL_CAP);
}

/** List the models a configured provider offers. Throws a readable error when the endpoint has no list. */
export async function listModels(cfg: ProviderConfig, apiKey: string | undefined, signal?: AbortSignal): Promise<string[]> {
  if (cfg.kind === "freellmapi") {
    // Plain ids for generic callers; the FreeLLMAPI panel uses the full catalog (statuses, capabilities).
    const { models } = await fetchFreeLlmModels(cfg, apiKey, "all", signal);
    return models.map((m) => m.id);
  }
  if (cfg.kind === "anthropic" || cfg.kind === "openai-compatible" || cfg.kind === "opencode-zen" || cfg.kind === "opencode-go") {
    // Same guarded path as the catalog (no redirects with the key, size cap, sanitized errors).
    const ids = (await discoverModels(cfg, apiKey, signal)).map((m) => m.id);
    return [...new Set(ids)].sort((a, b) => a.localeCompare(b)).slice(0, MODEL_CAP);
  }
  throw new Error("This provider chooses its model itself; set the model name manually if it accepts one.");
}

/** Probe the default ports of known local servers; returns the ones that answer. */
export async function detectLocalServers(timeoutMs = 900): Promise<DetectedServer[]> {
  const candidates = PROVIDER_PRESETS.filter((p) => p.category === "local" && p.baseUrl).map((p) => ({
    presetId: p.presetId,
    name: p.name,
    baseUrl: p.baseUrl!,
  }));
  // llama-server moved its default port to 9931; older builds and Docker use 8080.
  candidates.push({ presetId: "llamacpp", name: "llama.cpp server (port 8080)", baseUrl: "http://127.0.0.1:8080/v1" });
  const results = await Promise.all(
    candidates.map(async (c): Promise<DetectedServer | null> => {
      try {
        const base = c.baseUrl.replace(/\/+$/, "");
        const res = await fetch(`${base}/models`, {
          headers: { authorization: "Bearer kingagent-no-key" },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return null;
        return { ...c, models: parseModelList(await res.json().catch(() => ({}))) };
      } catch {
        return null;
      }
    }),
  );
  // Several presets can share a port: keep the first answer per URL.
  const seen = new Set<string>();
  return results.filter((r): r is DetectedServer => {
    if (!r || seen.has(r.baseUrl)) return false;
    seen.add(r.baseUrl);
    return true;
  });
}
