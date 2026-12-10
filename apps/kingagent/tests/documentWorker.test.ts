// Document parsing runs in a worker thread with time and memory limits (documentRunner.ts).
import { Worker, type WorkerOptions } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { runDocumentJob } from "../src/main/files/documentRunner";
import { parseDocument } from "../src/main/files/parseDocument";

/** A real worker thread running plain JavaScript (vitest cannot start TypeScript workers). */
const jsWorker = (code: string) => (options: WorkerOptions) => new Worker(code, { ...options, eval: true });

describe("runDocumentJob with real worker threads", () => {
  it("returns the worker's answer", async () => {
    const res = await runDocumentJob(
      { op: "list", data: new Uint8Array([1, 2, 3]) },
      { factory: jsWorker(`const { parentPort } = require("node:worker_threads"); parentPort.once("message", (m) => parentPort.postMessage({ ok: true, entries: [{ name: "n" + m.data.length }] }));`) },
    );
    expect(res).toEqual({ ok: true, entries: [{ name: "n3" }] });
  });

  it("stops a worker that runs too long, and the main thread keeps running meanwhile", async () => {
    let ticks = 0;
    const tick = setInterval(() => ticks++, 20);
    const started = Date.now();
    const res = await runDocumentJob(
      { op: "list", data: new Uint8Array(1) },
      { timeoutMs: 600, factory: jsWorker(`require("node:worker_threads").parentPort.once("message", () => { for (;;) {} });`) },
    );
    clearInterval(tick);
    expect(res).toMatchObject({ ok: false, kind: "limit" });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(ticks).toBeGreaterThan(10); // the event loop was never blocked
  });

  // A V8 flag such as NODE_OPTIONS=--max-old-space-size overrides worker heap limits for the
  // whole process. The packaged app ignores NODE_OPTIONS (Electron fuse), so the limit holds
  // there; in a test process with that flag the test is skipped instead of eating the memory.
  const heapLimitHolds = async () => {
    const w = new Worker(`const v8 = require("node:v8"); require("node:worker_threads").parentPort.postMessage(v8.getHeapStatistics().heap_size_limit);`, {
      eval: true,
      resourceLimits: { maxOldGenerationSizeMb: 32 },
    });
    const limit = await new Promise<number>((r) => w.once("message", r));
    await w.terminate();
    return limit < 256 * 1024 * 1024;
  };

  it("stops a worker that needs too much memory", async (ctx) => {
    if (!(await heapLimitHolds())) ctx.skip();
    const res = await runDocumentJob(
      { op: "list", data: new Uint8Array(1) },
      {
        heapMb: 32,
        timeoutMs: 15_000,
        factory: jsWorker(`require("node:worker_threads").parentPort.once("message", () => { const a = []; for (let i = 0; i < 5e7; i++) a.push({ x: i, y: "s" + i }); });`),
      },
    );
    expect(res).toMatchObject({ ok: false, kind: "limit" });
    expect((res as { message: string }).message).toMatch(/32 MB/);
  });

  it("reports a worker that crashes or exits without answering", async () => {
    expect(await runDocumentJob({ op: "list", data: new Uint8Array(1) }, { factory: jsWorker(`throw new Error("boom")`) })).toMatchObject({ ok: false, kind: "error", message: "boom" });
    expect(await runDocumentJob({ op: "list", data: new Uint8Array(1) }, { factory: jsWorker(`process.exit(3)`) })).toMatchObject({ ok: false, kind: "error" });
    expect(
      await runDocumentJob({ op: "list", data: new Uint8Array(1) }, { factory: () => { throw new Error("no threads"); } }),
    ).toMatchObject({ ok: false, kind: "error" });
  });

  it("the caller's buffer stays usable (the worker gets a copy)", async () => {
    const data = new Uint8Array([9, 9, 9]);
    await runDocumentJob({ op: "list", data }, { factory: jsWorker(`const { parentPort } = require("node:worker_threads"); parentPort.once("message", () => parentPort.postMessage({ ok: true, entries: [] }));`) });
    expect(data.byteLength).toBe(3);
  });
});

describe("parseDocument", () => {
  it("returns errors as values (they cross the thread boundary)", async () => {
    const big = zipSync({ "word/document.xml": strToU8("x".repeat(10)) });
    expect(await parseDocument({ op: "document", format: "docx", data: big })).toMatchObject({ ok: false, kind: "error" });
    expect(await parseDocument({ op: "document", format: "gif", data: big })).toMatchObject({ ok: false, kind: "unsupported" });
    expect(await parseDocument({ op: "list", data: big })).toMatchObject({ ok: true, entries: [{ name: "word/document.xml" }] });
    expect(await parseDocument({ op: "document", format: "pdf", data: strToU8("%PDF-1.7 not really") })).toMatchObject({ ok: false });
  });
});
