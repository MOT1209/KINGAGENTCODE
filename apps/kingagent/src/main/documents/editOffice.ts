/**
 * Changes inside existing Word and Excel files. Only the parts named are rewritten; styles,
 * pictures and everything else stay byte for byte. Text is matched inside one paragraph,
 * also when Word split it over several runs.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { DocumentModel } from "../../shared/documents";
import { createDocx, esc } from "./writers";

const MAX_UNPACKED = 100 * 1024 * 1024;

function open(data: Uint8Array): Record<string, Uint8Array> {
  let total = 0;
  return unzipSync(data, {
    filter: (f) => {
      total += f.originalSize;
      if (total > MAX_UNPACKED) throw new Error("The file is too large when unpacked.");
      return true;
    },
  });
}

const unescape = (s: string) =>
  s.replace(/&(lt|gt|quot|apos|amp|#x[0-9a-f]+|#\d+);/gi, (_m, n: string) =>
    n[0] === "#" ? String.fromCodePoint(n[1] === "x" ? parseInt(n.slice(2), 16) : Number(n.slice(1))) : ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" } as Record<string, string>)[n.toLowerCase()]!);

export interface Replacement {
  find: string;
  replace: string;
}

/** Replace in the <w:t> pieces of one paragraph; the new text takes the formatting where the match starts. */
function replaceInParagraph(xml: string, r: Replacement): { xml: string; count: number } {
  const parts = [...xml.matchAll(/(<w:t(?: [^>]*)?>)([^<]*)(<\/w:t>)/g)].map((m) => ({ start: m.index, length: m[0].length, text: unescape(m[2]!) }));
  const joined = parts.map((p) => p.text).join("");
  const found: number[] = [];
  for (let at = joined.indexOf(r.find); at >= 0; at = joined.indexOf(r.find, at + r.find.length)) found.push(at);
  if (!found.length) return { xml, count: 0 };
  // From the back, so earlier positions stay valid.
  for (const at of [...found].reverse()) {
    let offset = 0;
    const end = at + r.find.length;
    for (const p of parts) {
      const from = offset, to = offset + p.text.length;
      offset = to;
      if (to <= at || from >= end) continue;
      p.text = p.text.slice(0, Math.max(0, at - from)) + (from <= at ? r.replace : "") + p.text.slice(Math.max(0, end - from));
    }
  }
  let out = xml;
  for (const p of [...parts].reverse()) out = out.slice(0, p.start) + `<w:t xml:space="preserve">${esc(p.text)}</w:t>` + out.slice(p.start + p.length);
  return { xml: out, count: found.length };
}

export function editDocx(data: Uint8Array, replacements: Replacement[], append?: DocumentModel): { data: Uint8Array; counts: number[] } {
  const files = open(data);
  const counts = replacements.map(() => 0);
  const parts = Object.keys(files).filter((n) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(n));
  if (!files["word/document.xml"]) throw new Error("Not a Word document.");
  for (const name of parts) {
    let changed = false;
    const xml = strFromU8(files[name]!).replace(/<w:p[ >][\s\S]*?<\/w:p>/g, (p) => {
      let out = p;
      replacements.forEach((r, i) => {
        const done = replaceInParagraph(out, r);
        counts[i]! += done.count;
        if (done.count) changed = true;
        out = done.xml;
      });
      return out;
    });
    if (changed) files[name] = strToU8(xml);
  }
  if (append) {
    // Paragraphs and tables as create_document writes them, before the document's last section.
    const made = strFromU8(unzipSync(createDocx(append))["word/document.xml"]!);
    const body = made.slice(made.indexOf("<w:body>") + 8, made.lastIndexOf("<w:sectPr")).replace(/^<w:p>[\s\S]*?<\/w:p>/, "");
    const xml = strFromU8(files["word/document.xml"]);
    const at = xml.lastIndexOf("<w:sectPr") >= 0 ? xml.lastIndexOf("<w:sectPr") : xml.lastIndexOf("</w:body>");
    if (at < 0) throw new Error("The document has no body.");
    files["word/document.xml"] = strToU8(xml.slice(0, at) + body + xml.slice(at));
  }
  return { data: zipSync(files), counts };
}

export interface CellEdit {
  sheet?: string;
  cell: string;
  value: string | number | boolean | null;
}

const columnNumber = (letters: string) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);

function sheetPart(files: Record<string, Uint8Array>, name: string | undefined): string {
  const workbook = strFromU8(files["xl/workbook.xml"] ?? new Uint8Array());
  const sheets = [...workbook.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({ name: unescape(/\bname="([^"]*)"/.exec(m[0])?.[1] ?? ""), id: /\br:id="([^"]*)"/.exec(m[0])?.[1] }));
  const sheet = name ? sheets.find((s) => s.name === name) : sheets[0];
  if (!sheet) throw new Error(`No sheet "${name ?? ""}". Sheets: ${sheets.map((s) => s.name).join(", ")}`);
  const rels = strFromU8(files["xl/_rels/workbook.xml.rels"] ?? new Uint8Array());
  const rel = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((r) => r.includes(`Id="${sheet.id}"`));
  const target = /\bTarget="([^"]*)"/.exec(rel ?? "")?.[1];
  const part = target?.startsWith("/") ? target.slice(1) : `xl/${target}`;
  if (!files[part]) throw new Error(`Sheet "${sheet.name}" has no cells.`);
  return part;
}

