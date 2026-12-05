import { useMemo, useState } from "react";
import {
  ANTHROPIC_COMPAT,
  ANTHROPIC_FULL,
  CATEGORY_LABELS,
  PROVIDER_PRESETS,
  findPreset,
  providerFromPreset,
  unfilledPlaceholders,
  type ProviderCategory,
  type ProviderPreset,
} from "../../shared/providerCatalog";
import type { AnthropicFeatures, AuthStyle, ProviderConfig, Settings } from "../../shared/types";
import { errorText, king } from "./api";
import { Icon } from "./brand";

type Detected = Array<{ presetId: string; name: string; baseUrl: string; models: string[] }>;

const KIND_LABEL: Record<ProviderConfig["kind"], string> = {
  anthropic: "Anthropic Messages",
  "openai-compatible": "OpenAI-compatible",
  "claude-cli": "Claude Code CLI",
  "acp-agent": "ACP agent",
};

const FEATURE_LABELS: Array<[keyof AnthropicFeatures, string]> = [
  ["adaptiveThinking", "Adaptive thinking"],
  ["effort", "Effort parameter"],
  ["promptCaching", "Prompt caching"],
  ["toolSearch", "Tool search for large MCP catalogs (REA)"],
  ["eagerToolStreaming", "Eager tool-input streaming"],
];

