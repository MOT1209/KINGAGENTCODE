/** create_document: a new Word or PDF file from structured text. */
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { DocBlock, DocumentModel } from "../../../shared/documents";
import { editDocx, editXlsx } from "../../documents/editOffice";
import { documentHtml, isRightToLeft, modelText } from "../../documents/html";
import { readPicture } from "../../documents/images";
import { createPresentation } from "../../documents/pptx";
import { createDocx } from "../../documents/writers";
import { tm } from "../../i18n";
import { assertWritable, resolveInWorkspace, toWorkspaceRelative } from "../../pathGuard";
import { writeTextAtomic } from "../../workspace";
import { defineTool, type BuiltinTool } from "../toolRegistry";

const text = z.string().max(20_000);
const block = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heading"), text, level: z.number().int().min(1).max(3).optional() }),
  z.object({ type: z.literal("paragraph"), text }),
  z.object({ type: z.literal("list"), items: z.array(text).max(500), ordered: z.boolean().optional() }),
  z.object({ type: z.literal("table"), rows: z.array(z.array(text).max(20)).min(1).max(2000) }),
  z.object({ type: z.literal("image"), path: z.string().min(1), alt: text.optional() }),
]);

const MAX_PICTURE = 5 * 1024 * 1024;

/** A picture of the project, read through the same guard as every other file. */
async function loadPicture(root: string, rel: string): Promise<string> {
  const abs = resolveInWorkspace(root, rel);
  const handle = await fs.open(abs, "r");
  try {
    if ((await handle.stat()).size > MAX_PICTURE) throw new Error(`${rel} is larger than 5 MB.`);
    const data = await handle.readFile();
    readPicture(data); // refuses anything but PNG and JPEG
    return data.toString("base64");
  } finally {
    await handle.close();
  }
}

async function toBlocks(blocks: Array<z.infer<typeof block>>, root: string): Promise<DocBlock[]> {
  const out: DocBlock[] = [];
  for (const b of blocks) out.push(b.type === "image" ? { kind: "image", alt: b.alt ?? b.path, pngBase64: await loadPicture(root, b.path) } : toBlock(b));
  return out;
}

const toBlock = (b: Exclude<z.infer<typeof block>, { type: "image" }>): DocBlock =>
  b.type === "heading" ? { kind: "heading", level: (b.level ?? 1) as 1 | 2 | 3, text: b.text }
  : b.type === "paragraph" ? { kind: "paragraph", text: b.text }
  : b.type === "list" ? { kind: "list", ordered: b.ordered === true, items: b.items }
  : { kind: "table", rows: b.rows };

const createDocumentTool = defineTool({
  access: "write",
  capability: { domain: "documents" },
  schema: z.object({ path: z.string().min(1), title: z.string().min(1).max(500), blocks: z.array(block).max(2000) }),
  spec: {
    name: "create_document",
    description:
      'Create a new Word (.docx), PDF (.pdf) or PowerPoint (.pptx) file: a title and blocks {"type":"heading","text","level":1-3}, {"type":"paragraph","text"}, {"type":"list","items":[],"ordered"} {"type":"table","rows":[[...]]} (first row is the header) or {"type":"image","path"} (a PNG or JPEG of the project). In a .pptx each heading starts a slide. Arabic documents are laid out right to left. Text is used as written (no Markdown). An existing file is never replaced. For Excel or charts use export_data.',
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "New file relative to the workspace root, ending in .docx, .pdf or .pptx." },
        title: { type: "string" },
        blocks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              type: { type: "string", enum: ["heading", "paragraph", "list", "table", "image"] },
              path: { type: "string" },
              alt: { type: "string" },
              text: { type: "string" },
              level: { type: "integer" },
              items: { type: "array", items: { type: "string" } },
              ordered: { type: "boolean" },
              rows: { type: "array", items: { type: "array", items: { type: "string" } } },
            },
            required: ["type"],
          },
        },
      },
      required: ["path", "title", "blocks"],
    },
    validatedLocally: true,
  },
  planRefusal: (input) => ({ kind: "write", tool: "create_document", path: input.path }),
  async run(input, ctx, h) {
    const abs = resolveInWorkspace(ctx.root, input.path);
    assertWritable(ctx.root, abs);
    const target = toWorkspaceRelative(ctx.root, abs);
    const pdf = /\.pdf$/i.test(target);
    const pptx = /\.pptx$/i.test(target);
    if (!pdf && !pptx && !/\.docx$/i.test(target)) return h.fail("path must end in .docx, .pdf or .pptx.");
    if (pdf && !ctx.renderPdf) return h.fail("PDF files cannot be created here; create a .docx instead.");
    const exists = `${target} already exists; create_document never replaces a file. Choose a new name.`;
    if ((await fs.readdir(path.dirname(abs)).catch((): string[] => [])).includes(path.basename(abs))) return h.fail(exists);
    const model: DocumentModel = { title: input.title, blocks: await toBlocks(input.blocks, ctx.root), pageNumbers: true };
    model.rtl = isRightToLeft(modelText(model));
    const preview = modelText(model).slice(0, 600);
    const g = await h.gate(
      { kind: "write", tool: "create_document", path: target },
      { kind: "write", title: tm("main.approval.createFile"), detail: `${tm("main.approval.createPath", { path: target })}\n\u2068${preview}\u2069` },
    );
    if (!g.ok) return h.deny(g.reason);
    const data = pdf ? await ctx.renderPdf!(documentHtml(model)) : pptx ? createPresentation(model) : createDocx(model);
    await ctx.recordWrite?.(abs, data);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, data, { flag: "wx" }).catch((err: NodeJS.ErrnoException) => {
      throw err.code === "EEXIST" ? new Error(exists) : err;
    });
    return h.ok(`Created ${target} (${data.length} bytes, ${model.blocks.length} blocks).`);
  },
});

