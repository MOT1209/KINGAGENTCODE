import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentStatus, GitStatus, McpServerStatus, SessionMode, SessionRecord, TranscriptItem } from "../../shared/types";
import { Icon, LogoMark } from "./brand";
import { Markdown } from "./views";

export function toolSummary(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  if (typeof i.command === "string") return i.command;
  if (typeof i.path === "string") return i.path;
  if (typeof i.pattern === "string") return `/${i.pattern}/${i.glob ? ` in ${i.glob}` : ""}`;
  const json = JSON.stringify(input ?? {});
  return json === "{}" ? "" : json.slice(0, 160);
}

export function prettyToolName(name: string): string {
  const m = name.match(/^mcp__([^_]+(?:_[^_]+)*)__(.+)$/);
  return m ? `${m[1]} · ${m[2]}` : name;
}

const STATUS_LABEL: Record<AgentStatus, string> = {
  idle: "Ready",
  thinking: "Thinking…",
  "running-tool": "Running tool…",
  "awaiting-approval": "Waiting for your approval",
  error: "Error",
};

function ToolCard({ item }: { item: Extract<TranscriptItem, { kind: "tool" }> }) {
  const chip =
    item.status === "running" ? (
      <span className="chip gold">
        <span className="dot busy" /> running
      </span>
    ) : item.status === "ok" ? (
      <span className="chip ok">done</span>
    ) : item.status === "denied" ? (
      <span className="chip warn">declined</span>
    ) : (
      <span className="chip err">failed</span>
    );
  return (
    <details className="toolcard">
      <summary>
        <Icon name={item.name.startsWith("mcp__rea") ? "rea" : item.name === "run_command" ? "terminal" : "chevron"} size={14} />
        <span className="tname">{prettyToolName(item.name)}</span>
        <span className="targ mono">{toolSummary(item.name, item.input)}</span>
        {chip}
      </summary>
      <pre className="mono">
        {`input: ${JSON.stringify(item.input, null, 2)}`}
        {item.output !== undefined ? `\n\n${item.output}` : ""}
      </pre>
    </details>
  );
}

function TranscriptView({ items }: { items: TranscriptItem[] }) {
  return (
    <>
      {items.map((item, i) => {
        switch (item.kind) {
          case "user":
            return (
              <div key={i} className="msg-user">
                {item.text}
              </div>
            );
          case "assistant":
            return (
              <div key={i} className="msg-assistant">
                <div className="who">
                  <LogoMark size={14} /> KingAgent
                </div>
                <Markdown text={item.text} />
              </div>
            );
          case "thinking":
            return item.text.trim() ? (
              <details key={i} className="msg-thinking">
                <summary>Reasoning</summary>
                <div className="body-text">{item.text}</div>
              </details>
            ) : null;
          case "tool":
            return <ToolCard key={i} item={item} />;
          case "notice":
            return (
              <div key={i} className={`notice ${item.level}`}>
                {item.text}
              </div>
            );
        }
      })}
    </>
  );
}

export interface ChatPanelProps {
  session: SessionRecord | null;
  running: boolean;
  status: AgentStatus;
  providerLabel: string;
  onSend: (text: string) => void;
  onCancel: () => void;
  onSetMode: (mode: SessionMode) => void;
  onNewSession: () => void;
  draft: string;
  setDraft: (text: string) => void;
}

