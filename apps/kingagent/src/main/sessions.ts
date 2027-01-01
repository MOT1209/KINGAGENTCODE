import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { SessionMeta, SessionMode, SessionRecord } from "../shared/types";
import { normalizeSessionMode } from "../shared/modes";
import { writeJsonAtomic } from "./settings";

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * One JSON file per session under userData/sessions, plus a small `<id>.meta.json`
 * with the fields the session list needs. Listing reads only the meta files, so it
 * stays fast with many long transcripts; a missing or outdated meta file (older
 * sessions, or a crash between the two writes) is rebuilt from the session file.
 */
export class SessionStore {
  constructor(private readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true });
  }

  private file(id: string): string {
    if (!ID_RE.test(id)) throw new Error("Invalid session id.");
    return path.join(this.dir, `${id}.json`);
  }

  private metaFile(id: string): string {
    if (!ID_RE.test(id)) throw new Error("Invalid session id.");
    return path.join(this.dir, `${id}.meta.json`);
  }

  private writeMeta(record: SessionRecord): SessionMeta {
    const { id, title, projectPath, providerId, mode, createdAt, updatedAt } = record;
    const meta: SessionMeta = { id, title, projectPath, providerId, mode, createdAt, updatedAt };
    try {
      writeJsonAtomic(this.metaFile(id), meta);
    } catch {
      // The list falls back to the session file.
    }
    return meta;
  }

  /** Meta of one session: the meta file when it is at least as new as the session file, else rebuilt. */
  private meta(id: string): SessionMeta | null {
    try {
      const recordTime = fs.statSync(this.file(id)).mtimeMs;
      // Check the time and read the content through one open file, so both describe the same file.
      const fd = fs.openSync(this.metaFile(id), "r");
      let raw: string | undefined;
      try {
        if (fs.fstatSync(fd).mtimeMs >= recordTime) raw = fs.readFileSync(fd, "utf8");
      } finally {
        fs.closeSync(fd);
      }
      if (raw !== undefined) {
        const meta = JSON.parse(raw) as SessionMeta;
        if (meta && meta.id === id && typeof meta.projectPath === "string") return { ...meta, mode: normalizeSessionMode(meta.mode) };
      }
    } catch {
      // fall through to the session file
    }
    const rec = this.load(id);
    return rec ? this.writeMeta(rec) : null;
  }

  create(projectPath: string, providerId: string, mode: SessionMode): SessionRecord {
    const now = new Date().toISOString();
    const record: SessionRecord = {
      id: randomUUID(),
      title: "New session",
      projectPath,
      providerId,
      mode,
      createdAt: now,
      updatedAt: now,
      transcript: [],
      native: null,
    };
    this.save(record);
    return record;
  }

  save(record: SessionRecord): void {
    record.updatedAt = new Date().toISOString();
    writeJsonAtomic(this.file(record.id), record);
    this.writeMeta(record);
  }

  load(id: string): SessionRecord | null {
    try {
      const rec = JSON.parse(fs.readFileSync(this.file(id), "utf8")) as SessionRecord;
      // A session keeps its permissions across restarts: "build" (before 0.3.3) is "manual", which
      // asks exactly as "build" did; anything unknown is read-only plan, never a wider mode.
      rec.mode = normalizeSessionMode(rec.mode);
      return rec;
    } catch {
      return null;
    }
  }

  /** Conversations of a project whose title or messages contain `query`; tool output is not searched. */
  search(projectPath: string, query: string, limit = 50): Array<SessionMeta & { snippet?: string }> {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const out: Array<SessionMeta & { snippet?: string }> = [];
    for (const meta of this.list(projectPath)) {
      if (out.length >= limit) break;
      let snippet: string | undefined;
      for (const item of this.load(meta.id)?.transcript ?? []) {
        if (item.kind !== "user" && item.kind !== "assistant") continue;
        const at = item.text.toLowerCase().indexOf(needle);
        if (at < 0) continue;
        snippet = item.text.slice(Math.max(0, at - 40), at + needle.length + 60).replace(/\s+/g, " ").trim();
        break;
      }
      if (snippet !== undefined || meta.title.toLowerCase().includes(needle)) out.push({ ...meta, ...(snippet === undefined ? {} : { snippet }) });
    }
    return out;
  }

  delete(id: string): void {
    fs.rmSync(this.file(id), { force: true });
    fs.rmSync(this.metaFile(id), { force: true });
  }

  list(projectPath?: string): SessionMeta[] {
    const metas: SessionMeta[] = [];
    for (const name of fs.readdirSync(this.dir)) {
      if (!name.endsWith(".json") || name.endsWith(".meta.json")) continue;
      const id = name.slice(0, -5);
      if (!ID_RE.test(id)) continue;
      const meta = this.meta(id);
      if (!meta) continue;
      if (projectPath && meta.projectPath.toLowerCase() !== projectPath.toLowerCase()) continue;
      metas.push(meta);
    }
    return metas.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
}
