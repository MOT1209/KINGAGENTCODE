// The Settings dialog: searchable sections for general preferences, providers, the agent,
// permissions, MCP servers and About/updates.
import { useEffect, useMemo, useRef, useState } from "react";
import type { UpdateStatus } from "../../shared/update";
import type { AppInfo, McpServerConfig, PermissionMode, SessionMode, Settings, ToolPermissions } from "../../shared/types";
import { LANGS, LANG_NATIVE_NAME, resolveLang, translate, type MessageKey } from "../../shared/i18n";
import { errorText, king } from "./api";
import { Icon } from "./brand";
import { AboutContent } from "./dialogs";
import { useT } from "./i18n";
import { ProvidersPane } from "./providers";
import { useFocusTrap } from "./layout";

export type SettingsTab = "general" | "providers" | "agent" | "permissions" | "mcp" | "about";
type Tab = SettingsTab;

interface TabDef {
  id: Tab;
  icon: string;
  /** Messages whose text (in every language) makes this section match a search. */
  keywords: MessageKey[];
  /** Extra search terms that are not UI text. */
  terms?: string;
}

const TABS: TabDef[] = [
  {
    id: "general",
    icon: "globe",
    keywords: ["settings.language", "settings.direction", "settings.theme", "settings.theme.dark", "settings.theme.light", "settings.fontScale"],
    terms: "rtl ltr arabic english german deutsch عربي إنجليزي ألماني dark light font zoom",
  },
  {
    id: "providers",
    icon: "spark",
    keywords: ["providers.apiKey", "providers.model", "providers.baseUrl", "providers.add", "tests.title", "providers.local"],
    terms: "anthropic openai claude ollama freellmapi opencode key token",
  },
  {
    id: "agent",
    icon: "chat",
    keywords: ["settings.agentLanguage", "settings.defaultMode", "chat.mode.plan", "chat.mode.build"],
    terms: "language reply arabic plan build",
  },
  {
    id: "permissions",
    icon: "shield",
    keywords: ["perm.readFiles", "perm.writeFiles", "perm.runCommands", "perm.mcpTools", "perm.git", "perm.ask"],
    terms: "approval approve",
  },
  { id: "mcp", icon: "plug", keywords: ["settings.mcp.add", "settings.mcp.command", "settings.mcp.timeout"], terms: "mcp rea server env" },
  {
    id: "about",
    icon: "info",
    keywords: ["about.version", "about.updates", "updates.check", "about.licenses", "about.dataFolder", "about.encryption"],
    terms: "version update electron node license",
  },
];

const PERMISSION_KEYS: Array<keyof ToolPermissions> = ["readFiles", "writeFiles", "runCommands", "mcpTools", "git"];
const FONT_SCALES: Array<[number, MessageKey]> = [
  [0.9, "settings.fontScale.small"],
  [1, "settings.fontScale.normal"],
  [1.1, "settings.fontScale.large"],
  [1.25, "settings.fontScale.larger"],
];

function haystack(tab: TabDef): string {
  const keys: MessageKey[] = [`settings.tab.${tab.id}` as MessageKey, `settings.tab.${tab.id}.desc` as MessageKey, ...tab.keywords];
  return [...keys.flatMap((k) => LANGS.map((l) => translate(l, k))), tab.terms ?? ""].join(" ").toLowerCase();
}

/** Settings without the per-session `hasSecret` flags, for change detection. */
function comparable(s: Settings): string {
  return JSON.stringify({ ...s, providers: s.providers.map(({ hasSecret: _h, ...p }) => p) });
}

