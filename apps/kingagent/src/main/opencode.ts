// OpenCode Zen / Go client for the main process: catalog discovery and token-free
// connection tests. The key never leaves main and is only sent to https://opencode.ai.
import {
  OPENCODE_SERVICES,
  parseGoUsage,
  parseOpenCodeCatalog,
  type OpenCodeService,
} from "../shared/opencode";
import type { CatalogModel, ProviderTestResult } from "../shared/modelCatalog";
import { statusFromHttp } from "../shared/modelCatalog";
import { getJson, HttpJsonError } from "./httpJson";
import { ProviderError } from "./agent/providers/types";
import { tm } from "./i18n";

let clientVersion = "0.0.0";
/** Set once at startup from app.getVersion(). */
export function setClientVersion(v: string): void {
  if (/^[0-9A-Za-z.+-]{1,40}$/.test(v)) clientVersion = v;
}
/** OpenCode asks clients to identify themselves with their own User-Agent (docs/go). */
export function openCodeUserAgent(): string {
  return `KingAgent/${clientVersion} (+https://alking.ai)`;
}

export const OPENCODE_TIMEOUT_MS = 20_000;

export function openCodeHeaders(apiKey: string | undefined): Record<string, string> {
  return {
    accept: "application/json",
    "user-agent": openCodeUserAgent(),
    ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
  };
}

/**
 * The service's model catalog. With a key the request also proves the key is valid
 * (OpenCode answers 401 to an invalid credential); without one the public list is read.
 */
export async function fetchOpenCodeCatalog(service: OpenCodeService, apiKey: string | undefined, signal?: AbortSignal): Promise<CatalogModel[]> {
  const info = OPENCODE_SERVICES[service];
  const { body } = await getJson(info.catalogUrl, { headers: openCodeHeaders(apiKey), timeoutMs: OPENCODE_TIMEOUT_MS, signal, secrets: [apiKey], label: info.label });
  const models = parseOpenCodeCatalog(body, service);
  if (!models) throw new HttpJsonError(`${info.label} did not return a model list ({"data": [...]}).`, 200);
  return models;
}

function result(partial: Omit<ProviderTestResult, "kind" | "checkedAt">): ProviderTestResult {
  return { kind: "connection", checkedAt: new Date().toISOString(), ...partial };
}

export function testResultFromError(err: unknown, started: number, kind: ProviderTestResult["kind"] = "connection", model?: string): ProviderTestResult {
  const e = err instanceof HttpJsonError ? err : new HttpJsonError(err instanceof Error ? err.message : String(err));
  // Messages are translated, so the status comes from the error's fields, never its text.
  const status =
    err instanceof ProviderError && err.status
      ? err.status
      : e.network
        ? e.timeout
          ? "SERVICE_UNAVAILABLE"
          : "INVALID_ENDPOINT"
        : e.httpStatus
          ? statusFromHttp(e.httpStatus, e.detail)
          : "UNKNOWN_ERROR";
  return { kind, status, message: e.message, ...(e.httpStatus ? { httpStatus: e.httpStatus } : {}), ...(model ? { model } : {}), ms: Date.now() - started, checkedAt: new Date().toISOString() };
}

/**
 * Token-free check. Zen: authenticated GET /inference/v1/models. Go: GET /inference/go/v1/usage
 * (checks the key and the Go subscription and returns the usage meters), then the catalog.
 */
export async function testOpenCodeConnection(
  service: OpenCodeService,
  apiKey: string | undefined,
  signal?: AbortSignal,
): Promise<{ result: ProviderTestResult; models?: CatalogModel[] }> {
  const info = OPENCODE_SERVICES[service];
  const started = Date.now();
  if (!apiKey) {
    return { result: result({ status: "INVALID_API_KEY", message: tm("main.test.ocNoKey", { url: info.keyUrl }), ms: 0 }) };
  }
  const details: string[] = [];
  try {
    if (service === "go") {
      try {
        const usage = await getJson(info.usageUrl!, { headers: openCodeHeaders(apiKey), timeoutMs: OPENCODE_TIMEOUT_MS, signal, secrets: [apiKey], label: info.label });
        for (const m of parseGoUsage(usage.body)) {
          details.push(`${m.name}: ${m.percent !== undefined ? tm("main.test.ocUsed", { percent: Math.round(m.percent) }) : ""}${m.status ? ` (${m.status})` : ""}${m.resetsAt ? tm("main.test.ocResets", { at: m.resetsAt }) : ""}`.trim());
        }
      } catch (err) {
        if (err instanceof HttpJsonError && err.httpStatus === 403 && /entitlement|subscription/i.test(err.detail)) {
          return {
            result: result({
              status: "INVALID_API_KEY",
              httpStatus: 403,
              message: tm("main.test.ocNoGo"),
              ms: Date.now() - started,
            }),
          };
        }
        throw err;
      }
    }
    const models = await fetchOpenCodeCatalog(service, apiKey, signal);
    const usable = models.filter((m) => m.usable).length;
    return {
      models,
      result: result({
        status: "CONNECTED",
        httpStatus: 200,
        message: tm("main.test.ocAccepted", { label: info.label, count: models.length, usable }),
        details,
        ms: Date.now() - started,
      }),
    };
  } catch (err) {
    if (signal?.aborted) throw err;
    return { result: testResultFromError(err, started) };
  }
}