export function ChatPanel(p: ChatPanelProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const items = p.session?.transcript ?? [];
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });
  const lastAssistant = useMemo(() => [...items].reverse().find((t) => t.kind === "assistant"), [items]);
  const showPlanApproval = p.session?.mode === "plan" && !p.running && Boolean(lastAssistant);

  const send = () => {
    const text = p.draft.trim();
    if (!text || p.running) return;
    p.onSend(text);
    p.setDraft("");
    stick.current = true;
  };

  if (!p.session) {
    return (
      <div className="empty" style={{ paddingTop: 80 }}>
        <LogoMark size={48} />
        <p>Start a session to work with the agent on this project.</p>
        <button className="btn primary" onClick={p.onNewSession}>
          <Icon name="plus" size={14} /> New session
        </button>
      </div>
    );
  }

  return (
    <div className="chat">
      <div
        className="transcript"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        <div className="transcript-inner">
          {items.length === 0 && (
            <div className="card">
              <h3>How KingAgent works</h3>
              <ol className="steps">
                <li>Describe a task. In <b>Plan</b> mode the agent only reads code and proposes a plan.</li>
                <li>Approve the plan to switch to <b>Build</b>: the agent edits files and runs tests.</li>
                <li>Every file change and command waits for your approval, with a diff.</li>
                <li>Review all changes in the Git panel, then commit yourself.</li>
              </ol>
            </div>
          )}
          <TranscriptView items={items} />
          {p.running && (
            <div className="row muted">
              <span className="dot busy" /> {STATUS_LABEL[p.status]}
            </div>
          )}
        </div>
      </div>
      <div className="composer">
        <div className="composer-inner">
          {showPlanApproval && (
            <div className="plan-banner">
              <Icon name="check" size={16} />
              <span className="grow">Plan ready. Approve it to let the agent implement it (edits and commands still ask first).</span>
              <span className="spacer" />
              <button
                className="btn primary sm"
                onClick={() => {
                  p.onSetMode("build");
                  p.onSend("The plan is approved. Implement it now, validate the result, and finish with the final report.");
                }}
              >
                Approve plan & build
              </button>
            </div>
          )}
          <div className="composer-box">
            <textarea
              value={p.draft}
              placeholder={p.running ? "The agent is working…" : `Ask KingAgent (${p.providerLabel}) — Enter to send, Shift+Enter for a new line`}
              onChange={(e) => p.setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              rows={2}
            />
            <div className="row">
              <div className="segmented" title="Plan mode is read-only; Build mode can edit files and run commands (with approval).">
                <button className={p.session.mode === "plan" ? "active" : ""} onClick={() => p.onSetMode("plan")} disabled={p.running}>
                  Plan
                </button>
                <button className={p.session.mode === "build" ? "active" : ""} onClick={() => p.onSetMode("build")} disabled={p.running}>
                  Build
                </button>
              </div>
              <span className="faint" style={{ fontSize: 11.5 }}>
                {p.session.mode === "plan" ? "Read-only: the agent investigates and plans." : "The agent may edit files and run commands — each asks first."}
              </span>
              <span className="spacer" />
              {p.running ? (
                <button className="btn danger" onClick={p.onCancel}>
                  <Icon name="stop" size={14} /> Stop
                </button>
              ) : (
                <button className="btn primary" onClick={send} disabled={!p.draft.trim()}>
                  <Icon name="send" size={14} /> Send
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- right-hand agent activity panel ---------- */

export function ActivityPanel(props: {
  session: SessionRecord | null;
  status: AgentStatus;
  running: boolean;
  usage: { input: number; output: number };
  git: GitStatus | null;
  mcp: McpServerStatus[];
  onOpenDiff: (path?: string) => void;
  onRefreshGit: () => void;
}) {
  const tools = (props.session?.transcript ?? []).filter((t): t is Extract<TranscriptItem, { kind: "tool" }> => t.kind === "tool");
  const counts = {
    ok: tools.filter((t) => t.status === "ok").length,
    failed: tools.filter((t) => t.status === "error").length,
    denied: tools.filter((t) => t.status === "denied").length,
  };
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? tools : tools.slice(-25);
  return (
    <div className="rightpanel">
      <div className="panel-head">
        <Icon name="chat" size={14} /> Agent activity
      </div>
      <div className="panel-body">
        <div className="section">
          <div className="row" style={{ marginBottom: 10 }}>
            <span className={`dot ${props.running ? "busy" : props.status === "error" ? "err" : "ok"}`} />
            <b>{STATUS_LABEL[props.status]}</b>
            <span className="spacer" />
            {props.session && <span className={`chip ${props.session.mode === "plan" ? "" : "gold"}`}>{props.session.mode}</span>}
          </div>
          <div className="stat-grid">
            <div className="stat">
              <b>{tools.length}</b>
              <span>tool calls</span>
            </div>
            <div className="stat">
              <b>
                {counts.failed + counts.denied > 0 ? (
                  <span style={{ color: "var(--warn)" }}>{counts.failed + counts.denied}</span>
                ) : (
                  0
                )}
              </b>
              <span>failed / declined</span>
            </div>
            <div className="stat">
              <b>{props.usage.input.toLocaleString()}</b>
              <span>input tokens (session)</span>
            </div>
            <div className="stat">
              <b>{props.usage.output.toLocaleString()}</b>
              <span>output tokens (session)</span>
            </div>
          </div>
        </div>
        <div className="section">
          <div className="row" style={{ marginBottom: 6 }}>
            <h4 style={{ margin: 0 }}>Changed files</h4>
            <span className="spacer" />
            <button className="icon-btn" title="Refresh" onClick={props.onRefreshGit}>
              <Icon name="refresh" size={14} />
            </button>
          </div>
          {!props.git?.isRepo ? (
            <div className="faint">Not a git repository — changes cannot be listed.</div>
          ) : props.git.files.length === 0 ? (
            <div className="faint">Working tree clean.</div>
          ) : (
            <>
              {props.git.files.slice(0, 40).map((f) => (
                <div key={f.path} className="tree-row" onClick={() => props.onOpenDiff(f.path)} title="Review diff">
                  <span className={`git-badge ${f.index === "?" ? "U" : (f.worktree.trim() || f.index).trim()}`}>
                    {f.index === "?" ? "U" : (f.worktree.trim() || f.index).trim()}
                  </span>
                  <span className="name">{f.path}</span>
                </div>
              ))}
              <button className="btn sm" style={{ marginTop: 8 }} onClick={() => props.onOpenDiff()}>
                <Icon name="diff" size={13} /> Review all changes
              </button>
            </>
          )}
        </div>
        <div className="section">
          <h4>Tool timeline</h4>
          {tools.length === 0 ? (
            <div className="faint">No tool calls yet.</div>
          ) : (
            <div className="timeline">
              {!showAll && tools.length > 25 && (
                <button className="btn ghost sm" onClick={() => setShowAll(true)}>
                  Show all {tools.length}
                </button>
              )}
              {shown.map((t, i) => (
                <div key={`${t.id}-${i}`} className="titem" title={toolSummary(t.name, t.input)}>
                  <span className={`dot ${t.status === "running" ? "busy" : t.status === "ok" ? "ok" : "err"}`} />
                  <span className="tname">{prettyToolName(t.name)}</span>
                  <span className="faint">{new Date(t.at).toLocaleTimeString()}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="section">
          <h4>Tool servers</h4>
          {props.mcp.length === 0 && <div className="faint">No MCP servers configured.</div>}
          {props.mcp.map((s) => (
            <div key={s.id} className="row" style={{ padding: "3px 0" }}>
              <span className={`dot ${s.state === "connected" ? "ok" : s.state === "connecting" ? "busy" : s.state === "error" ? "err" : ""}`} />
              <span className="grow" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {s.name}
              </span>
              <span className="faint">{s.state === "connected" ? `${s.tools.length} tools` : s.state}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