const editDocumentTool = defineTool({
  access: "write",
  capability: { domain: "documents" },
  schema: z.object({
    path: z.string().min(1),
    replace: z.array(z.object({ find: z.string().min(1).max(5000), replace: text })).max(100).optional(),
    append: z.array(block).max(500).optional(),
    cells: z.array(z.object({ sheet: z.string().optional(), cell: z.string(), value: z.union([z.string().max(20_000), z.number(), z.boolean(), z.null()]) })).max(2000).optional(),
  }),
  spec: {
    name: "edit_document",
    description:
      'Change an existing Word or Excel file and keep its formatting. .docx: replace (exact text within a paragraph, also headers and footers) and append (heading, paragraph, list or table blocks at the end). .xlsx: cells [{"sheet","cell":"B2","value"}]; a value starting with = is a formula. Read the file first. The user may be asked; the change can be undone.',
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        replace: { type: "array", items: { type: "object", properties: { find: { type: "string" }, replace: { type: "string" } }, required: ["find", "replace"] } },
        append: { type: "array", items: { type: "object" } },
        cells: { type: "array", items: { type: "object", properties: { sheet: { type: "string" }, cell: { type: "string" }, value: {} }, required: ["cell", "value"] } },
      },
      required: ["path"],
    },
    validatedLocally: true,
  },
  planRefusal: (input) => ({ kind: "write", tool: "edit_document", path: input.path }),
  async run(input, ctx, h) {
    const abs = resolveInWorkspace(ctx.root, input.path);
    assertWritable(ctx.root, abs);
    const target = toWorkspaceRelative(ctx.root, abs);
    const word = /\.docx$/i.test(target);
    if (!word && !/\.xlsx$/i.test(target)) return h.fail("edit_document changes .docx and .xlsx files.");
    if (word ? input.cells : input.replace || input.append) return h.fail(word ? "cells are for .xlsx files." : "replace and append are for .docx files.");
    if (!input.replace?.length && !input.append?.length && !input.cells?.length) return h.fail("Nothing to change.");
    const before = await fs.readFile(abs);
    let after: Uint8Array;
    let done: string;
    if (word) {
      const append = input.append?.length ? { title: " ", blocks: await toBlocks(input.append, ctx.root) } as DocumentModel : undefined;
      if (append) {
        if (append.blocks.some((b) => b.kind === "image" || b.kind === "list")) return h.fail("append takes headings, paragraphs and tables.");
        append.rtl = isRightToLeft(modelText(append));
      }
      const r = editDocx(before, input.replace ?? [], append);
      const missing = (input.replace ?? []).filter((_, i) => !r.counts[i]).map((x) => x.find);
      if (missing.length) return h.fail(`Text not found (it must be inside one paragraph): ${missing.join(" | ")}. Nothing was changed.`);
      after = r.data;
      done = `${r.counts.reduce((a, b) => a + b, 0)} replacement(s), ${append?.blocks.length ?? 0} block(s) added`;
    } else {
      after = editXlsx(before, input.cells!);
      done = `${input.cells!.length} cell(s) set`;
    }
    const summary = [
      ...(input.replace ?? []).map((r) => `- ${r.find}\n+ ${r.replace}`),
      ...(input.cells ?? []).map((c) => `${c.sheet ? `${c.sheet}!` : ""}${c.cell} = ${String(c.value)}`),
      ...(input.append?.length ? [`+ ${input.append.length} block(s)`] : []),
    ].join("\n").slice(0, 1500);
    const g = await h.gate(
      { kind: "write", tool: "edit_document", path: target },
      { kind: "write", title: tm("main.approval.editFile"), detail: `${tm("main.approval.modifyPath", { path: target })}\n\u2068${summary}\u2069` },
    );
    if (!g.ok) return h.deny(g.reason);
    if (!before.equals(await fs.readFile(abs))) return h.fail("The file changed while waiting for approval; nothing was written.");
    await ctx.recordWrite?.(abs, after);
    await writeTextAtomic(abs, after);
    return h.ok(`Edited ${target}: ${done}.`);
  },
});

export const DOCUMENT_TOOLS: BuiltinTool[] = [createDocumentTool, editDocumentTool];
