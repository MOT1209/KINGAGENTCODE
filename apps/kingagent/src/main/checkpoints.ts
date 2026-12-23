/**
 * What a turn's files looked like before the agent changed them, so the user can undo the turn.
 * Only KingAgent's own write tools are covered; a command the agent ran can change files too,
 * and those changes are not recorded here.
 *
 * userData/checkpoints/<session>/<checkpoint>/manifest.json, plus one file per saved original.
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { canonicalize, resolveInWorkspace, toWorkspaceRelative } from "./pathGuard";
import { writeJsonAtomic } from "./settings";
import { writeTextAtomic } from "./workspace";

/** Older checkpoints of a session are deleted. */
export const KEEP_CHECKPOINTS = 50;

interface SavedFile {
  /** Workspace-relative path. */
  path: string;
  /** File name of the saved original; null when the turn created the file. */
  original: string | null;
  /** SHA-256 of what the agent wrote last. */
  written: string;
  /** Someone else changed the file between two writes of this turn: undoing would lose that. */
  mixed?: true;
}
interface Manifest {
  files: SavedFile[];
}
export interface UndoResult {
  restored: string[];
  /** Files changed since by someone else; left as they are. */
  changed: string[];
}

/** Collects one turn's changes. `id` is set once there is something to undo. */
export interface TurnRecorder {
  readonly id: string | undefined;
  /** Call right before writing `content` to `abs`. If saving the original fails, do not write. */
  record(abs: string, content: string | Uint8Array): Promise<void>;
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
    return {
      get id() {
        return id;
      },
      record: async (abs, content) => {
        const current = await readBytes(abs);
        const rel = toWorkspaceRelative(root, canonicalize(abs));
        const known = manifest.files.find((f) => f.path === rel);
        if (known) {
          if (current === null || sha(current) !== known.written) known.mixed = true;
          known.written = sha(content);
        } else {
          id ??= this.newId();
          const folder = this.folder(sessionId, id);
          await fs.promises.mkdir(folder, { recursive: true });
          const original = current === null ? null : `${manifest.files.length}.bin`;
          if (original) await fs.promises.writeFile(path.join(folder, original), current!);
          manifest.files.push({ path: rel, original, written: sha(content) });
        }
        writeJsonAtomic(path.join(this.folder(sessionId, id!), "manifest.json"), manifest);
        if (manifest.files.length === 1 && !known) this.prune(sessionId);
      },
    };
  }

  /**
   * Put a turn's files back. If any was changed since, nothing happens and `changed` names
   * them, unless `skipChanged` says to restore the others.
   */
  async undo(sessionId: string, id: string, root: string, skipChanged = false): Promise<UndoResult> {
    const folder = this.folder(sessionId, id);
    const { files } = JSON.parse(await fs.promises.readFile(path.join(folder, "manifest.json"), "utf8")) as Manifest;
    const changed: string[] = [];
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
      if (current === undefined || (!back && (f.mixed || current === null || sha(current) !== f.written))) changed.push(f.path);
      else todo.push({ rel: f.path, abs, original });
    }
    if (changed.length && !skipChanged) return { restored: [], changed };
    for (const t of todo) {
      if (t.original === null) await fs.promises.rm(t.abs, { force: true });
      else await writeTextAtomic(t.abs, t.original);
    }
    await fs.promises.rm(folder, { recursive: true, force: true });
    return { restored: todo.map((t) => t.rel), changed };
  }

  private prune(sessionId: string): void {
    const ids = fs.readdirSync(this.folder(sessionId)).filter((n) => CHECKPOINT_ID.test(n)).sort();
    for (const old of ids.slice(0, -KEEP_CHECKPOINTS)) fs.rmSync(this.folder(sessionId, old), { recursive: true, force: true });
  }

  deleteSession(sessionId: string): void {
    fs.rmSync(this.folder(sessionId), { recursive: true, force: true });
  }
}
