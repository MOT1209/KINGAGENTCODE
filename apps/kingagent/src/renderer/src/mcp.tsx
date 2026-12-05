import { useMemo, useState } from "react";
import type { McpServerStatus, PermissionMode, Settings } from "../../shared/types";
import { errorText, king } from "./api";
import { Icon } from "./brand";

export function stateDot(state: McpServerStatus["state"]): string {
  return state === "connected" ? "ok" : state === "connecting" ? "busy" : state === "error" ? "err" : "";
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
  const [openServer, setOpenServer] = useState<string | null>(status[0]?.id ?? null);
  const [filter, setFilter] = useState("");
  const [schemaOf, setSchemaOf] = useState<string | null>(null);
  const [showLog, setShowLog] = useState<string | null>(null);

  const updateServer = async (id: string, fn: (s: Settings["mcpServers"][number]) => Settings["mcpServers"][number]) => {
    const next: Settings = { ...settings, mcpServers: settings.mcpServers.map((s) => (s.id === id ? fn(s) : s)) };
    await saveSettings(next);
  };

  return (
    <div className="sidepanel">
      <div className="panel-head">
        MCP tools
        <span className="spacer" />
        <button className="btn ghost sm" onClick={openSettings} title="Add or edit servers">
          <Icon name="plus" size={13} /> Servers
        </button>
      </div>
      <div style={{ padding: 8, borderBottom: "1px solid var(--border)" }}>
        <input type="text" placeholder="Filter tools" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div className="panel-body">
        {status.length === 0 && <div className="empty">No MCP servers. Add one in Settings → MCP servers.</div>}
        {status.map((s) => {
          const cfg = settings.mcpServers.find((c) => c.id === s.id);
          const tools = s.tools.filter((t) => !filter || t.name.toLowerCase().includes(filter.toLowerCase()));
          const enabledCount = s.tools.filter((t) => t.enabled).length;
          return (
            <div key={s.id} style={{ borderBottom: "1px solid var(--border)" }}>
              <div className="list-item" onClick={() => setOpenServer(openServer === s.id ? null : s.id)}>
                <Icon name="chevron" size={12} className={`chev ${openServer === s.id ? "open" : ""}`} />
                <span className={`dot ${stateDot(s.state)}`} />
                <div className="grow">
                  <div className="title">{s.name}</div>
                  <div className="faint" style={{ fontSize: 11 }}>
                    {s.state === "connected" ? `${enabledCount}/${s.tools.length} tools enabled` : s.state === "connecting" ? "starting… (first start can take a minute)" : s.state}
                  </div>
                </div>
                <button
                  className="icon-btn"
                  title="Restart server"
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
                  {s.error && <div className="notice error" style={{ marginBottom: 8 }}>{s.error}</div>}
                  <div className="row" style={{ marginBottom: 6 }}>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={cfg?.enabled ?? false}
                        onChange={(e) => void updateServer(s.id, (c) => ({ ...c, enabled: e.target.checked }))}
                      />
                      Enabled
                    </label>
                    <span className="spacer" />
                    <button className="btn ghost sm" onClick={() => setShowLog(showLog === s.id ? null : s.id)}>
                      {showLog === s.id ? "Hide log" : "Server log"}
                    </button>
                  </div>
                  {showLog === s.id && (
                    <pre className="schema mono">{s.stderrTail.length ? s.stderrTail.join("\n") : "(no output)"}</pre>
                  )}
                  {tools.map((t) => (
                    <div key={t.name} style={{ padding: "6px 0", borderTop: "1px dashed var(--border)" }}>
                      <div className="row">
                        <input
                          type="checkbox"
                          title="Offer this tool to the agent"
                          checked={t.enabled}
                          onChange={(e) =>
                            void updateServer(s.id, (c) => ({
                              ...c,
                              disabledTools: e.target.checked ? c.disabledTools.filter((n) => n !== t.name) : [...c.disabledTools, t.name],
                            }))
                          }
                        />
                        <span className="mono grow" style={{ fontSize: 12, overflow: "hidden", textOverflow: "ellipsis" }} title={t.name}>
                          {t.name}
                        </span>
                        <select
                          style={{ width: 84, padding: "2px 4px", fontSize: 11.5 }}
                          value={cfg?.toolPermissions[t.name] ?? ""}
                          title="Permission for this tool"
                          onChange={(e) =>
                            void updateServer(s.id, (c) => {
                              const perms = { ...c.toolPermissions };
                              if (e.target.value) perms[t.name] = e.target.value as PermissionMode;
                              else delete perms[t.name];
                              return { ...c, toolPermissions: perms };
                            })
                          }
                        >
                          <option value="">default</option>
                          <option value="ask">ask</option>
                          <option value="allow">allow</option>
                          <option value="deny">deny</option>
                        </select>
                      </div>
                      <div className="faint" style={{ fontSize: 11.5, margin: "2px 0 0 22px" }}>
                        {t.description.slice(0, 220)}
                        {t.description.length > 220 ? "…" : ""}{" "}
                        <a style={{ color: "var(--info)", cursor: "pointer" }} onClick={() => setSchemaOf(schemaOf === `${s.id}/${t.name}` ? null : `${s.id}/${t.name}`)}>
                          {schemaOf === `${s.id}/${t.name}` ? "hide schema" : "schema"}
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
    <div style={{ marginLeft: 22 }}>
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
