/** Presentations from the same blocks as Word and PDF documents: a heading starts a slide. */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { DocumentModel } from "../../shared/documents";
import { fit, readPicture } from "./images";
import { PPTX_TEMPLATE } from "./pptxTemplate";
import { esc } from "./writers";

const LINES_PER_SLIDE = 7;
const ROWS_PER_SLIDE = 10;
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

type Slide =
  | { title: string; kind: "cover" }
  | { title: string; kind: "text"; lines: string[] }
  | { title: string; kind: "table"; rows: string[][] }
  | { title: string; kind: "image"; base64: string };

export function slidesOf(m: DocumentModel): Slide[] {
  const slides: Slide[] = [{ title: m.title, kind: "cover" }];
  let title = m.title;
  let lines: string[] = [];
  const flush = () => {
    for (let i = 0; i < lines.length; i += LINES_PER_SLIDE) slides.push({ title, kind: "text", lines: lines.slice(i, i + LINES_PER_SLIDE) });
    lines = [];
  };
  for (const b of m.blocks) {
    if (b.kind === "heading") {
      flush();
      title = b.text;
    } else if (b.kind === "paragraph") lines.push(...b.text.split("\n").filter(Boolean));
    else if (b.kind === "list") lines.push(...b.items);
    else {
      flush();
      if (b.kind === "table") {
        const [head = [], ...rest] = b.rows;
        for (let i = 0; i === 0 || i < rest.length; i += ROWS_PER_SLIDE) slides.push({ title, kind: "table", rows: [head, ...rest.slice(i, i + ROWS_PER_SLIDE)] });
      } else if (b.pngBase64) slides.push({ title, kind: "image", base64: b.pngBase64 });
    }
  }
  flush();
  return slides;
}

export function createPresentation(m: DocumentModel): Uint8Array {
  const files = unzipSync(Buffer.from(PPTX_TEMPLATE, "base64"));
  const read = (p: string) => strFromU8(files[p]!);
  const put = (p: string, s: string) => (files[p] = strToU8(s));
  const paragraph = (text: string) => `<a:p>${m.rtl ? '<a:pPr rtl="1" algn="r"/>' : ""}<a:r><a:rPr lang="${m.rtl ? "ar-SA" : "en-US"}"/><a:t>${esc(text)}</a:t></a:r></a:p>`;
  const placeholder = (id: number, ph: string, paragraphs: string) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${ph}/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr><a:normAutofit/></a:bodyPr><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;
  const table = (rows: string[][]) => {
    const columns = Math.max(1, ...rows.map((r) => r.length));
    const width = Math.floor(8229600 / columns);
    const cell = (t: string, head: boolean) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${paragraph(t)}</a:txBody><a:tcPr>${head ? '<a:solidFill><a:schemeClr val="accent1"><a:lumMod val="20000"/><a:lumOff val="80000"/></a:schemeClr></a:solidFill>' : ""}</a:tcPr></a:tc>`;
    return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="457200" y="1600200"/><a:ext cx="${width * columns}" cy="${rows.length * 370840}"/></p:xfrm>` +
      `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"${m.rtl ? ' rtl="1"' : ""}/><a:tblGrid>${`<a:gridCol w="${width}"/>`.repeat(columns)}</a:tblGrid>` +
      rows.map((r, i) => `<a:tr h="370840">${Array.from({ length: columns }, (_, c) => cell(r[c] ?? "", i === 0)).join("")}</a:tr>`).join("") +
      `</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
  };

  let types = read("[Content_Types].xml");
  let rels = read("ppt/_rels/presentation.xml.rels");
  const ids: string[] = [];
  slidesOf(m).forEach((s, i) => {
    const n = i + 1;
    let shapes = placeholder(2, s.kind === "cover" ? 'type="ctrTitle"' : 'type="title"', paragraph(s.title));
    let extra = "";
    if (s.kind === "text") shapes += placeholder(3, 'idx="1"', s.lines.map(paragraph).join(""));
    if (s.kind === "table") shapes += table(s.rows);
    if (s.kind === "image") {
      const picture = readPicture(Buffer.from(s.base64, "base64"));
      const { cx, cy } = fit(picture, 8229600, 4754880, 9525);
      files[`ppt/media/image${n}.${picture.ext}`] = new Uint8Array(picture.data);
      extra = `<Relationship Id="rId2" Type="${REL}/image" Target="../media/image${n}.${picture.ext}"/>`;
      shapes += `<p:pic><p:nvPicPr><p:cNvPr id="3" name="Picture"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
        `<p:spPr><a:xfrm><a:off x="${Math.round((9144000 - cx) / 2)}" y="1600200"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
      if (!types.includes(`Extension="${picture.ext}"`)) types = types.replace("</Types>", `<Default Extension="${picture.ext}" ContentType="image/${picture.ext}"/></Types>`);
    }
    // Layouts of the template: 1 title slide, 2 title and content, 6 title only.
    const layout = s.kind === "cover" ? 1 : s.kind === "text" ? 2 : 6;
    put(`ppt/slides/slide${n}.xml`, `${XML}<p:sld ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`);
    put(`ppt/slides/_rels/slide${n}.xml.rels`, `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout${layout}.xml"/>${extra}</Relationships>`);
    types = types.replace("</Types>", `<Override PartName="/ppt/slides/slide${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>`);
    rels = rels.replace("</Relationships>", `<Relationship Id="rIdSlide${n}" Type="${REL}/slide" Target="slides/slide${n}.xml"/></Relationships>`);
    ids.push(`<p:sldId id="${255 + n}" r:id="rIdSlide${n}"/>`);
  });
  put("[Content_Types].xml", types);
  put("ppt/_rels/presentation.xml.rels", rels);
  put("ppt/presentation.xml", read("ppt/presentation.xml").replace("</p:sldMasterIdLst>", `</p:sldMasterIdLst><p:sldIdLst>${ids.join("")}</p:sldIdLst>`));
  return zipSync(files);
}