export function SettingsDialog({
  settings,
  info,
  update,
  onUpdate,
  encryptionAvailable,
  onPreview,
  initialTab,
  onClose,
  onSaved,
}: {
  settings: Settings;
  info: AppInfo | null;
  update: UpdateStatus;
  onUpdate: (s: UpdateStatus) => void;
  encryptionAvailable: boolean;
  /** Live preview of General-tab values while the dialog is open. */
  onPreview: (p: Partial<Settings> | null) => void;
  initialTab?: SettingsTab;
  onClose: () => void;
  onSaved: (s: Settings) => void;
}) {
  const { t } = useT();
  const [tab, setTab] = useState<Tab>(initialTab ?? "general");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Settings>(settings);
  const [serverId, setServerId] = useState<string | null>(settings.mcpServers[0]?.id ?? null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);

  const systemLocale = info?.systemLocale ?? navigator.language;
  const systemLang = resolveLang("system", systemLocale);
  const uiLang = resolveLang(draft.language, systemLocale);
  const dirty = useMemo(() => comparable(draft) !== comparable(settings), [draft, settings]);

  const index = useMemo(() => TABS.map((d) => ({ def: d, text: haystack(d) })), []);
  const q = query.trim().toLowerCase();
  const visible = q ? index.filter((x) => x.text.includes(q)).map((x) => x.def) : TABS;
  useEffect(() => {
    if (visible.length && !visible.some((d) => d.id === tab)) setTab(visible[0]!.id);
  }, [visible, tab]);

  useEffect(() => {
    onPreview({ language: draft.language, theme: draft.theme, fontScale: draft.fontScale });
  }, [draft.language, draft.theme, draft.fontScale, onPreview]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const server = draft.mcpServers.find((s) => s.id === serverId);
  const setServer = (patch: Partial<McpServerConfig>) =>
    setDraft((d) => ({ ...d, mcpServers: d.mcpServers.map((s) => (s.id === serverId ? { ...s, ...patch } : s)) }));

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      onSaved(await king.settings.update(draft));
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const current = TABS.find((d) => d.id === tab)!;

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog settings-dialog" role="dialog" aria-modal="true" aria-label={t("settings.title")} ref={dialogRef}>
        <div className="dialog-head">
          <Icon name="settings" size={18} />
          <h2>{t("settings.title")}</h2>
          <span className="spacer" />
          <button className="icon-btn" onClick={onClose} title={t("common.close")} aria-label={t("common.close")}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="settings-layout">
          <nav className="settings-nav" aria-label={t("settings.title")}>
            <div className="settings-search">
              <Icon name="search" size={14} className="faint" />
              <input type="search" placeholder={t("settings.search")} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t("settings.search")} />
            </div>
            {visible.map((d) => (
              <button key={d.id} className={tab === d.id ? "active" : ""} aria-current={tab === d.id ? "page" : undefined} onClick={() => setTab(d.id)}>
                <Icon name={d.icon} size={15} />
                <span>{t(`settings.tab.${d.id}` as MessageKey)}</span>
              </button>
            ))}
            {visible.length === 0 && <div className="faint settings-noresults">{t("settings.noResults", { q: query.trim() })}</div>}
          </nav>
          <div className="settings-pane">
            {visible.length > 0 && (
              <div className="settings-pane-head">
                <h3>{t(`settings.tab.${current.id}` as MessageKey)}</h3>
                <p className="faint">{t(`settings.tab.${current.id}.desc` as MessageKey)}</p>
              </div>
            )}

            {visible.length > 0 && tab === "general" && (
              <>
                <div className="setting-row">
                  <div>
                    <div className="setting-label">{t("settings.language")}</div>
                    <div className="faint setting-hint">{t("settings.language.hint")}</div>
                  </div>
                  <select value={draft.language} onChange={(e) => setDraft({ ...draft, language: e.target.value as Settings["language"] })}>
                    <option value="system">{t("settings.language.system", { lang: LANG_NATIVE_NAME[systemLang] })}</option>
                    {LANGS.map((l) => (
                      <option key={l} value={l}>
                        {LANG_NATIVE_NAME[l]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="setting-row">
                  <div>
                    <div className="setting-label">{t("settings.direction")}</div>
                  </div>
                  <span className="chip">{t(uiLang === "ar" ? "settings.direction.value.rtl" : "settings.direction.value.ltr")}</span>
                </div>
                <div className="setting-row">
                  <div>
                    <div className="setting-label">{t("settings.theme")}</div>
                  </div>
                  <div className="segmented">
                    {(["dark", "light"] as const).map((th) => (
                      <button key={th} className={draft.theme === th ? "active" : ""} onClick={() => setDraft({ ...draft, theme: th })}>
                        <Icon name={th === "dark" ? "moon" : "sun"} size={13} /> {t(`settings.theme.${th}`)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="setting-row">
                  <div>
                    <div className="setting-label">{t("settings.fontScale")}</div>
                    <div className="faint setting-hint">{t("settings.fontScale.hint")}</div>
                  </div>
                  <div className="segmented">
                    {FONT_SCALES.map(([v, key]) => (
                      <button key={v} className={draft.fontScale === v ? "active" : ""} onClick={() => setDraft({ ...draft, fontScale: v })}>
                        {t(key)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="row mt-14">
                  <span className="faint fs-sm">
                    {t("settings.preview")}
                  </span>
                  <span className="spacer" />
                  <button className="btn ghost sm" onClick={() => setDraft({ ...draft, language: "system", theme: "dark", fontScale: 1 })}>
                    <Icon name="refresh" size={13} /> {t("settings.resetGeneral")}
                  </button>
                </div>
              </>
            )}

            {visible.length > 0 && tab === "providers" && <ProvidersPane draft={draft} setDraft={setDraft} encryptionAvailable={encryptionAvailable} />}

            {visible.length > 0 && tab === "agent" && (
              <>
                <div className="setting-row">
                  <div>
                    <div className="setting-label">{t("settings.agentLanguage")}</div>
                    <div className="faint setting-hint">{t("settings.agentLanguage.hint")}</div>
                  </div>
                  <select value={draft.agentLanguage} onChange={(e) => setDraft({ ...draft, agentLanguage: e.target.value as Settings["agentLanguage"] })}>
                    <option value="auto">{t("settings.agentLanguage.auto", { lang: LANG_NATIVE_NAME[uiLang] })}</option>
                    {LANGS.map((l) => (
                      <option key={l} value={l}>
                        {LANG_NATIVE_NAME[l]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="setting-row">
                  <div>
                    <div className="setting-label">{t("settings.defaultMode")}</div>
                    <div className="faint setting-hint">{t("settings.defaultMode.hint")}</div>
                  </div>
                  <select value={draft.defaultSessionMode} onChange={(e) => setDraft({ ...draft, defaultSessionMode: e.target.value as SessionMode })}>
                    <option value="plan">{t("settings.defaultMode.plan")}</option>
                    <option value="build">{t("settings.defaultMode.build")}</option>
                  </select>
                </div>
              </>
            )}

            {visible.length > 0 && tab === "permissions" && (
              <>
                <p className="muted mt-0">
                  {t("settings.permissions.intro")}
                </p>
                {PERMISSION_KEYS.map((key) => (
                  <div key={key} className="perm-row">
                    <div>
                      <div>{t(`perm.${key}`)}</div>
                      <div className="faint fs-sm">
                        {t(`perm.${key}.hint`)}
                      </div>
                    </div>
                    <select
                      value={draft.permissions[key]}
                      onChange={(e) => setDraft({ ...draft, permissions: { ...draft.permissions, [key]: e.target.value as PermissionMode } })}
                    >
                      <option value="ask">{t("perm.ask")}</option>
                      <option value="allow">{t("perm.allow")}</option>
                      <option value="deny">{t("perm.deny")}</option>
                    </select>
                  </div>
                ))}
              </>
            )}

            {visible.length > 0 && tab === "mcp" && (
              <>
                <div className="row mb-12 wrap">
                  {draft.mcpServers.map((s) => (
                    <button key={s.id} className={`btn sm ${s.id === serverId ? "primary" : ""}`} onClick={() => setServerId(s.id)}>
                      {s.name}
                    </button>
                  ))}
                  <button
                    className="btn sm"
                    onClick={() => {
                      const id = `server-${Date.now().toString(36)}`;
                      setDraft((d) => ({
                        ...d,
                        mcpServers: [
                          ...d.mcpServers,
                          { id, name: t("settings.mcp.newName"), command: "npx", args: [], enabled: false, disabledTools: [], toolPermissions: {}, startupTimeoutMs: 60_000 },
                        ],
                      }));
                      setServerId(id);
                    }}
                  >
                    <Icon name="plus" size={13} /> {t("settings.mcp.add")}
                  </button>
                </div>
                {server && (
                  <>
                    {server.builtin && (
                      <div className="notice mb-12">
                        {t("settings.mcp.builtin", { command: "kingagent:bundled-rea" })}
                      </div>
                    )}
                    <div className="grid-2">
                      <label className="field">
                        {t("settings.mcp.name")}
                        <input type="text" dir="auto" value={server.name} onChange={(e) => setServer({ name: e.target.value })} />
                      </label>
                      <label className="field">
                        {t("settings.mcp.command")}
                        <input type="text" className="mono" value={server.command} onChange={(e) => setServer({ command: e.target.value })} />
                      </label>
                    </div>
                    <label className="field">
                      {t("settings.mcp.args")}
                      <textarea className="mono" rows={3} value={server.args.join("\n")} onChange={(e) => setServer({ args: e.target.value.split("\n").filter((a) => a !== "") })} />
                    </label>
                    <label className="field">
                      {t(draft.mcpEnvEncrypted ? "settings.mcp.envEncrypted" : "settings.mcp.envPlain")}
                      <textarea
                        className="mono"
                        rows={3}
                        value={Object.entries(server.env ?? {})
                          .map(([k, v]) => `${k}=${v}`)
                          .join("\n")}
                        onChange={(e) => {
                          const env: Record<string, string> = {};
                          for (const line of e.target.value.split("\n")) {
                            const i = line.indexOf("=");
                            if (i > 0) env[line.slice(0, i).trim()] = line.slice(i + 1);
                          }
                          setServer({ env });
                        }}
                      />
                    </label>
                    <div className="grid-2">
                      <label className="field">
                        {t("settings.mcp.timeout")}
                        <input
                          type="number"
                          min={5}
                          value={Math.round(server.startupTimeoutMs / 1000)}
                          onChange={(e) => setServer({ startupTimeoutMs: Math.max(5, Number(e.target.value) || 60) * 1000 })}
                        />
                      </label>
                      <label className="check mt-18">
                        <input type="checkbox" checked={server.enabled} onChange={(e) => setServer({ enabled: e.target.checked })} />
                        {t("common.enabled")}
                      </label>
                    </div>
                    {!server.builtin && (
                      <button
                        className="btn danger sm"
                        onClick={() => {
                          setDraft((d) => ({ ...d, mcpServers: d.mcpServers.filter((s) => s.id !== server.id) }));
                          setServerId(draft.mcpServers[0]?.id ?? null);
                        }}
                      >
                        <Icon name="trash" size={13} /> {t("settings.mcp.remove")}
                      </button>
                    )}
                  </>
                )}
              </>
            )}

            {visible.length > 0 && tab === "about" && <AboutContent info={info} update={update} onUpdate={onUpdate} />}

            {error && (
              <div className="notice error" role="alert">
                {error}
              </div>
            )}
          </div>
        </div>
        <div className="dialog-foot">
          {dirty ? (
            <span className="chip gold">{t("settings.unsaved")}</span>
          ) : (
            <span className="faint fs-sm">
              {t("settings.footer")}
            </span>
          )}
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button className="btn primary" disabled={saving || !dirty} onClick={() => void save()}>
            {t("common.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
