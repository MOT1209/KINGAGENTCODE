// Gate 4O step 3: file type detection, format handlers and inspect_file. All inputs are
// synthetic byte sequences built here, so every expectation is exact.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectFileType, extensionOf } from "../src/main/files/detect";
import { allHandlers, handlerFor, imageDimensions, jsonErrorOffset, pdfFacts, validateJson, zipFacts } from "../src/main/files/handlers";
import { inspectFile } from "../src/main/files/inspect";
import { ApprovalBroker } from "../src/main/approvals";
import { executeTool, type ToolContext } from "../src/main/agent/tools";
import { ToolLog } from "../src/main/toolLog";
import type { McpManager } from "../src/main/mcp/manager";
import type { ApprovalRequest } from "../src/shared/types";

/* ---------- synthetic files ---------- */

function png(w: number, h: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}
function gif(w: number, h: number): Buffer {
  const b = Buffer.alloc(13);
  b.write("GIF89a", 0, "latin1");
  b.writeUInt16LE(w, 6);
  b.writeUInt16LE(h, 8);
  return b;
}
function bmp(w: number, h: number): Buffer {
  const b = Buffer.alloc(54);
  b.write("BM", 0, "latin1");
  b.writeInt32LE(w, 18);
  b.writeInt32LE(-h, 22); // top-down bitmap: negative height
  return b;
}
function jpeg(w: number, h: number): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, ...Buffer.from("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const sof0 = Buffer.alloc(19);
  sof0.writeUInt16BE(0xffc0, 0);
  sof0.writeUInt16BE(17, 2);
  sof0[4] = 8;
  sof0.writeUInt16BE(h, 5);
  sof0.writeUInt16BE(w, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, Buffer.from([0xff, 0xff]), sof0, Buffer.from([0xff, 0xd9])]);
}
function webpVp8x(w: number, h: number): Buffer {
  const b = Buffer.alloc(30);
  b.write("RIFF", 0, "latin1");
  b.write("WEBP", 8, "latin1");
  b.write("VP8X", 12, "latin1");
  b.writeUIntLE(w - 1, 24, 3);
  b.writeUIntLE(h - 1, 27, 3);
  return b;
}
function webpVp8l(w: number, h: number): Buffer {
  const b = Buffer.alloc(30);
  b.write("RIFF", 0, "latin1");
  b.write("WEBP", 8, "latin1");
  b.write("VP8L", 12, "latin1");
  b[20] = 0x2f;
  b.writeUInt32LE(((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14), 21);
  return b;
}
/** A real, minimal ZIP with deflated entries and a correct central directory. */
function zip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const data = deflateRawSync(Buffer.from(text));
    const n = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(text.length, 22);
    lh.writeUInt16LE(n.length, 26);
    locals.push(lh, n, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(text.length, 24);
    ch.writeUInt16LE(n.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
const pdf = (extraTrailer = "") =>
  Buffer.from(`%PDF-1.7\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R ${extraTrailer}>>\nstartxref\n0\n%%EOF\n`, "latin1");

const sample = (b: Buffer) => ({ head: b, tail: b, size: b.length, full: b });

/* ---------- detection ---------- */

describe("detectFileType", () => {
  it("identifies formats by their signature bytes", () => {
    expect(detectFileType(png(1, 1), "x.png")).toMatchObject({ format: "png", category: "image", detectedBy: "signature" });
    expect(detectFileType(jpeg(1, 1), "x.jpg")).toMatchObject({ format: "jpeg", detectedBy: "signature" });
    expect(detectFileType(jpeg(1, 1), "x.jpg").extensionMismatch).toBeUndefined();
    expect(detectFileType(gif(1, 1), "a.gif").format).toBe("gif");
    expect(detectFileType(webpVp8x(2, 2), "a.webp").format).toBe("webp");
    expect(detectFileType(bmp(2, 2), "a.bmp").format).toBe("bmp");
    expect(detectFileType(pdf(), "doc.pdf")).toMatchObject({ format: "pdf", category: "pdf", mime: "application/pdf" });
    expect(detectFileType(Buffer.from("{\\rtf1\\ansi hello}"), "a.rtf").format).toBe("rtf");
    const tar = Buffer.alloc(512);
    tar.write("ustar", 257, "latin1");
    expect(detectFileType(tar, "a.tar").format).toBe("tar");
    expect(detectFileType(Buffer.from([0x1f, 0x8b, 8, 0]), "a.gz").format).toBe("gzip");
  });

  it("refines a ZIP container by its extension and says so", () => {
    const z = zip({ "[Content_Types].xml": "<Types/>" });
    expect(detectFileType(z, "Report.DOCX")).toMatchObject({ format: "docx", category: "document", detectedBy: "signature+extension" });
    expect(detectFileType(z, "book.xlsx")).toMatchObject({ format: "xlsx", category: "spreadsheet" });
    expect(detectFileType(z, "deck.pptx")).toMatchObject({ format: "pptx", category: "presentation" });
    expect(detectFileType(z, "plain.zip")).toMatchObject({ format: "zip", category: "archive", detectedBy: "signature" });
  });

  it("trusts the bytes over a misleading extension and reports the mismatch", () => {
    const d = detectFileType(png(4, 4), "invoice.docx");
    expect(d.format).toBe("png");
    expect(d.extensionMismatch).toMatch(/named \.docx, but the bytes are PNG/);
  });

  it("names text formats by extension, and finds SVG, XML and JSON by content", () => {
    expect(detectFileType(Buffer.from("export const a = 1;\n"), "src/a.ts")).toMatchObject({ format: "typescript", category: "code", detectedBy: "extension" });
    expect(detectFileType(Buffer.from("extends Node\n"), "player.gd").format).toBe("gdscript");
    expect(detectFileType(Buffer.from("KEY=1\n"), ".env.local").format).toBe("dotenv");
    expect(detectFileType(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'), "noext")).toMatchObject({ format: "svg", detectedBy: "content" });
    expect(detectFileType(Buffer.from('<?xml version="1.0"?><root/>'), "noext").format).toBe("xml");
    expect(detectFileType(Buffer.from('{"a":1}'), "noext").format).toBe("json");
    expect(detectFileType(Buffer.from([0, 1, 2, 3, 0]), "blob")).toMatchObject({ format: "binary", category: "binary" });
  });

  it("extracts extensions from Windows and POSIX paths", () => {
    expect(extensionOf("C:\\a\\b\\File.TAR.GZ")).toBe("gz");
    expect(extensionOf("/x/.gitignore")).toBe("");
    expect(extensionOf("a/.env")).toBe("env");
  });
});

/* ---------- metadata ---------- */

describe("format metadata", () => {
  it("reads image dimensions from the header", () => {
    expect(imageDimensions(png(640, 480), "png")).toEqual({ width: 640, height: 480 });
    expect(imageDimensions(gif(16, 9), "gif")).toEqual({ width: 16, height: 9 });
    expect(imageDimensions(bmp(100, 50), "bmp")).toEqual({ width: 100, height: 50 });
    expect(imageDimensions(jpeg(1920, 1080), "jpeg")).toEqual({ width: 1920, height: 1080 });
    expect(imageDimensions(webpVp8x(3000, 2000), "webp")).toEqual({ width: 3000, height: 2000 });
    expect(imageDimensions(webpVp8l(31, 17), "webp")).toEqual({ width: 31, height: 17 });
    expect(imageDimensions(Buffer.from([0xff, 0xd8, 0x00]), "jpeg")).toBeNull();
  });

  it("reports PDF version, encryption and the end marker without promising page counts", () => {
    expect(pdfFacts(sample(pdf()))).toMatchObject({ pdfVersion: "1.7", encrypted: false, endsWithEOF: true });
    expect(pdfFacts(sample(pdf("/Encrypt 5 0 R ")))).toMatchObject({ encrypted: true });
    expect(String(pdfFacts(sample(pdf())).pageCount)).toMatch(/^unknown/);
  });

  it("counts ZIP entries from the central directory and notices a damaged archive", () => {
    expect(zipFacts(sample(zip({ a: "1", b: "2", c: "3" })))).toMatchObject({ entries: 3, zip64: false });
    const cut = zip({ a: "1" }).subarray(0, 20);
    expect(String(zipFacts(sample(cut)).entries)).toMatch(/^unknown/);
  });

  it("validates JSON and locates the first error", () => {
    expect(validateJson('{"a":1,"b":[1,2]}')).toEqual({ valid: true, topLevel: "object", keys: 2 });
    expect(validateJson("[1,2,3]")).toEqual({ valid: true, topLevel: "array", items: 3 });
    const bad = validateJson('{\n  "a": 1,\n  "b": ,\n}');
    expect(bad).toMatchObject({ valid: false, line: 3, column: 8 });
    expect(validateJson("﻿[true]")).toMatchObject({ valid: true });
  });

  it("locates errors exactly where JSON.parse rejects, and accepts what it accepts", () => {
    const cases = ['{"a":1}', "[1, 2, ]", '{"a" 1}', '"tab\there"', '"\\x"', '"\\u12G4"', "01", "-", "1e", "[1] x", "{", "", "  null  ", '[{"a":[1,{"b":"\\u00e9"}]}]', "tru", '{"a":1,}'];
    for (const c of cases) {
      let parses = true;
      try {
        JSON.parse(c);
      } catch {
        parses = false;
      }
      expect(jsonErrorOffset(c) === -1, c).toBe(parses);
    }
    expect(jsonErrorOffset("[1, 2, ]")).toBe(7);
    expect(jsonErrorOffset('{"a" 1}')).toBe(5);
    expect(jsonErrorOffset("[1] x")).toBe(4);
    expect(jsonErrorOffset("[".repeat(600))).toBeGreaterThanOrEqual(0); // bounded depth, no stack overflow
  });

  it("gives every handler a complete, honest capability declaration", () => {
    for (const h of allHandlers()) {
      expect(Object.keys(h.capabilities).sort()).toEqual(["convert", "edit", "read", "validate", "visualPreview"]);
      for (const c of Object.values(h.capabilities)) expect(c.note.length).toBeGreaterThan(5);
    }
    // Nothing that this build cannot do is declared available.
    expect(handlerFor({ format: "pdf", category: "pdf", mime: "", detectedBy: "signature" }).capabilities.edit.status).toBe("unavailable");
    expect(handlerFor({ format: "pdf", category: "pdf", mime: "", detectedBy: "signature" }).capabilities.visualPreview.status).toBe("unavailable");
    expect(handlerFor({ format: "tar", category: "archive", mime: "", detectedBy: "signature" }).capabilities.read.status).toBe("unavailable");
    expect(handlerFor({ format: "docx", category: "document", mime: "", detectedBy: "signature+extension" }).capabilities.edit.status).toBe("unavailable");
    expect(handlerFor({ format: "png", category: "image", mime: "", detectedBy: "signature" }).capabilities.read.status).toBe("unavailable");
    expect(handlerFor({ format: "typescript", category: "code", mime: "", detectedBy: "extension" }).capabilities.edit.status).toBe("available");
    expect(handlerFor({ format: "sqlite", category: "data", mime: "", detectedBy: "signature" }).id).toBe("binary");
  });
});

/* ---------- inspect_file end to end ---------- */

describe("inspect_file", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-files-"));
    fs.writeFileSync(path.join(dir, "photo.jpg"), jpeg(800, 600));
    fs.writeFileSync(path.join(dir, "report.docx"), zip({ "[Content_Types].xml": "<Types/>", "word/document.xml": "<w:document/>" }));
    fs.writeFileSync(path.join(dir, "bad.json"), '{"a": 1,,}');
    fs.writeFileSync(path.join(dir, "notes.txt"), "one\r\ntwo\r\n");
    fs.writeFileSync(path.join(dir, ".env"), "OPENAI_API_KEY=sk-secret\n");
    const big = Buffer.alloc(3 * 1024 * 1024, 0x61);
    pdf().copy(big, 0);
    Buffer.from("\n%%EOF\n").copy(big, big.length - 7);
    fs.writeFileSync(path.join(dir, "big.pdf"), big);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }));

  it("describes images, Office containers, JSON and text files", async () => {
    const img = await inspectFile(dir, "photo.jpg");
    expect(img).toMatchObject({ path: "photo.jpg", type: { format: "jpeg" }, handler: "raster-image", metadata: { width: 800, height: 600 } });
    expect(img.modified).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const docx = await inspectFile(dir, "report.docx");
    expect(docx).toMatchObject({ type: { format: "docx" }, handler: "office-openxml", metadata: { entries: 2 } });
    expect(docx.capabilities.read.status).toBe("available");
    expect(docx.capabilities.edit.status).toBe("unavailable");
    const json = await inspectFile(dir, "bad.json");
    expect(json.metadata.json).toMatchObject({ valid: false, line: 1 });
    expect(await inspectFile(dir, "notes.txt")).toMatchObject({ metadata: { encoding: "UTF-8", lines: 3, lineEndings: "CRLF" } });
  });

  it("reads only the start and end of a large file", async () => {
    const r = await inspectFile(dir, "big.pdf");
    expect(r.size).toBe(3 * 1024 * 1024);
    expect(r.metadata).toMatchObject({ pdfVersion: "1.7", endsWithEOF: true });
  });

  it("stays inside the workspace", async () => {
    await expect(inspectFile(dir, "../../etc/hosts")).rejects.toThrow();
  });

  function ctx() {
    const asked: ApprovalRequest[] = [];
    const broker: ApprovalBroker = new ApprovalBroker((req) => {
      asked.push(req);
      queueMicrotask(() => broker.respond({ id: req.id, approved: false }));
    });
    const c: ToolContext = {
      root: dir,
      mode: "plan",
      permissions: { readFiles: "allow", writeFiles: "ask", runCommands: "ask", git: "allow", mcpTools: "ask" },
      approvals: broker,
      log: new ToolLog(path.join(dir, ".logs")),
      mcp: {} as McpManager,
      signal: new AbortController().signal,
    };
    return { c, asked };
  }

  it("runs through the permission gate: allowed in Plan mode, asks for a credential file", async () => {
    const { c, asked } = ctx();
    const ok = await executeTool({ id: "1", name: "inspect_file", input: { path: "photo.jpg" } }, c, []);
    expect(ok.status).toBe("ok");
    expect(JSON.parse(ok.content).metadata).toEqual({ width: 800, height: 600 });
    expect(asked).toHaveLength(0);
    const secret = await executeTool({ id: "2", name: "inspect_file", input: { path: ".env" } }, c, []);
    expect(secret.status).toBe("denied");
    expect(asked).toHaveLength(1);
    expect(secret.permission?.rule).toBe("read:secret-file");
  });

  it("read_file points to inspect_file for a binary file", async () => {
    const { c } = ctx();
    const r = await executeTool({ id: "1", name: "read_file", input: { path: "photo.jpg" } }, c, []);
    expect(r.content).toMatch(/is a binary file .* Use inspect_file/);
  });
});
