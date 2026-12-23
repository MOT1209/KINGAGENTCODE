/** Document creation adapters (Phase 3): DOCX/XLSX/PPTX via OOXML zip
 * (fflate, already a dependency) and a minimal PDF writer. No macros, no
 * active content, no external relationships. Every writer is paired with
 * read-back validation through the existing readers. */
import { zipSync, strToU8 } from "fflate";
import type { DocumentFormat, DocumentModel, ValidationResult } from "../../shared/documents";
import { readDocx, readPptx, readXlsx } from "../files/office";
import { fit, readPicture } from "./images";
import { readPdf } from "../files/pdf";

export const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
   .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const coreProps = (m: DocumentModel) => XML +
  `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">` +
  `<dc:title>${esc(m.title)}</dc:title><dc:creator>${esc(m.author ?? "KingAgent")}</dc:creator></cp:coreProperties>`;
const rels = (items: Array<[string, string, string]>) => XML +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`).join("") +
  `</Relationships>`;
const contentTypes = (overrides: Array<[string, string]>) => XML +
  `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
  `<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>` +
  overrides.map(([p, c]) => `<Override PartName="${p}" ContentType="${c}"/>`).join("") + `</Types>`;
const zip = (files: Record<string, string | Uint8Array>) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === "string" ? strToU8(v) : v])));

