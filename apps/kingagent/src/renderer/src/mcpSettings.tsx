// Settings → MCP servers: your servers (local programs and remote URLs), ready
// connections to apps, and the MCP Registry browser.
import { useEffect, useMemo, useState } from "react";
import type { McpServerConfig, McpServerStatus, Settings } from "../../shared/types";
import type { MessageKey } from "../../shared/i18n";
import { CONNECTORS, CONNECTOR_CATEGORIES, connectorReady, serverFromConnector, type Connector, type ConnectorInput } from "../../shared/connectors";
import { checkMcpUrl, formatHeaderLines, parseHeaderLines } from "../../shared/mcpRemote";
import { DEFAULT_MCP_REGISTRY_URL, serverIdFor, type RegistryEntry, type RegistryInstall } from "../../shared/mcpRegistry";
import { errorText, king } from "./api";
import { Icon } from "./brand";
import { useT } from "./i18n";
import { stateDot } from "./mcp";

type View = "servers" | "connections" | "registry";

interface Props {
  draft: Settings;
  setDraft: (fn: (d: Settings) => Settings) => void;
  serverId: string | null;
  setServerId: (id: string | null) => void;
}

function addServer(setDraft: Props["setDraft"], server: McpServerConfig) {
  setDraft((d) => ({ ...d, mcpServers: [...d.mcpServers, server] }));
}

export function McpSettingsPane({ draft, setDraft, serverId, setServerId }: Props) {
  const { t } = useT();
  const [view, setView] = useState<View>("connections");
  const [added, setAdded] = useState<string | null>(null);
  /** Text typed in the Integrations search, carried to the Registry when the user goes there. */
  const [registryQuery, setRegistryQuery] = useState("");
  const ids = draft.mcpServers.map((s) => s.id);

  /** Registry installs open the new server for review; integrations stay on their list. */
  const onAdded = (server: McpServerConfig, open = true) => {
    addServer(setDraft, server);
    setAdded(server.name);
    if (open) {
      setServerId(server.id);
      setView("servers");
    }
  };
  const manage = (id: string) => {
    setServerId(id);
    setAdded(null);
    setView("servers");
  };
  const customMcp = () => {
    const id = `server-${Date.now().toString(36)}`;
    addServer(setDraft, {
      id,
      name: t("settings.mcp.newName"),
      transport: "http",
      url: "",
      oauth: true,
      command: "",
      args: [],
      enabled: false,
      disabledTools: [],
      toolPermissions: {},
      startupTimeoutMs: 60_000,
    });
    manage(id);
  };

  return (
    <>
      <div className="segmented mb-14" role="tablist">
        {(["connections", "servers", "registry"] as View[]).map((v) => (
          <button key={v} role="tab" aria-selected={view === v} className={view === v ? "active" : ""} onClick={() => setView(v)}>
            {t(`settings.mcp.view.${v}` as MessageKey)}
          </button>
        ))}
      </div>
      {view === "servers" && (
        <ServersView
          draft={draft}
          setDraft={setDraft}
          serverId={serverId}
          setServerId={setServerId}
          added={added}
          dismissAdded={() => setAdded(null)}
        />
      )}
      {view === "connections" && (
        <IntegrationsView
          draft={draft}
          ids={ids}
          added={added}
          onAdded={(s) => onAdded(s, false)}
          onManage={manage}
          onCustom={customMcp}
          onRegistry={(q) => {
            setRegistryQuery(q);
            setView("registry");
          }}
        />
      )}
      {view === "registry" && <RegistryView draft={draft} setDraft={setDraft} ids={ids} onAdded={(s) => onAdded(s)} initialQuery={registryQuery} />}
    </>
  );
}

/* ---------- your servers ---------- */

/**
 * A textarea for "KEY=value" or "Name: value" lines. It keeps exactly what the
 * user types (a line without "=" yet is not thrown away) and reports the parsed map.
 */
function KeyValueField({
  label,
  value,
  onChange,
  kind,
  resetKey,
  placeholder,
}: {
  label: string;
  value: Record<string, string> | undefined;
  onChange: (v: Record<string, string>) => void;
  kind: "env" | "headers";
  /** When this changes (another server selected) the text is reloaded from `value`. */
  resetKey: string;
  placeholder?: string;
}) {
  const format = kind === "env" ? formatEnvLines : formatHeaderLines;
  const parse = kind === "env" ? parseEnvLines : parseHeaderLines;
  const [text, setText] = useState(() => format(value));
  useEffect(() => setText(format(value)), [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <label className="field">
      {label}
      <textarea
        className="mono"
        rows={3}
        dir="ltr"
        spellCheck={false}
        placeholder={placeholder}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onChange(parse(e.target.value));
        }}
      />
    </label>
  );
}

