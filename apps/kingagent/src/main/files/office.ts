/**
 * Read Office Open XML (DOCX, XLSX, PPTX) and OpenDocument (ODT, ODS, ODP) files at XML
 * level, without an Office library (Gate 4O). Read-only: nothing here modifies a file.
 *
 * Output is plain text with light Markdown (headings, list bullets, pipe tables) so a model
 * can follow the structure. Spreadsheet formulas are always shown next to their cached value
 * and never replaced by it.
 */
import { parseRange, type DocSection, type DocumentContent } from "./document";
import { childrenNamed, descendants, firstChild, isEl, local, parseXml, textOf, type XmlElement, type XmlNode } from "./xml";
import { listZip, readZipText, relsPathOf, resolvePart } from "./zip";

/* ---------- shared ---------- */

interface Rel {
  id: string;
  type: string;
  target: string;
  external: boolean;
}

export function parseRels(xml: string | undefined, fromPart: string): Map<string, Rel> {
  const out = new Map<string, Rel>();
  if (!xml) return out;
  for (const r of descendants(parseXml(xml), "Relationship")) {
    const external = r.attrs.TargetMode === "External";
    const target = r.attrs.Target ?? "";
    out.set(r.attrs.Id ?? "", { id: r.attrs.Id ?? "", type: r.attrs.Type ?? "", target: external ? target : resolvePart(fromPart, target), external });
  }
  return out;
}

function coreMetadata(core: string | undefined, app: string | undefined): Record<string, unknown> {
  const md: Record<string, unknown> = {};
  const pick = (xml: string | undefined, names: Record<string, string>) => {
    if (!xml) return;
    const root = parseXml(xml);
    for (const c of root.children) {
      if (!isEl(c)) continue;
      const key = names[c.name] ?? names[local(c.name)];
      const v = textOf(c).trim();
      if (key && v) md[key] = /^\d+$/.test(v) ? Number(v) : v;
    }
  };
  pick(core, { "dc:title": "title", "dc:subject": "subject", "dc:creator": "author", "cp:lastModifiedBy": "lastModifiedBy", "dcterms:created": "created", "dcterms:modified": "modified", "cp:keywords": "keywords", "dc:description": "description" });
  pick(app, { Application: "application", Pages: "pages", Words: "words", Slides: "slides", Notes: "notes", HiddenSlides: "hiddenSlides" });
  return md;
}

