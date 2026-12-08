// A small, safe Markdown block parser for agent replies. It returns plain data (no HTML); the
// renderer turns blocks into React elements. Supported: fenced code (with language), headings,
// two-level lists, block quotes, horizontal rules, GFM pipe tables and paragraphs.

export type Align = "left" | "center" | "right" | null;
export interface ListItem {
  text: string;
  children?: { ordered: boolean; items: string[] };
}
export type Block =
  | { type: "code"; lang: string; text: string }
  | { type: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { type: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { type: "quote"; text: string }
  | { type: "hr" }
  | { type: "table"; header: string[]; align: Align[]; rows: string[][] }
  | { type: "para"; text: string };

const FENCE = /^\s*(```|~~~)\s*([\w+#.-]*)/;
const HEADING = /^(#{1,4})\s+(.*)/;
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** Split one table row on unescaped pipes, dropping the optional outer pipes. */
export function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === "\\" && s[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (ch === "|") {
      cells.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function isTableStart(lines: string[], i: number): boolean {
  const a = lines[i];
  const b = lines[i + 1];
  return a !== undefined && b !== undefined && a.includes("|") && TABLE_SEP.test(b) && b.includes("-");
}

function startsBlock(lines: string[], i: number): boolean {
  const line = lines[i]!;
  return FENCE.test(line) || HEADING.test(line) || HR.test(line) || LIST.test(line) || /^>\s?/.test(line) || isTableStart(lines, i);
}

const indentOf = (s: string) => s.replace(/\t/g, "    ").length;

export function parseMarkdown(text: string): Block[] {
  const lines = text.split(/\r?\n/);
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = line.match(FENCE);
    if (fence) {
      const marker = fence[1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(marker)) body.push(lines[i++]!);
      i++; // closing fence (or end of text while streaming)
      out.push({ type: "code", lang: fence[2] ?? "", text: body.join("\n") });
      continue;
    }
    const h = line.match(HEADING);
    if (h) {
      out.push({ type: "heading", level: h[1]!.length as 1 | 2 | 3 | 4, text: h[2]!.trim() });
      i++;
      continue;
    }
    if (HR.test(line)) {
      out.push({ type: "hr" });
      i++;
      continue;
    }
    if (isTableStart(lines, i)) {
      const header = splitRow(line);
      const align: Align[] = splitRow(lines[i + 1]!).map((c) => {
        const l = c.startsWith(":");
        const r = c.endsWith(":");
        return l && r ? "center" : r ? "right" : l ? "left" : null;
      });
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim()) {
        const cells = splitRow(lines[i++]!);
        rows.push(header.map((_, c) => cells[c] ?? ""));
      }
      out.push({ type: "table", header, align: header.map((_, c) => align[c] ?? null), rows });
      continue;
    }
    const li = line.match(LIST);
    if (li) {
      const base = indentOf(li[1]!);
      const ordered = /\d/.test(li[2]!);
      const start = ordered ? parseInt(li[2]!, 10) || 1 : 1;
      const items: ListItem[] = [];
      while (i < lines.length) {
        const cur = lines[i]!;
        const m = cur.match(LIST);
        if (m) {
          const ind = indentOf(m[1]!);
          if (ind < base) break;
          if (ind >= base + 2 && items.length) {
            const parent = items[items.length - 1]!;
            parent.children ??= { ordered: /\d/.test(m[2]!), items: [] };
            parent.children.items.push(m[3]!);
          } else {
            if (/\d/.test(m[2]!) !== ordered) break;
            items.push({ text: m[3]! });
          }
          i++;
          continue;
        }
        // A lazy continuation line belongs to the previous item; a blank line ends the list
        // unless the next line is another item of it.
        if (cur.trim() && indentOf(cur.match(/^\s*/)![0]) > base && items.length) {
          const last = items[items.length - 1]!;
          if (last.children) last.children.items[last.children.items.length - 1] += ` ${cur.trim()}`;
          else last.text += ` ${cur.trim()}`;
          i++;
          continue;
        }
        if (!cur.trim() && lines[i + 1] && LIST.test(lines[i + 1]!) && indentOf(lines[i + 1]!.match(LIST)![1]!) >= base) {
          i++;
          continue;
        }
        break;
      }
      out.push({ type: "list", ordered, start, items });
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!)) quote.push(lines[i++]!.replace(/^>\s?/, ""));
      out.push({ type: "quote", text: quote.join("\n") });
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const para: string[] = [line];
    i++;
    while (i < lines.length && lines[i]!.trim() && !startsBlock(lines, i)) para.push(lines[i++]!);
    out.push({ type: "para", text: para.join("\n") });
  }
  return out;
}
