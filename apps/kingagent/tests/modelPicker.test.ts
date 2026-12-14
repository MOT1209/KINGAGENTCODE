import { describe, expect, it } from "vitest";
import { FREELLM_ROUTER, hasEffort, hasModelList, isChatModel, shortModel } from "../src/renderer/src/modelPickerLogic";
import type { ProviderConfig } from "../src/shared/types";

const cfg = (over: Partial<ProviderConfig>): ProviderConfig => ({ id: "x", kind: "openai-compatible", label: "X", model: "", maxTokens: 1000, contextLimit: 1000, ...over }) as ProviderConfig;

describe("model picker", () => {
  it("lists models for API providers; FreeLLMAPI, Claude Code CLI and ACP agents are chosen directly", () => {
    expect(hasModelList(cfg({ kind: "anthropic" }))).toBe(true);
    expect(hasModelList(cfg({ kind: "openai-compatible" }))).toBe(true);
    expect(hasModelList(cfg({ kind: "opencode-zen" }))).toBe(true);
    expect(hasModelList(cfg({ kind: "freellmapi" }))).toBe(false);
    expect(hasModelList(cfg({ kind: "claude-cli" }))).toBe(false);
    expect(hasModelList(cfg({ kind: "acp-agent" }))).toBe(false);
    expect(FREELLM_ROUTER).toBe("auto");
  });

  it("offers effort only where the Anthropic endpoint supports it", () => {
    expect(hasEffort(cfg({ kind: "anthropic" }))).toBe(true);
    expect(hasEffort(cfg({ kind: "anthropic", baseUrl: "https://compat.example/v1" }))).toBe(false);
    expect(hasEffort(cfg({ kind: "anthropic", baseUrl: "https://compat.example/v1", anthropicFeatures: { adaptiveThinking: true, effort: true, promptCaching: true, toolSearch: false, eagerToolStreaming: false } }))).toBe(true);
    expect(hasEffort(cfg({ kind: "openai-compatible" }))).toBe(false);
  });

  it("shortens model names for the button", () => {
    expect(shortModel("claude-opus-5-5")).toBe("Opus 5.5");
    expect(shortModel("claude-sonnet-4-20250514")).toBe("Sonnet 4");
    expect(shortModel("openai/gpt-6.2")).toBe("gpt-6.2");
    expect(shortModel("qwen3-coder:30b")).toBe("qwen3-coder:30b");
  });

  it("hides embedding and image models from the list", () => {
    const m = (type?: string) => ({ id: "m", type, pricing: "unknown" }) as never;
    expect(isChatModel(m())).toBe(true);
    expect(isChatModel(m("chat"))).toBe(true);
    expect(isChatModel(m("embedding"))).toBe(false);
    expect(isChatModel(m("image"))).toBe(false);
  });
});