const tableMd = (rows: string[][]): string => {
  if (!rows.length) return "";
  const width = Math.max(...rows.map((r) => r.length));
  // Backslashes first, so an escaped pipe cannot be un-escaped by a trailing "\" in the cell.
  const cell = (s: string) =>
    s
      .replace(/\\/g, "\\\\")
      .replace(/\|/g, "\\|")
      .replace(/\s*\n\s*/g, " ")
      .trim();
  const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => cell(r[i] ?? "")).join(" | ")} |`;
  return [line(rows[0]!), `|${" --- |".repeat(width)}`, ...rows.slice(1).map(line)].join("\n");
};

function zipText(data: Uint8Array, names: string[]): Map<string, string> {
  const present = new Set(listZip(data).map((e) => e.name));
  return readZipText(data, names.filter((n) => present.has(n)));
}

/* ---------- DOCX ---------- */

/** Text of one w:p: runs, tabs and breaks; deleted (tracked) text and field codes are skipped. */
function docxParagraph(p: XmlElement): string {
  let s = "";
  const walk = (n: XmlNode) => {
    if (typeof n === "string") return;
    switch (n.name) {
      case "w:t":
        s += textOf(n);
        return;
      case "w:tab":
        s += "\t";
        return;
      case "w:br":
      case "w:cr":
        s += "\n";
        return;
      case "w:del":
      case "w:instrText":
      case "w:delText":
      case "w:pPr":
      case "w:rPr":
        return;
    }
    for (const c of n.children) walk(c);
  };
  walk(p);
  return s;
}

function docxBlock(el: XmlElement, out: string[], warnings: Set<string>): void {
  for (const c of el.children) {
    if (!isEl(c)) continue;
    if (c.name === "w:p") {
      const text = docxParagraph(c);
      const style = firstChild(firstChild(c, "w:pPr") ?? { name: "", attrs: {}, children: [] }, "w:pStyle")?.attrs["w:val"] ?? "";
      const isList = !!firstChild(firstChild(c, "w:pPr") ?? { name: "", attrs: {}, children: [] }, "w:numPr");
      if (descendants(c, "w:drawing").length || descendants(c, "w:pict").length) warnings.add("Images and drawings are not included (text only).");
      if (!text.trim()) continue;
      const h = /^heading\s*(\d)$/i.exec(style) ?? /^berschrift(\d)$/i.exec(style);
      if (h) out.push(`${"#".repeat(Math.min(6, Number(h[1])))} ${text.trim()}`);
      else if (/^title$/i.test(style)) out.push(`# ${text.trim()}`);
      else if (isList) out.push(`- ${text.trim()}`);
      else out.push(text);
    } else if (c.name === "w:tbl") {
      const rows = childrenNamed(c, "w:tr").map((tr) =>
        childrenNamed(tr, "w:tc").map((tc) =>
          descendants(tc, "w:p")
            .map(docxParagraph)
            .filter((t) => t.trim())
            .join(" "),
        ),
      );
      out.push(tableMd(rows));
    } else if (c.name === "w:sdt" || c.name === "w:sdtContent" || c.name === "w:customXml" || c.name === "w:ins") {
      docxBlock(c, out, warnings);
    }
  }
}

export function readDocx(data: Uint8Array): DocumentContent {
  const main = "word/document.xml";
  const entries = listZip(data).map((e) => e.name);
  if (!entries.includes(main)) throw new Error("Not a Word document: word/document.xml is missing.");
  const extra = entries.filter((n) => /^word\/(header|footer)\d*\.xml$/.test(n) || n === "word/comments.xml" || n === "word/footnotes.xml");
  const parts = zipText(data, [main, "docProps/core.xml", "docProps/app.xml", ...extra]);
  const warnings = new Set<string>();
  const body = firstChild(parseXml(parts.get(main)!), "w:body");
  const out: string[] = [];
  if (body) docxBlock(body, out, warnings);
  const sections: DocSection[] = [{ label: "Body", text: out.join("\n\n") }];
  for (const name of extra.sort()) {
    const xml = parts.get(name);
    if (!xml) continue;
    const root = parseXml(xml);
    if (name === "word/comments.xml") {
      const comments = childrenNamed(root, "w:comment").map((c) => `- ${c.attrs["w:author"] ?? "?"}: ${descendants(c, "w:p").map(docxParagraph).join(" ").trim()}`);
      if (comments.length) sections.push({ label: "Comments", text: comments.join("\n") });
      continue;
    }
    if (name === "word/footnotes.xml") {
      const notes = childrenNamed(root, "w:footnote")
        .filter((f) => !f.attrs["w:type"])
        .map((f) => `[${f.attrs["w:id"]}] ${descendants(f, "w:p").map(docxParagraph).join(" ").trim()}`)
        .filter((t) => t.length > 4);
      if (notes.length) sections.push({ label: "Footnotes", text: notes.join("\n") });
      continue;
    }
    const lines: string[] = [];
    docxBlock(root, lines, warnings);
    const t = lines.join("\n").trim();
    if (t) sections.push({ label: name.includes("header") ? `Header (${name.slice(5)})` : `Footer (${name.slice(5)})`, text: t });
  }
  if (descendants(body ?? { name: "", attrs: {}, children: [] }, "w:ins").length || descendants(body ?? { name: "", attrs: {}, children: [] }, "w:del").length) {
    warnings.add("The document has tracked changes: inserted text is shown, deleted text is not.");
  }
  return { format: "docx", metadata: coreMetadata(parts.get("docProps/core.xml"), parts.get("docProps/app.xml")), sections, warnings: [...warnings] };
}