/** One argument per line; the text is kept as typed so Enter starts a new line. */
function ArgsField({ label, value, onChange, resetKey }: { label: string; value: string[]; onChange: (v: string[]) => void; resetKey: string }) {
  const [text, setText] = useState(() => value.join("\n"));
  useEffect(() => setText(value.join("\n")), [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <label className="field">
      {label}
      <textarea
        className="mono"
        rows={3}
        dir="ltr"
        spellCheck={false}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onChange(e.target.value.split(/\r?\n/).filter((a) => a !== ""));
        }}
      />
    </label>
  );
}

export function formatEnvLines(env: Record<string, string> | undefined): string {
  return Object.entries(env ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

export function parseEnvLines(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i > 0) env[line.slice(0, i).trim()] = line.slice(i + 1);
  }
  return env;
}

function ServersView({
  draft,
  setDraft,
  serverId,
  setServerId,
  added,
  dismissAdded,
}: Props & { added: string | null; dismissAdded: () => void }) {
  const { t } = useT();
  const server = draft.mcpServers.find((s) => s.id === serverId);
  const setServer = (patch: Partial<McpServerConfig>) =>
    setDraft((d) => ({ ...d, mcpServers: d.mcpServers.map((s) => (s.id === serverId ? { ...s, ...patch } : s)) }));
  const newServer = (transport: "stdio" | "http") => {
    const id = `server-${Date.now().toString(36)}`;
    addServer(setDraft, {
      id,
      name: t("settings.mcp.newName"),
      ...(transport === "http" ? { transport, url: "", oauth: true } : {}),
      command: transport === "stdio" ? "npx" : "",
      args: [],
      enabled: false,
      disabledTools: [],
      toolPermissions: {},
      startupTimeoutMs: 60_000,
    });
    setServerId(id);
    dismissAdded();
  };
  const remote = server?.transport === "http";
  const urlCheck = remote ? checkMcpUrl(server?.url) : null;

  return (
    <>
      {added && (
        <div className="notice mb-12" role="status">
          {t("settings.mcp.addedNotice", { name: added })}
        </div>
      )}
      <div className="row mb-12 wrap">
        {draft.mcpServers.map((s) => (
          <button
            key={s.id}
            className={`btn sm ${s.id === serverId ? "primary" : ""}`}
            onClick={() => {
              setServerId(s.id);
              dismissAdded();
            }}
            title={s.transport === "http" ? s.url : s.command}
          >
            {s.transport === "http" && <Icon name="globe" size={12} />}
            {s.name}
          </button>
        ))}
        <button className="btn sm" onClick={() => newServer("stdio")}>
          <Icon name="plus" size={13} /> {t("settings.mcp.addLocal")}
        </button>
        <button className="btn sm" onClick={() => newServer("http")}>
          <Icon name="globe" size={13} /> {t("settings.mcp.addRemote")}
        </button>
      </div>
      {server && (
        <>
          {server.builtin && (
            <div className="notice mb-12">
              {t("settings.mcp.builtin", { command: "kingagent:bundled-rea" })}
            </div>
          )}
          {server.source && (
            <div className="faint fs-xs mb-8">
              {t(server.source.kind === "registry" ? "settings.mcp.fromRegistry" : "settings.mcp.fromConnector", {
                id: server.source.id,
                version: server.source.version ?? "",
              })}
            </div>
          )}
          <div className="grid-2">
            <label className="field">
              {t("settings.mcp.name")}
              <input type="text" dir="auto" value={server.name} onChange={(e) => setServer({ name: e.target.value })} />
            </label>
            {!server.builtin && (
              <label className="field">
                {t("settings.mcp.transport")}
                <select
                  value={remote ? "http" : "stdio"}
                  onChange={(e) =>
                    setServer(
                      e.target.value === "http"
                        ? { transport: "http", url: server.url ?? "", oauth: server.oauth ?? true }
                        : { transport: undefined, url: undefined, headers: undefined, oauth: undefined },
                    )
                  }
                >
                  <option value="stdio">{t("settings.mcp.transport.stdio")}</option>
                  <option value="http">{t("settings.mcp.transport.http")}</option>
                </select>
              </label>
            )}
          </div>

          {remote ? (
            <>
              <label className="field">
                {t("settings.mcp.url")}
                <input
                  type="url"
                  className="mono"
                  dir="ltr"
                  placeholder="https://example.com/mcp"
                  value={server.url ?? ""}
                  onChange={(e) => setServer({ url: e.target.value })}
                  aria-invalid={urlCheck ? !urlCheck.ok : undefined}
                />
              </label>
              {urlCheck && !urlCheck.ok && (server.url ?? "") !== "" && (
                <div className="error-text" style={{ fontSize: 12, marginTop: -6, marginBottom: 8 }}>
                  {t(`main.mcp.url.${urlCheck.reason}` as MessageKey)}
                </div>
              )}
              <KeyValueField
                kind="headers"
                resetKey={server.id}
                label={t(draft.mcpEnvEncrypted ? "settings.mcp.headersEncrypted" : "settings.mcp.headersPlain")}
                placeholder="Authorization: Bearer …"
                value={server.headers}
                onChange={(headers) => setServer({ headers })}
              />
              <label className="check mb-10">
                <input type="checkbox" checked={server.oauth !== false} onChange={(e) => setServer({ oauth: e.target.checked })} />
                {t("settings.mcp.oauth")}
              </label>
              {server.oauth !== false && !draft.mcpEnvEncrypted && (
                <div className="notice warn mb-10">
                  {t("settings.mcp.oauthNeedsEncryption")}
                </div>
              )}
            </>
          ) : (
            <>
              {!server.builtin && (
                <label className="field">
                  {t("settings.mcp.command")}
                  <input type="text" className="mono" dir="ltr" value={server.command} onChange={(e) => setServer({ command: e.target.value })} />
                </label>
              )}
              <ArgsField resetKey={server.id} label={t("settings.mcp.args")} value={server.args} onChange={(args) => setServer({ args })} />
              <KeyValueField
                kind="env"
                resetKey={server.id}
                label={t(draft.mcpEnvEncrypted ? "settings.mcp.envEncrypted" : "settings.mcp.envPlain")}
                placeholder="API_KEY=…"
                value={server.env}
                onChange={(env) => setServer({ env })}
              />
            </>
          )}

          <div className="grid-2">
            <label className="field">
              {t("settings.mcp.timeout")}
              <input
                type="number"
                min={5}
                max={600}
                value={Math.round(server.startupTimeoutMs / 1000)}
                onChange={(e) => setServer({ startupTimeoutMs: Math.min(600, Math.max(5, Number(e.target.value) || 60)) * 1000 })}
              />
            </label>
            <label className="check mt-18">
              <input type="checkbox" checked={server.enabled} onChange={(e) => setServer({ enabled: e.target.checked })} />
              {t("common.enabled")}
            </label>
          </div>
          {remote && <div className="faint fs-xs mb-10">{t("settings.mcp.signInHint")}</div>}
          {!server.builtin && (
            <button
              className="btn danger sm"
              onClick={() => {
                setDraft((d) => ({ ...d, mcpServers: d.mcpServers.filter((s) => s.id !== server.id) }));
                setServerId(draft.mcpServers.find((s) => s.id !== server.id)?.id ?? null);
              }}
            >
              <Icon name="trash" size={13} /> {t("settings.mcp.remove")}
            </button>
          )}
        </>
      )}
    </>
  );
}

