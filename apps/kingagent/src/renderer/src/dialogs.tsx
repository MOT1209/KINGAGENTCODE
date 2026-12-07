import { useEffect, useRef, useState } from "react";
import type { UpdateStatus } from "../../shared/update";
import { UpdateSection } from "./updates";
import type { ApprovalRequest, AppInfo, McpServerConfig, PermissionMode, Settings, ToolPermissions } from "../../shared/types";
import { errorText, king } from "./api";
import { BRAND, Icon, LogoMark, Wordmark } from "./brand";
import { ProvidersPane } from "./providers";
import { DiffView } from "./views";

/* ---------- approval ---------- */

const KIND_META: Record<ApprovalRequest["kind"], { icon: string; label: string }> = {
  write: { icon: "file", label: "File change" },
  command: { icon: "terminal", label: "Command" },
  mcp: { icon: "plug", label: "External tool" },
  git: { icon: "git", label: "Git" },
};

export function ApprovalDialog({ request, queued, onRespond }: { request: ApprovalRequest; queued: number; onRespond: (approved: boolean, feedback?: string) => void }) {
  const [feedback, setFeedback] = useState("");
  const [declining, setDeclining] = useState(false);
  const meta = KIND_META[request.kind];
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setFeedback("");
    setDeclining(false);
    dialogRef.current?.focus(); // once per request, never on every keystroke
  }, [request.id]);
  return (
    <div className="overlay">
      {/* Focus lands on the dialog, not on Approve, so a stray Enter cannot approve anything. */}
      <div className="dialog" role="dialog" aria-modal="true" aria-label="Approval required" tabIndex={-1} ref={dialogRef}>
        <div className="dialog-head">
          <span className="approval-kind">
            <Icon name={meta.icon} size={17} />
          </span>
          <div>
            <h2>{request.title}</h2>
            <div className="faint" style={{ fontSize: 12 }}>
              {meta.label} · approval required{queued > 0 ? ` · ${queued} more waiting` : ""}
            </div>
          </div>
        </div>
        <div className="dialog-body">
          <p style={{ marginTop: 0 }}>{request.detail}</p>
          {request.diff && (
            <div className="approval-diff">
              <DiffView diff={request.diff} />
            </div>
          )}
          {request.command && (
            <>
              <div className="faint" style={{ fontSize: 12, marginBottom: 4 }}>
                Runs in {request.cwd}
              </div>
              <div className="cmd-box mono">{request.command}</div>
            </>
          )}
          {request.tool && (
            <>
              <div className="faint" style={{ fontSize: 12, margin: "8px 0 4px" }}>
                Tool <span className="mono">{request.tool}</span> with arguments:
              </div>
              <pre className="cmd-box mono" style={{ maxHeight: 260, overflow: "auto", margin: 0 }}>
                {JSON.stringify(request.args ?? {}, null, 2)}
              </pre>
            </>
          )}
          {declining && (
            <label className="field" style={{ marginTop: 12 }}>
              Tell the agent why, or what to do instead (optional)
              <textarea rows={2} autoFocus value={feedback} onChange={(e) => setFeedback(e.target.value)} />
            </label>
          )}
        </div>
        <div className="dialog-foot">
          <Icon name="shield" size={15} className="faint" />
          <span className="faint" style={{ fontSize: 12 }}>
            Nothing runs until you approve.
          </span>
          <span className="spacer" />
          {declining ? (
            <button className="btn danger" onClick={() => onRespond(false, feedback.trim() || undefined)}>
              Decline
            </button>
          ) : (
            <button className="btn" onClick={() => setDeclining(true)}>
              Decline…
            </button>
          )}
          <button className="btn primary" onClick={() => onRespond(true)}>
            <Icon name="check" size={14} /> Approve
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------- settings ---------- */

type Tab = "providers" | "permissions" | "mcp" | "appearance";

const PERMISSION_ROWS: Array<{ key: keyof ToolPermissions; label: string; hint: string }> = [
  { key: "readFiles", label: "Read files", hint: "List, read and search files inside the workspace." },
  { key: "writeFiles", label: "Modify files", hint: "Create or edit files. 'Ask' shows a diff first." },
  { key: "runCommands", label: "Run commands", hint: "Shell commands such as tests and builds." },
  { key: "mcpTools", label: "MCP tools (incl. REA)", hint: "Default for external tools; each tool can override it." },
  { key: "git", label: "Git operations", hint: "Reserved for agent git actions. KingAgent never pushes." },
];

export function SettingsDialog({
  settings,
  onClose,
  onSaved,
  encryptionAvailable,
}: {
  settings: Settings;
  onClose: () => void;
  onSaved: (s: Settings) => void;
  encryptionAvailable: boolean;
}) {
  const [tab, setTab] = useState<Tab>("providers");
  const [draft, setDraft] = useState<Settings>(settings);
  const [serverId, setServerId] = useState<string | null>(settings.mcpServers[0]?.id ?? null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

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

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="Settings">
        <div className="dialog-head">
          <Icon name="settings" size={18} />
          <h2>Settings</h2>
          <span className="spacer" />
          <button className="icon-btn" onClick={onClose} title="Close">
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="settings-layout" style={{ minHeight: 0, flex: 1, overflow: "hidden" }}>
          <nav className="settings-nav">
            {(
              [
                ["providers", "AI providers"],
                ["permissions", "Permissions"],
                ["mcp", "MCP servers"],
                ["appearance", "Appearance"],
              ] as Array<[Tab, string]>
            ).map(([id, label]) => (
              <button key={id} className={tab === id ? "active" : ""} onClick={() => setTab(id)}>
                {label}
              </button>
            ))}
          </nav>
          <div className="settings-pane">
            {tab === "providers" && (
              <ProvidersPane draft={draft} setDraft={setDraft} encryptionAvailable={encryptionAvailable} />
            )}

            {tab === "permissions" && (
              <>
                <p className="muted" style={{ marginTop: 0 }}>
                  What the agent may do without asking. “Ask” opens an approval dialog for each action. Paths are always confined to the open
                  project folder.
                </p>
                {PERMISSION_ROWS.map((row) => (
                  <div key={row.key} className="perm-row">
                    <div>
                      <div>{row.label}</div>
                      <div className="faint" style={{ fontSize: 12 }}>
                        {row.hint}
                      </div>
                    </div>
                    <select
                      value={draft.permissions[row.key]}
                      onChange={(e) => setDraft({ ...draft, permissions: { ...draft.permissions, [row.key]: e.target.value as PermissionMode } })}
                    >
                      <option value="ask">Ask every time</option>
                      <option value="allow">Allow</option>
                      <option value="deny">Never</option>
                    </select>
                  </div>
                ))}
              </>
            )}

            {tab === "mcp" && (
              <>
                <div className="row" style={{ marginBottom: 12, flexWrap: "wrap" }}>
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
                          { id, name: "New MCP server", command: "npx", args: [], enabled: false, disabledTools: [], toolPermissions: {}, startupTimeoutMs: 60_000 },
                        ],
                      }));
                      setServerId(id);
                    }}
                  >
                    <Icon name="plus" size={13} /> Add server
                  </button>
                </div>
                {server && (
                  <>
                    {server.builtin && (
                      <div className="notice" style={{ marginBottom: 12 }}>
                        Built-in REA server. The command <span className="mono">kingagent:bundled-rea</span> runs the REA package shipped with KingAgent on
                        KingAgent's own Node runtime.
                      </div>
                    )}
                    <div className="grid-2">
                      <label className="field">
                        Name
                        <input type="text" value={server.name} onChange={(e) => setServer({ name: e.target.value })} />
                      </label>
                      <label className="field">
                        Command
                        <input type="text" value={server.command} onChange={(e) => setServer({ command: e.target.value })} />
                      </label>
                    </div>
                    <label className="field">
                      Arguments (one per line)
                      <textarea className="mono" rows={3} value={server.args.join("\n")} onChange={(e) => setServer({ args: e.target.value.split("\n").filter((a) => a !== "") })} />
                    </label>
                    <label className="field">
                      Environment (KEY=value per line; {draft.mcpEnvEncrypted ? "stored encrypted with Windows DPAPI" : "stored in settings.json, NOT encrypted — OS encryption unavailable"})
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
                        Startup timeout (seconds)
                        <input
                          type="number"
                          min={5}
                          value={Math.round(server.startupTimeoutMs / 1000)}
                          onChange={(e) => setServer({ startupTimeoutMs: Math.max(5, Number(e.target.value) || 60) * 1000 })}
                        />
                      </label>
                      <label className="check" style={{ marginTop: 18 }}>
                        <input type="checkbox" checked={server.enabled} onChange={(e) => setServer({ enabled: e.target.checked })} />
                        Enabled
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
                        <Icon name="trash" size={13} /> Remove server
                      </button>
                    )}
                  </>
                )}
              </>
            )}

            {tab === "appearance" && (
              <>
                <label className="field">
                  Theme
                  <select value={draft.theme} onChange={(e) => setDraft({ ...draft, theme: e.target.value as Settings["theme"] })}>
                    <option value="dark">Dark (default)</option>
                    <option value="light">Light</option>
                  </select>
                </label>
              </>
            )}
            {error && <div className="notice error">{error}</div>}
          </div>
        </div>
        <div className="dialog-foot">
          <span className="faint" style={{ fontSize: 12 }}>
            API keys are saved immediately; other changes apply when you click Save.
          </span>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={saving} onClick={() => void save()}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------- about ---------- */

