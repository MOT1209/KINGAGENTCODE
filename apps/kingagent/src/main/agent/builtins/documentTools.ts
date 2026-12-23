/** create_document: a new Word or PDF file from structured text. */
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { DocBlock, DocumentModel } from "../../../shared/documents";
import { documentHtml, isRightToLeft, modelText } from "../../documents/html";
import { createDocx } from "../../documents/writers";
import { tm } from "../../i18n";
import { assertWritable, resolveInWorkspace, toWorkspaceRelative } from "../../pathGuard";
import { defineTool, type BuiltinTool } from "../toolRegistry";

const text = z.string().max(20_000);
const block = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heading"), text, level: z.number().int().min(1).max(3).optional() }),
  z.object({ type: z.literal("paragraph"), text }),
  z.object({ type: z.literal("list"), items: z.array(text).max(500), ordered: z.boolean().optional() }),
  z.object({ type: z.literal("table"), rows: z.array(z.array(text).max(20)).min(1).max(2000) }),
]);

const toBlock = (b: z.infer<typeof block>): DocBlock =>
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
      'Create a new Word (.docx) or PDF (.pdf) file: a title and blocks {"type":"heading","text","level":1-3}, {"type":"paragraph","text"}, {"type":"list","items":[],"ordered"} or {"type":"table","rows":[[...]]} (first row is the header). Arabic documents are laid out right to left. Text is used as written (no Markdown). An existing file is never replaced. For Excel or charts use export_data.',
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "New file relative to the workspace root, ending in .docx or .pdf." },
        title: { type: "string" },
        blocks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              type: { type: "string", enum: ["heading", "paragraph", "list", "table"] },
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
    if (!pdf && !/\.docx$/i.test(target)) return h.fail("path must end in .docx or .pdf.");
    if (pdf && !ctx.renderPdf) return h.fail("PDF files cannot be created here; create a .docx instead.");
    const exists = `${target} already exists; create_document never replaces a file. Choose a new name.`;
    if ((await fs.readdir(path.dirname(abs)).catch((): string[] => [])).includes(path.basename(abs))) return h.fail(exists);
    const model: DocumentModel = { title: input.title, blocks: input.blocks.map(toBlock), pageNumbers: true };
    model.rtl = isRightToLeft(modelText(model));
    const preview = modelText(model).slice(0, 600);
    const g = await h.gate(
      { kind: "write", tool: "create_document", path: target },
      { kind: "write", title: tm("main.approval.createFile"), detail: `${tm("main.approval.createPath", { path: target })}\n\u2068${preview}\u2069` },
    );
    if (!g.ok) return h.deny(g.reason);
    const data = pdf ? await ctx.renderPdf!(documentHtml(model)) : createDocx(model);
    await ctx.recordWrite?.(abs, data);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, data, { flag: "wx" }).catch((err: NodeJS.ErrnoException) => {
      throw err.code === "EEXIST" ? new Error(exists) : err;
    });
    return h.ok(`Created ${target} (${data.length} bytes, ${model.blocks.length} blocks).`);
  },
});

export const DOCUMENT_TOOLS: BuiltinTool[] = [createDocumentTool];
