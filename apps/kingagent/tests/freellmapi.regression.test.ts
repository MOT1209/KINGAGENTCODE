// Regression guard for Gate 4I: adding FreeLLMAPI must not change any existing provider.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createProviderSession } from "../src/main/agent/providers";
import { AcpAgentSession } from "../src/main/agent/providers/acp";
import { AnthropicSession } from "../src/main/agent/providers/anthropic";
import { ClaudeCliSession } from "../src/main/agent/providers/claudeCli";
import { FreeLlmApiSession } from "../src/main/agent/providers/freellmapi";
import { OpenAICompatibleSession } from "../src/main/agent/providers/openaiCompatible";
import { OpenAIResponsesSession } from "../src/main/agent/providers/openaiResponses";
import { defaultSettings, normalizeSettings } from "../src/main/settings";
import { PROVIDER_PRESETS, findPreset, providerFromPreset } from "../src/shared/providerCatalog";

/** PROVIDER_PRESETS on main before Gate 4I (commit 7f8ceee): 59 presets, sha256 of their JSON. */
const MAIN_PRESET_COUNT = 59;
const MAIN_PRESETS_SHA256 = "4d1fbaa16d03234f0574ba28d57583e3ccd4476e444bac4a175e21f0a27ca0a9";

// Presets added after 7f8ceee: FreeLLMAPI (Gate 4I), OpenCode Zen and Go (Gate 4J). Everything else must be untouched.
const ADDED_LATER = new Set(["freellmapi", "opencode-zen", "opencode-go"]);
const existing = PROVIDER_PRESETS.filter((p) => !ADDED_LATER.has(p.presetId));

describe("existing providers are unchanged", () => {
  it("keeps every earlier preset byte-for-byte, in the same order", () => {
    expect(existing).toHaveLength(MAIN_PRESET_COUNT);
    expect(createHash("sha256").update(JSON.stringify(existing)).digest("hex")).toBe(MAIN_PRESETS_SHA256);
  });
  it("creates the same provider configs as before (no new fields on other kinds)", () => {
    for (const p of existing) {
      const json = JSON.stringify(providerFromPreset(p, p.presetId));
      expect(json, p.presetId).not.toMatch(/requestTimeoutMs|autoRefreshModels|disabled/);
    }
  });
  it("still builds the right session for each provider kind", () => {
    const make = (id: string) => createProviderSession(providerFromPreset(findPreset(id)!, id), "k", null);
    expect(make("anthropic")).toBeInstanceOf(AnthropicSession);
    expect(make("openai")).toBeInstanceOf(OpenAIResponsesSession);
    const or = make("openrouter");
    expect(or).toBeInstanceOf(OpenAICompatibleSession);
    expect(or).not.toBeInstanceOf(FreeLlmApiSession);
    expect(or.kind).toBe("openai-compatible");
    expect(make("ollama").kind).toBe("openai-compatible");
    expect(make("claude-cli")).toBeInstanceOf(ClaudeCliSession);
    const opencode = make("opencode-acp");
    expect(opencode).toBeInstanceOf(AcpAgentSession);
    expect(providerFromPreset(findPreset("opencode-acp")!, "opencode-acp")).toMatchObject({ kind: "acp-agent", command: "opencode", args: ["acp"] });
    expect(make("freellmapi")).toBeInstanceOf(FreeLlmApiSession);
  });
  it("loads settings saved by the previous version without changes", () => {
    const before = JSON.parse(JSON.stringify(defaultSettings()));
    const loaded = normalizeSettings(before);
    expect(loaded).toEqual(before);
    expect(normalizeSettings(JSON.parse(JSON.stringify(loaded)))).toEqual(loaded);
  });
  it("keeps the default providers of a fresh install", () => {
    expect(defaultSettings().providers.map((p) => p.id)).toEqual(["anthropic", "openai", "ollama", "claude-cli"]);
  });
});