export function AboutDialog({
  info,
  update,
  onUpdate,
  onClose,
}: {
  info: AppInfo | null;
  update: UpdateStatus;
  onUpdate: (s: UpdateStatus) => void;
  onClose: () => void;
}) {
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog narrow" role="dialog" aria-modal="true" aria-label="About KingAgent">
        <div className="dialog-body">
          <div className="about-hero" style={{ marginBottom: 16 }}>
            <LogoMark size={64} />
            <div>
              <div style={{ fontSize: 24 }}>
                <Wordmark />
              </div>
              <div className="muted">
                {BRAND.company} · Developed by {BRAND.developer}
              </div>
              <div className="faint" style={{ fontSize: 12 }}>
                {BRAND.tagline}
              </div>
            </div>
          </div>
          {info && (
            <dl className="kv">
              <dt>Version</dt>
              <dd>{info.version}</dd>
              <dt>Updates</dt>
              <dd>
                <UpdateSection status={update} onChange={onUpdate} />
              </dd>
              <dt>Electron / Chromium</dt>
              <dd>
                {info.electron} / {info.chrome}
              </dd>
              <dt>Node.js runtime</dt>
              <dd>{info.node}</dd>
              <dt>Platform</dt>
              <dd>{info.platform}</dd>
              <dt>Credential encryption</dt>
              <dd>{info.encryptionAvailable ? "Windows DPAPI (available)" : "unavailable"}</dd>
              <dt>Data folder</dt>
              <dd className="mono">{info.userDataPath}</dd>
            </dl>
          )}
          <p className="faint" style={{ fontSize: 12, marginBottom: 0 }}>
            © 2026 {BRAND.company}. All rights reserved. KingAgent is an independent product of {BRAND.company}. It is not affiliated with or endorsed by Anthropic. Reverse-engineering features are
            powered by REA (MIT License, © morluto); third-party components keep their own licenses.
          </p>
        </div>
        <div className="dialog-foot">
          <button className="btn ghost sm" onClick={() => void king.app.openPath("licenses")}>
            Third-party licenses
          </button>
          <button className="btn ghost sm" onClick={() => void king.app.openPath("userData")}>
            Open data folder
          </button>
          <span className="spacer" />
          <button className="btn primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
