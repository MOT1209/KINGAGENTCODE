import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProviderSession } from "../src/main/agent/providers";
import { listModels } from "../src/main/providerTools";
import { SettingsStore, migrateProvider, normalizeSettings, type SecretCipher } from "../src/main/settings";
import {
  FREELLMAPI_DEFAULT_TIMEOUT_MS,
  FREELLMAPI_MAX_TIMEOUT_MS,
  FREELLMAPI_MIN_TIMEOUT_MS,
  FREELLMAPI_PRESET_ID,
  FREELLMAPI_SUGGESTED_BASE_URLS,
  clampTimeoutMs,
  normalizeFreeLlmBaseUrl,
} from "../src/shared/freellmapi";
import { CATEGORY_LABELS, DEFAULT_PRESET_IDS, findPreset, providerFromPreset } from "../src/shared/providerCatalog";
import type { ProviderConfig } from "../src/shared/types";

const cipher: SecretCipher = {
  available: () => true,
  encrypt: (s) => Buffer.from(s.split("").reverse().join("")),
  decrypt: (b) => b.toString().split("").reverse().join(""),
};

const freeLlm = (patch: Partial<ProviderConfig> = {}): ProviderConfig => ({
  ...providerFromPreset(findPreset(FREELLMAPI_PRESET_ID)!, "freellmapi"),
  ...patch,
});

describe("FreeLLMAPI provider registration", () => {
  it("is its own provider in its own catalog category, not an OpenAI preset", () => {
    const preset = findPreset(FREELLMAPI_PRESET_ID)!;
    expect(preset).toMatchObject({ name: "FreeLLMAPI", kind: "freellmapi", category: "gateway", needsKey: true, modelList: true, authStyle: "bearer" });
    expect(CATEGORY_LABELS.gateway).toMatch(/gateway/i);
    expect(preset.docsUrl).toBe("https://github.com/tashfeenahmed/freellmapi");
  });
  it("ships no hardcoded model catalog", () => {
    expect(findPreset(FREELLMAPI_PRESET_ID)!.models).toEqual([]);
    expect(freeLlm().model).toBe("");
  });
  it("creates a provider with the FreeLLMAPI defaults", () => {
    expect(freeLlm()).toMatchObject({
      kind: "freellmapi",
      presetId: "freellmapi",
      baseUrl: FREELLMAPI_SUGGESTED_BASE_URLS[0]!.url,
      wire: "chat-completions",
      requestTimeoutMs: FREELLMAPI_DEFAULT_TIMEOUT_MS,
      autoRefreshModels: true,
    });
  });
  it("is not added to fresh installations", () => {
    expect(DEFAULT_PRESET_IDS).not.toContain(FREELLMAPI_PRESET_ID);
  });
  it("offers both documented deployment URLs as suggestions", () => {
    expect(FREELLMAPI_SUGGESTED_BASE_URLS.map((s) => s.url)).toEqual(["http://localhost:3001/v1", "http://127.0.0.1:31415/v1"]);
  });
});

