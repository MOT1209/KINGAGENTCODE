import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vitest/config";

/**
 * electron-vite builds `import f from "./x?nodeWorker"` into a worker-thread factory. Vitest
 * cannot run TypeScript in worker threads, so here the worker module's `handle` runs in
 * process instead (tests/support/inProcessWorker.ts). Timeouts and memory limits are tested
 * with real worker threads separately. A `?modulePath` import is the path of a built entry;
 * there is no build here, so it is empty (tests/dataTools.test.ts builds and sets it).
 */
function nodeWorkerInProcess(): Plugin {
  const PREFIX = "\0node-worker-in-process:";
  return {
    name: "node-worker-in-process",
    enforce: "pre",
    async resolveId(id, importer) {
      if (id.endsWith("?modulePath")) return "\0no-module-path";
      if (!id.endsWith("?nodeWorker")) return null;
      const resolved = await this.resolve(id.slice(0, -"?nodeWorker".length), importer, { skipSelf: true });
      return resolved ? PREFIX + resolved.id : null;
    },
    load(id) {
      if (id === "\0no-module-path") return 'export default "";';
      if (!id.startsWith(PREFIX)) return null;
      const target = JSON.stringify(id.slice(PREFIX.length));
      const support = JSON.stringify(fileURLToPath(new URL("./tests/support/inProcessWorker.ts", import.meta.url)).replace(/\\/g, "/"));
      return `import { handle } from ${target};\nimport { inProcessWorkerFactory } from ${support};\nexport default inProcessWorkerFactory(handle);\n`;
    },
  };
}

export default defineConfig({
  plugins: [nodeWorkerInProcess()],
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Many tests start git, PowerShell or node processes; on Windows with real-time
    // antivirus each can take ~0.5 s, so the 5 s default made some tests flaky.
    testTimeout: 20_000,
  },
});
