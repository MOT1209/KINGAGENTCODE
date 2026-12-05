import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { SessionMeta, SessionMode, SessionRecord } from "../shared/types";
import { writeJsonAtomic } from "./settings";

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** One JSON file per session under userData/sessions. */
export class SessionStore {
  constructor(private readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true });
  }

  private file(id: string): string {
    if (!ID_RE.test(id)) throw new Error("Invalid session id.");
    return path.join(this.dir, `${id}.json`);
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
  }

  load(id: string): SessionRecord | null {
    try {
      return JSON.parse(fs.readFileSync(this.file(id), "utf8")) as SessionRecord;
    } catch {
      return null;
    }
  }

  delete(id: string): void {
    fs.rmSync(this.file(id), { force: true });
  }

  list(projectPath?: string): SessionMeta[] {
    const metas: SessionMeta[] = [];
    for (const name of fs.readdirSync(this.dir)) {
      if (!name.endsWith(".json")) continue;
      const rec = this.load(name.slice(0, -5));
      if (!rec) continue;
      if (projectPath && rec.projectPath.toLowerCase() !== projectPath.toLowerCase()) continue;
      const { transcript: _t, native: _n, ...meta } = rec;
      metas.push(meta);
    }
    return metas.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
}
