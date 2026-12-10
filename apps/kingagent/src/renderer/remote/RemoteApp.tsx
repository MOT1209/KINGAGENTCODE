/**
 * KingAgent on the phone (or another browser): conversations of the project open on the
 * desktop, a live transcript, sending, stopping and — when the device may — approvals.
 * Everything runs on the desktop; this page is a view and a remote control.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApprovalRequest, SessionMeta, SessionMode, SessionRecord, TranscriptItem } from "../../shared/types";
import type { AgentEvent } from "../../shared/types";
import { SESSION_MODES } from "../../shared/modes";
import { useT, sessionTitle } from "../src/i18n";
import { Markdown } from "../src/views";
import { foldTurns, formatDuration } from "../src/transcriptFold";
import { RemoteClient, takePairToken, type ConnState } from "./client";

function applyEvent(rec: SessionRecord, ev: AgentEvent): SessionRecord {
  if (ev.type === "transcript") {
    const transcript = rec.transcript.slice();
    transcript[ev.index] = ev.item;
    return { ...rec, transcript };
  }
  if (ev.type === "delta") {
    const transcript = rec.transcript.slice();
    const item = transcript[ev.index];
    if (item && (item.kind === "assistant" || item.kind === "thinking")) transcript[ev.index] = { ...item, text: item.text + ev.text } as TranscriptItem;
    return { ...rec, transcript };
  }
  if (ev.type === "title") return { ...rec, title: ev.title };
  return rec;
}

const defaultDeviceName = () => {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "Browser";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  return browser ? `${os} (${browser})` : os;
};

export function RemoteApp() {
  const { t } = useT();
  const [state, setState] = useState<ConnState>({ kind: "connecting" });
  const [pairToken] = useState(() => takePairToken());
  const [deviceName, setDeviceName] = useState(defaultDeviceName);
  const [started, setStarted] = useState(false);
  const client = useMemo(() => new RemoteClient(setState), []);
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [open, setOpen] = useState<SessionRecord | null>(null);
  const [running, setRunning] = useState(false);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const openRef = useRef<SessionRecord | null>(null);
  openRef.current = open;

  // With a saved token, connect at once; a pairing link waits for the device name.
  useEffect(() => {
    if (!pairToken) {
      client.start(null, "");
      setStarted(true);
    } else setState({ kind: "unpaired" });
    return () => client.stop();
  }, [client, pairToken]);

  const ready = state.kind === "ready";
  const scopes = state.kind === "ready" ? state.device.scopes : [];
  const canApprove = scopes.includes("approvals:respond");
  const canAuto = scopes.includes("mode:auto");

  const fail = (e: unknown) => setError((e as Error).message || String(e));

  const refresh = useCallback(async () => {
    try {
      setSessions(await client.call<SessionMeta[]>("sessions:list"));
      setApprovals(await client.call<ApprovalRequest[]>("approval:pending"));
    } catch (e) {
      fail(e);
    }
  }, [client]);

  useEffect(() => {
    if (!ready) return;
    void refresh();
    const cur = openRef.current;
    if (cur) void load(cur.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  useEffect(() => {
    const off = client.on((channel, data) => {
        if (channel === "approval:request") setApprovals((a) => [...a.filter((x) => x.id !== (data[0] as ApprovalRequest).id), data[0] as ApprovalRequest]);
        else if (channel === "approval:resolved") setApprovals((a) => a.filter((x) => x.id !== data[0]));
        else if (channel === "agent:event") {
          const ev = data[0] as AgentEvent;
          if (ev.type === "title") setSessions((list) => list.map((s) => (s.id === ev.sessionId ? { ...s, title: ev.title } : s)));
          if (ev.type === "done") void refresh();
          if (openRef.current?.id !== ev.sessionId) return;
          if (ev.type === "status") setRunning(ev.status !== "idle" && ev.status !== "error");
          if (ev.type === "done") setRunning(false);
          setOpen((r) => (r && r.id === ev.sessionId ? applyEvent(r, ev) : r));
        }
      });
    return () => {
      off();
    };
  }, [client, refresh]);

  const load = async (id: string) => {
    try {
      const r = await client.call<{ record: SessionRecord; running: boolean }>("sessions:load", id);
      setOpen(r.record);
      setRunning(r.running);
    } catch (e) {
      fail(e);
    }
  };

  const create = async () => {
    try {
      const rec = await client.call<SessionRecord>("sessions:create", "plan");
      setOpen(rec);
      setRunning(false);
      void refresh();
    } catch (e) {
      fail(e);
    }
  };

  /* ---------- screens before the connection ---------- */

  if (state.kind !== "ready") {
    return (
      <div className="remote-center">
        <div className="remote-card">
          <div className="remote-brand">
            King<b>Agent</b>
          </div>
          {pairToken && !started ? (
            <>
              <p>{t("remote.pairIntro")}</p>
              <label className="field-label" htmlFor="dn">
                {t("remote.deviceName")}
              </label>
              <input id="dn" value={deviceName} onChange={(e) => setDeviceName(e.target.value)} dir="auto" />
              <button
                className="btn primary block"
                onClick={() => {
                  setStarted(true);
                  client.start(pairToken, deviceName);
                }}
              >
                {t("remote.connect")}
              </button>
            </>
          ) : state.kind === "pairing" ? (
            state.code ? (
              <>
                <p>{t("remote.compareCode")}</p>
                <div className="remote-code" dir="ltr">
                  {state.code}
                </div>
                <p className="faint">{t("remote.waitDesktop")}</p>
              </>
            ) : (
              <p className="faint">{t("remote.connecting")}</p>
            )
          ) : state.kind === "connecting" ? (
            <p className="faint">{t("remote.connecting")}</p>
          ) : state.kind === "offline" ? (
            <>
              <p>{t("remote.offline")}</p>
              <p className="faint fs-sm">{state.reason}</p>
            </>
          ) : state.kind === "rejected" ? (
            <>
              <p>{t("remote.rejected")}</p>
              <p className="faint fs-sm">{state.reason}</p>
              <p className="faint">{t("remote.howToPair")}</p>
            </>
          ) : (
            <p>{t("remote.howToPair")}</p>
          )}
        </div>
      </div>
    );
  }

  /* ---------- connected ---------- */

  const pendingHere = open ? approvals.filter((a) => !a.sessionId || a.sessionId === open.id) : approvals;

  return (
    <div className="remote-app">
      <header className="remote-top">
        {open ? (
          <button className="icon-btn" onClick={() => setOpen(null)} aria-label={t("common.back")}>
            <span className="flip-rtl">‹</span>
          </button>
        ) : (
          <span className="remote-brand sm">
            King<b>Agent</b>
          </span>
        )}
        <b className="grow truncate" dir="auto">
          {open ? sessionTitle(open.title, t) : t("remote.conversations")}
        </b>
        <span className="dot ok" title={state.device.name} />
      </header>
      {error && (
        <div className="notice error remote-error" onClick={() => setError(null)}>
          {error}
        </div>
      )}
      {pendingHere.map((a) => (
        <ApprovalCard key={a.id} a={a} canApprove={canApprove} onAnswer={(approved, feedback) => void client.call("approval:respond", { id: a.id, approved, feedback }).catch(fail)} />
      ))}
      {!open ? (
        <main className="remote-list">
          <button className="btn primary block" onClick={() => void create()}>
            + {t("remote.newConversation")}
          </button>
          {sessions.length === 0 && <p className="faint">{t("remote.noConversations")}</p>}
          {sessions.map((s) => (
            <button key={s.id} className="remote-row" onClick={() => void load(s.id)}>
              <span className="grow truncate" dir="auto">
                {sessionTitle(s.title, t)}
              </span>
              <span className="faint fs-sm">{new Date(s.updatedAt).toLocaleString()}</span>
            </button>
          ))}
          <button className="btn ghost sm remote-forget" onClick={() => client.forget()}>
            {t("remote.forget")}
          </button>
        </main>
      ) : (
        <Conversation
          rec={open}
          running={running}
          canAuto={canAuto}
          onSend={async (text) => {
            try {
              await client.call("sessions:send", open.id, { text });
              setRunning(true);
            } catch (e) {
              fail(e);
            }
          }}
          onStop={() => void client.call("sessions:cancel", open.id).catch(fail)}
          onMode={(mode) =>
            void client
              .call("sessions:setMode", open.id, mode)
              .then(() => setOpen((r) => (r ? { ...r, mode } : r)))
              .catch(fail)
          }
        />
      )}
    </div>
  );
}

