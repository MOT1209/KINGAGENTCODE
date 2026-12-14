/**
 * Agent workspaces: one git worktree and one temporary branch per agent.
 *
 * Why worktrees: each agent gets a real, separate working directory of the same
 * repository, so concurrent agents never touch the same files; the user's own working
 * tree is never modified; and the agent's work is an ordinary branch that the main
 * orchestrator can inspect (diff), test and merge — or throw away.
 *
 * Worktrees live outside the project (`<baseDir>/<runId>/<agentKey>`), branches are named
 * `kingagent/<runId>/<agentKey>`. All git calls use the hardened `runGit` (hooks off).
 * Risky repository config is refused at create AND again before every git call that reads the
 * agent's files (add/diff/status/commit): an agent with a shell can write the shared .git/config
 * or its worktree's config.worktree, and a filter or diff driver there would make git run it. Uncommitted changes in the user's tree are NOT copied:
 * the worktree starts from a commit (HEAD by default).
 */
import fs from "node:fs";
import path from "node:path";
import { riskyRepoConfig, runGit } from "../git";

export class WorktreeError extends Error {}

export interface AgentWorkspace {
  agentKey: string;
  path: string;
  branch: string;
  baseCommit: string;
}

const SAFE = /^[A-Za-z0-9._-]{1,64}$/;

export class WorktreeManager {
  /**
   * `git worktree add/remove/prune` mutate the shared `.git` metadata and take
   * locks; running them concurrently for parallel agents can fail one agent with
   * a lock error (seen on Windows CI: the second of two agents never started).
   * Serialize the mutating operations per repository; reads stay parallel.
   */
  private mutationQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly repoRoot: string,
    private readonly baseDir: string,
  ) {}

  private serialize<T>(op: () => Promise<T>): Promise<T> {
    const run = this.mutationQueue.then(op, op);
    this.mutationQueue = run.catch(() => undefined);
    return run;
  }

  private branchFor(runId: string, key: string) {
    return `kingagent/${runId}/${key}`;
  }

  private check(runId: string, key: string) {
    if (!SAFE.test(runId) || !SAFE.test(key)) throw new WorktreeError("Invalid run or agent id.");
  }

  create(runId: string, agentKey: string, base = "HEAD"): Promise<AgentWorkspace> {
    return this.serialize(() => this.createLocked(runId, agentKey, base));
  }

  private async createLocked(runId: string, agentKey: string, base: string): Promise<AgentWorkspace> {
    this.check(runId, agentKey);
    const risky = await riskyRepoConfig(this.repoRoot);
    if (risky.length) throw new WorktreeError(`The repository config can run programs (${risky.join(", ")}); refusing to create agent workspaces.`);
    const rev = await runGit(this.repoRoot, ["rev-parse", "--verify", `${base}^{commit}`]);
    if (rev.code !== 0) throw new WorktreeError(`Cannot resolve ${base}: ${rev.stderr.trim()}`);
    const baseCommit = rev.stdout.trim();
    const dir = path.join(this.baseDir, runId, agentKey);
    const branch = this.branchFor(runId, agentKey);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const add = await runGit(this.repoRoot, ["worktree", "add", "-b", branch, dir, baseCommit], { timeoutMs: 120_000 });
    if (add.code !== 0) throw new WorktreeError(`git worktree add failed: ${add.stderr.trim()}`);
    return { agentKey, path: dir, branch, baseCommit };
  }

  /** Remove the worktree; the branch is kept unless `deleteBranch` (after a successful merge or a discard). */
  remove(runId: string, agentKey: string, deleteBranch = false): Promise<void> {
    return this.serialize(() => this.removeLocked(runId, agentKey, deleteBranch));
  }

  private async removeLocked(runId: string, agentKey: string, deleteBranch: boolean): Promise<void> {
    this.check(runId, agentKey);
    const dir = path.join(this.baseDir, runId, agentKey);
    await runGit(this.repoRoot, ["worktree", "remove", "--force", dir]);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    await runGit(this.repoRoot, ["worktree", "prune"]);
    if (deleteBranch) await runGit(this.repoRoot, ["branch", "-D", this.branchFor(runId, agentKey)]);
  }

  /** Refuse when the shared config or this worktree's own config would make git run a program. */
  private async assertSafe(dir: string): Promise<void> {
    const keys = new Set(await riskyRepoConfig(this.repoRoot));
    if (dir !== this.repoRoot && fs.existsSync(dir)) for (const k of await riskyRepoConfig(dir)) keys.add(k);
    if (keys.size) throw new WorktreeError(`The git config now sets ${[...keys].join(", ")}, which would make git run a program; KingAgent does not run git on the agent's files. Remove these settings first.`);
  }

  /** Files the agent changed relative to its base (committed, staged, unstaged and untracked). */
  async changedFiles(ws: AgentWorkspace): Promise<string[]> {
    await this.assertSafe(ws.path);
    const out = new Set<string>();
    const diff = await runGit(ws.path, ["diff", "--name-only", ws.baseCommit]);
    for (const l of diff.stdout.split("\n")) if (l.trim()) out.add(l.trim());
    const untracked = await runGit(ws.path, ["ls-files", "--others", "--exclude-standard"]);
    for (const l of untracked.stdout.split("\n")) if (l.trim()) out.add(l.trim());
    return [...out].sort();
  }

  /** Unified diff of everything the agent changed since its base, untracked files included. */
  async diff(ws: AgentWorkspace): Promise<string> {
    await this.assertSafe(ws.path);
    await runGit(ws.path, ["add", "-N", "--", "."]);
    const d = await runGit(ws.path, ["diff", ws.baseCommit], { timeoutMs: 60_000 });
    return d.stdout;
  }

  /** Diff of a branch against its base commit, from the main repository (works after the worktree is gone). */
  async branchDiff(baseCommit: string, branch: string): Promise<string> {
    await this.assertSafe(this.repoRoot);
    const d = await runGit(this.repoRoot, ["diff", `${baseCommit}...${branch}`], { timeoutMs: 60_000 });
    return d.stdout;
  }

  /** Commit the agent's work on its branch (hooks stay off). Returns the new commit, or null when nothing changed. */
  async commitAll(ws: AgentWorkspace, message: string): Promise<string | null> {
    await this.assertSafe(ws.path);
    await runGit(ws.path, ["add", "-A"]);
    const st = await runGit(ws.path, ["status", "--porcelain"]);
    if (!st.stdout.trim()) return null;
    const c = await runGit(ws.path, ["-c", "user.name=KingAgent", "-c", "user.email=agent@kingagent.local", "commit", "-m", message]);
    if (c.code !== 0) throw new WorktreeError(`commit failed: ${c.stderr.trim()}`);
    const h = await runGit(ws.path, ["rev-parse", "HEAD"]);
    return h.stdout.trim();
  }

  /** Branches KingAgent created in this repository (for orphan clean-up after a crash). */
  async listAgentBranches(): Promise<string[]> {
    const r = await runGit(this.repoRoot, ["for-each-ref", "--format=%(refname:short)", "refs/heads/kingagent/"]);
    return r.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
  }
}
