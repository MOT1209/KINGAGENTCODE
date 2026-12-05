import { useCallback, useEffect, useState } from "react";
import type { DirEntry, GitCommit, GitStatus, SessionMeta, ToolLogEntry } from "../../shared/types";
import { errorText, king, timeAgo } from "./api";
import { Icon } from "./brand";

/* ---------- explorer ---------- */

function TreeNode({
  entry,
  depth,
  selected,
  onOpen,
  refreshKey,
}: {
  entry: DirEntry;
  depth: number;
  selected: string | null;
  onOpen: (path: string) => void;
  refreshKey: number;
}) {
  const [open, setOpen] = useState(false);
  const [children, setChildren] = useState<DirEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    king.fs
      .listDir(entry.path)
      .then((c) => {
        setChildren(c);
        setError(null);
      })
      .catch((e) => setError(errorText(e)));
  }, [entry.path]);
  useEffect(() => {
    if (open) load();
  }, [open, load, refreshKey]);
  const isDir = entry.type === "dir";
  return (
    <>
      <div
        className={`tree-row ${selected === entry.path ? "selected" : ""}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => (isDir ? setOpen(!open) : onOpen(entry.path))}
        title={entry.path}
      >
        {isDir ? <Icon name="chevron" size={12} className={`chev ${open ? "open" : ""}`} /> : <span style={{ width: 12 }} />}
        <Icon name={isDir ? "folder" : "file"} size={14} className="faint" />
        <span className="name">{entry.name}</span>
      </div>
      {open && error && (
        <div className="error-text" style={{ paddingLeft: 30 + depth * 14, fontSize: 12 }}>
          {error}
        </div>
      )}
      {open &&
        children?.map((c) => (
          <TreeNode key={c.path} entry={c} depth={depth + 1} selected={selected} onOpen={onOpen} refreshKey={refreshKey} />
        ))}
    </>
  );
}

export function ExplorerPanel({ projectName, selected, onOpen }: { projectName: string; selected: string | null; onOpen: (path: string, line?: number) => void }) {
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Array<{ path: string; line: number; text: string }> | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    king.fs.listDir(".").then(setEntries).catch((e) => setError(errorText(e)));
  }, [refreshKey]);
  const runSearch = () => {
    if (!query.trim()) return setHits(null);
    setSearching(true);
    setError(null);
    king.fs
      .search(query.trim())
      .then((r) => setHits(r.hits))
      .catch((e) => setError(errorText(e)))
      .finally(() => setSearching(false));
  };
  return (
    <div className="sidepanel">
      <div className="panel-head">
        Explorer <span className="faint" style={{ textTransform: "none", fontWeight: 400 }}>· {projectName}</span>
        <span className="spacer" />
        <button className="icon-btn" title="Refresh" onClick={() => setRefreshKey((k) => k + 1)}>
          <Icon name="refresh" size={14} />
        </button>
      </div>
      <div style={{ padding: 8, borderBottom: "1px solid var(--border)" }}>
        <input
          type="text"
          placeholder="Search in files (regex) — Enter"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!e.target.value) setHits(null);
          }}
          onKeyDown={(e) => e.key === "Enter" && runSearch()}
        />
      </div>
      <div className="panel-body">
        {error && <div className="empty error-text">{error}</div>}
        {searching && <div className="empty">Searching…</div>}
        {hits ? (
          hits.length === 0 ? (
            <div className="empty">No matches.</div>
          ) : (
            hits.map((h, i) => (
              <div key={i} className="list-item" onClick={() => onOpen(h.path, h.line)} title={h.text}>
                <div className="grow">
                  <div className="title mono" style={{ fontSize: 12 }}>
                    {h.path}:{h.line}
                  </div>
                  <div className="faint mono" style={{ fontSize: 11.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {h.text.trim()}
                  </div>
                </div>
              </div>
            ))
          )
        ) : (
          entries.map((e) => <TreeNode key={e.path} entry={e} depth={0} selected={selected} onOpen={onOpen} refreshKey={refreshKey} />)
        )}
      </div>
    </div>
  );
}

/* ---------- sessions ---------- */

export function SessionsPanel({
  sessions,
  activeId,
  onOpen,
  onNew,
  onDelete,
}: {
  sessions: SessionMeta[];
  activeId: string | null;
  onOpen: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
}) {
  const [confirmId, setConfirmId] = useState<string | null>(null);
  return (
    <div className="sidepanel">
      <div className="panel-head">
        Sessions
        <span className="spacer" />
        <button className="icon-btn" title="New session" onClick={onNew}>
          <Icon name="plus" size={15} />
        </button>
      </div>
      <div className="panel-body">
        {sessions.length === 0 && <div className="empty">No sessions for this project yet.</div>}
        {sessions.map((s) => (
          <div key={s.id} className={`list-item ${s.id === activeId ? "active" : ""}`} onClick={() => onOpen(s.id)}>
            <Icon name="chat" size={14} className="faint" />
            <div className="grow">
              <div className="title">{s.title}</div>
              <div className="faint" style={{ fontSize: 11 }}>
                {s.mode} · {s.providerId} · {timeAgo(s.updatedAt)}
              </div>
            </div>
            {confirmId === s.id ? (
              <button
                className="btn danger sm"
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(s.id);
                  setConfirmId(null);
                }}
              >
                Delete?
              </button>
            ) : (
              <button
                className="icon-btn"
                title="Delete session"
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmId(s.id);
                }}
              >
                <Icon name="trash" size={14} />
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------- git ---------- */

export function GitPanel({
  status,
  onRefresh,
  onOpenDiff,
  notify,
}: {
  status: GitStatus | null;
  onRefresh: () => void;
  onOpenDiff: (path?: string) => void;
  notify: (text: string, error?: boolean) => void;
}) {
  const [message, setMessage] = useState("");
  const [log, setLog] = useState<GitCommit[]>([]);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (status?.isRepo) king.git.log().then(setLog).catch(() => setLog([]));
  }, [status]);
  if (!status) return <div className="sidepanel"><div className="empty">Loading…</div></div>;
  if (!status.isRepo) {
    return (
      <div className="sidepanel">
        <div className="panel-head">Source control</div>
        <div className="empty">This folder is not a git repository. KingAgent can still edit files, but cannot show a diff of all changes.</div>
      </div>
    );
  }
  const commit = async () => {
    setBusy(true);
    try {
      await king.git.commit(message);
      setMessage("");
      setConfirm(null);
      notify("Committed locally. Nothing was pushed.");
      onRefresh();
    } catch (e) {
      notify(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="sidepanel">
      <div className="panel-head">
        Source control
        <span className="spacer" />
        <button className="icon-btn" title="Refresh" onClick={onRefresh}>
          <Icon name="refresh" size={14} />
        </button>
      </div>
      <div className="panel-body">
        <div className="section">
          <div className="row">
            <Icon name="git" size={14} />
            <b>{status.branch ?? "(no branch)"}</b>
            {status.ahead > 0 && <span className="chip">↑{status.ahead}</span>}
            {status.behind > 0 && <span className="chip">↓{status.behind}</span>}
          </div>
        </div>
        <div className="section">
          <div className="row" style={{ marginBottom: 6 }}>
            <h4 style={{ margin: 0 }}>Changes ({status.files.length})</h4>
            <span className="spacer" />
            {status.files.length > 0 && (
              <button className="btn sm" onClick={() => onOpenDiff()}>
                <Icon name="diff" size={13} /> Review all
              </button>
            )}
          </div>
          {status.files.length === 0 && <div className="faint">Working tree clean.</div>}
          {status.files.map((f) => {
            const badge = f.index === "?" ? "U" : (f.worktree.trim() || f.index).trim();
            return (
              <div key={f.path} className="tree-row" onClick={() => onOpenDiff(f.path)}>
                <span className={`git-badge ${badge}`}>{badge}</span>
                <span className="name grow">{f.path}</span>
                {confirm === `discard:${f.path}` ? (
                  <button
                    className="btn danger sm"
                    onClick={async (e) => {
                      e.stopPropagation();
                      try {
                        await king.git.discard(f.path);
                        notify(`Discarded changes in ${f.path}`);
                        onRefresh();
                      } catch (err) {
                        notify(errorText(err), true);
                      }
                      setConfirm(null);
                    }}
                  >
                    Discard?
                  </button>
                ) : (
                  <button
                    className="icon-btn"
                    title="Discard changes in this file"
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirm(`discard:${f.path}`);
                    }}
                  >
                    <Icon name="trash" size={13} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {status.files.length > 0 && (
          <div className="section">
            <h4>Commit (local only)</h4>
            <textarea rows={3} placeholder="Commit message" value={message} onChange={(e) => setMessage(e.target.value)} />
            <div className="row" style={{ marginTop: 8 }}>
              {confirm === "commit" ? (
                <>
                  <span className="faint" style={{ fontSize: 12 }}>Stage all {status.files.length} files and commit?</span>
                  <span className="spacer" />
                  <button className="btn sm" onClick={() => setConfirm(null)}>
                    Cancel
                  </button>
                  <button className="btn primary sm" disabled={busy} onClick={commit}>
                    Commit
                  </button>
                </>
              ) : (
                <button className="btn primary sm" disabled={!message.trim()} onClick={() => setConfirm("commit")}>
                  <Icon name="check" size={13} /> Commit all
                </button>
              )}
            </div>
            <div className="faint" style={{ fontSize: 11, marginTop: 6 }}>
              KingAgent never pushes or publishes. Push from your own terminal when you are ready.
            </div>
          </div>
        )}
        <div className="section">
          <h4>Recent commits</h4>
          {log.length === 0 && <div className="faint">No commits yet.</div>}
          {log.slice(0, 15).map((c) => (
            <div key={c.hash} style={{ padding: "4px 0", borderBottom: "1px dashed var(--border)" }}>
              <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.subject}</div>
              <div className="faint mono" style={{ fontSize: 11 }}>
                {c.hash.slice(0, 8)} · {c.author} · {timeAgo(c.date)}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ---------- tool execution log ---------- */

export function LogsPanel({ entries }: { entries: ToolLogEntry[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const list = [...entries].reverse();
  return (
    <div className="sidepanel">
      <div className="panel-head">
        Tool log
        <span className="spacer" />
        <button className="btn ghost sm" onClick={() => void king.app.openPath("logs")} title="Show the JSONL log file">
          Open file
        </button>
      </div>
      <div className="panel-body">
        {list.length === 0 && <div className="empty">No tool executions yet. Every agent and manual tool run is recorded here and on disk.</div>}
        {list.map((e) => (
          <div key={e.id}>
            <div className="list-item" onClick={() => setOpen(open === e.id ? null : e.id)}>
              <span className={`dot ${e.ok ? "ok" : "err"}`} />
              <div className="grow">
                <div className="title mono" style={{ fontSize: 12 }}>
                  {e.server ? `${e.server}/` : ""}
                  {e.tool}
                </div>
                <div className="faint" style={{ fontSize: 11 }}>
                  {new Date(e.time).toLocaleTimeString()} · {e.durationMs} ms · {e.source}
                  {e.approved === true ? " · approved" : e.approved === false ? " · declined" : ""}
                </div>
              </div>
            </div>
            {open === e.id && (
              <pre className="schema mono" style={{ margin: "0 10px 8px" }}>
                {`input: ${JSON.stringify(e.input, null, 2)}\n\n${e.output}`}
              </pre>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
