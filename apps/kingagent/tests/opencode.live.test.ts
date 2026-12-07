// LIVE OpenCode Zen / Go validation (Gate 4J). Opt-in; every block is skipped unless enabled.
// The key comes only from the environment and is never printed.
//
//   KINGAGENT_LIVE_OPENCODE=1            public checks: both catalogs, and an invalid key is
//                                        rejected (no account needed, no tokens used)
//   KINGAGENT_LIVE_OPENCODE_KEY          a real key: connection test, one tiny completion
//   KINGAGENT_LIVE_OPENCODE_SERVICE      "zen" (default) or "go"
//   KINGAGENT_LIVE_OPENCODE_MODEL        model id for the completion (default: first usable paid chat model with tools)
//
// The completion asks for at most 16 output tokens. With Zen it is billed to your balance;
// with Go it uses a little of the subscription allowance.
import os from "node:os";
import { describe, expect, it } from "vitest";
import { testConnection, testSelectedModel } from "../src/main/modelDiscovery";
import { fetchOpenCodeCatalog, testOpenCodeConnection } from "../src/main/opencode";
import type { OpenCodeService } from "../src/shared/opencode";
import { findPreset, providerFromPreset } from "../src/shared/providerCatalog";

const PUBLIC = process.env.KINGAGENT_LIVE_OPENCODE === "1";
const KEY = process.env.KINGAGENT_LIVE_OPENCODE_KEY;
const SERVICE: OpenCodeService = process.env.KINGAGENT_LIVE_OPENCODE_SERVICE === "go" ? "go" : "zen";
const T = 90_000;

describe.skipIf(!PUBLIC)("LIVE OpenCode public endpoints (no account)", () => {
  for (const service of ["zen", "go"] as const) {
    it(
      `${service}: the public catalog parses, with usable chat models on documented roots`,
      async () => {
        const models = await fetchOpenCodeCatalog(service, undefined);
        const usable = models.filter((m) => m.usable);
        console.log(`[live] ${service}: ${models.length} models, ${usable.length} usable in KingAgent, wires: ${[...new Set(usable.map((m) => m.wire))].join(", ")}`);
        expect(models.length).toBeGreaterThan(0);
        expect(usable.length).toBeGreaterThan(0);
        for (const m of usable) expect(m.apiBaseUrl!.startsWith(service === "go" ? "https://opencode.ai/inference/go/" : "https://opencode.ai/inference/")).toBe(true);
        // Nothing in OpenCode's catalog is verified-free: zero cost is a limited-time trial.
        expect(models.filter((m) => m.pricing === "free" || m.pricing === "free-tier")).toEqual([]);
      },
      T,
    );
    it(
      `${service}: an invalid key is rejected as INVALID_API_KEY`,
      async () => {
        const { result } = await testOpenCodeConnection(service, "sk-kingagent-invalid-key-0000");
        console.log(`[live] ${service} invalid key → ${result.status} (HTTP ${result.httpStatus ?? "-"})`);
        expect(result.status).toBe("INVALID_API_KEY");
        expect(JSON.stringify(result)).not.toContain("sk-kingagent-invalid-key-0000");
      },
      T,
    );
  }
});

describe.skipIf(!KEY)(`LIVE OpenCode ${SERVICE} with a real key`, () => {
  const kind = SERVICE === "go" ? "opencode-go" : "opencode-zen";
  const base = { ...providerFromPreset(findPreset(kind)!, `${kind}-live`), label: `OpenCode ${SERVICE} (live)` };

  it(
    "Test connection reports CONNECTED",
    async () => {
      const r = await testConnection(base, KEY, null);
      console.log(`[live] connection: ${r.status} — ${r.message}${r.details ? ` · ${r.details.join(" · ")}` : ""}`);
      expect(r.status).toBe("CONNECTED");
    },
    T,
  );

  it(
    "Test selected model answers (≤16 output tokens)",
    async () => {
      const models = await fetchOpenCodeCatalog(SERVICE, KEY);
      const id =
        process.env.KINGAGENT_LIVE_OPENCODE_MODEL ??
        models.find((m) => m.usable && m.pricing === "paid" && m.supportsTools === true && m.wire === "chat-completions")?.id;
      expect(id, "no usable model found").toBeTruthy();
      const model = models.find((m) => m.id === id);
      const r = await testSelectedModel({ cfg: { ...base, model: id! }, apiKey: KEY, openCodeModel: async () => model, cwd: os.tmpdir() });
      console.log(`[live] model ${id}: ${r.status} — ${r.message}`);
      expect(r.status).toBe("CONNECTED");
    },
    T,
  );
});
