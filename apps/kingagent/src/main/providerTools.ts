import Anthropic from "@anthropic-ai/sdk";
import { fetchFreeLlmModels } from "./freellmapi";
import { PROVIDER_PRESETS, unfilledPlaceholders } from "../shared/providerCatalog";
import type { ProviderConfig } from "../shared/types";
import { clientOptions } from "./agent/providers/anthropic";
import { requestHeaders } from "./agent/providers/openaiCompatible";

export interface DetectedServer {
  presetId: string;
  name: string;
  baseUrl: string;
  models: string[];
}

const MODEL_CAP = 2000;

function checkBase(cfg: ProviderConfig): string {
  const missing = unfilledPlaceholders(cfg.baseUrl);
  if (missing.length) throw new Error(`Fill in ${missing.map((m) => `{${m}}`).join(", ")} in the base URL first.`);
  return (cfg.baseUrl ?? "").replace(/\/+$/, "");
}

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
  if (cfg.kind === "anthropic") {
    if (cfg.baseUrl) checkBase(cfg);
    const client = new Anthropic(clientOptions(cfg, apiKey));
    const ids: string[] = [];
    for await (const m of client.models.list({ limit: 100 }, { signal })) {
      ids.push(m.id);
      if (ids.length >= MODEL_CAP) break;
    }
    return ids;
  }
  if (cfg.kind === "freellmapi") {
    // Plain ids for generic callers; the FreeLLMAPI panel uses the full catalog (statuses, capabilities).
    const { models } = await fetchFreeLlmModels(cfg, apiKey, "all", signal);
    return models.map((m) => m.id);
  }
  if (cfg.kind === "openai-compatible") {
    const base = checkBase(cfg);
    if (!/^https?:\/\//i.test(base)) throw new Error("Set an http(s) base URL first.");
    const res = await fetch(`${base}/models`, {
      headers: requestHeaders(cfg, apiKey),
      signal: signal ?? AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 300);
      throw new Error(`${cfg.label} returned HTTP ${res.status} for /models. ${detail}`);
    }
    const ids = parseModelList(await res.json());
    if (!ids.length) throw new Error(`${cfg.label} returned no models.`);
    return ids;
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
