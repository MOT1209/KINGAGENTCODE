/**
 * Runs parseDocument in a worker thread with a time limit and a memory limit, so reading a
 * document can never freeze KingAgent's main process (Gate 4O review: a 158 KB DOCX held
 * the main thread for seconds). The worker is terminated when the limit is reached.
 */
import type { Worker, WorkerOptions } from "node:worker_threads";
import createDocumentWorker from "./documentWorker?nodeWorker";
import type { ParseRequest, ParseResult } from "./parseDocument";

/** Longest a single document may take to parse. */
export const PARSE_TIMEOUT_MS = 30_000;
/** Heap limit of the parsing worker (MB). Documents are capped at 100 MB, ZIP content at 256 MB. */
export const PARSE_HEAP_MB = 1024;

export type WorkerFactory = (options: WorkerOptions) => Worker;

export interface RunOptions {
  timeoutMs?: number;
  heapMb?: number;
  /** For tests: how to start the worker. */
  factory?: WorkerFactory;
}

export function runDocumentJob(req: ParseRequest, opts: RunOptions = {}): Promise<ParseResult> {
  const timeoutMs = opts.timeoutMs ?? PARSE_TIMEOUT_MS;
  const heapMb = opts.heapMb ?? PARSE_HEAP_MB;
  const factory = opts.factory ?? createDocumentWorker;
  return new Promise((resolve) => {
    let settled = false;
    let worker: Worker;
    const finish = (res: ParseResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker?.terminate().catch(() => undefined);
      resolve(res);
    };
    const timer = setTimeout(
      () => finish({ ok: false, kind: "limit", message: `Parsing took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped.` }),
      timeoutMs,
    );
    try {
      worker = factory({ resourceLimits: { maxOldGenerationSizeMb: heapMb, maxYoungGenerationSizeMb: 64 } });
    } catch (err) {
      finish({ ok: false, kind: "error", message: `Could not start the document reader: ${(err as Error).message}` });
      return;
    }
    worker.once("message", (res: ParseResult) => finish(res));
    worker.once("error", (err: Error & { code?: string }) =>
      finish({
        ok: false,
        kind: err.code === "ERR_WORKER_OUT_OF_MEMORY" ? "limit" : "error",
        message: err.code === "ERR_WORKER_OUT_OF_MEMORY" ? `Parsing needed more than ${heapMb} MB of memory and was stopped.` : err.message,
      }),
    );
    worker.once("exit", (code) => finish({ ok: false, kind: "error", message: `The document reader stopped (exit code ${code}).` }));
    // A copy, transferred: the caller keeps its buffer, the worker gets its own without a second copy.
    const data = new Uint8Array(req.data);
    worker.postMessage({ ...req, data }, [data.buffer]);
  });
}
