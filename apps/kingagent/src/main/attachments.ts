/**
 * Main-process side of chat attachments: validates what the renderer sends, reads the files
 * mentioned with @ (inside the project only), lists project files for the @ picker and reads
 * custom slash commands. Nothing here trusts the renderer: sizes, counts, image bytes and
 * paths are all checked again.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  ATTACH_LIMITS,
  COMMAND_NAME,
  IMAGE_TYPES,
  parseCommandFile,
  rankPaths,
  sniffImageType,
  type CustomCommand,
  type ImageAttachment,
  type MentionedFile,
  type SendPayload,
  type TextAttachment,
} from "../shared/attachments";
import { resolveInWorkspace, toWorkspaceRelative } from "./pathGuard";
import { looksBinary, walkFiles } from "./workspace";
import { isSecretPath } from "./agent/permissionPolicy";

export class AttachmentError extends Error {}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, what: string, max: number): string => {
  if (typeof v !== "string") throw new AttachmentError(`Invalid ${what}.`);
  if (v.length > max) throw new AttachmentError(`The ${what} is too long.`);
  return v;
};
const list = (v: unknown, what: string, max: number): unknown[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new AttachmentError(`Invalid ${what}.`);
  if (v.length > max) throw new AttachmentError(`Too many ${what} (at most ${max}).`);
  return v;
};
const safeName = (v: unknown, what: string) => str(v, what, 200).replace(/[\u0000-\u001f"<>]/g, "_") || "attachment";
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const PREVIEW = /^data:image\/jpeg;base64,[A-Za-z0-9+/]*={0,2}$/;

/** Checks a send request from the renderer; returns a clean copy. */
export function validatePayload(raw: unknown): SendPayload {
  if (typeof raw === "string") return { text: str(raw, "message", 200_000) };
  if (!isObj(raw)) throw new AttachmentError("Invalid message.");
  const text = str(raw.text ?? "", "message", 200_000);
  const display = raw.display === undefined ? undefined : str(raw.display, "message", 20_000);
  const images: ImageAttachment[] = list(raw.images, "images", ATTACH_LIMITS.images).map((v) => {
    if (!isObj(v)) throw new AttachmentError("Invalid image.");
    const data = str(v.data, "image", Math.ceil((ATTACH_LIMITS.imageBytes * 4) / 3) + 4);
    if (!BASE64.test(data)) throw new AttachmentError("Invalid image data.");
    const bytes = Buffer.from(data, "base64");
    if (bytes.length > ATTACH_LIMITS.imageBytes) throw new AttachmentError("An image is larger than 5 MB.");
    const sniffed = sniffImageType(bytes);
    if (!sniffed) throw new AttachmentError("An attachment is not a PNG, JPEG, WebP or GIF image.");
    if (!(IMAGE_TYPES as readonly string[]).includes(String(v.mediaType)) || v.mediaType !== sniffed) {
      throw new AttachmentError("An image's type does not match its content.");
    }
    const preview = str(v.preview, "image preview", ATTACH_LIMITS.previewChars);
    if (!PREVIEW.test(preview)) throw new AttachmentError("Invalid image preview.");
    return { name: safeName(v.name, "image name"), mediaType: sniffed, data, preview };
  });
  let textChars = 0;
  const texts: TextAttachment[] = list(raw.texts, "pasted texts", ATTACH_LIMITS.texts).map((v) => {
    if (!isObj(v)) throw new AttachmentError("Invalid pasted text.");
    const t = str(v.text, "pasted text", ATTACH_LIMITS.textChars);
    textChars += t.length;
    if (textChars > ATTACH_LIMITS.textChars) throw new AttachmentError("The pasted texts are too long together.");
    return { name: safeName(v.name, "attachment name"), text: t };
  });
  const files = [...new Set(list(raw.files, "files", ATTACH_LIMITS.files).map((v) => str(v, "file path", 1000)))];
  if (!text.trim() && !images.length && !texts.length && !files.length) throw new AttachmentError("The message is empty.");
  return { text, ...(display !== undefined ? { display } : {}), images, texts, files };
}

