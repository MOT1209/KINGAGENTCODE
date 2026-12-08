import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { FileContent } from "../../shared/types";
import { king } from "./api";
import { Icon } from "./brand";
import { useT } from "./i18n";
import { parseMarkdown, type Block } from "./markdown";

/* ---------- file preview ---------- */

export function CodeView({ file }: { file: FileContent }) {
  const { t, num } = useT();
  const lines = useMemo(() => file.content.split(/\r?\n/), [file.content]);
  if (file.binary) {
    return (
      <div className="codeview">
        <div className="meta">{file.path}</div>
        <div className="empty">{t("views.binary", { size: num(file.size) })}</div>
      </div>
    );
  }
  return (
    <div className="codeview mono">
      <div className="meta">
        {file.path} · {t("views.fileMeta", { lines: num(lines.length), size: num(file.size) })}
        {file.truncated ? t("views.truncated") : ""}
      </div>
      <table>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td className="ln">{i + 1}</td>
              <td>{l || " "}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- unified diff ---------- */

type DiffLine = { kind: "file" | "hunk" | "add" | "del" | "ctx" | "meta"; text: string; oldNo?: number; newNo?: number };

export function parseUnifiedDiff(diff: string): DiffLine[] {
  const out: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("diff --git") || line.startsWith("Index: ") || line.startsWith("===")) continue;
    if (line.startsWith("+++ ")) {
      const name = line.slice(4).replace(/^b\//, "");
      out.push({ kind: "file", text: name === "/dev/null" ? "(deleted)" : name });
      continue;
    }
    if (line.startsWith("--- ") || /^(index|new file mode|deleted file mode|similarity|rename|old mode|new mode) /.test(line)) continue;
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      out.push({ kind: "hunk", text: line });
      continue;
    }
    if (line.startsWith("+")) out.push({ kind: "add", text: line.slice(1), newNo: newNo++ });
    else if (line.startsWith("-")) out.push({ kind: "del", text: line.slice(1), oldNo: oldNo++ });
    else if (line.startsWith(" ")) out.push({ kind: "ctx", text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
    else if (line.startsWith("\\")) out.push({ kind: "meta", text: line });
  }
  return out;
}

export function DiffView({ diff, title }: { diff: string; title?: string }) {
  const { t } = useT();
  const lines = useMemo(() => parseUnifiedDiff(diff), [diff]);
  const stats = useMemo(
    () => ({ add: lines.filter((l) => l.kind === "add").length, del: lines.filter((l) => l.kind === "del").length }),
    [lines],
  );
  if (!diff.trim()) return <div className="empty">{t("views.noChanges")}</div>;
  return (
    <div className="codeview diff mono">
      <div className="meta">
        {title ? `${title} · ` : ""}
        <span style={{ color: "var(--ok)" }}>+{stats.add}</span> <span style={{ color: "var(--err)" }}>-{stats.del}</span>
      </div>
      <table>
        <tbody>
          {lines.map((l, i) =>
            l.kind === "file" ? (
              <tr key={i}>
                <td colSpan={3} className="file">
                  {l.text}
                </td>
              </tr>
            ) : l.kind === "hunk" || l.kind === "meta" ? (
              <tr key={i}>
                <td colSpan={3} className="hunk">
                  {l.text}
                </td>
              </tr>
            ) : (
              <tr key={i} className={l.kind}>
                <td className="ln">{l.oldNo ?? ""}</td>
                <td className="ln">{l.newNo ?? ""}</td>
                <td className="code">{l.text || " "}</td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- terminal ---------- */

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** xterm colours from the design tokens, so the terminal follows the light and dark themes. */
function terminalTheme() {
  return {
    background: cssVar("--term-bg"),
    foreground: cssVar("--term-fg"),
    cursor: cssVar("--term-cursor"),
    cursorAccent: cssVar("--term-bg"),
    selectionBackground: cssVar("--term-selection"),
    // xterm's default ANSI white/yellow vanish on a light background.
    ...(document.documentElement.dataset.theme === "light"
      ? { white: "#5f6676", brightWhite: "#1b1f29", yellow: "#9a5c00", brightYellow: "#b26b00", brightBlack: "#6f7583" }
      : {}),
  };
}

export function TerminalPanel({ height, onClose, cwdLabel }: { height: number; onClose: () => void; cwdLabel: string }) {
  const { t } = useT();
  const host = useRef<HTMLDivElement>(null);
  /** null while the shell runs; the exit code once it has ended. */
  const [exitCode, setExitCode] = useState<number | null>(null);
  useEffect(() => {
    const term = new Terminal({
      fontFamily: cssVar("--font-mono") || "Consolas, monospace",
      fontSize: 13,
      cursorBlink: true,
      allowProposedApi: false,
      theme: terminalTheme(),
    });
    // Follow theme switches (data-theme on <html>) while the terminal is open.
    const themeWatch = new MutationObserver(() => {
      term.options.theme = terminalTheme();
    });
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current!);
    fit.fit();
    let id: number | null = null;
    let disposed = false;
    const offData = king.on("terminal:data", (tid, data) => {
      if (tid === id) term.write(data);
    });
    const offExit = king.on("terminal:exit", (tid, code) => {
      if (tid !== id) return;
      setExitCode(code);
      term.write(`\r\n\x1b[33m[process exited with code ${code}]\x1b[0m\r\n`);
    });
    king.terminal
      .create(term.cols, term.rows)
      .then((tid) => {
        if (disposed) void king.terminal.kill(tid);
        else id = tid;
      })
      .catch((err: Error) => term.write(`\x1b[31m${err.message}\x1b[0m\r\n`));
    const input = term.onData((data) => {
      if (id !== null) void king.terminal.write(id, data);
    });
    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
        if (id !== null) void king.terminal.resize(id, term.cols, term.rows);
      } catch {
        /* hidden */
      }
    });
    ro.observe(host.current!);
    return () => {
      disposed = true;
      themeWatch.disconnect();
      ro.disconnect();
      input.dispose();
      offData();
      offExit();
      if (id !== null) void king.terminal.kill(id);
      term.dispose();
    };
  }, []);
  return (
    <div className="terminal-wrap" style={{ height }}>
      <div className="panel-head">
        <Icon name="terminal" size={14} /> {t("views.terminal")} <span className="faint panel-head-sub truncate">· {cwdLabel}</span>
        <span className="spacer" />
        <span className={`term-state ${exitCode === null ? "live" : "ended"}`} role="status">
          <span className={`dot ${exitCode === null ? "ok" : exitCode === 0 ? "" : "err"}`} />
          {exitCode === null ? t("views.terminal.running") : t("views.terminal.exited", { code: exitCode })}
        </span>
        <button className="icon-btn" title={t("views.closeTerminal")} aria-label={t("views.closeTerminal")} onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="terminal-host" dir="ltr" ref={host} />
    </div>
  );
}

/* ---------- markdown (safe: builds React elements, never raw HTML) ---------- */

function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\[[^\]]+\]\((https?:\/\/[^)\s]+)\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const key = `${keyBase}-${k++}`;
    if (m[1]) out.push(<code key={key}>{tok.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={key}>{tok.slice(2, -2)}</strong>);
    else if (m[3]) out.push(<em key={key}>{tok.slice(1, -1)}</em>);
    else if (m[4]) {
      const label = tok.slice(1, tok.indexOf("]"));
      const url = m[5]!;
      out.push(
        <a key={key} title={url} onClick={() => url.startsWith("https://") && void king.app.openExternal(url)}>
          {label}
        </a>,
      );
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => setCopied(false));
  };
  return (
    <div className="codeblock">
      <div className="codeblock-head">
        <span className="codeblock-lang">{lang || t("md.code")}</span>
        <span className="spacer" />
        <button className={`codeblock-copy ${copied ? "copied" : ""}`} onClick={copy} title={t("md.copy")} aria-label={t("md.copy")}>
          <Icon name={copied ? "check" : "copy"} size={13} />
          <span aria-live="polite">{copied ? t("md.copied") : t("md.copy")}</span>
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderBlock(b: Block, key: number): ReactNode {
  const k = `b${key}`;
  switch (b.type) {
    case "code":
      return <CodeBlock key={key} lang={b.lang} code={b.text} />;
    case "heading": {
      const content = inline(b.text, k);
      return b.level === 1 ? <h1 key={key}>{content}</h1> : b.level === 2 ? <h2 key={key}>{content}</h2> : b.level === 3 ? <h3 key={key}>{content}</h3> : <h4 key={key}>{content}</h4>;
    }
    case "hr":
      return <hr key={key} />;
    case "quote":
      return <blockquote key={key}>{inline(b.text, k)}</blockquote>;
    case "list": {
      const items = b.items.map((it, j) => (
        <li key={j}>
          {inline(it.text, `${k}-${j}`)}
          {it.children &&
            (it.children.ordered ? (
              <ol>{it.children.items.map((c, n) => <li key={n}>{inline(c, `${k}-${j}-${n}`)}</li>)}</ol>
            ) : (
              <ul>{it.children.items.map((c, n) => <li key={n}>{inline(c, `${k}-${j}-${n}`)}</li>)}</ul>
            ))}
        </li>
      ));
      return b.ordered ? (
        <ol key={key} start={b.start === 1 ? undefined : b.start}>
          {items}
        </ol>
      ) : (
        <ul key={key}>{items}</ul>
      );
    }
    case "table":
      return (
        <div key={key} className="md-table">
          <table>
            <thead>
              <tr>
                {b.header.map((h, c) => (
                  <th key={c} style={b.align[c] ? { textAlign: b.align[c]! } : undefined}>
                    {inline(h, `${k}-h${c}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, n) => (
                <tr key={n}>
                  {r.map((cell, c) => (
                    <td key={c} style={b.align[c] ? { textAlign: b.align[c]! } : undefined}>
                      {inline(cell, `${k}-${n}-${c}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "para":
      return <p key={key}>{inline(b.text, k)}</p>;
  }
}

export function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text).map(renderBlock), [text]);
  return (
    <div className="md" dir="auto">
      {blocks}
    </div>
  );
}