/* ---------- XLSX ---------- */

/** Excel built-in number formats that are dates/times. */
const DATE_FMT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
  return /[dmyhs]/i.test(bare) && !/^[#0.,%E+\- ]*$/i.test(bare) && /[dy]/i.test(bare);
}

export function serialToIso(serial: number, date1904: boolean): string {
  const ms = Math.round((serial - (date1904 ? 24107 : 25569)) * 86400 * 1000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(serial);
  const iso = d.toISOString();
  return serial % 1 === 0 ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ");
}

/** Indexes of the cell styles that show a number as a date. */
export function dateStyleIndexes(stylesXml: string | undefined): Set<number> {
  const out = new Set<number>();
  if (!stylesXml) return out;
  const st = parseXml(stylesXml);
  const custom = new Map(descendants(st, "numFmt").map((f) => [Number(f.attrs.numFmtId), f.attrs.formatCode ?? ""]));
  const xfs = firstChild(st, "cellXfs");
  childrenNamed(xfs ?? { name: "", attrs: {}, children: [] }, "xf").forEach((xf, i) => {
    const id = Number(xf.attrs.numFmtId ?? 0);
    if (DATE_FMT_IDS.has(id) || (custom.has(id) && isDateFormat(custom.get(id)!))) out.add(i);
  });
  return out;
}

export interface XlsxOptions {
  /** Sheet name or 1-based number; all sheets when absent. */
  sheet?: string;
  /** Row range like "1-200". */
  rows?: string;
  /** Stop after this many non-empty cells in total. */
  maxCells?: number;
}

export function readXlsx(data: Uint8Array, opts: XlsxOptions = {}): DocumentContent {
  const wbPath = "xl/workbook.xml";
  const entries = new Set(listZip(data).map((e) => e.name));
  if (!entries.has(wbPath)) throw new Error("Not an Excel workbook: xl/workbook.xml is missing.");
  const head = zipText(data, [wbPath, relsPathOf(wbPath), "xl/sharedStrings.xml", "xl/styles.xml", "docProps/core.xml", "docProps/app.xml"]);
  const wb = parseXml(head.get(wbPath)!);
  const rels = parseRels(head.get(relsPathOf(wbPath)), wbPath);
  const date1904 = ["1", "true"].includes(firstChild(wb, "workbookPr")?.attrs.date1904 ?? "");
  const shared = head.get("xl/sharedStrings.xml") ? childrenNamed(parseXml(head.get("xl/sharedStrings.xml")!), "si").map((si) => descendants(si, "t").filter((t) => !descendantsOfPhonetic(si, t)).map(textOf).join("")) : [];
  const dateStyles = dateStyleIndexes(head.get("xl/styles.xml"));
  const sheets = descendants(wb, "sheet").map((s, i) => ({
    index: i + 1,
    name: s.attrs.name ?? `Sheet${i + 1}`,
    state: s.attrs.state ?? "visible",
    part: rels.get(s.attrs["r:id"] ?? "")?.target ?? "",
  }));
  const selected = opts.sheet
    ? sheets.filter((s) => s.name.toLowerCase() === opts.sheet!.toLowerCase() || String(s.index) === opts.sheet!.trim())
    : sheets;
  if (opts.sheet && !selected.length) throw new Error(`No sheet "${opts.sheet}". Sheets: ${sheets.map((s) => `"${s.name}"`).join(", ")}.`);
  const rowOk = parseRange(opts.rows, 1_048_576);
  const maxCells = opts.maxCells ?? 5000;
  let cells = 0;
  const warnings = new Set<string>();
  const sections: DocSection[] = [];
  const parts = zipText(
    data,
    selected.map((s) => s.part).filter((p) => entries.has(p)),
  );
  for (const s of selected) {
    const xml = parts.get(s.part);
    if (!xml) {
      sections.push({ label: `Sheet '${s.name}'`, index: s.index, text: "(this sheet is a chart sheet or its part is missing; no cells)" });
      continue;
    }
    const root = parseXml(xml);
    const lines: string[] = [];
    const dim = firstChild(root, "dimension")?.attrs.ref;
    if (dim) lines.push(`Used range: ${dim}`);
    if (s.state !== "visible") lines.push(`(${s.state} sheet)`);
    const merges = descendants(root, "mergeCell").map((m) => m.attrs.ref).filter(Boolean);
    if (merges.length) lines.push(`Merged cells: ${merges.slice(0, 50).join(", ")}${merges.length > 50 ? ` … (+${merges.length - 50})` : ""}`);
    if (descendants(root, "drawing").length) warnings.add("Charts, images and shapes on sheets are not included.");
    let stopped = false;
    for (const row of descendants(firstChild(root, "sheetData") ?? { name: "", attrs: {}, children: [] }, "row")) {
      const r = Number(row.attrs.r ?? 0);
      if (r && !rowOk(r)) continue;
      const vals: string[] = [];
      for (const c of childrenNamed(row, "c")) {
        const ref = c.attrs.r ?? "?";
        const t = c.attrs.t ?? "n";
        const f = firstChild(c, "f");
        const v = firstChild(c, "v");
        const raw = v ? textOf(v) : "";
        let value: string;
        if (t === "s") value = shared[Number(raw)] ?? `#sharedString${raw}`;
        else if (t === "inlineStr") value = descendants(c, "t").map(textOf).join("");
        else if (t === "b") value = raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : raw;
        else if (t === "e") value = raw;
        else if (t === "str") value = raw;
        else if (raw !== "" && dateStyles.has(Number(c.attrs.s ?? -1)) && Number.isFinite(Number(raw))) value = serialToIso(Number(raw), date1904);
        else value = raw;
        let formula = "";
        if (f) {
          const ft = textOf(f);
          formula = ft ? `=${ft}` : f.attrs.t === "shared" ? `=(shared formula ${f.attrs.si ?? ""})` : "";
        }
        if (!formula && value === "") continue;
        vals.push(formula ? `${ref}: ${formula} → ${value === "" ? "(no cached value)" : JSON.stringify(value)}` : `${ref}: ${JSON.stringify(value)}`);
        if (++cells >= maxCells) {
          stopped = true;
          break;
        }
      }
      if (vals.length) lines.push(vals.join(" | "));
      if (stopped) {
        lines.push(`[stopped after ${maxCells} cells at row ${r}; call again with rows: "${r}-" for the rest]`);
        break;
      }
    }
    sections.push({ label: `Sheet '${s.name}'`, index: s.index, text: lines.join("\n") || "(empty sheet)" });
    if (stopped) break;
  }
  warnings.add("Cell values are the values Excel saved with the file; formulas are not recalculated.");
  return {
    format: "xlsx",
    total: sheets.length,
    unit: "sheet",
    metadata: { ...coreMetadata(head.get("docProps/core.xml"), head.get("docProps/app.xml")), sheets: sheets.map((s) => (s.state === "visible" ? s.name : `${s.name} (${s.state})`)) },
    sections,
    warnings: [...warnings],
  };
}

/** Phonetic guides (rPh) in shared strings are not part of the cell text. */
function descendantsOfPhonetic(si: XmlElement, t: XmlElement): boolean {
  return childrenNamed(si, "rPh").some((rph) => descendants(rph, "t").includes(t));
}

/* ---------- PPTX ---------- */

function pptxParagraphs(el: XmlElement): string[] {
  return descendants(el, "a:p")
    .map((p) => {
      let s = "";
      const walk = (n: XmlNode) => {
        if (typeof n === "string") return;
        if (n.name === "a:t") s += textOf(n);
        else if (n.name === "a:br") s += "\n";
        else for (const c of n.children) walk(c);
      };
      walk(p);
      return s;
    })
    .filter((t) => t.trim());
}

function placeholderType(sp: XmlElement): string | undefined {
  const nv = firstChild(sp, "p:nvSpPr") ?? firstChild(sp, "p:nvGraphicFramePr") ?? firstChild(sp, "p:nvPicPr");
  return descendants(nv ?? { name: "", attrs: {}, children: [] }, "p:ph")[0]?.attrs.type;
}

function slideText(root: XmlElement, warnings: Set<string>): string {
  const tree = descendants(root, "p:spTree")[0];
  if (!tree) return "";
  const out: string[] = [];
  const shapes = (el: XmlElement) => {
    for (const c of el.children) {
      if (!isEl(c)) continue;
      if (c.name === "p:grpSp") shapes(c);
      else if (c.name === "p:sp") {
        const ph = placeholderType(c);
        if (ph === "sldNum" || ph === "dt" || ph === "ftr") continue;
        const paras = pptxParagraphs(c);
        if (!paras.length) continue;
        if (ph === "title" || ph === "ctrTitle") out.push(`# ${paras.join(" ")}`);
        else out.push(paras.join("\n"));
      } else if (c.name === "p:graphicFrame") {
        const tbl = descendants(c, "a:tbl")[0];
        if (tbl) out.push(tableMd(descendants(tbl, "a:tr").map((tr) => childrenNamed(tr, "a:tc").map((tc) => pptxParagraphs(tc).join(" ")))));
        else warnings.add("Charts, SmartArt and other graphic frames are not included.");
      } else if (c.name === "p:pic") {
        const pr = descendants(c, "p:cNvPr")[0];
        const alt = pr?.attrs.descr || pr?.attrs.title;
        out.push(alt ? `[image: ${alt}]` : "[image]");
      }
    }
  };
  shapes(tree);
  return out.join("\n\n");
}

export function readPptx(data: Uint8Array, opts: { slides?: string } = {}): DocumentContent {
  const presPath = "ppt/presentation.xml";
  const entries = new Set(listZip(data).map((e) => e.name));
  if (!entries.has(presPath)) throw new Error("Not a PowerPoint presentation: ppt/presentation.xml is missing.");
  const head = zipText(data, [presPath, relsPathOf(presPath), "docProps/core.xml", "docProps/app.xml"]);
  const rels = parseRels(head.get(relsPathOf(presPath)), presPath);
  const order = descendants(parseXml(head.get(presPath)!), "p:sldId").map((s) => rels.get(s.attrs["r:id"] ?? "")?.target ?? "");
  const pick = parseRange(opts.slides, order.length);
  const chosen = order.map((part, i) => ({ part, n: i + 1 })).filter((s) => pick(s.n) && entries.has(s.part));
  const slideParts = zipText(data, chosen.flatMap((s) => [s.part, relsPathOf(s.part)]));
  // Notes slides are found through each slide's relationships.
  const notesFor = new Map<string, string>();
  for (const s of chosen) {
    const r = [...parseRels(slideParts.get(relsPathOf(s.part)), s.part).values()].find((x) => x.type.endsWith("/notesSlide"));
    if (r && entries.has(r.target)) notesFor.set(s.part, r.target);
  }
  const notesParts = zipText(data, [...notesFor.values()]);
  const warnings = new Set<string>();
  const sections: DocSection[] = chosen.map(({ part, n }) => {
    const root = parseXml(slideParts.get(part)!);
    const hidden = root.attrs.show === "0";
    let text = slideText(root, warnings);
    const notesXml = notesFor.has(part) ? notesParts.get(notesFor.get(part)!) : undefined;
    if (notesXml) {
      const nroot = parseXml(notesXml);
      const body = descendants(nroot, "p:sp").filter((sp) => placeholderType(sp) === "body");
      const notes = body.flatMap(pptxParagraphs).join("\n").trim();
      if (notes) text += `\n\nSpeaker notes:\n${notes}`;
    }
    return { label: `Slide ${n}${hidden ? " (hidden)" : ""}`, index: n, text: text.trim() || "(no text)" };
  });
  return { format: "pptx", total: order.length, unit: "slide", metadata: coreMetadata(head.get("docProps/core.xml"), head.get("docProps/app.xml")), sections, warnings: [...warnings] };
}

/* ---------- OpenDocument ---------- */

function odfText(el: XmlElement): string {
  let s = "";
  const walk = (n: XmlNode) => {
    if (typeof n === "string") {
      s += n.replace(/\s+/g, " ");
      return;
    }
    switch (n.name) {
      case "text:s":
        s += " ".repeat(Math.min(100, Number(n.attrs["text:c"] ?? 1)));
        return;
      case "text:tab":
        s += "\t";
        return;
      case "text:line-break":
        s += "\n";
        return;
      case "office:annotation":
      case "text:note":
        return;
    }
    for (const c of n.children) walk(c);
  };
  walk(el);
  return s;
}

function odfBlocks(el: XmlElement, out: string[], depth = 0): void {
  for (const c of el.children) {
    if (!isEl(c)) continue;
    if (c.name === "text:h") out.push(`${"#".repeat(Math.min(6, Number(c.attrs["text:outline-level"] ?? 1)))} ${odfText(c).trim()}`);
    else if (c.name === "text:p") {
      const t = odfText(c);
      if (t.trim()) out.push(depth ? `- ${t.trim()}` : t);
    } else if (c.name === "text:list") {
      for (const item of childrenNamed(c, "text:list-item")) odfBlocks(item, out, depth + 1);
    } else if (c.name === "table:table") out.push(tableMd(odsRows(c, () => true, Infinity).rows.map((r) => r.cells)));
    else if (c.name === "text:section" || c.name === "draw:frame" || c.name === "draw:text-box") odfBlocks(c, out, depth);
  }
}

/** Rows of an ODF table with repetition expanded (bounded), empty trailing cells dropped. */
function odsRows(table: XmlElement, rowOk: (n: number) => boolean, maxCells: number): { rows: Array<{ n: number; cells: string[] }>; cells: number } {
  const rows: Array<{ n: number; cells: string[] }> = [];
  let n = 0;
  let count = 0;
  const allRows = [...childrenNamed(table, "table:table-row"), ...childrenNamed(table, "table:table-rows").flatMap((g) => childrenNamed(g, "table:table-row")), ...childrenNamed(table, "table:table-header-rows").flatMap((g) => childrenNamed(g, "table:table-row"))];
  for (const row of allRows) {
    const rep = Math.max(1, Number(row.attrs["table:number-rows-repeated"] ?? 1));
    const cells: string[] = [];
    for (const cell of [...childrenNamed(row, "table:table-cell"), ...childrenNamed(row, "table:covered-table-cell")]) {
      const crep = Math.max(1, Math.min(Number(cell.attrs["table:number-columns-repeated"] ?? 1), 1024));
      const type = cell.attrs["office:value-type"];
      const text = childrenNamed(cell, "text:p").map(odfText).join("\n");
      const value = type === "date" ? (cell.attrs["office:date-value"] ?? text) : type && type !== "string" && cell.attrs["office:value"] !== undefined && !text ? cell.attrs["office:value"]! : text;
      const formula = cell.attrs["table:formula"];
      const shown = formula ? `${formula.replace(/^of:/, "")} → ${value}` : value;
      for (let k = 0; k < crep; k++) cells.push(shown);
    }
    while (cells.length && !cells[cells.length - 1]) cells.pop();
    if (!cells.length) {
      n += rep;
      continue;
    }
    for (let k = 0; k < Math.min(rep, 1000); k++) {
      n++;
      if (!rowOk(n)) continue;
      rows.push({ n, cells });
      count += cells.filter(Boolean).length;
      if (count >= maxCells) return { rows, cells: count };
    }
  }
  return { rows, cells: count };
}

export function readOdf(data: Uint8Array, format: "odt" | "ods" | "odp", opts: { pages?: string; sheet?: string; rows?: string; maxCells?: number } = {}): DocumentContent {
  const parts = zipText(data, ["content.xml", "meta.xml"]);
  const content = parts.get("content.xml");
  if (!content) throw new Error("Not an OpenDocument file: content.xml is missing.");
  const body = descendants(parseXml(content), "office:body")[0];
  const metadata: Record<string, unknown> = {};
  if (parts.get("meta.xml")) {
    const m = descendants(parseXml(parts.get("meta.xml")!), "office:meta")[0];
    for (const c of m?.children ?? []) {
      if (!isEl(c)) continue;
      const key = { "dc:title": "title", "dc:creator": "author", "meta:initial-creator": "initialAuthor", "meta:creation-date": "created", "dc:date": "modified", "meta:generator": "application" }[c.name];
      if (key && textOf(c).trim()) metadata[key] = textOf(c).trim();
    }
  }
  const warnings: string[] = ["OpenDocument support is basic: text, tables and slide text; images and charts are not included."];
  if (!body) return { format, metadata, sections: [], warnings };
  if (format === "odt") {
    const out: string[] = [];
    odfBlocks(descendants(body, "office:text")[0] ?? body, out);
    return { format, metadata, sections: [{ label: "Body", text: out.join("\n\n") }], warnings };
  }
  if (format === "odp") {
    const pages = descendants(body, "draw:page");
    const pick = parseRange(opts.pages, pages.length);
    const sections = pages
      .map((p, i) => ({ p, n: i + 1 }))
      .filter(({ n }) => pick(n))
      .map(({ p, n }) => {
        const notes = childrenNamed(p, "presentation:notes");
        const out: string[] = [];
        for (const frame of descendants(p, "draw:frame").filter((f) => !notes.some((nt) => descendants(nt, "draw:frame").includes(f)))) odfBlocks(frame, out);
        const noteText = notes.flatMap((nt) => descendants(nt, "text:p").map(odfText)).join("\n").trim();
        return { label: `Slide ${n}${p.attrs["draw:name"] ? ` (${p.attrs["draw:name"]})` : ""}`, index: n, text: (out.join("\n") + (noteText ? `\n\nSpeaker notes:\n${noteText}` : "")).trim() || "(no text)" };
      });
    return { format, total: pages.length, unit: "slide", metadata, sections, warnings };
  }
  const tables = descendants(body, "table:table");
  const chosen = opts.sheet ? tables.filter((t, i) => (t.attrs["table:name"] ?? "").toLowerCase() === opts.sheet!.toLowerCase() || String(i + 1) === opts.sheet!.trim()) : tables;
  if (opts.sheet && !chosen.length) throw new Error(`No sheet "${opts.sheet}". Sheets: ${tables.map((t) => `"${t.attrs["table:name"]}"`).join(", ")}.`);
  const rowOk = parseRange(opts.rows, 1_048_576);
  let budget = opts.maxCells ?? 5000;
  const sections: DocSection[] = [];
  for (const t of chosen) {
    const { rows, cells } = odsRows(t, rowOk, budget);
    budget -= cells;
    sections.push({ label: `Sheet '${t.attrs["table:name"] ?? "?"}'`, index: tables.indexOf(t) + 1, text: rows.map((r) => `Row ${r.n}: ${r.cells.map((c) => JSON.stringify(c)).join(" | ")}`).join("\n") || "(empty sheet)" });
    if (budget <= 0) {
      sections.push({ label: "Note", text: "[cell limit reached; select a sheet and a row range to read more]" });
      break;
    }
  }
  return { format, total: tables.length, unit: "sheet", metadata: { ...metadata, sheets: tables.map((t) => t.attrs["table:name"]) }, sections, warnings };
}
