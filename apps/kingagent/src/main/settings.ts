import fs from "node:fs";
import { normalizeSessionMode } from "../shared/modes";
import path from "node:path";
import type { ProviderConfig, Settings } from "../shared/types";
import { tm } from "./i18n";
import { REA_SERVER_ID, defaultReaServer } from "../rea/shared/reaConfig";
import { FREELLMAPI_PRESET_ID, clampTimeoutMs, normalizeFreeLlmBaseUrl } from "../shared/freellmapi";
import { ANTHROPIC_COMPAT, ANTHROPIC_FULL, DEFAULT_PRESET_IDS, findPreset, providerFromPreset } from "../shared/providerCatalog";

/** Encryption backed by the OS (Electron safeStorage → DPAPI on Windows). */
export interface SecretCipher {
  available(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

export function defaultProviders(): ProviderConfig[] {
  return DEFAULT_PRESET_IDS.map((presetId) => providerFromPreset(findPreset(presetId)!, presetId));
}

/** Fill fields that providers saved by older versions lack. */
export function migrateProvider(p: ProviderConfig): ProviderConfig {
  const out = { ...p };
  if (out.kind === "anthropic" && !out.anthropicFeatures) {
    // Before presets existed every Anthropic provider pointed at api.anthropic.com.
    out.anthropicFeatures = out.baseUrl ? { ...ANTHROPIC_COMPAT } : { ...ANTHROPIC_FULL };
    if (!out.baseUrl) out.presetId ??= "anthropic";
  }
  if (out.kind === "openai-compatible") {
    out.wire ??= "chat-completions";
    out.authStyle ??= "bearer";
  }
  if (out.kind === "acp-agent") out.args = Array.isArray(out.args) ? out.args : [];
  if (out.kind === "freellmapi") {
    out.presetId ??= FREELLMAPI_PRESET_ID;
    out.wire = "chat-completions";
    out.authStyle = "bearer";
    out.requestTimeoutMs = clampTimeoutMs(out.requestTimeoutMs);
    out.autoRefreshModels = out.autoRefreshModels !== false;
    // Store the canonical form; an invalid URL is kept as typed so the UI can show the error.
    const base = normalizeFreeLlmBaseUrl(out.baseUrl);
    if (base.ok) out.baseUrl = base.url;
  }
  if (out.kind === "opencode-zen" || out.kind === "opencode-go") {
    // The endpoint is fixed by the service and each model's catalog entry; nothing user-set may redirect the key.
    out.presetId ??= out.kind;
    out.authStyle = "bearer";
    delete out.baseUrl;
    delete out.wire;
    delete out.extraBody;
  }
  if (out.disabled !== true) delete out.disabled;
  return out;
}

export function defaultSettings(): Settings {
  return {
    theme: "dark",
    language: "system",
    agentLanguage: "auto",
    fontScale: 1,
    defaultSessionMode: "plan",
    activeProviderId: "anthropic",
    providers: defaultProviders(),
    permissions: {
      readFiles: "allow",
      writeFiles: "ask",
      runCommands: "ask",
      mcpTools: "ask",
      git: "ask",
    },
    mcpServers: [defaultReaServer()],
    recentProjects: [],
  };
}

export const FONT_SCALE_MIN = 0.9;
export const FONT_SCALE_MAX = 1.25;

export function clampFontScale(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : 1;
  return Math.round(Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, n)) * 100) / 100;
}

/** Merge a possibly old or partial settings file onto the current defaults. */
export function normalizeSettings(raw: unknown): Settings {
  const base = defaultSettings();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Partial<Settings>;
  const providers = Array.isArray(r.providers) && r.providers.length ? r.providers : base.providers;
  const servers = Array.isArray(r.mcpServers) ? [...r.mcpServers] : [];
  if (!servers.some((s) => s.id === REA_SERVER_ID)) servers.unshift(defaultReaServer());
  const settings: Settings = {
    theme: r.theme === "light" ? "light" : "dark",
    language: r.language === "en" || r.language === "ar" ? r.language : "system",
    agentLanguage: r.agentLanguage === "en" || r.agentLanguage === "ar" ? r.agentLanguage : "auto",
    fontScale: clampFontScale(r.fontScale),
    // "build" (before 0.4) becomes "manual", which asks exactly as "build" did.
    defaultSessionMode: normalizeSessionMode(r.defaultSessionMode),
    providers: providers.map((p) => {
      const { hasSecret: _ignored, ...rest } = p;
      return migrateProvider(rest);
    }),
    activeProviderId: r.activeProviderId ?? base.activeProviderId,
    permissions: { ...base.permissions, ...(r.permissions ?? {}) },
    mcpServers: servers.map((s) => ({
      ...s,
      args: Array.isArray(s.args) ? s.args : [],
      disabledTools: Array.isArray(s.disabledTools) ? s.disabledTools : [],
      toolPermissions: s.toolPermissions ?? {},
      startupTimeoutMs: s.startupTimeoutMs ?? 60_000,
    })),
    recentProjects: Array.isArray(r.recentProjects) ? r.recentProjects.slice(0, 12) : [],
  };
  if (!settings.providers.some((p) => p.id === settings.activeProviderId)) {
    settings.activeProviderId = settings.providers[0]!.id;
  }
  return settings;
}