describe("FreeLLMAPI base URL normalization", () => {
  const ok = (input: string) => {
    const r = normalizeFreeLlmBaseUrl(input);
    if (!r.ok) throw new Error(`expected ${input} to be valid: ${r.error}`);
    return r;
  };
  const err = (input: string | undefined) => {
    const r = normalizeFreeLlmBaseUrl(input);
    if (r.ok) throw new Error(`expected ${input} to be rejected, got ${r.url}`);
    return r.error;
  };

  it("keeps a canonical URL unchanged", () => {
    expect(ok("http://localhost:3001/v1").url).toBe("http://localhost:3001/v1");
    expect(ok("http://127.0.0.1:31415/v1").url).toBe("http://127.0.0.1:31415/v1");
  });
  it("removes trailing slashes and surrounding spaces", () => {
    expect(ok("  http://localhost:3001/v1///  ").url).toBe("http://localhost:3001/v1");
  });
  it("never duplicates /v1", () => {
    expect(ok("http://localhost:3001/v1/v1").url).toBe("http://localhost:3001/v1");
    expect(ok("http://localhost:3001/V1/").url).toBe("http://localhost:3001/v1");
  });
  it("appends /v1 when it is missing", () => {
    expect(ok("http://localhost:3001").url).toBe("http://localhost:3001/v1");
    expect(ok("http://localhost:3001/").url).toBe("http://localhost:3001/v1");
  });
  it("strips endpoint paths pasted by mistake", () => {
    expect(ok("http://localhost:3001/v1/models").url).toBe("http://localhost:3001/v1");
    expect(ok("http://localhost:3001/v1/chat/completions").url).toBe("http://localhost:3001/v1");
  });
  it("keeps a reverse-proxy prefix and supports remote https deployments", () => {
    expect(ok("https://gw.example.com/freellm/v1").url).toBe("https://gw.example.com/freellm/v1");
    expect(ok("https://gw.example.com/freellm").url).toBe("https://gw.example.com/freellm/v1");
    expect(ok("https://gw.example.com/v1").warning).toBeUndefined();
  });
  it("never assumes a port", () => {
    expect(ok("http://localhost:8080/v1").url).toBe("http://localhost:8080/v1");
    expect(ok("https://gw.example.com").url).toBe("https://gw.example.com/v1");
  });
  it("warns about plain http to another computer but not to this one", () => {
    expect(ok("http://192.168.1.20:3001/v1").warning).toMatch(/unencrypted/);
    expect(ok("http://localhost:3001/v1").warning).toBeUndefined();
    expect(ok("http://127.0.0.1:31415/v1").warning).toBeUndefined();
    expect(ok("http://[::1]:3001/v1").warning).toBeUndefined();
  });
  it("rejects empty, scheme-less, malformed and non-http URLs", () => {
    expect(err(undefined)).toMatch(/Enter/);
    expect(err("   ")).toMatch(/Enter/);
    expect(err("localhost:3001/v1")).toMatch(/http:\/\//);
    expect(err("http://")).toMatch(/valid|host/);
    expect(err("ftp://localhost/v1")).toMatch(/http/);
    expect(err("file:///C:/x")).toMatch(/http/);
    expect(err("javascript://alert(1)")).toMatch(/http/);
  });
  it("rejects credentials, query strings and fragments", () => {
    expect(err("http://user:secret@localhost:3001/v1")).toMatch(/credentials/);
    expect(err("http://localhost:3001/v1?key=abc")).toMatch(/query/);
    expect(err("http://localhost:3001/v1#x")).toMatch(/query|fragment/);
  });
  it("does not echo a credential embedded in a rejected URL", () => {
    expect(err("http://user:supersecret@localhost:3001/v1")).not.toContain("supersecret");
  });
});

describe("FreeLLMAPI timeouts", () => {
  it("clamps to the supported range and defaults unusable values", () => {
    expect(clampTimeoutMs(undefined)).toBe(FREELLMAPI_DEFAULT_TIMEOUT_MS);
    expect(clampTimeoutMs(Number.NaN)).toBe(FREELLMAPI_DEFAULT_TIMEOUT_MS);
    expect(clampTimeoutMs("5000")).toBe(FREELLMAPI_DEFAULT_TIMEOUT_MS);
    expect(clampTimeoutMs(1)).toBe(FREELLMAPI_MIN_TIMEOUT_MS);
    expect(clampTimeoutMs(10_000_000)).toBe(FREELLMAPI_MAX_TIMEOUT_MS);
    expect(clampTimeoutMs(30_000)).toBe(30_000);
  });
});

describe("FreeLLMAPI settings persistence", () => {
  it("migrates a saved FreeLLMAPI provider to its canonical form", () => {
    const out = migrateProvider({
      id: "freellmapi",
      kind: "freellmapi",
      label: "FreeLLMAPI",
      model: "auto",
      baseUrl: "http://localhost:3001/v1/v1/",
      authStyle: "x-api-key",
      wire: "responses",
      maxTokens: 8192,
      contextLimit: 128_000,
      requestTimeoutMs: 999_999_999,
    });
    expect(out).toMatchObject({
      presetId: "freellmapi",
      baseUrl: "http://localhost:3001/v1",
      authStyle: "bearer",
      wire: "chat-completions",
      requestTimeoutMs: FREELLMAPI_MAX_TIMEOUT_MS,
      autoRefreshModels: true,
      model: "auto",
    });
  });
  it("keeps an invalid URL as typed so the UI can show the error", () => {
    expect(migrateProvider(freeLlm({ baseUrl: "not a url" })).baseUrl).toBe("not a url");
  });
  it("keeps the user's auto-refresh choice and the disabled flag", () => {
    expect(migrateProvider(freeLlm({ autoRefreshModels: false })).autoRefreshModels).toBe(false);
    expect(migrateProvider(freeLlm({ disabled: true })).disabled).toBe(true);
    expect("disabled" in migrateProvider(freeLlm({ disabled: false }))).toBe(false);
  });
  it("leaves existing providers untouched (backward compatibility)", () => {
    const s = normalizeSettings({
      providers: [
        { id: "openrouter", kind: "openai-compatible", label: "OpenRouter", model: "x", baseUrl: "https://openrouter.ai/api/v1", maxTokens: 1, contextLimit: 2 },
        { id: "claude-cli", kind: "claude-cli", label: "CLI", model: "", maxTokens: 0, contextLimit: 1 },
      ],
      activeProviderId: "openrouter",
    });
    expect(s.providers[0]).toEqual({
      id: "openrouter",
      kind: "openai-compatible",
      label: "OpenRouter",
      model: "x",
      baseUrl: "https://openrouter.ai/api/v1",
      maxTokens: 1,
      contextLimit: 2,
      wire: "chat-completions",
      authStyle: "bearer",
    });
    expect(s.providers[1]).toEqual({ id: "claude-cli", kind: "claude-cli", label: "CLI", model: "", maxTokens: 0, contextLimit: 1 });
  });

  describe("secret storage", () => {
    let dir: string;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-freellm-"));
    });
    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it("stores the unified key encrypted and only exposes hasSecret", () => {
      const store = new SettingsStore(dir, cipher);
      store.update({ ...store.get(), providers: [...store.get().providers, freeLlm()] });
      store.setSecret("freellmapi", "freellmapi-unified-key-123");
      const files = fs.readFileSync(path.join(dir, "secrets.json"), "utf8") + fs.readFileSync(path.join(dir, "settings.json"), "utf8");
      expect(files).not.toContain("freellmapi-unified-key-123");
      expect(JSON.stringify(store.get())).not.toContain("freellmapi-unified-key-123");
      expect(store.get().providers.find((p) => p.id === "freellmapi")?.hasSecret).toBe(true);
      expect(store.getSecret("freellmapi")).toBe("freellmapi-unified-key-123");
    });

    it("deletes only the removed provider's key, so a re-added provider starts without it", () => {
      const store = new SettingsStore(dir, cipher);
      const withFree = { ...store.get(), providers: [...store.get().providers, freeLlm()] };
      withFree.mcpServers = withFree.mcpServers.map((s, i) => (i === 0 ? { ...s, env: { TOKEN: "mcp-secret" } } : s));
      store.update(withFree);
      store.setSecret("freellmapi", "unified-key");
      store.setSecret("anthropic", "sk-ant");

      const without = store.get();
      store.update({ ...without, providers: without.providers.filter((p) => p.id !== "freellmapi") });
      expect(store.getSecret("freellmapi")).toBeUndefined();
      expect(store.getSecret("anthropic")).toBe("sk-ant");
      expect(store.get().mcpServers[0]!.env).toEqual({ TOKEN: "mcp-secret" });
      expect(store.get().providers.map((p) => p.id)).toEqual(DEFAULT_PRESET_IDS);

      // Same id again: the old key must not come back.
      store.update({ ...store.get(), providers: [...store.get().providers, freeLlm()] });
      expect(store.get().providers.find((p) => p.id === "freellmapi")?.hasSecret).toBe(false);
      expect(new SettingsStore(dir, cipher).getSecret("freellmapi")).toBeUndefined();
    });

    it("keeps a key stored for a draft provider that has not been saved yet", () => {
      const store = new SettingsStore(dir, cipher);
      store.setSecret("freellmapi", "draft-key"); // provider exists only in the renderer draft
      store.update({ ...store.get(), theme: "light" }); // an unrelated save
      expect(store.getSecret("freellmapi")).toBe("draft-key");
    });
  });
});

describe("FreeLLMAPI runtime identity", () => {
  it("creates a session that reports the freellmapi kind", () => {
    expect(createProviderSession(freeLlm({ model: "auto" }), "k", null).kind).toBe("freellmapi");
    const oa = providerFromPreset(findPreset("openrouter")!, "openrouter");
    expect(createProviderSession(oa, "k", null).kind).toBe("openai-compatible");
  });
  it("restores its own conversation state but not another provider kind's", () => {
    const state = { messages: [{ role: "user", content: "hi" }] };
    const own = createProviderSession(freeLlm({ model: "auto" }), "k", { kind: "freellmapi", state });
    expect(own.serialize()).toEqual(state);
    const foreign = createProviderSession(freeLlm({ model: "auto" }), "k", { kind: "openai-compatible", state });
    expect(foreign.serialize()).toEqual({ messages: [] });
  });
  it("refuses to list models with an invalid URL or without a key, before any request", async () => {
    await expect(listModels(freeLlm({ baseUrl: "localhost:3001" }), "k")).rejects.toThrow(/http:\/\//);
    await expect(listModels(freeLlm(), undefined)).rejects.toThrow(/unified API key/);
  });
});