/* ---------------- DOCX ---------------- */
export function createDocx(m: DocumentModel): Uint8Array {
  const bidi = m.rtl ? "<w:bidi/>" : "";
  // Line breaks in the text become real ones. rtl makes Word use the complex-script font and order.
  const run = (text: string) =>
    `<w:r>${m.rtl ? "<w:rPr><w:rtl/></w:rPr>" : ""}${text.split("\n").map((l) => `<w:t xml:space="preserve">${esc(l)}</w:t>`).join("<w:br/>")}</w:r>`;
  const para = (text: string, style?: string, numId?: number) => {
    const props = `${style ? `<w:pStyle w:val="${style}"/>` : ""}${numId ? `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr>` : ""}${bidi}`;
    return `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ""}${run(text)}</w:p>`;
  };
  const table = (rows: string[][]) => {
    const columns = Math.max(1, ...rows.map((r) => r.length));
    const border = ["top", "left", "bottom", "right", "insideH", "insideV"].map((s) => `<w:${s} w:val="single" w:sz="4" w:color="999999"/>`).join("");
    return `<w:tbl><w:tblPr>${m.rtl ? "<w:bidiVisual/>" : ""}<w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${border}</w:tblBorders></w:tblPr>` +
      `<w:tblGrid>${`<w:gridCol w:w="${Math.floor(9000 / columns)}"/>`.repeat(columns)}</w:tblGrid>` +
      rows.map((r) => `<w:tr>${Array.from({ length: columns }, (_, i) => `<w:tc>${para(r[i] ?? "")}</w:tc>`).join("")}</w:tr>`).join("") +
      `</w:tbl>`;
  };
  const body: string[] = [para(m.title, "Title")];
  let imageCount = 0;
  const imageRels: Array<[string, string, string]> = [];
  const media: Record<string, Uint8Array> = {};
  for (const b of m.blocks) {
    if (b.kind === "heading") body.push(para(b.text, `Heading${b.level}`));
    else if (b.kind === "paragraph") body.push(para(b.text));
    else if (b.kind === "list") for (const item of b.items) body.push(para(item, undefined, b.ordered ? 2 : 1));
    // Word needs a paragraph between two tables and after a last one.
    else if (b.kind === "table") body.push(table(b.rows), "<w:p/>");
    else if (b.kind === "image" && b.pngBase64) {
      imageCount++;
      const rid = `rIdImg${imageCount}`;
      const picture = readPicture(Buffer.from(b.pngBase64, "base64"));
      // EMU: at most the text width of the page (6 in), 9525 per pixel.
      const { cx, cy } = fit(picture, 5486400, 7315200, 9525);
      media[`word/media/image${imageCount}.${picture.ext}`] = picture.data;
      imageRels.push([rid, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", `media/image${imageCount}.${picture.ext}`]);
      body.push(`<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${imageCount}" name="Picture ${imageCount}" descr="${esc(b.alt)}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${imageCount}" name="Picture ${imageCount}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`);
    } else if (b.kind === "image") body.push(para(`[Image: ${b.alt}]`));
  }
  const sectPr = `<w:sectPr>${m.header ? `<w:headerReference w:type="default" r:id="rIdHeader" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/>` : ""}${m.footer || m.pageNumbers ? `<w:footerReference w:type="default" r:id="rIdFooter" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/>` : ""}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`;
  const styles = XML + `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    [["Title", 32], ["Heading1", 28], ["Heading2", 24], ["Heading3", 22]].map(([n, sz]) =>
      `<w:style w:type="paragraph" w:styleId="${n}"><w:name w:val="${n}"/><w:rPr><w:b/><w:bCs/><w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr></w:style>`).join("") + `</w:styles>`;
  const numbering = XML + `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:pPr><w:ind w:start="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:start="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>` +
    `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;
  const docRels: Array<[string, string, string]> = [
    ["rIdStyles", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles", "styles.xml"],
    ["rIdNumbering", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering", "numbering.xml"],
    ...imageRels,
  ];
  const files: Record<string, string | Uint8Array> = {
    "[Content_Types].xml": contentTypes([
      ["/word/document.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"],
      ["/word/styles.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"],
      ["/word/numbering.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"],
      ["/docProps/core.xml", "application/vnd.openxmlformats-package.core-properties+xml"],
      ...(m.header ? [["/word/header1.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"] as [string, string]] : []),
      ...(m.footer || m.pageNumbers ? [["/word/footer1.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"] as [string, string]] : []),
    ]),
    "_rels/.rels": rels([["rId1", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument", "word/document.xml"],
      ["rId2", "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties", "docProps/core.xml"]]),
    "docProps/core.xml": coreProps(m),
    "word/document.xml": XML + `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body.join("")}${sectPr}</w:body></w:document>`,
    "word/styles.xml": styles, "word/numbering.xml": numbering, ...media,
  };
  if (m.header) { files["word/header1.xml"] = XML + `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${para(m.header)}</w:hdr>`;
    docRels.push(["rIdHeader", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header", "header1.xml"]); }
  if (m.footer || m.pageNumbers) {
    const field = m.pageNumbers ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>` : "";
    files["word/footer1.xml"] = XML + `<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t xml:space="preserve">${esc(m.footer ?? "")} </w:t></w:r>${field}</w:p></w:ftr>`;
    docRels.push(["rIdFooter", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer", "footer1.xml"]);
  }
  files["word/_rels/document.xml.rels"] = rels(docRels);
  return zip(files);
}

/* ---------------- XLSX ---------------- */
const colName = (i: number) => { let s = ""; i++; while (i > 0) { s = String.fromCharCode(65 + ((i - 1) % 26)) + s; i = Math.floor((i - 1) / 26); } return s; };
/** Validate a formula syntactically (balanced parens, known shape). Writing a
 * formula never proves it correct; callers report this limitation. */
export function validateFormula(f: string): { ok: boolean; reason?: string } {
  if (!f.startsWith("=") || f.length < 2) return { ok: false, reason: "Formula must start with = and be non-empty." };
  let depth = 0;
  for (const ch of f) { if (ch === "(") depth++; if (ch === ")") depth--; if (depth < 0) return { ok: false, reason: "Unbalanced parentheses." }; }
  if (depth !== 0) return { ok: false, reason: "Unbalanced parentheses." };
  if (/[;{}[\]\\]/.test(f)) return { ok: false, reason: "Unsupported characters in formula." };
  return { ok: true };
}
export function createXlsx(m: DocumentModel): Uint8Array {
  const sheets = m.sheets?.length ? m.sheets
    : [{ name: "Sheet1", rows: m.blocks.flatMap((b) => b.kind === "table" ? b.rows : b.kind === "heading" || b.kind === "paragraph" ? [[b.text]] : []) }];
  const files: Record<string, string | Uint8Array> = {};
  const sheetOverrides: Array<[string, string]> = [];
  sheets.forEach((sheet, si) => {
    const typed = sheet.values?.map((row, ri) => `<row r="${ri + 1}">${row.map((cell, ci) => {
      const ref = `${colName(ci)}${ri + 1}`;
      if (cell === null) return "";
      if (typeof cell === "number") return `<c r="${ref}"><v>${cell}</v></c>`;
      if (typeof cell === "boolean") return `<c r="${ref}" t="b"><v>${cell ? 1 : 0}</v></c>`;
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(cell)}</t></is></c>`;
    }).join("")}</row>`).join("");
    const rows = typed ?? sheet.rows.map((row, ri) => `<row r="${ri + 1}">${row.map((cell, ci) => {
      const ref = `${colName(ci)}${ri + 1}`;
      if (cell.startsWith("=")) {
        const v = validateFormula(cell);
        if (!v.ok) throw new Error(`Invalid formula at ${ref}: ${v.reason}`);
        return `<c r="${ref}"><f>${esc(cell.slice(1))}</f><v>0</v></c>`;
      }
      const num = Number(cell);
      if (cell.trim() !== "" && Number.isFinite(num)) return `<c r="${ref}"><v>${num}</v></c>`;
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(cell)}</t></is></c>`;
    }).join("")}</row>`).join("");
    const cols = sheet.columnWidths?.length
      ? `<cols>${sheet.columnWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` : "";
    files[`xl/worksheets/sheet${si + 1}.xml`] = XML +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cols}<sheetData>${rows}</sheetData></worksheet>`;
    sheetOverrides.push([`/xl/worksheets/sheet${si + 1}.xml`, "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"]);
  });
  files["[Content_Types].xml"] = contentTypes([
    ["/xl/workbook.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"],
    ["/docProps/core.xml", "application/vnd.openxmlformats-package.core-properties+xml"], ...sheetOverrides]);
  files["_rels/.rels"] = rels([["rId1", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument", "xl/workbook.xml"],
    ["rId2", "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties", "docProps/core.xml"]]);
  files["docProps/core.xml"] = coreProps(m);
  files["xl/workbook.xml"] = XML + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
    sheets.map((s, i) => `<sheet name="${esc(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") + `</sheets></workbook>`;
  files["xl/_rels/workbook.xml.rels"] = rels(sheets.map((_, i) =>
    [`rId${i + 1}`, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet", `worksheets/sheet${i + 1}.xml`] as [string, string, string]));
  return zip(files);
}

/* ---------------- PPTX ---------------- */
export function createPptx(m: DocumentModel): Uint8Array {
  const slides = m.slides?.length ? m.slides
    : [{ title: m.title, bullets: m.blocks.flatMap((b) =>
        b.kind === "paragraph" || b.kind === "heading" ? [b.text] : b.kind === "list" ? b.items : []) }];
  const shape = (id: number, x: number, y: number, cx: number, cy: number, text: string, size: number, bold = false) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${text.split("\n").map((line) =>
      `<a:p><a:r><a:rPr lang="en" sz="${size}"${bold ? ' b="1"' : ""}/><a:t>${esc(line)}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp>`;
  const files: Record<string, string | Uint8Array> = {};
  const overrides: Array<[string, string]> = [
    ["/ppt/presentation.xml", "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"],
    ["/ppt/slideMasters/slideMaster1.xml", "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"],
    ["/ppt/slideLayouts/slideLayout1.xml", "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"],
    ["/ppt/theme/theme1.xml", "application/vnd.openxmlformats-officedocument.theme+xml"],
    ["/docProps/core.xml", "application/vnd.openxmlformats-package.core-properties+xml"]];
  slides.forEach((slide, i) => {
    files[`ppt/slides/slide${i + 1}.xml`] = XML +
      `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
      `<p:cSld><p:spTree>${shape(2, 457200, 274638, 8229600, 1143000, slide.title, 3200, true)}` +
      `${shape(3, 457200, 1600200, 8229600, 4572000, slide.bullets.map((b) => `• ${b}`).join("\n"), 2000)}</p:spTree></p:cSld></p:sld>`;
    files[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = rels([["rId1",
      "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout", "../slideLayouts/slideLayout1.xml"]]);
    overrides.push([`/ppt/slides/slide${i + 1}.xml`, "application/vnd.openxmlformats-officedocument.presentationml.slide+xml"]);
  });
  files["[Content_Types].xml"] = contentTypes(overrides);
  files["_rels/.rels"] = rels([["rId1", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument", "ppt/presentation.xml"],
    ["rId2", "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties", "docProps/core.xml"]]);
  files["docProps/core.xml"] = coreProps(m);
  files["ppt/presentation.xml"] = XML +
    `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst><p:sldIdLst>` +
    slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rIdSlide${i + 1}"/>`).join("") +
    `</p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`;
  files["ppt/_rels/presentation.xml.rels"] = rels([
    ["rIdMaster", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster", "slideMasters/slideMaster1.xml"],
    ...slides.map((_, i) => [`rIdSlide${i + 1}`, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide", `slides/slide${i + 1}.xml`] as [string, string, string])]);
  files["ppt/slideMasters/slideMaster1.xml"] = XML +
    `<p:sldMaster xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<p:cSld><p:spTree/></p:cSld><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rIdLayout"/></p:sldLayoutIdLst></p:sldMaster>`;
  files["ppt/slideMasters/_rels/slideMaster1.xml.rels"] = rels([
    ["rIdLayout", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout", "../slideLayouts/slideLayout1.xml"],
    ["rIdTheme", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme", "../theme/theme1.xml"]]);
  files["ppt/slideLayouts/slideLayout1.xml"] = XML +
    `<p:sldLayout xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" type="blank"><p:cSld name="Blank"><p:spTree/></p:cSld></p:sldLayout>`;
  files["ppt/slideLayouts/_rels/slideLayout1.xml.rels"] = rels([["rId1",
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster", "../slideMasters/slideMaster1.xml"]]);
  files["ppt/theme/theme1.xml"] = XML +
    `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="KingAgent"><a:themeElements>` +
    `<a:clrScheme name="KingAgent">${["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"]
      .map((n) => `<a:${n}><a:srgbClr val="1F4E79"/></a:${n}>`).join("")}</a:clrScheme>` +
    `<a:fontScheme name="KingAgent"><a:majorFont><a:latin typeface="Calibri"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme>` +
    `<a:fmtScheme name="KingAgent"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>` +
    `<a:lnStyleLst><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>` +
    `<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>` +
    `<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>` +
    `</a:themeElements></a:theme>`;
  return zip(files);
}

/* ---------------- PDF ---------------- */
/** Minimal PDF 1.4 writer. Helvetica/WinAnsi: non-Latin text (e.g. Arabic) is
 * reported as a limitation and replaced, never silently mangled into glyphs. */
export function createPdf(m: DocumentModel): { data: Uint8Array; warnings: string[] } {
  const warnings: string[] = [];
  const lines: Array<{ text: string; size: number }> = [{ text: m.title, size: 18 }];
  const push = (text: string, size = 11) => {
    for (const raw of text.split("\n")) {
      let line = "";
      for (const word of raw.split(/\s+/)) {
        if ((line + " " + word).trim().length > 92) { lines.push({ text: line.trim(), size }); line = word; }
        else line += " " + word;
      }
      lines.push({ text: line.trim(), size });
    }
  };
  for (const b of m.blocks) {
    if (b.kind === "heading") push(b.text, b.level === 1 ? 16 : 13);
    else if (b.kind === "paragraph") push(b.text);
    else if (b.kind === "list") b.items.forEach((item, i) => push(`${b.ordered ? `${i + 1}.` : "-"} ${item}`));
    else if (b.kind === "table") b.rows.forEach((r) => push(r.join(" | ")));
    else if (b.kind === "image") push(`[Image: ${b.alt}]`);
  }
  const sanitize = (s: string) => {
    const out = [...s].map((ch) => (ch.codePointAt(0)! <= 0xff ? ch : "?")).join("");
    if (out !== s && !warnings.length)
      warnings.push("PDF writer uses Helvetica/WinAnsi; non-Latin characters (e.g. Arabic) are replaced with ? — use DOCX for Arabic documents.");
    return out.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  };
  const perPage = 44;
  const pages: Array<Array<{ text: string; size: number }>> = [];
  for (let i = 0; i < lines.length; i += perPage) pages.push(lines.slice(i, i + perPage));
  if (!pages.length) pages.push([]);
  const objects: string[] = [];
  const pageIds = pages.map((_, i) => 4 + i * 2);
  objects[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objects[3] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`;
  pages.forEach((page, i) => {
    const contentId = pageIds[i] + 1;
    let y = 800;
    const stream = page.map((l) => {
      y -= l.size + 7;
      return `BT /F1 ${l.size} Tf 56 ${y} Td (${sanitize(l.text)}) Tj ET`;
    }).join("\n") + (m.pageNumbers ? `\nBT /F1 9 Tf 290 36 Td (${i + 1} / ${pages.length}) Tj ET` : "");
    objects[pageIds[i]] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentId} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`;
    objects[contentId] = `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`;
  });
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let i = 1; i < objects.length; i++) {
    offsets[i] = Buffer.byteLength(pdf, "latin1");
    pdf += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n` +
    offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("") +
    `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return { data: Uint8Array.from(Buffer.from(pdf, "latin1")), warnings };
}

export function createDocument(format: DocumentFormat, m: DocumentModel): { data: Uint8Array; warnings: string[] } {
  if (format === "docx") return { data: createDocx(m), warnings: [] };
  if (format === "xlsx") return { data: createXlsx(m), warnings: ["Formula cached values are 0 until a spreadsheet app recalculates; formulas are syntax-validated only."] };
  if (format === "pptx") return { data: createPptx(m), warnings: [] };
  return createPdf(m);
}

/** Read-back validation through the existing readers. */
export async function validateDocument(format: DocumentFormat, data: Uint8Array): Promise<ValidationResult> {
  try {
    const content = format === "docx" ? readDocx(data)
      : format === "xlsx" ? readXlsx(data)
      : format === "pptx" ? readPptx(data)
      : await readPdf(data);
    const text = content.sections.map((s) => s.text).join("\n");
    return { format, ok: text.trim().length > 0, units: content.total ?? content.sections.length,
      extractedText: text, warnings: content.warnings };
  } catch (e) {
    return { format, ok: false, units: 0, extractedText: "",
      warnings: [`Read-back failed: ${e instanceof Error ? e.message : String(e)}`] };
  }
}
