// The evaluation's checks are only worth something if they fail before the task and pass after it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { prepare, TASKS } from "./eval/tasks";

describe("evaluation tasks", () => {
  it("are ten, with different ids", () => expect(new Set(TASKS.map((t) => t.id)).size).toBe(10));
  it.each(TASKS.map((t) => [t.id, t] as const))("%s: fails undone, passes done", (_id, task) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-eval-"));
    try {
      prepare(dir, task);
      expect(task.check(dir, "")).not.toBeNull();
      const answer = task.solve(dir);
      expect(task.check(dir, answer)).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
