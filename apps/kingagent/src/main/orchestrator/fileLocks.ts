/**
 * FileLocks: exclusive write locks and shared read access per repository-relative path.
 *
 *  - one writer at a time, no readers while a writer holds the file, any number of readers
 *    otherwise (a writer must wait until the readers are gone);
 *  - a lock belongs to an agent and is released with it (`releaseAll`), so cancelling an
 *    agent never leaves orphaned locks;
 *  - a lock that has not been refreshed for `staleMs` can be taken over, so a crashed agent
 *    cannot block a file forever. Recovery after a restart simply drops every lock
 *    (`clear`): no agent survives a restart.
 *
 * Conflicts are reported, never silently resolved: `acquireWrite` returns the current holder.
 */

export interface LockHolder {
  agentId: string;
  taskId?: string;
  since: number;
  refreshedAt: number;
}

export type LockResult = { ok: true; tookOverStale?: LockHolder } | { ok: false; holder: LockHolder; reason: "write-locked" | "read-locked" };

export interface ConflictEvent {
  path: string;
  requester: string;
  holder: LockHolder;
}

const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "").toLowerCase();

export class FileLocks {
  private readonly writers = new Map<string, LockHolder>();
  private readonly readers = new Map<string, Map<string, LockHolder>>();
  private onConflict?: (e: ConflictEvent) => void;

  constructor(
    private readonly staleMs = 10 * 60_000,
    private readonly clock: () => number = Date.now,
  ) {}

  /** Called for every refused request, so the orchestrator is notified of overlaps. */
  setConflictListener(fn: (e: ConflictEvent) => void): void {
    this.onConflict = fn;
  }

  private isStale(h: LockHolder): boolean {
    return this.clock() - h.refreshedAt > this.staleMs;
  }

  acquireWrite(path: string, agentId: string, taskId?: string): LockResult {
    const key = norm(path);
    const now = this.clock();
    let tookOver: LockHolder | undefined;
    const w = this.writers.get(key);
    if (w && w.agentId !== agentId) {
      if (!this.isStale(w)) return this.refuse(key, agentId, w, "write-locked");
      tookOver = w;
      this.writers.delete(key);
    }
    const rs = this.readers.get(key);
    if (rs) {
      for (const [id, r] of [...rs]) {
        if (id !== agentId && this.isStale(r)) rs.delete(id);
      }
      const other = [...rs.entries()].find(([id]) => id !== agentId);
      if (other) return this.refuse(key, agentId, other[1], "read-locked");
    }
    const prev = this.writers.get(key);
    this.writers.set(key, { agentId, ...(taskId ? { taskId } : {}), since: prev?.since ?? now, refreshedAt: now });
    return tookOver ? { ok: true, tookOverStale: tookOver } : { ok: true };
  }

  acquireRead(path: string, agentId: string, taskId?: string): LockResult {
    const key = norm(path);
    const now = this.clock();
    const w = this.writers.get(key);
    if (w && w.agentId !== agentId) {
      if (!this.isStale(w)) return this.refuse(key, agentId, w, "write-locked");
      this.writers.delete(key);
    }
    let rs = this.readers.get(key);
    if (!rs) this.readers.set(key, (rs = new Map()));
    rs.set(agentId, { agentId, ...(taskId ? { taskId } : {}), since: rs.get(agentId)?.since ?? now, refreshedAt: now });
    return { ok: true };
  }

  private refuse(path: string, requester: string, holder: LockHolder, reason: "write-locked" | "read-locked"): LockResult {
    this.onConflict?.({ path, requester, holder });
    return { ok: false, holder, reason };
  }

  /** Keep an agent's locks alive (call while the agent is working). */
  heartbeat(agentId: string): void {
    const now = this.clock();
    for (const h of this.writers.values()) if (h.agentId === agentId) h.refreshedAt = now;
    for (const rs of this.readers.values()) {
      const h = rs.get(agentId);
      if (h) h.refreshedAt = now;
    }
  }

  release(path: string, agentId: string): boolean {
    const key = norm(path);
    let released = false;
    if (this.writers.get(key)?.agentId === agentId) {
      this.writers.delete(key);
      released = true;
    }
    const rs = this.readers.get(key);
    if (rs?.delete(agentId)) released = true;
    if (rs && rs.size === 0) this.readers.delete(key);
    return released;
  }

  /** Release every lock an agent holds. Returns the paths that were released. */
  releaseAll(agentId: string): string[] {
    const out: string[] = [];
    for (const [k, h] of [...this.writers]) {
      if (h.agentId === agentId) {
        this.writers.delete(k);
        out.push(k);
      }
    }
    for (const [k, rs] of [...this.readers]) {
      if (rs.delete(agentId)) out.push(k);
      if (rs.size === 0) this.readers.delete(k);
    }
    return out;
  }

  /** Drop locks nobody has refreshed within the stale window. Returns what was dropped. */
  recoverStale(): Array<{ path: string; holder: LockHolder }> {
    const out: Array<{ path: string; holder: LockHolder }> = [];
    for (const [k, h] of [...this.writers]) {
      if (this.isStale(h)) {
        this.writers.delete(k);
        out.push({ path: k, holder: h });
      }
    }
    for (const [k, rs] of [...this.readers]) {
      for (const [id, h] of [...rs]) {
        if (this.isStale(h)) {
          rs.delete(id);
          out.push({ path: k, holder: h });
        }
      }
      if (rs.size === 0) this.readers.delete(k);
    }
    return out;
  }

  /** After an application restart no agent is alive, so no lock is valid. */
  clear(): void {
    this.writers.clear();
    this.readers.clear();
  }

  holdersOf(path: string): { writer?: LockHolder; readers: LockHolder[] } {
    const key = norm(path);
    const writer = this.writers.get(key);
    return { ...(writer ? { writer } : {}), readers: [...(this.readers.get(key)?.values() ?? [])] };
  }

  heldBy(agentId: string): string[] {
    const out = new Set<string>();
    for (const [k, h] of this.writers) if (h.agentId === agentId) out.add(k);
    for (const [k, rs] of this.readers) if (rs.has(agentId)) out.add(k);
    return [...out];
  }
}
