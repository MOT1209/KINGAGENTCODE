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
  conversationText,
  parseCommandFile,
  parseProjectConfig,
  scriptPrompt,
  parseSkillFile,
  rankPaths,
  sniffImageType,
  type CustomCommand,
  type LoadedSkill,
  type SkillInfo,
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
  const skills = [...new Set(list(raw.skills, "skills", ATTACH_LIMITS.skills).map((v) => str(v, "skill name", 64)))];
  for (const k of skills) if (!COMMAND_NAME.test(k)) throw new AttachmentError("Invalid skill name.");
  const conversations = [...new Set(list(raw.conversations, "conversations", ATTACH_LIMITS.conversations).map((v) => str(v, "conversation id", 100)))];
  for (const c of conversations) if (!/^[\w-]{1,100}$/.test(c)) throw new AttachmentError("Invalid conversation id.");
  if (!text.trim() && !images.length && !texts.length && !files.length) throw new AttachmentError("The message is empty.");
  return { text, ...(display !== undefined ? { display } : {}), images, texts, files, skills, conversations };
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
      // Open first and check the open file (not the path), so the file cannot be swapped
      // between the check and the read. O_NONBLOCK: opening a FIFO must not hang.
      const handle = await fsp.open(abs, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
      let buf: Buffer;
      let size: number;
      try {
        const st = await handle.stat();
        if (!st.isFile()) {
          out.push({ path: shown, note: "not a file" });
          continue;
        }
        size = st.size;
        const room = Math.min(ATTACH_LIMITS.fileBytes, ATTACH_LIMITS.filesTotalBytes - total);
        if (room <= 0) {
          out.push({ path: shown, note: "not included: the attached files are already large; use read_file" });
          continue;
        }
        buf = Buffer.alloc(Math.min(size, room));
        const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
        buf = buf.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
      if (looksBinary(buf)) {
        out.push({ path: shown, note: `binary file (${size} bytes); not included` });
        continue;
      }
      total += buf.length;
      const cut = size > buf.length;
      // A cut may end inside a UTF-8 character; drop the broken tail.
      const content = buf.toString("utf8").replace(/\uFFFD+$/, "");
      out.push({ path: shown, content, ...(cut ? { note: `first ${buf.length} of ${size} bytes; use read_file for the rest` } : {}) });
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

/**
 * A command file's text, or null for a symlink, a non-file or a file over the size limit.
 * The checks are made on the open file, so it cannot be swapped between check and read
 * (O_NOFOLLOW refuses symlinks where the OS has it; elsewhere the lstat after opening does).
 */
function readCommandFile(full: string, maxBytes = COMMAND_FILE_BYTES): string | null {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  const fd = fs.openSync(full, flags);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes || fs.lstatSync(full).isSymbolicLink()) return null;
    const buf = Buffer.alloc(st.size);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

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
      const text = readCommandFile(path.join(dir, file));
      if (text !== null) out.push(parseCommandFile(name, text, source));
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
  const taken = new Set([...project, ...user].map((c) => c.name));
  const scripts = root
    ? Object.entries(readProjectConfig(root).scripts)
        .filter(([name]) => !taken.has(name))
        .map(([name, cmd]): CustomCommand => ({ name, description: cmd, body: scriptPrompt(name, cmd), source: "script" }))
    : [];
  return [...project, ...user, ...scripts];
}

export const PROJECT_CONFIG_FILE = "kingagent.json";

/** The project's kingagent.json (scripts), read through the open file; empty when missing or invalid. */
export function readProjectConfig(root: string): ReturnType<typeof parseProjectConfig> {
  try {
    const text = readCommandFile(path.join(root, PROJECT_CONFIG_FILE), 64_000);
    return parseProjectConfig(text ?? "");
  } catch {
    return { scripts: {} };
  }
}

/** Skill folders: the project's own and Claude-compatible ones, then the user's, then bundled. */
export function skillDirs(root: string | null, userDir: string, bundledDir?: string): Array<{ dir: string; source: SkillInfo["source"] }> {
  return [
    ...(root ? [path.join(root, ".kingagent", "skills"), path.join(root, ".claude", "skills")].map((dir) => ({ dir, source: "project" as const })) : []),
    { dir: userDir, source: "user" as const },
    ...(bundledDir ? [{ dir: bundledDir, source: "bundled" as const }] : []),
  ];
}

interface FoundSkill extends SkillInfo {
  dir: string;
  body: string;
}

function readSkills(root: string | null, userDir: string, bundledDir?: string): FoundSkill[] {
  const out: FoundSkill[] = [];
  for (const { dir, source } of skillDirs(root, userDir, bundledDir)) {
    let names: string[];
    try {
      names = fs.readdirSync(dir).sort();
    } catch {
      continue;
    }
    for (const folder of names) {
      if (!COMMAND_NAME.test(folder.toLowerCase())) continue;
      try {
        const skillDir = path.join(dir, folder);
        if (fs.lstatSync(skillDir).isSymbolicLink()) continue;
        const text = readCommandFile(path.join(skillDir, "SKILL.md"), ATTACH_LIMITS.skillBytes);
        if (text === null) continue;
        const parsed = parseSkillFile(folder.toLowerCase(), text);
        const name = COMMAND_NAME.test(parsed.name) ? parsed.name : folder.toLowerCase();
        if (out.some((s) => s.name === name)) continue; // the first folder wins (project before user)
        out.push({ name, description: parsed.description, source, dir: skillDir, body: parsed.body });
      } catch {
        /* missing or unreadable SKILL.md: not a skill */
      }
    }
  }
  return out;
}

/** Skills for the $ menu (no bodies). */
export function listSkills(root: string | null, userDir: string, bundledDir?: string): SkillInfo[] {
  return readSkills(root, userDir, bundledDir).map(({ name, description, source }) => ({ name, description, source }));
}

/** The chosen skills' instructions, read again at send time. Unknown names are skipped. */
export function loadSkills(root: string | null, userDir: string, names: string[], bundledDir?: string): LoadedSkill[] {
  const all = readSkills(root, userDir, bundledDir);
  return names.flatMap((n) => {
    const k = all.find((s) => s.name === n);
    return k ? [{ name: k.name, dir: root ? toWorkspaceRelativeOrAbsolute(root, k.dir) : k.dir, body: k.body }] : [];
  });
}

function toWorkspaceRelativeOrAbsolute(root: string, abs: string): string {
  const rel = path.relative(root, abs);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.split(path.sep).join("/") : abs;
}

/**
 * Earlier conversations referenced with #: only sessions of the same project, never the
 * session the message goes to; unknown ids are skipped.
 */
export function loadConversations(
  load: (id: string) => { id: string; title: string; projectPath: string; transcript: Array<{ kind: string; text?: string }> } | null,
  root: string | null,
  ids: string[],
  currentId: string,
): Array<{ id: string; title: string; text: string }> {
  if (!root) return [];
  return ids.flatMap((cid) => {
    if (cid === currentId) return [];
    const rec = load(cid);
    if (!rec || path.resolve(rec.projectPath) !== path.resolve(root)) return [];
    return [{ id: rec.id, title: rec.title, text: conversationText(rec.transcript) }];
  });
}
