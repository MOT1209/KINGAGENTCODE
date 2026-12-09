import { useMemo, useState } from "react";
import type { McpServerStatus, PermissionMode, Settings } from "../../shared/types";
import { errorText, king } from "./api";
import { Icon } from "./brand";
import { useT } from "./i18n";
import type { MessageKey } from "../../shared/i18n";
import { pressable } from "./layout";

export function stateDot(state: McpServerStatus["state"]): string {
  return state === "connected" ? "ok" : state === "connecting" ? "busy" : state === "error" ? "err" : state === "needs-auth" ? "warn" : "";
}

export function McpPanel({
  status,
  settings,
  saveSettings,
  openSettings,
  notify,
}: {
  status: McpServerStatus[];
  settings: Settings;
  saveSettings: (s: Settings) => Promise<void>;
  openSettings: () => void;
  notify: (text: string, error?: boolean) => void;
}) {
  const { t: tr } = useT();
  const [openServer, setOpenServer] = useState<string | null>(status[0]?.id ?? null);
  const [filter, setFilter] = useState("");
  const [schemaOf, setSchemaOf] = useState<string | null>(null);
  const [showLog, setShowLog] = useState<string | null>(null);
  /** Servers whose browser sign-in is in progress. */
  const [signingIn, setSigningIn] = useState<Set<string>>(new Set());

  const signIn = async (id: string) => {
    setSigningIn((s) => new Set(s).add(id));
    try {
      await king.mcp.signIn(id);
    } catch (err) {
      notify(errorText(err), true);
    } finally {
      setSigningIn((s) => {
        const n = new Set(s);
        n.delete(id);
        return n;
      });
    }
  };

  const updateServer = async (id: string, fn: (s: Settings["mcpServers"][number]) => Settings["mcpServers"][number]) => {
    const next: Settings = { ...settings, mcpServers: settings.mcpServers.map((s) => (s.id === id ? fn(s) : s)) };
    await saveSettings(next);
  };

  return (
    <div className="sidepanel">
      <div className="panel-head">
        {tr("mcp.title")}
        <span className="spacer" />
        <button className="btn ghost sm" onClick={openSettings} title={tr("mcp.serversHint")}>
          <Icon name="plus" size={13} /> {tr("mcp.servers")}
        </button>
      </div>
      <div style={{ padding: 8, borderBottom: "1px solid var(--border)" }}>
        <input type="text" placeholder={tr("mcp.filter")} aria-label={tr("mcp.filter")} value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div className="panel-body">
        {status.length === 0 && <div className="empty">{tr("mcp.empty")}</div>}
        {status.map((s) => {
          const cfg = settings.mcpServers.find((c) => c.id === s.id);
          const tools = s.tools.filter((t) => !filter || t.name.toLowerCase().includes(filter.toLowerCase()));
          const enabledCount = s.tools.filter((t) => t.enabled).length;
          return (
            <div key={s.id} style={{ borderBottom: "1px solid var(--border)" }}>
              <div className="list-item" {...pressable(() => setOpenServer(openServer === s.id ? null : s.id))}>
                <Icon name="chevron" size={12} className={`chev ${openServer === s.id ? "open" : ""}`} />
                <span className={`dot ${stateDot(s.state)}`} />
                <div className="grow">
                  <div className="title">
                    {s.name}
                    {s.transport === "http" && (
                      <span className="chip fs-2xs" style={{ marginInlineStart: 6 }}>
                        {tr("mcp.remote")}
                      </span>
                    )}
                  </div>
                  <div className="faint fs-xs">
                    {s.state === "connected"
                      ? tr("mcp.toolsEnabled", { enabled: enabledCount, total: s.tools.length })
                      : s.state === "connecting"
                        ? tr("mcp.starting")
                        : tr(`common.status.${s.state}` as MessageKey)}
                  </div>
                </div>
                <button
                  className="icon-btn"
                  title={tr("mcp.restart")}
                  onClick={(e) => {
                    e.stopPropagation();
                    king.mcp.restart(s.id).catch((err) => notify(errorText(err), true));
                  }}
                >
                  <Icon name="refresh" size={14} />
                </button>
              </div>
              {openServer === s.id && (
                <div style={{ padding: "4px 10px 10px" }}>
                  {s.error && (
                    <div className={`notice mb-8 ${s.state === "needs-auth" ? "warn" : "error"}`}>
                      {signingIn.has(s.id) ? tr("mcp.signingIn") : s.error}
                    </div>
                  )}
                  {s.transport === "http" && cfg?.oauth !== false && (
                    <div className="row mb-6">
                      {s.signedIn && <span className="chip ok">{tr("mcp.signedIn")}</span>}
                      <span className="spacer" />
                      {signingIn.has(s.id) ? (
                        <button className="btn sm" onClick={() => void king.mcp.cancelSignIn(s.id)}>
                          {tr("mcp.cancelSignIn")}
                        </button>
                      ) : s.signedIn ? (
                        <button className="btn ghost sm" onClick={() => king.mcp.signOut(s.id).catch((err) => notify(errorText(err), true))}>
                          {tr("mcp.signOut")}
                        </button>
                      ) : (
                        <button className="btn primary sm" disabled={!cfg?.enabled} onClick={() => void signIn(s.id)} title={cfg?.enabled ? undefined : tr("main.mcp.enableFirst")}>
                          {tr("mcp.signIn")}
                        </button>
                      )}
                    </div>
                  )}
                  <div className="row mb-6">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={cfg?.enabled ?? false}
                        onChange={(e) => void updateServer(s.id, (c) => ({ ...c, enabled: e.target.checked }))}
                      />
                      {tr("common.enabled")}
                    </label>
                    <span className="spacer" />
                    <button className="btn ghost sm" onClick={() => setShowLog(showLog === s.id ? null : s.id)}>
                      {showLog === s.id ? tr("mcp.hideLog") : tr("mcp.serverLog")}
                    </button>
                  </div>
                  {showLog === s.id && (
                    <pre className="schema mono">{s.stderrTail.length ? s.stderrTail.join("\n") : tr("common.noOutput")}</pre>
                  )}
                  {tools.map((t) => (
                    <div key={t.name} style={{ padding: "6px 0", borderTop: "1px dashed var(--border)" }}>
                      <div className="row">
                        <input
                          type="checkbox"
                          title={tr("mcp.offerTool")}
                          aria-label={`${tr("mcp.offerTool")}: ${t.name}`}
                          checked={t.enabled}
                          onChange={(e) =>
                            void updateServer(s.id, (c) => ({
                              ...c,
                              disabledTools: e.target.checked ? c.disabledTools.filter((n) => n !== t.name) : [...c.disabledTools, t.name],
                            }))
                          }
                        />
                        <span className="mono grow fs-sm truncate" title={t.name}>
                          {t.name}
                        </span>
                        <select
                          style={{ width: 84, padding: "2px 4px", fontSize: 11.5 }}
                          value={cfg?.toolPermissions[t.name] ?? ""}
                          title={tr("mcp.toolPermission")}
                          aria-label={`${tr("mcp.toolPermission")}: ${t.name}`}
                          onChange={(e) =>
                            void updateServer(s.id, (c) => {
                              const perms = { ...c.toolPermissions };
                              if (e.target.value) perms[t.name] = e.target.value as PermissionMode;
                              else delete perms[t.name];
                              return { ...c, toolPermissions: perms };
                            })
                          }
                        >
                          <option value="">{tr("common.default")}</option>
                          <option value="ask">{tr("common.ask")}</option>
                          <option value="allow">{tr("common.allow")}</option>
                          <option value="deny">{tr("common.deny")}</option>
                        </select>
                      </div>
                      <div className="faint fs-sm mcp-tool-note">
                        {t.description.slice(0, 220)}
                        {t.description.length > 220 ? "…" : ""}{" "}
                        <a className="link" onClick={() => setSchemaOf(schemaOf === `${s.id}/${t.name}` ? null : `${s.id}/${t.name}`)}>
                          {schemaOf === `${s.id}/${t.name}` ? tr("common.hideSchema") : tr("common.schema")}
                        </a>
                      </div>
                      {schemaOf === `${s.id}/${t.name}` && <SchemaView schema={t.inputSchema} description={t.description} />}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function SchemaView({ schema, description }: { schema: unknown; description: string }) {
  const text = useMemo(() => JSON.stringify(schema, null, 2), [schema]);
  return (
    <div style={{ marginInlineStart: 22 }}>
      <pre className="schema mono">{`${description}\n\n${text}`}</pre>
    </div>
  );
}

/** A starting JSON object for a tool's input: required properties with type-appropriate placeholders. */
export function skeletonFor(schema: unknown): Record<string, unknown> {
  const s = schema as { properties?: Record<string, { type?: string | string[]; default?: unknown; enum?: unknown[] }>; required?: string[] };
  const out: Record<string, unknown> = {};
  for (const key of s?.required ?? []) {
    const prop = s.properties?.[key] ?? {};
    const type = Array.isArray(prop.type) ? prop.type[0] : prop.type;
    out[key] =
      prop.default !== undefined
        ? prop.default
        : prop.enum?.length
          ? prop.enum[0]
          : type === "number" || type === "integer"
            ? 0
            : type === "boolean"
              ? false
              : type === "array"
                ? []
                : type === "object"
                  ? {}
                  : "";
  }
  return out;
}
