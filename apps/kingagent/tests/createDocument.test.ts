// create_document: real Word and PDF files, right-to-left for Arabic, never replacing a file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApprovalBroker } from "../src/main/approvals";
import { executeTool, type ToolContext } from "../src/main/agent/tools";
import { documentHtml, isRightToLeft } from "../src/main/documents/html";
import { readDocx } from "../src/main/files/office";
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
