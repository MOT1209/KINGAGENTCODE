// The Settings dialog: searchable sections for general preferences, providers, the agent,
// permissions, MCP servers and About/updates.
import { useEffect, useMemo, useRef, useState } from "react";
import type { UpdateStatus } from "../../shared/update";
import type { AppInfo, PermissionMode, SessionMode, Settings, ToolPermissions } from "../../shared/types";
import { LANGS, LANG_NATIVE_NAME, resolveLang, translate, type MessageKey } from "../../shared/i18n";
import { errorText, king } from "./api";
import { Icon } from "./brand";
import { AboutContent } from "./dialogs";
import { RemoteSettingsPane } from "./remoteSettings";
import { useT } from "./i18n";
import { ProvidersPane } from "./providers";
import { useFocusTrap } from "./layout";
import { McpSettingsPane } from "./mcpSettings";
import { AgentsSettingsPane } from "./agents";
import { priceKey } from "../../shared/cost";

export type SettingsTab = "general" | "providers" | "agent" | "agents" | "permissions" | "mcp" | "remote" | "shortcuts" | "about";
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
    keywords: ["settings.notifications", "settings.language", "settings.direction", "settings.theme", "settings.theme.dark", "settings.theme.light", "settings.fontScale"],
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
    keywords: ["settings.costLimit", "settings.price", "settings.check", "settings.memory", "settings.webSearch", "settings.agentLanguage", "settings.defaultMode", "chat.mode.plan", "chat.mode.manual", "chat.mode.auto", "chat.mode.acceptEdits"],
    terms: "language reply arabic plan build web search brave tavily searxng بحث الويب",
  },
  {
    id: "agents",
    icon: "cpu",
    keywords: ["settings.agents.enabled", "settings.agents.maxPrimary", "settings.agents.subagents", "settings.agents.mode", "settings.agents.concurrency", "settings.agents.budget", "settings.agents.providers"],
    terms: "multi-agent subagent parallel sequential orchestrator worktree وكلاء تعدد agenten",
  },
  {
    id: "permissions",
    icon: "shield",
    keywords: ["settings.allowed", "settings.hooks", "perm.readFiles", "perm.writeFiles", "perm.runCommands", "perm.mcpTools", "perm.git", "perm.web", "perm.computerUse", "perm.ask"],
    terms: "approval approve",
  },
  {
    id: "mcp",
    icon: "plug",
    keywords: ["settings.mcp.addLocal", "settings.mcp.addRemote", "settings.mcp.command", "settings.mcp.timeout", "settings.mcp.view.connections", "settings.mcp.view.registry"],
    terms: "mcp rea server env url oauth github notion linear figma canva composio gmail drive youtube registry connector اتصال إضافات",
  },
  {
    id: "remote",
    icon: "globe",
    keywords: ["remote.settings.enable", "remote.pair", "remote.devices", "remote.route.tailscale"],
    terms: "phone mobile remote tailscale qr pairing هاتف جوال بعد telefon handy fernzugriff",
  },
  {
    id: "shortcuts",
    icon: "code",
    keywords: ["shortcuts.sidePanel", "shortcuts.activityPanel", "shortcuts.mode", "shortcuts.send", "shortcuts.stop", "menu.toggleTerminal"],
    terms: "keyboard hotkey shortcut ctrl tab enter escape اختصار لوحة المفاتيح tastatur kürzel",
  },
  {
    id: "about",
    icon: "info",
    keywords: ["about.version", "about.updates", "updates.check", "about.licenses", "about.dataFolder", "about.encryption"],
    terms: "version update electron node license",
  },
];

