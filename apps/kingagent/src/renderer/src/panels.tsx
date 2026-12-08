import { useCallback, useEffect, useState } from "react";
import type { DirEntry, GitCommit, GitStatus, SessionMeta, ToolLogEntry } from "../../shared/types";
import { errorText, king } from "./api";
import { sessionTitle, useT } from "./i18n";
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
        style={{ paddingInlineStart: 8 + depth * 14 }}
        onClick={() => (isDir ? setOpen(!open) : onOpen(entry.path))}
        title={entry.path}
      >
        {isDir ? <Icon name="chevron" size={12} className={`chev ${open ? "open" : ""}`} /> : <span style={{ width: 12 }} />}
        <Icon name={isDir ? "folder" : "file"} size={14} className="faint" />
        <span className="name" dir="auto">{entry.name}</span>
      </div>
      {open && error && (
        <div className="error-text" style={{ paddingInlineStart: 30 + depth * 14, fontSize: 12 }}>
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
  const { t } = useT();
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
        {t("explorer.title")} <span className="faint" style={{ textTransform: "none", fontWeight: 400 }}>· {projectName}</span>
        <span className="spacer" />
        <button className="icon-btn" title={t("common.refresh")} onClick={() => setRefreshKey((k) => k + 1)}>
          <Icon name="refresh" size={14} />
        </button>
      </div>
      <div style={{ padding: 8, borderBottom: "1px solid var(--border)" }}>
        <input
          type="text"
          placeholder={t("explorer.search")}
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
        {searching && <div className="empty">{t("explorer.searching")}</div>}
        {hits ? (
          hits.length === 0 ? (
            <div className="empty">{t("explorer.noMatches")}</div>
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
  const { t, ago } = useT();
  const [confirmId, setConfirmId] = useState<string | null>(null);
  return (
    <div className="sidepanel">
      <div className="panel-head">
        {t("sessions.title")}
        <span className="spacer" />
        <button className="icon-btn" title={t("sessions.new")} onClick={onNew}>
          <Icon name="plus" size={15} />
        </button>
      </div>
      <div className="panel-body">
        {sessions.length === 0 && <div className="empty">{t("sessions.empty")}</div>}
        {sessions.map((s) => (
          <div key={s.id} className={`list-item ${s.id === activeId ? "active" : ""}`} onClick={() => onOpen(s.id)}>
            <Icon name="chat" size={14} className="faint" />
            <div className="grow">
              <div className="title" dir="auto">{sessionTitle(s.title, t)}</div>
              <div className="faint" style={{ fontSize: 11 }}>
                {t(`chat.mode.${s.mode}`)} · {s.providerId} · {ago(s.updatedAt)}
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
                {t("sessions.deleteConfirm")}
              </button>
            ) : (
              <button
                className="icon-btn"
                title={t("sessions.delete")}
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
  const { t, ago } = useT();
  const [message, setMessage] = useState("");
  const [log, setLog] = useState<GitCommit[]>([]);
  const [confirm, setConfirm] = useState<string | null>(null);
  /** Commit hooks the repository would run; asked for when the user starts a commit. */
  const [hooks, setHooks] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (status?.isRepo) king.git.log().then(setLog).catch(() => setLog([]));
  }, [status]);
  if (!status) return <div className="sidepanel"><div className="empty">{t("common.loading")}</div></div>;
  if (!status.isRepo) {
    return (
      <div className="sidepanel">
        <div className="panel-head">{t("git.title")}</div>
        <div className="empty">{t("git.notRepo")}</div>
      </div>
    );
  }
  const startCommit = async () => {
    setHooks(await king.git.commitHooks().catch(() => []));
    setConfirm("commit");
  };
  const commit = async (runHooks: boolean) => {
    setBusy(true);
    try {
      await king.git.commit(message, runHooks);
      setMessage("");
      setConfirm(null);
      notify(t("git.committed"));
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
        {t("git.title")}
        <span className="spacer" />
        <button className="icon-btn" title={t("common.refresh")} onClick={onRefresh}>
          <Icon name="refresh" size={14} />
        </button>
      </div>
      <div className="panel-body">
        <div className="section">
          <div className="row">
            <Icon name="git" size={14} />
            <b dir="ltr">{status.branch ?? t("git.noBranch")}</b>
            {status.ahead > 0 && <span className="chip">↑{status.ahead}</span>}
            {status.behind > 0 && <span className="chip">↓{status.behind}</span>}
          </div>
        </div>
        <div className="section">
          <div className="row" style={{ marginBottom: 6 }}>
            <h4 style={{ margin: 0 }}>{t("git.changes", { n: status.files.length })}</h4>
            <span className="spacer" />
            {status.files.length > 0 && (
              <button className="btn sm" onClick={() => onOpenDiff()}>
                <Icon name="diff" size={13} /> {t("git.reviewAll")}
              </button>
            )}
          </div>
          {status.files.length === 0 && <div className="faint">{t("activity.clean")}</div>}
          {status.files.map((f) => {
            const badge = f.index === "?" ? "U" : (f.worktree.trim() || f.index).trim();
            return (
              <div key={f.path} className="tree-row" onClick={() => onOpenDiff(f.path)}>
                <span className={`git-badge ${badge}`}>{badge}</span>
                <span className="name grow" dir="ltr">{f.path}</span>
                {confirm === `discard:${f.path}` ? (
                  <button
                    className="btn danger sm"
                    onClick={async (e) => {
                      e.stopPropagation();
                      try {
                        await king.git.discard(f.path);
                        notify(t("git.discarded", { path: f.path }));
                        onRefresh();
                      } catch (err) {
                        notify(errorText(err), true);
                      }
                      setConfirm(null);
                    }}
                  >
                    {t("git.discardConfirm")}
                  </button>
                ) : (
                  <button
                    className="icon-btn"
                    title={t("git.discard")}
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
            <h4>{t("git.commitTitle")}</h4>
            <textarea rows={3} dir="auto" placeholder={t("git.commitMessage")} value={message} onChange={(e) => setMessage(e.target.value)} />
            <div className="row" style={{ marginTop: 8 }}>
              {confirm === "commit" ? (
                <>
                  <span className="faint" style={{ fontSize: 12 }}>{t("git.stageConfirm", { n: status.files.length })}</span>
                  <span className="spacer" />
                  <button className="btn sm" onClick={() => setConfirm(null)}>
                    {t("common.cancel")}
                  </button>
                  {hooks.length > 0 && (
                    <button className="btn sm" disabled={busy} onClick={() => commit(true)} title={t("git.hooksRunTitle")}>
                      {t("git.commitWithHooks")}
                    </button>
                  )}
                  <button className="btn primary sm" disabled={busy} onClick={() => commit(false)}>
                    {hooks.length > 0 ? t("git.commitWithoutHooks") : t("git.commit")}
                  </button>
                </>
              ) : (
                <button className="btn primary sm" disabled={!message.trim()} onClick={startCommit}>
                  <Icon name="check" size={13} /> {t("git.commitAll")}
                </button>
              )}
            </div>
            {confirm === "commit" && hooks.length > 0 && (
              <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>
                {t("git.hooksWarning", { hooks: hooks.join(", ") })}
              </div>
            )}
            <div className="faint" style={{ fontSize: 11, marginTop: 6 }}>
              {t("git.neverPushes")}
            </div>
          </div>
        )}
        <div className="section">
          <h4>{t("git.recent")}</h4>
          {log.length === 0 && <div className="faint">{t("git.noCommits")}</div>}
          {log.slice(0, 15).map((c) => (
            <div key={c.hash} style={{ padding: "4px 0", borderBottom: "1px dashed var(--border)" }}>
              <div dir="auto" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.subject}</div>
              <div className="faint mono" style={{ fontSize: 11 }}>
                {c.hash.slice(0, 8)} · {c.author} · {ago(c.date)}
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
  const { t, time } = useT();
  const [open, setOpen] = useState<string | null>(null);
  const list = [...entries].reverse();
  return (
    <div className="sidepanel">
      <div className="panel-head">
        {t("logs.title")}
        <span className="spacer" />
        <button className="btn ghost sm" onClick={() => void king.app.openPath("logs")} title={t("logs.openFileHint")}>
          {t("logs.openFile")}
        </button>
      </div>
      <div className="panel-body">
        {list.length === 0 && <div className="empty">{t("logs.empty")}</div>}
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
                  {time(e.time)} · {e.durationMs} ms · {e.source}
                  {e.approved === true ? t("logs.approved") : e.approved === false ? t("logs.declined") : ""}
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
