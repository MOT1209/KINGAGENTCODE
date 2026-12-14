import fs from "node:fs";
import { vi } from "vitest";

/**
 * `vi.waitFor` with a timeout that fits tests creating real git worktrees. The 1 s default is
 * too short on Windows with real-time antivirus (each git process can take ~0.5 s), and much
 * too short when several test files run in parallel.
 */
export function waitFor<T>(check: () => T | Promise<T>): Promise<T> {
  // 30 s: parallel agents create worktrees serially (git lock safety), so the
  // second agent's start can wait for the first one's git processes on Windows.
  return vi.waitFor(check, { timeout: 30_000, interval: 50 });
}

/**
 * Remove a test's temporary directory.
 *
 * On Windows a directory cannot be deleted while any process still has it (or a file in it)
 * open, e.g. a git child process of an agent that is still winding down, or real-time antivirus
 * scanning the new files. That is not a failure of the code under test, so this retries for a
 * few seconds and then leaves the directory to the OS temp cleanup with a warning instead of
 * failing the test.
 */
export async function removeTempDir(dir: string, totalMs = 10_000): Promise<void> {
  const deadline = Date.now() + totalMs;
  for (;;) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      const retryable = code === "EPERM" || code === "EBUSY" || code === "ENOTEMPTY" || code === "EACCES";
      if (!retryable) throw e;
      if (Date.now() >= deadline) {
        console.warn(`[tests] could not remove ${dir} (${code}); leaving it to the OS temp cleanup.`);
        return;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}