function ApprovalCard({ a, canApprove, onAnswer }: { a: ApprovalRequest; canApprove: boolean; onAnswer: (approved: boolean, feedback?: string) => void }) {
  const { t } = useT();
  const [feedback, setFeedback] = useState("");
  return (
    <div className={`remote-approval risk-${a.risk ?? "medium"}`}>
      <b dir="auto">{a.title}</b>
      {a.reason && (
        <div className="faint fs-sm" dir="auto">
          {a.reason}
        </div>
      )}
      {(a.command || a.detail) && (
        <pre className="remote-pre" dir="ltr">
          {a.command ?? a.detail}
        </pre>
      )}
      {a.diff && (
        <pre className="remote-pre diff" dir="ltr">
          {a.diff.slice(0, 20_000)}
        </pre>
      )}
      {canApprove ? (
        <>
          <input placeholder={t("remote.feedback")} value={feedback} onChange={(e) => setFeedback(e.target.value)} dir="auto" />
          <div className="row">
            <button className="btn danger grow" onClick={() => onAnswer(false, feedback || undefined)}>
              {t("remote.deny")}
            </button>
            <button className="btn primary grow" onClick={() => onAnswer(true)}>
              {t("remote.approve")}
            </button>
          </div>
        </>
      ) : (
        <div className="faint fs-sm">{t("remote.approveOnDesktop")}</div>
      )}
    </div>
  );
}

