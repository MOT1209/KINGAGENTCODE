// Ready-made task templates on "/". The user's own command with the same name replaces them.
import { describe, expect, it } from "vitest";
import { allCommands, builtinCommands, commandPrompt, parseSubmit } from "../src/renderer/src/composer";

const builtins = builtinCommands((k) => k);

describe("task templates", () => {
  it("puts the arguments into the prompt", () => {
    for (const name of ["explain", "fix", "tests"]) {
      const c = parseSubmit(`/${name} src/a.ts`, allCommands(builtins, []))!;
      expect(c.command.source).toBe("builtin");
      expect(commandPrompt(c.command, c.args)).toContain("src/a.ts");
    }
  });

  it("tells /explain not to change files", () => {
    const c = parseSubmit("/explain", allCommands(builtins, []))!;
    expect(commandPrompt(c.command, c.args)).toMatch(/do not change any files/i);
  });

  it("lets the user's own command replace a template, but not other built-ins", () => {
    const own = allCommands(builtins, [
      { name: "fix", description: "mine", body: "my way $ARGUMENTS", source: "user" },
      { name: "plan", description: "mine", body: "x", source: "project" },
    ]);
    expect(own.filter((c) => c.name === "fix").map((c) => c.source)).toEqual(["user"]);
    expect(own.find((c) => c.name === "plan")!.source).toBe("builtin");
  });
});
