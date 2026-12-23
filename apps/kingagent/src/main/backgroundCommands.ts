/**
 * Commands that keep running while the agent goes on working, such as a development server it
 * tests against. They belong to one task and are stopped when it ends, so no process is left
 * running that the user cannot see.
 */
import { runShellCommand } from "./commandRunner";

export const MAX_BACKGROUND = 4;
const KEEP_CHARS = 30_000;

interface Job {
  command: string;
  abort: AbortController;
  /** Output not read yet (the newest part). */
  unread: string;
  cut: boolean;
  running: boolean;
  exitCode: number | null;
  changed: () => void;
}
export interface BackgroundRead {
  output: string;
  cut: boolean;
  running: boolean;
  exitCode: number | null;
}

export class BackgroundCommands {
  private readonly jobs = new Map<string, Job>();

  constructor(private readonly task: AbortSignal) {
    task.addEventListener("abort", () => this.stopAll(), { once: true });
  }

  start(command: string, cwd: string): string {
    if (this.task.aborted) throw new Error("The task was cancelled.");
    if ([...this.jobs.values()].filter((j) => j.running).length >= MAX_BACKGROUND) {
      throw new Error(`At most ${MAX_BACKGROUND} background commands run at once. Stop one with command_output first.`);
    }
    const job: Job = { command, abort: new AbortController(), unread: "", cut: false, running: true, exitCode: null, changed: () => {} };
    const id = `bg${this.jobs.size + 1}`;
    this.jobs.set(id, job);
    void runShellCommand(command, cwd, {
      signal: job.abort.signal,
      noTimeout: true,
      onOutput: (text) => {
        job.unread += text;
        if (job.unread.length > KEEP_CHARS) {
          job.unread = job.unread.slice(-KEEP_CHARS);
          job.cut = true;
        }
        job.changed();
      },
    }).then((r) => {
      job.running = false;
      job.exitCode = r.exitCode;
      job.changed();
    });
    return id;
  }

  private get(id: string): Job {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`No background command "${id}".`);
    return job;
  }

  /** Output since the last read. Waits up to `waitMs` for `waitFor` to appear, or for the command to end. */
  async read(id: string, opts: { waitMs?: number; waitFor?: string } = {}): Promise<BackgroundRead> {
    const job = this.get(id);
    const ready = () => !job.running || this.task.aborted || (!!opts.waitFor && job.unread.includes(opts.waitFor));
    if (opts.waitMs && !ready()) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          job.changed = () => {};
          this.task.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, opts.waitMs);
        job.changed = () => ready() && done();
        this.task.addEventListener("abort", done, { once: true });
      });
    }
    const result = { output: job.unread, cut: job.cut, running: job.running, exitCode: job.exitCode };
    job.unread = "";
    job.cut = false;
    return result;
  }

  stop(id: string): void {
    this.get(id).abort.abort();
  }

  /** Stops what still runs; returns how many that were. */
  stopAll(): number {
    const running = [...this.jobs.values()].filter((j) => j.running && !j.abort.signal.aborted);
    for (const j of running) j.abort.abort();
    return running.length;
  }
}
