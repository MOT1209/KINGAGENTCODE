import { useMemo, useState, type ReactNode } from "react";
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
        <span className="ok-text">+{stats.add}</span> <span className="error-text">-{stats.del}</span>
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
        <a key={key} title={url} onClick={() => {
          if (!url.startsWith("https://")) return;
          // On the phone page there is no desktop API: open in a new tab.
          if (king) void king.app.openExternal(url);
          else window.open(url, "_blank", "noopener,noreferrer");
        }}>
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