/** Key prefix in secrets.json for a server's encrypted MCP environment. */
const MCP_ENV_PREFIX = "mcp-env:";

export class SettingsStore {
  private settings: Settings;
  private secrets: Record<string, string>;
  private readonly settingsFile: string;
  private readonly secretsFile: string;

  constructor(
    dir: string,
    private readonly cipher: SecretCipher,
  ) {
    fs.mkdirSync(dir, { recursive: true });
    this.settingsFile = path.join(dir, "settings.json");
    this.secretsFile = path.join(dir, "secrets.json");
    this.settings = normalizeSettings(readJson(this.settingsFile));
    const secrets = readJson(this.secretsFile);
    this.secrets = secrets && typeof secrets === "object" ? (secrets as Record<string, string>) : {};
    const hadPlaintextEnv = this.settings.mcpServers.some((s) => s.env && Object.keys(s.env).length > 0);
    this.restoreMcpEnv();
    // One-time migration: MCP environment values that older versions kept in
    // settings.json move into the encrypted secrets file (written first, so a
    // crash between the two writes cannot lose them).
    if (hadPlaintextEnv && this.cipher.available()) this.persist();
  }

  /** Merge encrypted MCP environment values into the in-memory settings. */
  private restoreMcpEnv(): void {
    for (const server of this.settings.mcpServers) {
      const stored = this.secrets[MCP_ENV_PREFIX + server.id];
      if (!stored || !this.cipher.available()) continue;
      try {
        const env = JSON.parse(this.cipher.decrypt(Buffer.from(stored, "base64"))) as Record<string, string>;
        // Values still present in settings.json (older versions) win over the stored copy.
        server.env = { ...env, ...(server.env ?? {}) };
      } catch {
        // Undecryptable (e.g. copied from another Windows account): keep the entry untouched.
      }
    }
  }

  /**
   * Write settings and secrets. With OS encryption, MCP environment values go to
   * secrets.json (encrypted) and are left out of settings.json; without it they
   * stay in settings.json as before, and the UI says so.
   */
  private persist(): void {
    const encrypt = this.cipher.available();
    if (encrypt) {
      const ids = new Set(this.settings.mcpServers.map((s) => s.id));
      for (const key of Object.keys(this.secrets)) {
        if (key.startsWith(MCP_ENV_PREFIX) && !ids.has(key.slice(MCP_ENV_PREFIX.length))) delete this.secrets[key];
      }
      for (const s of this.settings.mcpServers) {
        const key = MCP_ENV_PREFIX + s.id;
        if (s.env && Object.keys(s.env).length > 0) this.secrets[key] = this.cipher.encrypt(JSON.stringify(s.env)).toString("base64");
        else delete this.secrets[key];
      }
      writeJsonAtomic(this.secretsFile, this.secrets);
    }
    const { mcpEnvEncrypted: _flag, ...base } = this.settings;
    const onDisk: Settings = encrypt ? { ...base, mcpServers: base.mcpServers.map(({ env: _env, ...rest }) => rest) } : base;
    writeJsonAtomic(this.settingsFile, onDisk);
  }

  /** Settings for the renderer: secrets are reduced to a `hasSecret` flag. */
  get(): Settings {
    return {
      ...this.settings,
      providers: this.settings.providers.map((p) => ({ ...p, hasSecret: Boolean(this.secrets[p.id]) })),
      mcpEnvEncrypted: this.cipher.available(),
    };
  }

  update(next: Settings): Settings {
    const before = new Set(this.settings.providers.map((p) => p.id));
    this.settings = normalizeSettings(next);
    // A provider removed from the saved settings takes its stored key with it, so a
    // provider added later under the same id never inherits the old credential.
    // Only providers that were saved before are pruned: a key stored for a new,
    // not-yet-saved draft provider survives unrelated saves.
    const after = new Set(this.settings.providers.map((p) => p.id));
    let pruned = false;
    for (const id of before) {
      if (!after.has(id) && id in this.secrets) {
        delete this.secrets[id];
        pruned = true;
      }
    }
    if (pruned) writeJsonAtomic(this.secretsFile, this.secrets);
    this.persist();
    return this.get();
  }

  addRecentProject(root: string): void {
    const recent = [root, ...this.settings.recentProjects.filter((p) => p.toLowerCase() !== root.toLowerCase())];
    this.settings.recentProjects = recent.slice(0, 12);
    this.persist();
  }

  encryptionAvailable(): boolean {
    return this.cipher.available();
  }

  setSecret(providerId: string, secret: string | null): void {
    if (secret === null || secret === "") {
      delete this.secrets[providerId];
    } else {
      if (!this.cipher.available()) {
        throw new Error(tm("main.settings.noEncryption"));
      }
      this.secrets[providerId] = this.cipher.encrypt(secret).toString("base64");
    }
    writeJsonAtomic(this.secretsFile, this.secrets);
  }

  getSecret(providerId: string): string | undefined {
    const stored = this.secrets[providerId];
    if (!stored || !this.cipher.available()) return undefined;
    try {
      return this.cipher.decrypt(Buffer.from(stored, "base64"));
    } catch {
      return undefined;
    }
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

export function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(tmp, file);
}
