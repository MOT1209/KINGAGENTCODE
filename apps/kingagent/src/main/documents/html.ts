/** The HTML a PDF is printed from. All text is escaped; no scripts, styles from outside or network. */
import type { DocumentModel } from "../../shared/documents";
import { readPicture } from "./images";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Whether most letters are Arabic or Hebrew, so the page runs right to left. */
export function isRightToLeft(text: string): boolean {
  const rtl = text.match(/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/g)?.length ?? 0;
  const ltr = text.match(/[A-Za-z\u00c0-\u024f\u0370-\u04ff]/g)?.length ?? 0;
  return rtl > ltr;
}

export function modelText(m: DocumentModel): string {
  return [m.title, ...m.blocks.map((b) => (b.kind === "list" ? b.items.join(" ") : b.kind === "table" ? b.rows.flat().join(" ") : b.kind === "image" ? b.alt : b.text))].join(" ");
}

export function documentHtml(m: DocumentModel): string {
  const dir = isRightToLeft(modelText(m)) ? "rtl" : "ltr";
  const lines = (s: string) => esc(s).replace(/\n/g, "<br>");
  const body = m.blocks
    .map((b) => {
      if (b.kind === "heading") return `<h${b.level + 1} dir="auto">${lines(b.text)}</h${b.level + 1}>`;
      if (b.kind === "paragraph") return `<p dir="auto">${lines(b.text)}</p>`;
      if (b.kind === "list") {
        const tag = b.ordered ? "ol" : "ul";
        return `<${tag}>${b.items.map((i) => `<li dir="auto">${lines(i)}</li>`).join("")}</${tag}>`;
      }
      if (b.kind === "table") {
        const row = (r: string[], cell: "th" | "td") => `<tr>${r.map((c) => `<${cell} dir="auto">${lines(c)}</${cell}>`).join("")}</tr>`;
        const [head, ...rest] = b.rows;
        return head ? `<table><thead>${row(head, "th")}</thead><tbody>${rest.map((r) => row(r, "td")).join("")}</tbody></table>` : "";
      }
      if (!b.pngBase64) return `<p dir="auto">[${esc(b.alt)}]</p>`;
      const { ext } = readPicture(Buffer.from(b.pngBase64, "base64"));
      return `<img src="data:image/${ext};base64,${b.pngBase64}" alt="${esc(b.alt)}">`;
    })
    .join("\n");
  return `<!doctype html>
<html dir="${dir}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${esc(m.title)}</title>
<style>
body { font: 12pt/1.7 "Segoe UI", Tahoma, Arial, sans-serif; color: #111; margin: 0; }
h1 { font-size: 20pt; margin: 0 0 14pt; } h2 { font-size: 15pt; } h3 { font-size: 13pt; } h4 { font-size: 12pt; }
h1, h2, h3, h4 { break-after: avoid; }
table { border-collapse: collapse; width: 100%; margin: 8pt 0; } th, td { border: 1px solid #999; padding: 3pt 7pt; text-align: start; vertical-align: top; }
th { background: #eee; } img { max-width: 100%; max-height: 22cm; break-inside: avoid; } tr { break-inside: avoid; }
</style></head><body>
<h1 dir="auto">${esc(m.title)}</h1>
${body}
</body></html>`;
}
