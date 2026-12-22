/** Phase 5.2 live check: a REAL vision model (local Ollama, free) describes a real screenshot
 * through the app's own provider stack (analyzeScreenshot → createProviderSession).
 *
 *   KINGAGENT_LIVE_VISION=1 [KINGAGENT_VISION_MODEL=qwen2.5vl:3b] npx vitest run tests/phase52Vision.live.test.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultSettings } from "../src/main/settings";
import { analyzeScreenshot } from "../src/main/windows/vision";

const live = process.env.KINGAGENT_LIVE_VISION === "1";
const SHOT = path.resolve(__dirname, "../../../reports/phase_5_2_e2e/06-panel-screenshot.png");

describe.skipIf(!live)("Phase 5.2 live vision with a real model", () => {
  it("returns validated observations for a real screenshot", { timeout: 300_000 }, async () => {
    const cfg = { ...defaultSettings().providers.find((p) => p.id === "ollama")!, baseUrl: "http://localhost:11434/v1", model: process.env.KINGAGENT_VISION_MODEL ?? "qwen2.5vl:3b" };
    const started = Date.now();
    const obs = await analyzeScreenshot({ cfg, apiKey: undefined, pngBase64: fs.readFileSync(SHOT).toString("base64"), cwd: os.tmpdir(), signal: new AbortController().signal, timeoutMs: 280_000 });
    console.log(`LIVE_VISION ${cfg.model} ${Date.now() - started} ms\n${JSON.stringify(obs, null, 1)}`);
    expect(obs.summary.length + obs.elements.length).toBeGreaterThan(0);
    expect(obs.confidence).toBeGreaterThanOrEqual(0);
    expect(obs.confidence).toBeLessThanOrEqual(1);
  });
});
