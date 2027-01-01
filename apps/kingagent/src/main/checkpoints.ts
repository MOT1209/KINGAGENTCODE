/**
 * What a turn's files looked like before the agent changed them, so the user can undo the turn.
 * Covered: KingAgent's write tools, and the commands it runs in projects small enough to copy
 * first (ignored folders such as node_modules are left out; background commands too).
 *
 * userData/checkpoints/<session>/<checkpoint>/manifest.json, plus one file per saved original.
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { canonicalize, resolveInWorkspace, toWorkspaceRelative } from "./pathGuard";
import { writeJsonAtomic } from "./settings";
import { walkFiles, writeTextAtomic } from "./workspace";

/** Older checkpoints of a session are deleted. */
export const KEEP_CHECKPOINTS = 50;
/** A larger project is not copied before a command, so its changes cannot be undone. */
export const SNAPSHOT_MAX_FILES = 3_000;
export const SNAPSHOT_MAX_BYTES = 30 * 1024 * 1024;

interface SavedFile {
  /** Workspace-relative path. */
  path: string;
  /** File name of the saved original; null when the turn created the file. */
  original: string | null;
  /** SHA-256 of what the agent wrote last; null when a command deleted the file. */
  written: string | null;
  /** Someone else changed the file between two writes of this turn: undoing would lose that. */
  mixed?: true;
  /** A command changed it. What the user wrote while it ran looks the same, so ask first. */
  command?: true;
}
interface Manifest {
  files: SavedFile[];
}
export interface UndoResult {
  restored: string[];
  /** Files changed since by someone else; left as they are. */
  changed: string[];
  /** Files a command changed: nothing was done; the user says whether to put them back. */
  byCommand?: string[];
  /** Command changes left as they are, as the user chose. */
  kept?: string[];
}
/** What to do with files a command changed. */
export type CommandFiles = "restore" | "keep";

/** Collects one turn's changes. `id` is set once there is something to undo. */
export interface TurnRecorder {
  readonly id: string | undefined;
  /** Call right before writing `content` to `abs`. If saving the original fails, do not write. */
  record(abs: string, content: string | Uint8Array): Promise<void>;
  /** Call before a command that may change files; call the result after it. Null: the project is too large. */
  watch(): Promise<(() => Promise<void>) | null>;
  /** Workspace-relative paths recorded so far. */
  readonly files: string[];
}

const SESSION_ID = /^[0-9a-f-]{36}$/;
const CHECKPOINT_ID = /^\d{15}-[0-9a-f]{8}$/;
const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