const PERMISSION_KEYS: Array<keyof ToolPermissions> = ["readFiles", "writeFiles", "runCommands", "mcpTools", "git", "web", "computerUse"];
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
  projectRoot,
}: {
  settings: Settings;
  /** The open project, for its own settings. */
  projectRoot?: string;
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
  const [pendingKey, setPendingKey] = useState<{ id: string; value: string } | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);

  const systemLocale = info?.systemLocale ?? navigator.language;
  const systemLang = resolveLang("system", systemLocale);
  const uiLang = resolveLang(draft.language, systemLocale);
  const dirty = useMemo(() => comparable(draft) !== comparable(settings), [draft, settings]) || (pendingKey !== null && encryptionAvailable);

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


  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      let saved = await king.settings.update(draft);
      // Store the key after the settings, so a new provider exists with its saved base URL.
      if (pendingKey && encryptionAvailable) saved = await king.settings.setSecret(pendingKey.id, pendingKey.value);
      onSaved(saved);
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
                    <div className="setting-label">{t("settings.notifications")}</div>
                    <div className="faint setting-hint">{t("settings.notifications.hint")}</div>
                  </div>
                  <input type="checkbox" checked={draft.notifications !== false} onChange={(e) => setDraft({ ...draft, notifications: e.target.checked })} />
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

            {visible.length > 0 && tab === "providers" && <ProvidersPane draft={draft} setDraft={setDraft} encryptionAvailable={encryptionAvailable} onKeyDraft={setPendingKey} />}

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
                    <option value="manual">{t("settings.defaultMode.manual")}</option>
                    <option value="acceptEdits">{t("settings.defaultMode.acceptEdits")}</option>
                    <option value="auto">{t("settings.defaultMode.auto")}</option>
                  </select>
                </div>
                <div className="setting-row">
                  <div>
                    <div className="setting-label">{t("settings.webSearch")}</div>
                    <div className="faint setting-hint">{t("settings.webSearch.hint")}</div>
                  </div>
                  <select
                    value={draft.webSearch?.provider ?? "none"}
                    onChange={(e) => {
                      setPendingKey(null);
                      setDraft({ ...draft, webSearch: { provider: e.target.value as NonNullable<Settings["webSearch"]>["provider"] } });
                    }}
                  >
                    <option value="none">{t("settings.webSearch.none")}</option>
                    <option value="brave">Brave Search</option>
                    <option value="tavily">Tavily</option>
                    <option value="searxng">SearXNG</option>
                  </select>
                </div>
                <div className="setting-row">
                  <div>
                    <div className="setting-label">{t("settings.memory")}</div>
                    <div className="faint setting-hint">{t("settings.memory.hint")}</div>
                  </div>
                  <textarea rows={4} dir="auto" maxLength={8000} value={draft.memory ?? ""} onChange={(e) => setDraft({ ...draft, memory: e.target.value })} />
                </div>
                {[...new Set([...(projectRoot ? [projectRoot] : []), ...Object.keys(draft.projectChecks ?? {})])].map((root) => (
                  <div className="setting-row" key={`check:${root}`}>
                    <div>
                      <div className="setting-label">{t("settings.check")}</div>
                      <div className="faint setting-hint">{t("settings.check.hint")}</div>
                      <div className="faint setting-hint" dir="ltr">{root}</div>
                    </div>
                    <input type="text" dir="ltr" maxLength={1000} placeholder="npm test" value={draft.projectChecks?.[root] ?? ""} onChange={(e) => setDraft({ ...draft, projectChecks: { ...draft.projectChecks, [root]: e.target.value } })} />
                  </div>
                ))}
                {(() => {
                  const cfg = draft.providers.find((p) => p.id === draft.activeProviderId);
                  const key = cfg ? priceKey(cfg.id, cfg.model) : "";
                  const price = draft.prices?.[key];
                  // Both fields empty removes the price; one alone counts the other as zero.
                  const setPrice = (field: "input" | "output", value: string) => {
                    const next = { input: price?.input ?? 0, output: price?.output ?? 0, [field]: Math.max(0, Number(value) || 0) };
                    const prices = { ...draft.prices };
                    if (next.input || next.output) prices[key] = next;
                    else delete prices[key];
                    setDraft({ ...draft, prices });
                  };
                  return (
                    <>
                      {cfg && (
                        <div className="setting-row">
                          <div>
                            <div className="setting-label">{t("settings.price")}</div>
                            <div className="faint setting-hint">{t("settings.price.hint")}</div>
                            <div className="faint setting-hint" dir="ltr">{cfg.model}</div>
                          </div>
                          <div className="row" style={{ gap: 8 }}>
                            {(["input", "output"] as const).map((field) => (
                              <input key={field} type="number" min={0} step="any" dir="ltr" style={{ width: 90 }} aria-label={t(`settings.price.${field}`)} placeholder={t(`settings.price.${field}`)} value={price?.[field] || ""} onChange={(e) => setPrice(field, e.target.value)} />
                            ))}
                          </div>
                        </div>
                      )}
                      <div className="setting-row">
                        <div>
                          <div className="setting-label">{t("settings.costLimit")}</div>
                          <div className="faint setting-hint">{t("settings.costLimit.hint")}</div>
                        </div>
                        <input type="number" min={0} step="any" dir="ltr" style={{ width: 90 }} aria-label={t("settings.costLimit")} value={draft.costLimit ?? ""} onChange={(e) => setDraft({ ...draft, costLimit: Number(e.target.value) > 0 ? Number(e.target.value) : undefined })} />
                      </div>
                    </>
                  );
                })()}
                {Object.entries(draft.projectMemory ?? {}).map(([root, note]) => (
                  <div className="setting-row" key={root}>
                    <div>
                      <div className="setting-label">{t("settings.memoryProject")}</div>
                      <div className="faint setting-hint" dir="ltr">{root}</div>
                    </div>
                    <textarea rows={3} dir="auto" maxLength={8000} value={note} onChange={(e) => setDraft({ ...draft, projectMemory: { ...draft.projectMemory, [root]: e.target.value } })} />
                  </div>
                ))}
                {draft.webSearch?.provider === "searxng" && (
                  <div className="setting-row">
                    <div className="setting-label">{t("settings.webSearch.url")}</div>
                    <input type="url" dir="ltr" placeholder="http://localhost:8080" value={draft.webSearch.baseUrl ?? ""} onChange={(e) => setDraft({ ...draft, webSearch: { provider: "searxng", baseUrl: e.target.value } })} />
                  </div>
                )}
                {(draft.webSearch?.provider === "brave" || draft.webSearch?.provider === "tavily") && (
                  <div className="setting-row">
                    <div className="setting-label">{t("providers.apiKey")}</div>
                    <input
                      type="password"
                      dir="ltr"
                      key={draft.webSearch.provider}
                      disabled={!encryptionAvailable}
                      placeholder={settings.webSearch?.provider === draft.webSearch.provider && settings.webSearch.hasKey ? "••••••••" : ""}
                      onChange={(e) => setPendingKey(e.target.value ? { id: `web-search:${draft.webSearch!.provider}`, value: e.target.value } : null)}
                    />
                  </div>
                )}
              </>
            )}

            {visible.length > 0 && tab === "agents" && <AgentsSettingsPane draft={draft} setDraft={setDraft} />}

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
                <div className="setting-label">{t("settings.hooks")}</div>
                <p className="muted mt-0">{t("settings.hooks.hint")}</p>
                {(draft.hooks ?? []).map((hook, n) => {
                  const change = (next: Partial<typeof hook>) => setDraft({ ...draft, hooks: draft.hooks!.map((h, j) => (j === n ? { ...h, ...next } : h)) });
                  return (
                    <div key={n} className="perm-row">
                      <select aria-label={t("settings.hooks")} value={hook.event} onChange={(e) => change({ event: e.target.value as "before" | "after" })}>
                        <option value="before">{t("settings.hooks.before")}</option>
                        <option value="after">{t("settings.hooks.after")}</option>
                      </select>
                      <input type="text" dir="ltr" style={{ width: 120 }} maxLength={200} aria-label={t("settings.hooks.tool")} placeholder={t("settings.hooks.tool")} value={hook.tool} onChange={(e) => change({ tool: e.target.value })} />
                      <input type="text" dir="ltr" style={{ flex: 1 }} maxLength={1000} aria-label={t("settings.hooks.command")} placeholder={t("settings.hooks.command")} value={hook.command} onChange={(e) => change({ command: e.target.value })} />
                      <button className="btn sm" onClick={() => setDraft({ ...draft, hooks: draft.hooks!.filter((_, j) => j !== n) })}>
                        {t("settings.hooks.remove")}
                      </button>
                    </div>
                  );
                })}
                <button className="btn sm" onClick={() => setDraft({ ...draft, hooks: [...(draft.hooks ?? []), { event: "after", tool: "write_file", command: "" }] })}>
                  {t("settings.hooks.add")}
                </button>
                {Object.entries(draft.allowedCommands ?? {}).some(([, list]) => list.length > 0) && (
                  <>
                    <div className="setting-label">{t("settings.allowed")}</div>
                    <p className="muted mt-0">{t("settings.allowed.hint")}</p>
                    {Object.entries(draft.allowedCommands ?? {}).flatMap(([root, list]) =>
                      list.map((command) => (
                        <div key={`${root}:${command}`} className="perm-row">
                          <div>
                            <div className="mono" dir="ltr">{command}</div>
                            <div className="faint fs-sm" dir="ltr">{root}</div>
                          </div>
                          <button className="btn sm" onClick={() => setDraft({ ...draft, allowedCommands: { ...draft.allowedCommands, [root]: list.filter((c) => c !== command) } })}>
                            {t("settings.allowed.remove")}
                          </button>
                        </div>
                      )),
                    )}
                  </>
                )}
              </>
            )}

            {visible.length > 0 && tab === "mcp" && <McpSettingsPane draft={draft} setDraft={setDraft} serverId={serverId} setServerId={setServerId} />}

            {visible.length > 0 && tab === "remote" && <RemoteSettingsPane draft={draft} setDraft={setDraft} saved={settings} />}
            {visible.length > 0 && tab === "shortcuts" && <ShortcutsPane />}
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