/* ---------- integrations ---------- */

function IntegrationTile({ c, size = 40 }: { c: Connector; size?: number }) {
  return (
    <span className="integration-tile" style={{ background: c.tint, width: size, height: size, fontSize: size * (c.mark.length > 1 ? 0.34 : 0.44) }} aria-hidden="true">
      {c.mark}
    </span>
  );
}

function IntegrationsView({
  draft,
  ids,
  added,
  onAdded,
  onManage,
  onCustom,
  onRegistry,
}: {
  draft: Settings;
  ids: string[];
  added: string | null;
  onAdded: (s: McpServerConfig) => void;
  onManage: (id: string) => void;
  onCustom: () => void;
  onRegistry: (query: string) => void;
}) {
  const { t } = useT();
  const [query, setQuery] = useState("");
  const [showConnected, setShowConnected] = useState(false);
  const [status, setStatus] = useState<McpServerStatus[]>([]);
  useEffect(() => {
    void king.mcp
      .status()
      .then(setStatus)
      .catch(() => {});
    return king.on("mcp:status", setStatus);
  }, []);

  const connected = draft.mcpServers.filter((s) => s.source?.kind === "connector" || (s.transport === "http" && !s.builtin));
  const byConnector = (c: Connector) => draft.mcpServers.find((s) => s.source?.kind === "connector" && s.source.id === c.id);
  const q = query.trim().toLowerCase();
  const matches = (c: Connector) => !q || `${c.name} ${t(c.descKey as MessageKey)} ${(c.apps ?? []).join(" ")}`.toLowerCase().includes(q);
  const sections = CONNECTOR_CATEGORIES.map((cat) => ({
    cat,
    // A connector listed in several sections is shown once while searching.
    items: CONNECTORS.filter((c) => c.categories.includes(cat) && matches(c) && (!q || c.categories[0] === cat)),
  })).filter((x) => x.items.length > 0);

  return (
    <div className="integrations">
      <div className="integrations-head">
        <div className="integrations-search">
          <Icon name="search" size={15} className="faint" />
          <input
            type="text"
            inputMode="search"
            placeholder={t("settings.mcp.exploreIntegrations")}
            aria-label={t("settings.mcp.exploreIntegrations")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && sections.length === 0 && query.trim() && onRegistry(query.trim())}
          />
        </div>
        <button className="btn" onClick={onCustom} title={t("settings.mcp.customMcpHint")}>
          {t("settings.mcp.customMcp")}
        </button>
      </div>

      {added && (
        <div className="notice mb-12" role="status">
          {t("settings.mcp.addedNotice", { name: added })}
        </div>
      )}

      <div className="connected-bar">
        <button className="connected-toggle" aria-expanded={showConnected} onClick={() => setShowConnected((v) => !v)} disabled={connected.length === 0}>
          <span className="fw-600">{t("settings.mcp.connected")}</span>
          <span className="faint">{connected.length}</span>
          <span className="spacer" />
          <span className="connected-marks">
            {connected.slice(0, 8).map((s) => {
              const c = CONNECTORS.find((x) => x.id === s.source?.id);
              return c ? <IntegrationTile key={s.id} c={c} size={30} /> : (
                <span key={s.id} className="integration-tile generic" style={{ width: 30, height: 30 }} aria-hidden="true">
                  <Icon name="globe" size={14} />
                </span>
              );
            })}
          </span>
          {connected.length > 0 && <Icon name="chevron-down" size={16} className={`faint chev-down ${showConnected ? "open" : ""}`} />}
        </button>
        {showConnected && (
          <div className="connected-list">
            {connected.map((s) => {
              const st = status.find((x) => x.id === s.id);
              return (
                <div key={s.id} className="connected-item">
                  <span className={`dot ${stateDot(st?.state ?? (s.enabled ? "connecting" : "disabled"))}`} />
                  <span className="grow truncate">{s.name}</span>
                  <span className="faint fs-xs">
                    {st ? t(`common.status.${st.state}` as MessageKey) : s.enabled ? t("settings.mcp.unsaved") : t("common.status.disabled")}
                  </span>
                  <button className="btn ghost sm" onClick={() => onManage(s.id)}>
                    {t("settings.mcp.manage")}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {sections.map(({ cat, items }) => (
        <section key={cat} className="integration-section">
          <h3 className="integration-heading">{t(`connectors.cat.${cat}` as MessageKey)}</h3>
          <div className="integration-grid">
            {items.map((c) => (
              <IntegrationRow key={`${cat}:${c.id}`} c={c} existing={byConnector(c)} ids={ids} onAdded={onAdded} onManage={onManage} />
            ))}
          </div>
        </section>
      ))}

      {q && (
        <div className="integrations-more">
          <span className="faint">{sections.length === 0 ? t("settings.mcp.noIntegration", { q: query.trim() }) : t("settings.mcp.notListed")}</span>
          <button className="btn sm" onClick={() => onRegistry(query.trim())}>
            <Icon name="search" size={13} /> {t("settings.mcp.searchRegistryFor", { q: query.trim() })}
          </button>
        </div>
      )}
    </div>
  );
}

function IntegrationRow({
  c,
  existing,
  ids,
  onAdded,
  onManage,
}: {
  c: Connector;
  existing: McpServerConfig | undefined;
  ids: string[];
  onAdded: (s: McpServerConfig) => void;
  onManage: (id: string) => void;
}) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<ConnectorInput>({});
  const needsInput = c.auth !== "oauth";
  const ready = connectorReady(c, v) && (c.auth !== "url" || checkMcpUrl(v.url).ok);
  const add = () => {
    onAdded(serverFromConnector(c, serverIdFor(c.id, ids), v));
    setOpen(false);
    setV({});
  };
  const field = (key: keyof ConnectorInput, label: string, type: "text" | "password" | "url", placeholder?: string) => (
    <label className="field">
      {label}
      <input
        type={type}
        className="mono"
        dir="ltr"
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={v[key] ?? ""}
        onChange={(e) => setV((x) => ({ ...x, [key]: e.target.value }))}
        onKeyDown={(e) => e.key === "Enter" && ready && add()}
      />
    </label>
  );
  return (
    <div className={`integration-row ${open ? "open" : ""}`}>
      <div className="integration-main">
        <IntegrationTile c={c} />
        <div className="integration-text">
          <div className="integration-name">{c.name}</div>
          <div className="integration-desc">{t(c.descKey as MessageKey)}</div>
        </div>
        {existing ? (
          <button className="integration-action done" onClick={() => onManage(existing.id)} title={t("settings.mcp.manage")} aria-label={`${t("settings.mcp.manage")} ${c.name}`}>
            <Icon name="check" size={18} />
          </button>
        ) : (
          <button
            className="integration-action"
            aria-expanded={needsInput ? open : undefined}
            title={t("settings.mcp.connect")}
            aria-label={`${t("settings.mcp.connect")} ${c.name}`}
            onClick={() => (needsInput ? setOpen((o) => !o) : add())}
          >
            <Icon name={open ? "close" : "plus"} size={18} />
          </button>
        )}
      </div>
      {open && !existing && (
        <div className="integration-setup">
          {c.apps && (
            <div className="row wrap gap-4 mb-8">
              {c.apps.map((a) => (
                <span key={a} className="chip gold" dir="ltr">
                  {a}
                </span>
              ))}
            </div>
          )}
          {c.hintKey && <div className="faint fs-xs mb-8">{t(c.hintKey as MessageKey, { port: String(c.callbackPort ?? "") })}</div>}
          {c.auth === "token" && field("token", t("settings.mcp.tokenFor", { name: c.name }), "password", c.placeholder)}
          {c.auth === "url" && field("url", t("settings.mcp.urlFor", { name: c.name }), "url", c.placeholder)}
          {c.auth === "oauth-client" && (
            <div className="grid-2">
              {field("clientId", t("settings.mcp.clientId"), "text")}
              {field("clientSecret", t("settings.mcp.clientSecret"), "password")}
            </div>
          )}
          <div className="row">
            {c.helpUrl && (
              <button className="btn ghost sm" onClick={() => void king.app.openExternal(c.helpUrl!)}>
                {t(c.auth === "token" ? "settings.mcp.getToken" : c.auth === "oauth-client" ? "settings.mcp.setupGuide" : "settings.mcp.docs")}
              </button>
            )}
            <span className="spacer" />
            <button className="btn primary sm" disabled={!ready} onClick={add}>
              <Icon name="plus" size={13} /> {t("settings.mcp.connect")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- MCP Registry ---------- */

function RegistryView({
  draft,
  setDraft,
  ids,
  onAdded,
  initialQuery = "",
}: {
  draft: Settings;
  setDraft: Props["setDraft"];
  ids: string[];
  onAdded: (s: McpServerConfig) => void;
  initialQuery?: string;
}) {
  const { t } = useT();
  const [query, setQuery] = useState(initialQuery);
  const [entries, setEntries] = useState<RegistryEntry[] | null>(null);
  const [cursor, setCursor] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savedUrl = draft.mcpRegistryUrl ?? "";

  const search = async (more = false) => {
    setBusy(true);
    setError(null);
    try {
      const r = await king.mcp.registrySearch(query, more ? cursor : undefined);
      setEntries((prev) => (more && prev ? [...prev, ...r.entries] : r.entries));
      setCursor(r.nextCursor);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (initialQuery) void search();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <div className="notice warn mb-10">
        {t("settings.mcp.registryWarning")}
      </div>
      <div className="row mb-10">
        <input
          type="text"
          inputMode="search"
          placeholder={t("settings.mcp.registrySearch")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void search()}
          aria-label={t("settings.mcp.registrySearch")}
        />
        <button className="btn primary sm" disabled={busy} onClick={() => void search()}>
          <Icon name="search" size={13} /> {t("settings.mcp.search")}
        </button>
      </div>
      {error && <div className="notice error mb-10">{error}</div>}
      {busy && !entries && <div className="faint">{t("common.loading")}</div>}
      {entries && entries.length === 0 && <div className="faint">{t("settings.mcp.registryEmpty")}</div>}
      <div className="registry-list">
        {entries?.map((e) => (
          <RegistryRow key={e.server.name} entry={e} ids={ids} installed={draft.mcpServers.some((s) => s.source?.kind === "registry" && s.source.id === e.server.name)} onAdded={onAdded} />
        ))}
      </div>
      {cursor && entries && (
        <button className="btn sm mt-8" disabled={busy} onClick={() => void search(true)}>
          {t("settings.mcp.more")}
        </button>
      )}
      <details className="mt-14">
        <summary className="faint" style={{ fontSize: 12, cursor: "pointer" }}>
          {t("settings.mcp.registryUrl")}
        </summary>
        <input
          type="url"
          className="mono mt-6"
          dir="ltr"
          placeholder={DEFAULT_MCP_REGISTRY_URL}
          value={savedUrl}
          onChange={(e) => setDraft((d) => ({ ...d, mcpRegistryUrl: e.target.value || undefined }))}
        />
        <div className="faint" style={{ fontSize: 11.5, marginTop: 4 }}>
          {t("settings.mcp.registryUrlHint")}
        </div>
      </details>
    </>
  );
}

function commandLine(i: RegistryInstall): string {
  return i.kind === "remote" ? (i.config.url ?? "") : [i.config.command, ...i.config.args].join(" ");
}

function RegistryRow({ entry, ids, installed, onAdded }: { entry: RegistryEntry; ids: string[]; installed: boolean; onAdded: (s: McpServerConfig) => void }) {
  const { t } = useT();
  const [pick, setPick] = useState(0);
  const install = entry.installs[pick];
  const s = entry.server;
  const links = useMemo(() => [s.websiteUrl, s.repository?.url].filter((u): u is string => !!u && /^https:\/\//i.test(u)), [s]);
  return (
    <div className="card registry-row">
      <div className="row">
        <b dir="auto">{s.title || s.name}</b>
        {s.version && <span className="chip">{s.version}</span>}
        <span className="spacer" />
        {links[0] && (
          <button className="btn ghost sm" onClick={() => void king.app.openExternal(links[0]!)}>
            {t("settings.mcp.docs")}
          </button>
        )}
      </div>
      <div className="faint mono fs-2xs">{s.name}</div>
      {s.description && (
        <div dir="auto" style={{ fontSize: 12.5, margin: "6px 0" }}>
          {s.description}
        </div>
      )}
      {entry.installs.length === 0 ? (
        <div className="faint fs-xs">{t("settings.mcp.cannotInstall")}</div>
      ) : (
        <>
          {entry.installs.length > 1 && (
            <select value={pick} onChange={(e) => setPick(Number(e.target.value))} className="mb-6">
              {entry.installs.map((i, n) => (
                <option key={n} value={n}>
                  {i.label}
                </option>
              ))}
            </select>
          )}
          <pre className="schema mono" style={{ margin: "4px 0", whiteSpace: "pre-wrap", wordBreak: "break-all" }} dir="ltr">
            {commandLine(install!)}
          </pre>
          {install!.needs.length > 0 && (
            <div className="faint fs-xs">
              {t("settings.mcp.needs", { names: install!.needs.join(", ") })}
            </div>
          )}
          <div className="row mt-6">
            <span className="spacer" />
            {installed ? (
              <span className="faint fs-xs">
                <Icon name="check" size={12} /> {t("settings.mcp.alreadyAdded")}
              </span>
            ) : (
              <button
                className="btn sm primary"
                onClick={() =>
                  onAdded({
                    ...install!.config,
                    id: serverIdFor(s.name, ids),
                    enabled: false,
                    disabledTools: [],
                    toolPermissions: {},
                    startupTimeoutMs: install!.kind === "remote" ? 60_000 : 180_000,
                  })
                }
              >
                <Icon name="plus" size={13} /> {t("settings.mcp.install")}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
