import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Many tests start git, PowerShell or node processes; on Windows with real-time
    // antivirus each can take ~0.5 s, so the 5 s default made some tests flaky.
    testTimeout: 20_000,
  },
});