async function readBytes(abs: string): Promise<Buffer | null> {
  try {
    return await fs.promises.readFile(abs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Contents of the project's files (without dependency and build folders), or null when too large. */
async function snapshot(root: string): Promise<Map<string, Buffer> | null> {
  const out = new Map<string, Buffer>();
  let bytes = 0;
  for await (const abs of walkFiles(root, SNAPSHOT_MAX_FILES + 1)) {
    const data = await readBytes(abs).catch(() => null);
    if (!data) continue;
    bytes += data.length;
    if (out.size >= SNAPSHOT_MAX_FILES || bytes > SNAPSHOT_MAX_BYTES) return null;
    out.set(toWorkspaceRelative(root, abs), data);
  }
  return out;
}

export class CheckpointStore {
  private lastTime = 0;

  constructor(private readonly dir: string) {}

  private folder(sessionId: string, id = ""): string {
    if (!SESSION_ID.test(sessionId) || (id && !CHECKPOINT_ID.test(id))) throw new Error("Invalid checkpoint id.");
    return path.join(this.dir, sessionId, id);
  }

  /** Ids sort by age, also within one millisecond. */
  private newId(): string {
    this.lastTime = Math.max(Date.now(), this.lastTime + 1);
    return `${String(this.lastTime).padStart(15, "0")}-${randomUUID().slice(0, 8)}`;
  }

  turn(sessionId: string, root: string): TurnRecorder {
    const manifest: Manifest = { files: [] };
    let id: string | undefined;
    /** `before` is the file as it was, `after` what it is now or is about to become. */
    const add = async (rel: string, before: Buffer | null, after: string | Uint8Array | null, command = false) => {
      const known = manifest.files.find((f) => f.path === rel);
      const written = after === null ? null : sha(after);
      if (known) {
        if ((before === null ? null : sha(before)) !== known.written) known.mixed = true;
        known.written = written;
        if (command) known.command = true;
      } else {
        id ??= this.newId();
        const folder = this.folder(sessionId, id);
        await fs.promises.mkdir(folder, { recursive: true });
        const original = before === null ? null : `${manifest.files.length}.bin`;
        if (original) await fs.promises.writeFile(path.join(folder, original), before!);
        manifest.files.push({ path: rel, original, written, ...(command ? { command } : {}) });
      }
      writeJsonAtomic(path.join(this.folder(sessionId, id!), "manifest.json"), manifest);
      if (manifest.files.length === 1 && !known) this.prune(sessionId);
    };
    return {
      get id() {
        return id;
      },
      get files() {
        return manifest.files.map((f) => f.path);
      },
      record: async (abs, content) => add(toWorkspaceRelative(root, canonicalize(abs)), await readBytes(abs), content),
      watch: async () => {
        const before = await snapshot(root);
        if (!before) return null;
        return async () => {
          const after = await snapshot(root);
          if (!after) return;
          for (const rel of new Set([...before.keys(), ...after.keys()])) {
            const was = before.get(rel) ?? null;
            const is = after.get(rel) ?? null;
            if (was && is ? was.equals(is) : was === is) continue;
            await add(rel, was, is, true);
          }
        };
      },
    };
  }

  /**
   * Put a turn's files back. If any was changed since, nothing happens and `changed` names
   * them, unless `skipChanged` says to restore the others. Files a command changed are named
   * in `byCommand` until `commands` says what to do with them. Files left as they are stay
   * in the checkpoint, so they can still be undone.
   */
  async undo(sessionId: string, id: string, root: string, skipChanged = false, commands?: CommandFiles): Promise<UndoResult> {
    const folder = this.folder(sessionId, id);
    const { files } = JSON.parse(await fs.promises.readFile(path.join(folder, "manifest.json"), "utf8")) as Manifest;
    const changed: string[] = [];
    const byCommand: string[] = [];
    const kept: string[] = [];
    const todo: Array<{ rel: string; abs: string; original: Buffer | null }> = [];
    for (const f of files) {
      const original = f.original === null ? null : await fs.promises.readFile(path.join(folder, f.original));
      let abs: string;
      try {
        abs = resolveInWorkspace(root, f.path);
      } catch {
        changed.push(f.path); // now leads out of the project
        continue;
      }
      const current = toWorkspaceRelative(root, abs) === f.path ? await readBytes(abs) : undefined;
      const back = current === null ? original === null : current !== undefined && original !== null && current.equals(original);
      const untouched = current !== undefined && (current === null ? f.written === null : sha(current) === f.written);
      if (current === undefined || (!back && (f.mixed || !untouched))) changed.push(f.path);
      else if (!back && f.command && commands === "keep") kept.push(f.path);
      else if (!back && f.command && !commands) byCommand.push(f.path);
      else todo.push({ rel: f.path, abs, original });
    }
    if ((changed.length && !skipChanged) || byCommand.length) return { restored: [], changed, ...(byCommand.length ? { byCommand } : {}) };
    for (const t of todo) {
      if (t.original === null) await fs.promises.rm(t.abs, { force: true });
      else await writeTextAtomic(t.abs, t.original);
    }
    const left = new Set([...changed, ...kept]);
    if (left.size) writeJsonAtomic(path.join(folder, "manifest.json"), { files: files.filter((f) => left.has(f.path)) });
    else await fs.promises.rm(folder, { recursive: true, force: true });
    return { restored: todo.map((t) => t.rel), changed, ...(kept.length ? { kept } : {}) };
  }

  private prune(sessionId: string): void {
    const ids = fs.readdirSync(this.folder(sessionId)).filter((n) => CHECKPOINT_ID.test(n)).sort();
    for (const old of ids.slice(0, -KEEP_CHECKPOINTS)) fs.rmSync(this.folder(sessionId, old), { recursive: true, force: true });
  }

  deleteSession(sessionId: string): void {
    fs.rmSync(this.folder(sessionId), { recursive: true, force: true });
  }
}
