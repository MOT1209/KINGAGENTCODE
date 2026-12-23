// create_document: real Word and PDF files, right-to-left for Arabic, never replacing a file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApprovalBroker } from "../src/main/approvals";
import { executeTool, type ToolContext } from "../src/main/agent/tools";
import { documentHtml, isRightToLeft } from "../src/main/documents/html";
import { createXlsx } from "../src/main/documents/writers";
import { readDocx, readPptx } from "../src/main/files/office";
import { ToolLog } from "../src/main/toolLog";
import type { McpManager } from "../src/main/mcp/manager";
import type { ApprovalRequest } from "../src/shared/types";

let dir: string, asked: ApprovalRequest[], approve: boolean, html: string[];
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-doc-"));
  asked = [];
  html = [];
  approve = true;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const ctx = (mode: ToolContext["mode"] = "manual"): ToolContext => {
  const approvals: ApprovalBroker = new ApprovalBroker((r) => {
    asked.push(r);
    queueMicrotask(() => approvals.respond({ id: r.id, approved: approve }));
  });
  return {
    root: dir, mode,
    permissions: { readFiles: "allow", writeFiles: "ask", runCommands: "ask", mcpTools: "ask", git: "ask" },
    approvals, log: new ToolLog(path.join(dir, ".log")), mcp: {} as McpManager, signal: new AbortController().signal,
    renderPdf: async (h) => {
      html.push(h);
      return new TextEncoder().encode("%PDF-1.7 fake");
    },
  };
};
const run = (input: unknown, c = ctx()) => executeTool({ id: "1", name: "create_document", input }, c, []);
const blocks = [
  { type: "heading", text: "ملخص المبيعات" },
  { type: "paragraph", text: "بلغت المبيعات 1,250 ريالًا <script>alert(1)</script>" },
  { type: "list", items: ["الرياض", "جدة"], ordered: true },
  { type: "table", rows: [["المدينة", "المبلغ"], ["الرياض", "900"], ["جدة", "350"]] },
];

describe("create_document", () => {
  it("writes a right-to-left Word file that reads back", async () => {
    const r = await run({ path: "report.docx", title: "تقرير", blocks });
    expect(r.status).toBe("ok");
    expect(asked.map((a) => a.kind)).toEqual(["write"]);
    const data = fs.readFileSync(path.join(dir, "report.docx"));
    const doc = strFromU8(unzipSync(data)["word/document.xml"]!);
    expect(doc).toContain("<w:bidi/>");
    expect(doc).toContain("<w:rtl/>");
    expect(doc).toContain("<w:bidiVisual/>");
    expect(doc).toContain("<w:tblGrid>");
    expect(doc).not.toContain("<script>");
    const text = readDocx(data).sections.map((s) => s.text).join("\n");
    for (const part of ["تقرير", "ملخص المبيعات", "1,250", "جدة", "350"]) expect(text).toContain(part);
  });
  it("keeps an English document left-to-right", async () => {
    await run({ path: "en.docx", title: "Report", blocks: [{ type: "paragraph", text: "Sales in الرياض rose." }] });
    expect(strFromU8(unzipSync(fs.readFileSync(path.join(dir, "en.docx")))["word/document.xml"]!)).not.toContain("<w:bidi/>");
  });
  it("renders a PDF from escaped, right-to-left HTML without scripts or network", async () => {
    const r = await run({ path: "out/report.pdf", title: "تقرير", blocks });
    expect(r.status).toBe("ok");
    expect(fs.readFileSync(path.join(dir, "out/report.pdf"), "utf8")).toContain("%PDF");
    expect(html[0]).toContain('dir="rtl"');
    expect(html[0]).toContain("&lt;script&gt;");
    expect(html[0]).toContain("default-src 'none'");
  });
  it("never replaces a file, refuses other endings and other folders, and respects a refusal", async () => {
    fs.writeFileSync(path.join(dir, "a.docx"), "mine");
    expect((await run({ path: "a.docx", title: "t", blocks: [] })).status).toBe("error");
    expect((await run({ path: "a.txt", title: "t", blocks: [] })).status).toBe("error");
    expect((await run({ path: "../x.docx", title: "t", blocks: [] })).status).toBe("error");
    approve = false;
    expect((await run({ path: "b.docx", title: "t", blocks: [] })).status).toBe("denied");
    expect(fs.existsSync(path.join(dir, "b.docx"))).toBe(false);
    expect(fs.readFileSync(path.join(dir, "a.docx"), "utf8")).toBe("mine");
  });
  it("is refused in Plan mode", async () => {
    expect((await run({ path: "p.docx", title: "t", blocks: [] }, ctx("plan"))).status).toBe("denied");
  });
});