function headersToText(h: Record<string, string> | undefined): string {
  return Object.entries(h ?? {})
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

function textToHeaders(text: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return Object.keys(out).length ? out : undefined;
}

function uniqueId(base: string, taken: string[]): string {
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base}-${i}`)) return `${base}-${i}`;
}

function openLink(url: string | undefined) {
  if (url?.startsWith("https://")) void king.app.openExternal(url);
}

/* ---------- catalog picker ---------- */

function Catalog({ onPick, onCancel }: { onPick: (p: ProviderPreset, override?: { baseUrl: string; models: string[] }) => void; onCancel: () => void }) {
  const [query, setQuery] = useState("");
  const [detected, setDetected] = useState<Detected | null>(null);
  const [detecting, setDetecting] = useState(false);
  const q = query.toLowerCase();
  const groups = useMemo(() => {
    const map = new Map<ProviderCategory, ProviderPreset[]>();
    for (const p of PROVIDER_PRESETS) {
      if (q && !`${p.name} ${p.presetId} ${p.notes ?? ""}`.toLowerCase().includes(q)) continue;
      map.set(p.category, [...(map.get(p.category) ?? []), p]);
    }
    return [...map.entries()];
  }, [q]);

  const detect = async () => {
    setDetecting(true);
    try {
      setDetected(await king.providers.detectLocal());
    } finally {
      setDetecting(false);
    }
  };

  return (
    <div>
      <div className="row" style={{ marginBottom: 12 }}>
        <input type="text" autoFocus placeholder="Search providers" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="btn" onClick={onCancel}>
          Back
        </button>
      </div>
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="row">
          <Icon name="search" size={15} />
          <b>Local servers</b>
          <span className="faint" style={{ fontSize: 12 }}>
            Ollama, LM Studio, llama.cpp, Jan, vLLM…
          </span>
          <span className="spacer" />
          <button className="btn sm" disabled={detecting} onClick={() => void detect()}>
            {detecting ? "Scanning…" : "Detect running servers"}
          </button>
        </div>
        {detected && (
          <div style={{ marginTop: 8 }}>
            {detected.length === 0 && <div className="faint">No local server answered on its default port.</div>}
            {detected.map((d) => (
              <div key={d.baseUrl} className="list-item" style={{ padding: "6px 4px" }} onClick={() => onPick(findPreset(d.presetId)!, { baseUrl: d.baseUrl, models: d.models })}>
                <span className="dot ok" />
                <div className="grow">
                  <div className="title">{d.name}</div>
                  <div className="faint mono" style={{ fontSize: 11 }}>
                    {d.baseUrl} · {d.models.length} model(s)
                  </div>
                </div>
                <Icon name="plus" size={14} />
              </div>
            ))}
          </div>
        )}
      </div>
      {groups.map(([cat, presets]) => (
        <div key={cat} style={{ marginBottom: 14 }}>
          <h4 className="faint" style={{ margin: "0 0 6px", fontSize: 11, letterSpacing: 0.7, textTransform: "uppercase" }}>
            {CATEGORY_LABELS[cat]}
          </h4>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
            {presets.map((p) => (
              <button key={p.presetId} className="btn" style={{ justifyContent: "flex-start", whiteSpace: "normal", textAlign: "left", height: "auto", padding: "8px 10px" }} onClick={() => onPick(p)}>
                <div>
                  <div style={{ fontWeight: 600 }}>
                    {p.name} {p.terms && <span className="chip warn">terms</span>}
                  </div>
                  <div className="faint" style={{ fontSize: 11 }}>
                    {KIND_LABEL[p.kind]}
                    {p.wire === "responses" ? " · Responses API" : ""}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ---------- editor ---------- */

function Editor({
  provider,
  isActive,
  canRemove,
  encryptionAvailable,
  onChange,
  onActivate,
  onRemove,
  onSecretsSaved,
}: {
  provider: ProviderConfig;
  isActive: boolean;
  canRemove: boolean;
  encryptionAvailable: boolean;
  onChange: (patch: Partial<ProviderConfig>) => void;
  onActivate: () => void;
  onRemove: () => void;
  onSecretsSaved: (saved: Settings) => void;
}) {
  const preset = findPreset(provider.presetId);
  const [keyInput, setKeyInput] = useState("");
  const [models, setModels] = useState<string[] | null>(null);
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [headersText, setHeadersText] = useState(headersToText(provider.headers));
  const [bodyText, setBodyText] = useState(provider.extraBody ? JSON.stringify(provider.extraBody, null, 2) : "");
  const [bodyError, setBodyError] = useState<string | null>(null);
  const missing = unfilledPlaceholders(provider.baseUrl);
  const usesKey = provider.kind === "anthropic" || provider.kind === "openai-compatible";
  const features = provider.anthropicFeatures ?? (provider.baseUrl ? ANTHROPIC_COMPAT : ANTHROPIC_FULL);
  const suggestions = [...new Set([...(preset?.models ?? []), ...(models ?? [])])];

  const fetchModels = async () => {
    setFetching(true);
    setError(null);
    try {
      const list = await king.providers.listModels(provider);
      setModels(list);
      if (!provider.model && list[0]) onChange({ model: list[0] });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setFetching(false);
    }
  };

  const storeKey = async (value: string | null) => {
    setError(null);
    try {
      onSecretsSaved(await king.settings.setSecret(provider.id, value));
      setKeyInput("");
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div>
      <div className="row" style={{ marginBottom: 10 }}>
        <input type="text" value={provider.label} onChange={(e) => onChange({ label: e.target.value })} style={{ fontWeight: 600 }} />
        {isActive ? (
          <span className="chip gold">active</span>
        ) : (
          <button className="btn sm" onClick={onActivate}>
            Use this provider
          </button>
        )}
        {canRemove && (
          <button className="icon-btn" title="Remove provider" onClick={onRemove}>
            <Icon name="trash" size={15} />
          </button>
        )}
      </div>
      <div className="row faint" style={{ fontSize: 12, marginBottom: 10, flexWrap: "wrap" }}>
        <span className="chip">{KIND_LABEL[provider.kind]}</span>
        {preset && <span>{CATEGORY_LABELS[preset.category]}</span>}
        {preset?.docsUrl && (
          <a style={{ color: "var(--info)", cursor: "pointer" }} onClick={() => openLink(preset.docsUrl)}>
            Docs
          </a>
        )}
        {preset?.keyUrl && (
          <a style={{ color: "var(--info)", cursor: "pointer" }} onClick={() => openLink(preset.keyUrl)}>
            Get an API key
          </a>
        )}
      </div>
      {preset?.terms && (
        <div className="notice warn" style={{ marginBottom: 10 }}>
          <b>Terms:</b> {preset.terms}
        </div>
      )}
      {preset?.notes && (
        <div className="notice" style={{ marginBottom: 12 }}>
          {preset.notes}
        </div>
      )}

      {(provider.kind === "anthropic" || provider.kind === "openai-compatible") && (
        <>
          <label className="field">
            Base URL{provider.kind === "anthropic" ? " (empty = api.anthropic.com)" : ""}
            <input type="text" className="mono" value={provider.baseUrl ?? ""} onChange={(e) => onChange({ baseUrl: e.target.value.trim() || undefined })} />
          </label>
          {missing.length > 0 && (
            <div className="notice warn" style={{ marginTop: -6, marginBottom: 12 }}>
              Replace {missing.map((m) => `{${m}}`).join(", ")} in the base URL.
            </div>
          )}
          <div className="grid-2">
            <label className="field">
              Auth header
              <select value={provider.authStyle ?? (provider.kind === "anthropic" ? "x-api-key" : "bearer")} onChange={(e) => onChange({ authStyle: e.target.value as AuthStyle })}>
                <option value="bearer">Authorization: Bearer</option>
                <option value="x-api-key">x-api-key</option>
                <option value="api-key">api-key (Azure)</option>
                {provider.kind === "openai-compatible" && <option value="none">none</option>}
              </select>
            </label>
            {provider.kind === "openai-compatible" ? (
              <label className="field">
                API
                <select value={provider.wire ?? "chat-completions"} onChange={(e) => onChange({ wire: e.target.value as ProviderConfig["wire"] })}>
                  <option value="chat-completions">Chat Completions</option>
                  <option value="responses">Responses (GPT-6.x, xAI)</option>
                </select>
              </label>
            ) : (
              <div />
            )}
          </div>
        </>
      )}

      {provider.kind !== "acp-agent" && (
        <label className="field">
          Model
          <div className="row">
            <input
              type="text"
              className="mono"
              list={`models-${provider.id}`}
              value={provider.model}
              placeholder={provider.kind === "claude-cli" ? "(Claude Code default)" : "model id"}
              onChange={(e) => onChange({ model: e.target.value.trim() })}
            />
            <datalist id={`models-${provider.id}`}>
              {suggestions.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            {usesKey && (
              <button className="btn" disabled={fetching || missing.length > 0} onClick={() => void fetchModels()} title="Ask the provider for its model list">
                <Icon name="refresh" size={13} /> {fetching ? "Fetching…" : "Fetch models"}
              </button>
            )}
          </div>
          {models && <span className="faint">{models.length} models available — pick one from the list.</span>}
        </label>
      )}

      {usesKey && (
        <div className="grid-2">
          <label className="field">
            Max output tokens
            <input type="number" min={256} value={provider.maxTokens} onChange={(e) => onChange({ maxTokens: Number(e.target.value) || 0 })} />
          </label>
          <label className="field">
            Context limit (tokens)
            <input type="number" min={1000} value={provider.contextLimit} onChange={(e) => onChange({ contextLimit: Number(e.target.value) || 0 })} />
          </label>
        </div>
      )}

      {provider.kind === "anthropic" && (
        <>
          <div className="faint" style={{ fontSize: 12, marginBottom: 6 }}>
            Anthropic features — turn off any that this endpoint rejects:
          </div>
          <div className="grid-2" style={{ marginBottom: 10 }}>
            {FEATURE_LABELS.map(([key, label]) => (
              <label key={key} className="check" style={{ marginBottom: 4 }}>
                <input type="checkbox" checked={features[key]} onChange={(e) => onChange({ anthropicFeatures: { ...features, [key]: e.target.checked } })} />
                {label}
              </label>
            ))}
          </div>
          {features.effort && (
            <label className="field">
              Effort
              <select value={provider.effort ?? ""} onChange={(e) => onChange({ effort: (e.target.value || undefined) as ProviderConfig["effort"] })}>
                <option value="">model default</option>
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
                <option value="xhigh">xhigh</option>
                <option value="max">max</option>
              </select>
            </label>
          )}
          {!provider.baseUrl && (
            <label className="check" style={{ marginBottom: 12 }}>
              <input type="checkbox" checked={provider.refusalFallback ?? false} onChange={(e) => onChange({ refusalFallback: e.target.checked })} />
              Server-side refusal fallback (beta)
            </label>
          )}
        </>
      )}

      {usesKey && (
        <details style={{ marginBottom: 12 }}>
          <summary className="faint" style={{ cursor: "pointer", fontSize: 12 }}>
            Advanced: extra headers{provider.kind === "openai-compatible" ? " and request body" : ""}
          </summary>
          <label className="field" style={{ marginTop: 8 }}>
            Extra headers (Name: value per line)
            <textarea
              className="mono"
              rows={3}
              value={headersText}
              onChange={(e) => {
                setHeadersText(e.target.value);
                onChange({ headers: textToHeaders(e.target.value) });
              }}
            />
          </label>
          {provider.kind === "openai-compatible" && (
            <label className="field">
              Extra JSON merged into every request (e.g. reasoning settings)
              <textarea
                className="mono"
                rows={4}
                value={bodyText}
                onChange={(e) => {
                  setBodyText(e.target.value);
                  if (!e.target.value.trim()) {
                    setBodyError(null);
                    onChange({ extraBody: undefined });
                    return;
                  }
                  try {
                    const parsed: unknown = JSON.parse(e.target.value);
                    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Must be a JSON object.");
                    setBodyError(null);
                    onChange({ extraBody: parsed as Record<string, unknown> });
                  } catch (err) {
                    setBodyError((err as Error).message);
                  }
                }}
              />
              {bodyError && <span className="error-text">{bodyError}</span>}
            </label>
          )}
        </details>
      )}

      {provider.kind === "claude-cli" && (
        <div className="grid-2">
          <label className="field">
            Claude Code executable
            <input type="text" value={provider.cliPath ?? "claude"} onChange={(e) => onChange({ cliPath: e.target.value })} />
          </label>
          <label className="field">
            Claude Code permission mode
            <select value={provider.cliPermissionMode ?? "default"} onChange={(e) => onChange({ cliPermissionMode: e.target.value as ProviderConfig["cliPermissionMode"] })}>
              <option value="default">default (edits are refused in headless mode)</option>
              <option value="acceptEdits">acceptEdits (Claude Code may edit files)</option>
              <option value="plan">plan (read-only)</option>
            </select>
          </label>
        </div>
      )}

      {provider.kind === "acp-agent" && (
        <>
          <div className="grid-2">
            <label className="field">
              Command
              <input type="text" className="mono" value={provider.command ?? ""} onChange={(e) => onChange({ command: e.target.value })} />
            </label>
            <label className="field">
              Arguments (one per line)
              <textarea className="mono" rows={2} value={(provider.args ?? []).join("\n")} onChange={(e) => onChange({ args: e.target.value.split("\n").filter((a) => a !== "") })} />
            </label>
          </div>
          <div className="notice" style={{ marginBottom: 12 }}>
            The agent runs its own tools. Its permission requests open KingAgent's approval dialog and follow your Permissions settings.
            {preset?.install && (
              <>
                <br />
                Install: <span className="mono">{preset.install}</span>
              </>
            )}
            {preset?.login && (
              <>
                <br />
                Sign in once in a terminal: <span className="mono">{preset.login}</span>
              </>
            )}
          </div>
        </>
      )}

      {usesKey && (
        <div className="card">
          <h3>API key</h3>
          <div className="faint" style={{ fontSize: 12, marginBottom: 8 }}>
            {provider.hasSecret ? "A key is stored, encrypted with Windows DPAPI." : "No key stored."}{" "}
            {provider.presetId === "anthropic" && !provider.hasSecret && "Without one, KingAgent uses ANTHROPIC_API_KEY or an `ant auth login` profile."}
            {preset?.needsKey === false && !provider.hasSecret && "This server usually needs no key."}
          </div>
          {!encryptionAvailable && <div className="notice error">OS encryption is unavailable, so keys cannot be stored.</div>}
          <div className="row">
            <input type="password" placeholder="Paste a new key" value={keyInput} onChange={(e) => setKeyInput(e.target.value)} autoComplete="off" />
            <button className="btn" disabled={!keyInput || !encryptionAvailable} onClick={() => void storeKey(keyInput)}>
              Save key
            </button>
            {provider.hasSecret && (
              <button className="btn danger" onClick={() => void storeKey(null)}>
                Remove
              </button>
            )}
          </div>
          <div className="faint" style={{ fontSize: 11, marginTop: 6 }}>
            A newly added provider must be saved (Save below) before its key can be used to fetch models.
          </div>
        </div>
      )}
      {error && (
        <div className="notice error" style={{ marginTop: 10 }}>
          {error}
        </div>
      )}
    </div>
  );
}

/* ---------- pane ---------- */

export function ProvidersPane({
  draft,
  setDraft,
  encryptionAvailable,
}: {
  draft: Settings;
  setDraft: (fn: (d: Settings) => Settings) => void;
  encryptionAvailable: boolean;
}) {
  const [selected, setSelected] = useState(draft.activeProviderId);
  const [adding, setAdding] = useState(false);
  const provider = draft.providers.find((p) => p.id === selected) ?? draft.providers[0];

  const patch = (id: string, change: Partial<ProviderConfig>) =>
    setDraft((d) => ({ ...d, providers: d.providers.map((p) => (p.id === id ? { ...p, ...change } : p)) }));

  const add = (preset: ProviderPreset, override?: { baseUrl: string; models: string[] }) => {
    const id = uniqueId(preset.presetId, draft.providers.map((p) => p.id));
    const cfg = providerFromPreset(preset, id);
    if (override) {
      cfg.baseUrl = override.baseUrl;
      if (override.models[0] && !override.models.includes(cfg.model)) cfg.model = override.models[0];
    }
    setDraft((d) => ({ ...d, providers: [...d.providers, cfg] }));
    setSelected(id);
    setAdding(false);
  };

  if (adding) return <Catalog onPick={add} onCancel={() => setAdding(false)} />;

  return (
    <div style={{ display: "grid", gridTemplateColumns: "200px 1fr", gap: 16 }}>
      <div>
        <button className="btn primary sm" style={{ width: "100%", justifyContent: "center", marginBottom: 8 }} onClick={() => setAdding(true)}>
          <Icon name="plus" size={13} /> Add provider
        </button>
        {draft.providers.map((p) => (
          <div key={p.id} className={`list-item ${p.id === provider?.id ? "active" : ""}`} style={{ padding: "6px 8px", borderRadius: 8 }} onClick={() => setSelected(p.id)}>
            <span className={`dot ${p.id === draft.activeProviderId ? "ok" : ""}`} />
            <div className="grow">
              <div className="title" style={{ fontSize: 12.5 }}>
                {p.label}
              </div>
              <div className="faint" style={{ fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {p.model || KIND_LABEL[p.kind]}
              </div>
            </div>
          </div>
        ))}
      </div>
      {provider && (
        <Editor
          key={provider.id}
          provider={provider}
          isActive={provider.id === draft.activeProviderId}
          canRemove={draft.providers.length > 1}
          encryptionAvailable={encryptionAvailable}
          onChange={(c) => patch(provider.id, c)}
          onActivate={() => setDraft((d) => ({ ...d, activeProviderId: provider.id }))}
          onRemove={() => {
            const next = draft.providers.find((p) => p.id !== provider.id)!.id;
            setDraft((d) => {
              const providers = d.providers.filter((p) => p.id !== provider.id);
              return { ...d, providers, activeProviderId: d.activeProviderId === provider.id ? providers[0]!.id : d.activeProviderId };
            });
            setSelected(next);
          }}
          onSecretsSaved={(saved) =>
            setDraft((d) => ({
              ...d,
              providers: d.providers.map((p) => ({ ...p, hasSecret: saved.providers.find((q) => q.id === p.id)?.hasSecret ?? p.hasSecret })),
            }))
          }
        />
      )}
    </div>
  );
}