function Conversation(p: { rec: SessionRecord; running: boolean; canAuto: boolean; onSend: (text: string) => Promise<void>; onStop: () => void; onMode: (m: SessionMode) => void }) {
  const { t } = useT();
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState<Set<number>>(new Set());
  const end = useRef<HTMLDivElement>(null);
  const items = p.rec.transcript;
  const { lineAt, folded } = useMemo(() => foldTurns(items), [items]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [items.length]);
  const modes = SESSION_MODES.filter((m) => p.canAuto || (m !== "auto" && m !== "acceptEdits") || m === p.rec.mode);
  return (
    <>
      <main className="remote-transcript">
        {items.map((it, i) => {
          const w = lineAt.get(i);
          const line =
            w === undefined ? null : (
              <button
                key={`w${w}`}
                className="worked-line"
                onClick={() =>
                  setOpen((o) => {
                    const n = new Set(o);
                    if (n.has(w)) n.delete(w);
                    else n.add(w);
                    return n;
                  })
                }
              >
                {t("chat.worked", { time: formatDuration((items[w] as Extract<TranscriptItem, { kind: "worked" }>).ms) })}
              </button>
            );
          const fw = folded.get(i);
          if (fw !== undefined && !open.has(fw)) return line;
          const body =
            it.kind === "user" ? (
              <div key={i} className="msg-user" dir="auto">
                {it.text}
              </div>
            ) : it.kind === "assistant" ? (
              <div key={i} className="msg-assistant" dir="auto">
                <Markdown text={it.text} />
              </div>
            ) : it.kind === "thinking" ? (
              <div key={i} className="remote-thinking faint" dir="auto">
                {it.text.slice(0, 600)}
              </div>
            ) : it.kind === "tool" ? (
              <div key={i} className={`remote-tool ${it.status}`}>
                <span className="mono">{it.name}</span> <span className="faint">{t(`remote.tool.${it.status}`)}</span>
              </div>
            ) : it.kind === "notice" ? (
              <div key={i} className={`notice ${it.level}`} dir="auto">
                {it.text}
              </div>
            ) : null;
          return line ? [line, body] : body;
        })}
        <div ref={end} />
      </main>
      <footer className="remote-composer">
        <div className="composer-box">
          <div className="composer-field">
            <textarea
              dir="auto"
              rows={1}
              value={draft}
              placeholder={p.running ? t("chat.working") : t("remote.placeholder")}
              onChange={(e) => setDraft(e.target.value)}
            />
            {p.running ? (
              <button className="send-btn stop" onClick={p.onStop} aria-label={t("chat.stop")}>
                <span className="stop-square" />
              </button>
            ) : (
              <button
                className="send-btn"
                disabled={!draft.trim()}
                aria-label={t("chat.send")}
                onClick={() => {
                  const text = draft.trim();
                  if (!text) return;
                  setDraft("");
                  void p.onSend(text);
                }}
              >
                ↑
              </button>
            )}
          </div>
        </div>
        <div className="composer-bar">
          <select value={p.rec.mode} onChange={(e) => p.onMode(e.target.value as SessionMode)} aria-label={t("chat.modeMenu")}>
            {modes.map((m) => (
              <option key={m} value={m}>
                {t(`chat.mode.${m}`)}
              </option>
            ))}
          </select>
        </div>
      </footer>
    </>
  );
}