describe("direction", () => {
  it("follows the letters of the text", () => {
    expect(isRightToLeft("تقرير KingAgent عن المبيعات")).toBe(true);
    expect(isRightToLeft("Report for الرياض")).toBe(false);
    expect(documentHtml({ title: "x", blocks: [] })).toContain('dir="ltr"');
  });
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDZAAAAABJRU5ErkJggg==", "base64");
const edit = (input: unknown, c = ctx()) => executeTool({ id: "2", name: "edit_document", input }, c, []);
const part = (file: string, name: string) => strFromU8(unzipSync(fs.readFileSync(path.join(dir, file)))[name]!);

describe("pictures and presentations", () => {
  it("puts a picture of the project into Word and PDF, and refuses other files", async () => {
    fs.writeFileSync(path.join(dir, "p.png"), PNG);
    fs.writeFileSync(path.join(dir, "n.png"), "not a picture");
    expect((await run({ path: "i.docx", title: "t", blocks: [{ type: "image", path: "p.png" }] })).status).toBe("ok");
    expect(part("i.docx", "word/document.xml")).toContain("<wp:docPr");
    await run({ path: "i.pdf", title: "t", blocks: [{ type: "image", path: "p.png" }] });
    expect(html[0]).toContain("data:image/png;base64,");
    expect((await run({ path: "j.docx", title: "t", blocks: [{ type: "image", path: "n.png" }] })).status).toBe("error");
    expect((await run({ path: "k.docx", title: "t", blocks: [{ type: "image", path: "../x.png" }] })).status).toBe("error");
  });
  it("makes slides from headings, splits long lists and keeps Arabic right to left", async () => {
    fs.writeFileSync(path.join(dir, "p.png"), PNG);
    const r = await run({ path: "s.pptx", title: "عرض المبيعات", blocks: [
      { type: "heading", text: "النقاط" }, { type: "list", items: Array.from({ length: 9 }, (_, i) => `نقطة ${i + 1}`) },
      { type: "table", rows: [["المدينة", "المبلغ"], ["الرياض", "900"]] }, { type: "image", path: "p.png" },
    ] });
    expect(r.status).toBe("ok");
    const files = unzipSync(fs.readFileSync(path.join(dir, "s.pptx")));
    expect(Object.keys(files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))).toHaveLength(5);
    expect(part("s.pptx", "ppt/slides/slide2.xml")).toContain('rtl="1"');
    const text = readPptx(fs.readFileSync(path.join(dir, "s.pptx"))).sections.map((s) => s.text).join("\n");
    for (const t of ["عرض المبيعات", "نقطة 9", "الرياض"]) expect(text).toContain(t);
  });
});

describe("edit_document", () => {
  it("replaces text split over runs, appends, and leaves the rest alone", async () => {
    await run({ path: "e.docx", title: "Report", blocks: [{ type: "paragraph", text: "Total: 100 SAR" }] });
    // Word often splits one sentence into several runs.
    const files = unzipSync(fs.readFileSync(path.join(dir, "e.docx")));
    files["word/document.xml"] = strToU8(strFromU8(files["word/document.xml"]!).replace('<w:t xml:space="preserve">Total: 100 SAR</w:t>', '<w:t>Total: 1</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>00 SAR</w:t>'));
    fs.writeFileSync(path.join(dir, "e.docx"), zipSync(files));
    const r = await edit({ path: "e.docx", replace: [{ find: "100 SAR", replace: "250 <SAR>" }], append: [{ type: "paragraph", text: "End." }] });
    expect(r.content).toContain("1 replacement(s), 1 block(s) added");
    const text = readDocx(fs.readFileSync(path.join(dir, "e.docx"))).sections.map((s) => s.text).join("\n");
    expect(text).toContain("Total: 250 <SAR>");
    expect(text).toContain("End.");
    expect(part("e.docx", "word/document.xml")).toContain("<w:b/>");
  });
  it("changes nothing when a text is missing", async () => {
    await run({ path: "e.docx", title: "Report", blocks: [] });
    const before = fs.readFileSync(path.join(dir, "e.docx"));
    expect((await edit({ path: "e.docx", replace: [{ find: "Report", replace: "x" }, { find: "nope", replace: "y" }] })).status).toBe("error");
    expect(fs.readFileSync(path.join(dir, "e.docx")).equals(before)).toBe(true);
  });
  it("sets Excel cells, old and new, and asks for a recalculation", async () => {
    fs.writeFileSync(path.join(dir, "b.xlsx"), createXlsx({ title: "b", blocks: [], sheets: [{ name: "Data", rows: [], values: [["city", "total"], ["Riyadh", 10]] }] }));
    const r = await edit({ path: "b.xlsx", cells: [{ cell: "b2", value: 25 }, { sheet: "Data", cell: "A4", value: "=SUM(B2:B3)" }, { cell: "C2", value: "new" }] });
    expect(r.status).toBe("ok");
    const sheet = part("b.xlsx", "xl/worksheets/sheet1.xml");
    expect(sheet).toContain('<c r="B2"><v>25</v></c><c r="C2" t="inlineStr">');
    expect(sheet).toContain('<row r="4"><c r="A4"><f>SUM(B2:B3)</f></c></row>');
    expect(part("b.xlsx", "xl/workbook.xml")).toContain('fullCalcOnLoad="1"');
    expect((await edit({ path: "b.xlsx", cells: [{ sheet: "No", cell: "A1", value: 1 }] })).status).toBe("error");
  });
  it("is refused in Plan mode", async () => {
    await run({ path: "e.docx", title: "Report", blocks: [] });
    expect((await edit({ path: "e.docx", replace: [{ find: "Report", replace: "x" }] }, ctx("plan"))).status).toBe("denied");
  });
});
