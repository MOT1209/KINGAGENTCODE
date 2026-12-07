import { useMemo, useState } from "react";
import type { McpServerStatus } from "../../shared/types";
import { errorText, king } from "../../renderer/src/api";
import { Icon } from "../../renderer/src/brand";
import { SchemaView, skeletonFor, stateDot } from "../../renderer/src/mcp";
import { useT } from "../../renderer/src/i18n";
import { REA_CORE_TOOLS, REA_QUICK_ACTIONS, REA_USAGE_NOTE, type ReaQuickAction } from "../shared/reaConfig";

/**
 * The REA workspace: server status, guided analyses that hand a prepared task
 * to the agent, and a console to run any REA tool directly.
 */
export function ReaPanel({
  server,
  hasProject,
  onAskAgent,
  onShowResult,
  onRestart,
}: {
  server: McpServerStatus | undefined;
  hasProject: boolean;
  onAskAgent: (prompt: string) => void;
  onShowResult: (title: string, text: string, isError: boolean) => void;
  onRestart: () => void;
}) {
  const { t: tr, tx } = useT();
  const [action, setAction] = useState<ReaQuickAction | null>(null);
  const [target, setTarget] = useState("");
  const [toolName, setToolName] = useState("");
  const [args, setArgs] = useState("{}");
  const [filter, setFilter] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSchema, setShowSchema] = useState(false);

  const tools = useMemo(() => {
    const all = server?.tools ?? [];
    const f = filter.toLowerCase();
    const list = f ? all.filter((t) => t.name.includes(f) || t.description.toLowerCase().includes(f)) : all;
    // Entry-point tools first: they are where an investigation starts.
    return [...list].sort((a, b) => Number(REA_CORE_TOOLS.includes(b.name)) - Number(REA_CORE_TOOLS.includes(a.name)) || a.name.localeCompare(b.name));
  }, [server, filter]);
  const tool = server?.tools.find((t) => t.name === toolName);
  const connected = server?.state === "connected";

  const pick = async (kind: "file" | "folder") => {
    const p = await king.project.pickTarget(kind);
    if (p) setTarget(p);
  };

  const runTool = async () => {
    setError(null);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(args || "{}") as Record<string, unknown>;
    } catch (e) {
      setError(tr("rea.badJson", { error: (e as Error).message }));
      return;
    }
    setRunning(true);
    try {
      const res = await king.mcp.callTool("rea", toolName, parsed);
      onShowResult(`REA · ${toolName}`, res.text || tr("common.noOutput"), res.isError);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="sidepanel">
      <div className="panel-head">
        <Icon name="rea" size={14} /> {tr("rea.title")}
        <span className="spacer" />
        <button className="icon-btn" title={tr("rea.restart")} onClick={onRestart}>
          <Icon name="refresh" size={14} />
        </button>
      </div>
      <div className="panel-body">
        <div className="section">
          <div className="row">
            <span className={`dot ${stateDot(server?.state ?? "disabled")}`} />
            <b>REA</b>
            <span className="faint">
              {connected
                ? tr("rea.ready", { n: server!.tools.length })
                : server?.state === "connecting"
                  ? tr("mcp.starting")
                  : server?.state === "error"
                    ? tr("rea.failed")
                    : tr("common.disabled")}
            </span>
          </div>
          {server?.error && (
            <div className="notice error" style={{ marginTop: 8 }}>
              {server.error}
            </div>
          )}
          <div className="faint" style={{ fontSize: 11.5, marginTop: 8 }}>
            {tx("rea.usage", REA_USAGE_NOTE)} {tr("rea.native")}
          </div>
        </div>

        <div className="section">
          <h4>{tr("rea.guided")}</h4>
          {!hasProject && <div className="faint" style={{ marginBottom: 6 }}>{tr("rea.openProject")}</div>}
          {REA_QUICK_ACTIONS.map((a) => (
            <div key={a.id} className={`list-item ${action?.id === a.id ? "active" : ""}`} style={{ padding: "7px 4px" }} onClick={() => setAction(action?.id === a.id ? null : a)}>
              <Icon name="chevron" size={12} className={`chev ${action?.id === a.id ? "open" : ""}`} />
              <div className="grow">
                <div className="title">{tx(`rea.action.${a.id}`, a.label)}</div>
                <div className="faint" style={{ fontSize: 11.5 }}>
                  {tx(`rea.action.${a.id}.desc`, a.description)}
                </div>
              </div>
            </div>
          ))}
          {action && (
            <div style={{ padding: "8px 0 0" }}>
              <div className="row">
                <input
                  type="text"
                  dir={action.target === "text" ? "auto" : "ltr"}
                  placeholder={action.target === "url" ? "https://example.com" : action.target === "text" ? tr("rea.placeholder.text") : tr("rea.placeholder.path")}
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                />
                {(action.target === "file" || action.target === "folder") && (
                  <button className="btn sm" onClick={() => void pick(action.target as "file" | "folder")}>
                    {tr("common.browse")}
                  </button>
                )}
              </div>
              <button
                className="btn primary sm"
                style={{ marginTop: 8 }}
                disabled={!target.trim() || !hasProject || !connected}
                onClick={() => {
                  onAskAgent(action.prompt(target.trim()));
                  setTarget("");
                }}
              >
                <Icon name="send" size={13} /> {tr("rea.ask")}
              </button>
            </div>
          )}
        </div>

        <div className="section">
          <h4>{tr("rea.console")}</h4>
          <input type="text" placeholder={tr("rea.filter")} value={filter} onChange={(e) => setFilter(e.target.value)} disabled={!connected} />
          <select
            style={{ marginTop: 6 }}
            value={toolName}
            disabled={!connected}
            onChange={(e) => {
              const name = e.target.value;
              setToolName(name);
              const t = server?.tools.find((x) => x.name === name);
              setArgs(JSON.stringify(t ? skeletonFor(t.inputSchema) : {}, null, 2));
              setShowSchema(false);
            }}
          >
            <option value="">{tr("rea.choose", { n: tools.length })}</option>
            {tools.map((t) => (
              <option key={t.name} value={t.name}>
                {REA_CORE_TOOLS.includes(t.name) ? "★ " : ""}
                {t.name}
              </option>
            ))}
          </select>
          {tool && (
            <>
              <div className="faint" style={{ fontSize: 11.5, margin: "6px 0" }}>
                {tool.description.slice(0, 280)}
                {tool.description.length > 280 ? "…" : ""}{" "}
                <a style={{ color: "var(--info)", cursor: "pointer" }} onClick={() => setShowSchema(!showSchema)}>
                  {showSchema ? tr("common.hideSchema") : tr("common.schema")}
                </a>
              </div>
              {showSchema && <SchemaView schema={tool.inputSchema} description="" />}
              <textarea className="mono" rows={7} value={args} onChange={(e) => setArgs(e.target.value)} spellCheck={false} />
              <div className="row" style={{ marginTop: 6 }}>
                <span className="faint" style={{ fontSize: 11 }}>
                  {tr("rea.runOnce")}
                </span>
                <span className="spacer" />
                <button className="btn primary sm" disabled={running} onClick={() => void runTool()}>
                  <Icon name="play" size={12} /> {running ? tr("common.running") : tr("common.run")}
                </button>
              </div>
            </>
          )}
          {error && (
            <div className="notice error" style={{ marginTop: 8 }}>
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
