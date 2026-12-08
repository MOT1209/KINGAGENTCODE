// Settings → MCP servers: your servers (local programs and remote URLs), ready
// connections to apps, and the MCP Registry browser.
import { useEffect, useMemo, useState } from "react";
import type { McpServerConfig, Settings } from "../../shared/types";
import type { MessageKey } from "../../shared/i18n";
import { CONNECTORS, serverFromConnector, type Connector } from "../../shared/connectors";
import { checkMcpUrl, formatHeaderLines, parseHeaderLines } from "../../shared/mcpRemote";
import { DEFAULT_MCP_REGISTRY_URL, serverIdFor, type RegistryEntry, type RegistryInstall } from "../../shared/mcpRegistry";
import { errorText, king } from "./api";
import { Icon } from "./brand";
import { useT } from "./i18n";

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
  const [view, setView] = useState<View>("servers");
  const [added, setAdded] = useState<string | null>(null);
  const ids = draft.mcpServers.map((s) => s.id);

  const onAdded = (server: McpServerConfig) => {
    addServer(setDraft, server);
    setServerId(server.id);
    setAdded(server.name);
    setView("servers");
  };

  return (
    <>
      <div className="segmented mb-14" role="tablist">
        {(["servers", "connections", "registry"] as View[]).map((v) => (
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
      {view === "connections" && <ConnectionsView draft={draft} ids={ids} onAdded={onAdded} />}
      {view === "registry" && <RegistryView draft={draft} setDraft={setDraft} ids={ids} onAdded={onAdded} />}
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

/* ---------- connections ---------- */

function ConnectionsView({ draft, ids, onAdded }: { draft: Settings; ids: string[]; onAdded: (s: McpServerConfig) => void }) {
  const { t } = useT();
  return (
    <>
      <p className="faint mt-0 fs-sm">
        {t("settings.mcp.connectionsIntro")}
      </p>
      <div className="connector-grid">
        {CONNECTORS.map((c) => (
          <ConnectorCard key={c.id} connector={c} existing={draft.mcpServers.find((s) => s.source?.kind === "connector" && s.source.id === c.id)} ids={ids} onAdded={onAdded} />
        ))}
      </div>
    </>
  );
}

function ConnectorCard({
  connector: c,
  existing,
  ids,
  onAdded,
}: {
  connector: Connector;
  existing: McpServerConfig | undefined;
  ids: string[];
  onAdded: (s: McpServerConfig) => void;
}) {
  const { t } = useT();
  const [value, setValue] = useState("");
  const needsValue = c.auth !== "oauth";
  const urlOk = c.auth !== "url" || checkMcpUrl(value).ok;
  return (
    <div className="card connector-card">
      <div className="row">
        <b>{c.name}</b>
        <span className="spacer" />
        <span className="chip">{t(`settings.mcp.auth.${c.auth}` as MessageKey)}</span>
      </div>
      <div className="faint" style={{ fontSize: 12.5, margin: "6px 0" }}>
        {t(c.descKey as MessageKey)}
      </div>
      {c.apps && (
        <div className="row wrap gap-4 mb-6">
          {c.apps.map((a) => (
            <span key={a} className="chip gold" dir="ltr">
              {a}
            </span>
          ))}
        </div>
      )}
      {existing ? (
        <div className="faint fs-xs">
          <Icon name="check" size={12} /> {t("settings.mcp.alreadyAdded")}
        </div>
      ) : (
        <>
          {needsValue && (
            <input
              type={c.auth === "token" ? "password" : "url"}
              className="mono mb-6"
              dir="ltr"
              autoComplete="off"
              placeholder={c.placeholder}
              aria-label={t(c.auth === "token" ? "settings.mcp.tokenFor" : "settings.mcp.urlFor", { name: c.name })}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
          <div className="row">
            {c.helpUrl && (
              <button className="btn ghost sm" onClick={() => void king.app.openExternal(c.helpUrl!)}>
                {t(c.auth === "token" ? "settings.mcp.getToken" : "settings.mcp.docs")}
              </button>
            )}
            <span className="spacer" />
            <button
              className="btn primary sm"
              disabled={(needsValue && !value.trim()) || !urlOk}
              onClick={() => onAdded(serverFromConnector(c, serverIdFor(c.id, ids), value))}
            >
              <Icon name="plus" size={13} /> {t("settings.mcp.connect")}
            </button>
          </div>
        </>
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
}: {
  draft: Settings;
  setDraft: Props["setDraft"];
  ids: string[];
  onAdded: (s: McpServerConfig) => void;
}) {
  const { t } = useT();
  const [query, setQuery] = useState("");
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
