/**
 * Runs a data job in its own process with a time and a memory limit. A process, not a worker
 * thread as for documents: terminating a thread does not stop a SQL query inside SQLite, so an
 * endless query would keep a processor core busy until KingAgent closes. A process can be killed.
 */
import { fork } from "node:child_process";
import type { DataJob, DataResult } from "./dataJob";
import entry from "./dataProcess?modulePath";

export const DATA_TIMEOUT_MS = 60_000;
export const DATA_HEAP_MB = 1024;

export function runDataJob(job: DataJob, opts: { timeoutMs?: number; signal?: AbortSignal; onStart?: (pid: number) => void } = {}): Promise<DataResult> {
  const timeoutMs = opts.timeoutMs ?? DATA_TIMEOUT_MS;
  return new Promise((resolve) => {
    if (opts.signal?.aborted) return resolve({ ok: false, message: "Cancelled." });
    const { SystemRoot, TEMP, TMPDIR } = process.env; // nothing else: no keys or tokens reach the process
    const child = fork(entry, [], {
      env: { SystemRoot, TEMP, TMPDIR, ELECTRON_RUN_AS_NODE: "1" },
      execArgv: [`--max-old-space-size=${DATA_HEAP_MB}`, "--no-warnings"],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const kill = () => void child.kill("SIGKILL");
    let finished = false;
    const finish = (res: DataResult) => {
      if (finished) return; // the exit that follows our own kill is not a result
      finished = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return settle(res);
      // Answer only when the process is gone, so no file stays open behind the result.
      child.once("exit", () => settle(res));
      kill();
    };
    const settle = (res: DataResult) => {
      process.removeListener("exit", kill);
      resolve(res);
    };
    const onAbort = () => finish({ ok: false, message: "Cancelled." });
    const timer = setTimeout(() => finish({ ok: false, message: `The data job took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped. Filter earlier or work on less data.` }), timeoutMs);
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    process.once("exit", kill);
    child.once("message", (res) => finish(res as DataResult));
    child.once("error", (err) => finish({ ok: false, message: `Could not run the data job: ${err.message}` }));
    child.once("exit", (code) => finish({ ok: false, message: `The data job stopped unexpectedly (exit code ${code}); the data may need more than ${DATA_HEAP_MB} MB of memory.` }));
    if (child.pid) opts.onStart?.(child.pid);
    child.send(job, (err) => { if (err) finish({ ok: false, message: `Could not run the data job: ${err.message}` }); });
  });
}