/**
 * Read-only list of the shortcuts that really exist: the Electron menu accelerators
 * (main/index.ts), the window shortcuts (App.tsx), Shift+Tab (shared/modes.ts), the composer
 * keys (chat.tsx) and the panel dividers (layout.tsx). Keep it in step with those files.
 */
const SHORTCUTS: Array<[string[][], MessageKey]> = [
  [[["Mod", "O"]], "menu.openFolder"],
  [[["Mod", "N"]], "menu.newSession"],
  [[["Mod", ","]], "menu.settings"],
  [[["Mod", "`"], ["Mod", "J"]], "menu.toggleTerminal"],
  [[["Mod", "B"]], "shortcuts.sidePanel"],
  [[["Mod", "Alt", "B"]], "shortcuts.activityPanel"],
  [[["Shift", "Tab"]], "shortcuts.mode"],
  [[["Enter"], ["Mod", "Enter"]], "shortcuts.send"],
  [[["Shift", "Enter"]], "shortcuts.newline"],
  [[["Esc"]], "shortcuts.stop"],
  [[["Esc"]], "shortcuts.close"],
  [[["←", "→", "↑", "↓", "Home", "End"]], "shortcuts.resize"],
];

function ShortcutsPane() {
  const { t } = useT();
  const mod = /mac/i.test(navigator.platform) ? "⌘" : "Ctrl";
  return (
    <table className="shortcuts-table">
      <thead>
        <tr>
          <th scope="col">{t("shortcuts.keys")}</th>
          <th scope="col">{t("shortcuts.action")}</th>
        </tr>
      </thead>
      <tbody>
        {SHORTCUTS.map(([combos, label], i) => (
          <tr key={i}>
            <td dir="ltr">
              {combos.map((keys, j) => (
                <span key={j} className="shortcut-combo">
                  {keys.map((k) => (
                    <kbd key={k} className="kbd">
                      {k === "Mod" ? mod : k}
                    </kbd>
                  ))}
                </span>
              ))}
            </td>
            <td>{t(label)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