/**
 * Reads the @-mentioned files for the model. Only files inside the project; credential files
 * and binary files are named but their content is not sent (the agent can still ask to read
 * them, which goes through the normal permission check).
 */
export async function readMentionedFiles(root: string, rels: string[]): Promise<MentionedFile[]> {
  const out: MentionedFile[] = [];
  let total = 0;
  for (const rel of rels) {
    let abs: string;
    try {
      abs = resolveInWorkspace(root, rel);
    } catch {
      out.push({ path: rel, note: "outside the project; not included" });
      continue;
    }
    const shown = toWorkspaceRelative(root, abs);
    if (isSecretPath(shown)) {
      out.push({ path: shown, note: "may contain credentials; not included (ask to read it if needed)" });
      continue;
    }
    try {
      const st = await fsp.stat(abs);
      if (!st.isFile()) {
        out.push({ path: shown, note: "not a file" });
        continue;
      }
      const room = Math.min(ATTACH_LIMITS.fileBytes, ATTACH_LIMITS.filesTotalBytes - total);
      if (room <= 0) {
        out.push({ path: shown, note: "not included: the attached files are already large; use read_file" });
        continue;
      }
      const handle = await fsp.open(abs, "r");
      let buf: Buffer;
      try {
        buf = Buffer.alloc(Math.min(st.size, room));
        await handle.read(buf, 0, buf.length, 0);
      } finally {
        await handle.close();
      }
      if (looksBinary(buf)) {
        out.push({ path: shown, note: `binary file (${st.size} bytes); not included` });
        continue;
      }
      total += buf.length;
      const cut = st.size > buf.length;
      // A cut may end inside a UTF-8 character; drop the broken tail.
      const content = buf.toString("utf8").replace(/�+$/, "");
      out.push({ path: shown, content, ...(cut ? { note: `first ${buf.length} of ${st.size} bytes; use read_file for the rest` } : {}) });
    } catch {
      out.push({ path: shown, note: "could not be read" });
    }
  }
  return out;
}

const FILE_LIST_LIMIT = 20_000;
const FILE_LIST_TTL_MS = 15_000;
let fileCache: { root: string; at: number; paths: string[] } | null = null;

/** Project files for the @ picker, ranked for `query` (the walk is cached for a few seconds). */
export async function findProjectFiles(root: string, query: string, limit = 50): Promise<string[]> {
  if (!fileCache || fileCache.root !== root || Date.now() - fileCache.at > FILE_LIST_TTL_MS) {
    const paths: string[] = [];
    for await (const abs of walkFiles(root, FILE_LIST_LIMIT)) paths.push(toWorkspaceRelative(root, abs));
    fileCache = { root, at: Date.now(), paths };
  }
  return rankPaths(fileCache.paths, query, limit);
}

const COMMAND_FILE_BYTES = 20_000;
export const PROJECT_COMMANDS_DIR = path.join(".kingagent", "commands");

function readCommandDir(dir: string, source: CustomCommand["source"]): CustomCommand[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: CustomCommand[] = [];
  for (const file of names.sort()) {
    if (!file.toLowerCase().endsWith(".md")) continue;
    const name = file.slice(0, -3).toLowerCase();
    if (!COMMAND_NAME.test(name)) continue;
    try {
      const full = path.join(dir, file);
      const st = fs.lstatSync(full);
      if (!st.isFile() || st.size > COMMAND_FILE_BYTES) continue; // no symlinks, no huge files
      out.push(parseCommandFile(name, fs.readFileSync(full, "utf8"), source));
    } catch {
      /* unreadable: skipped */
    }
  }
  return out;
}

/**
 * Custom slash commands: the project's `.kingagent/commands/*.md` first, then the user's own
 * folder. A project command with the same name wins. The body is sent as a prompt only when the
 * user runs the command, so a cloned project cannot run anything by itself.
 */
export function listCustomCommands(root: string | null, userDir: string): CustomCommand[] {
  const project = root ? readCommandDir(path.join(root, PROJECT_COMMANDS_DIR), "project") : [];
  const user = readCommandDir(userDir, "user").filter((u) => !project.some((p) => p.name === u.name));
  return [...project, ...user];
}