function setCell(xml: string, ref: string, value: CellEdit["value"]): string {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref);
  if (!match) throw new Error(`Not a cell address: ${ref}`);
  const [, column, rowText] = match;
  const row = Number(rowText);
  xml = xml.replace(/<sheetData\s*\/>/, "<sheetData></sheetData>");
  // The cell keeps its style.
  const cell = (style: string) =>
    value === null ? `<c r="${ref}"${style}/>`
    : typeof value === "number" ? `<c r="${ref}"${style}><v>${value}</v></c>`
    : typeof value === "boolean" ? `<c r="${ref}"${style} t="b"><v>${value ? 1 : 0}</v></c>`
    : value.startsWith("=") ? `<c r="${ref}"${style}><f>${esc(value.slice(1))}</f></c>`
    : `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`;
  const rows = [...xml.matchAll(/<row\b[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g)].map((m) => ({ start: m.index, text: m[0], r: Number(/\br="(\d+)"/.exec(m[0])?.[1]) }));
  const existing = rows.find((x) => x.r === row);
  if (!existing) {
    const next = rows.find((x) => x.r > row);
    const at = next ? next.start : xml.indexOf("</sheetData>");
    if (at < 0) throw new Error("The sheet has no data section.");
    return xml.slice(0, at) + `<row r="${row}">${cell("")}</row>` + xml.slice(at);
  }
  let text = existing.text.endsWith("/>") ? `${existing.text.slice(0, -2)}></row>` : existing.text;
  const cells = [...text.matchAll(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)].map((m) => ({ start: m.index, text: m[0], column: /\br="([A-Z]+)/.exec(m[0])?.[1] ?? "" }));
  const old = cells.find((c) => c.column === column);
  if (old) {
    const style = /\ss="\d+"/.exec(old.text.slice(0, old.text.indexOf(">") + 1))?.[0] ?? "";
    text = text.slice(0, old.start) + cell(style) + text.slice(old.start + old.text.length);
  } else {
    const next = cells.find((c) => columnNumber(c.column) > columnNumber(column!));
    const at = next ? next.start : text.lastIndexOf("</row>");
    text = text.slice(0, at) + cell("") + text.slice(at);
  }
  return xml.slice(0, existing.start) + text.replace(/\sspans="[^"]*"/, "") + xml.slice(existing.start + existing.text.length);
}

/** Cells that share a formula whose source cell is gone; Excel cannot open such a sheet as is. */
function orphans(xml: string): string[] {
  const cells = [...xml.matchAll(/<c\b[^>]*?\br="([A-Z]+\d+)"[^>]*?(?<!\/)>([\s\S]*?)<\/c>/g)].flatMap((m) => {
    const f = /<f\b[^>]*\bt="shared"[^>]*>/.exec(m[2]!)?.[0];
    return f ? [{ ref: m[1]!, si: /\bsi="(\d+)"/.exec(f)?.[1], source: /\bref="/.test(f) }] : [];
  });
  const sources = new Set(cells.filter((c) => c.source).map((c) => c.si));
  return cells.filter((c) => !sources.has(c.si)).map((c) => c.ref);
}

/** The list of formula cells; Excel rebuilds it, but complains when it names a cell without a formula. */
function dropCalcChain(files: Record<string, Uint8Array>): void {
  if (!files["xl/calcChain.xml"]) return;
  delete files["xl/calcChain.xml"];
  for (const [part, entry] of [["xl/_rels/workbook.xml.rels", "Relationship"], ["[Content_Types].xml", "Override"]] as const) {
    const xml = files[part];
    if (xml) files[part] = strToU8(strFromU8(xml).replace(new RegExp(`<${entry}\\b[^>]*calcChain[^>]*/>`, "g"), ""));
  }
}

export function editXlsx(data: Uint8Array, edits: CellEdit[]): Uint8Array {
  const files = open(data);
  const edited = new Set<string>();
  for (const e of edits) {
    const part = sheetPart(files, e.sheet);
    files[part] = strToU8(setCell(strFromU8(files[part]!), e.cell.toUpperCase(), e.value));
    edited.add(part);
  }
  // Checked after all edits, so the order they are given in does not matter.
  for (const part of edited) {
    const left = orphans(strFromU8(files[part]!));
    if (left.length) throw new Error(`These cells share a formula with a cell you are overwriting: ${left.slice(0, 50).join(", ")}. Write them in the same call too (each with its own formula or value). Nothing was changed.`);
  }
  dropCalcChain(files);
  // Formulas that depend on changed cells are recalculated when the file is opened.
  const workbook = strFromU8(files["xl/workbook.xml"]!);
  files["xl/workbook.xml"] = strToU8(
    /<calcPr\b/.test(workbook)
      ? workbook.replace(/<calcPr\b(?![^>]*fullCalcOnLoad)/, '<calcPr fullCalcOnLoad="1"')
      : workbook.replace(/<\/sheets>(\s*<definedNames>[\s\S]*?<\/definedNames>)?/, (m) => `${m}<calcPr fullCalcOnLoad="1"/>`),
  );
  return zipSync(files);
}
