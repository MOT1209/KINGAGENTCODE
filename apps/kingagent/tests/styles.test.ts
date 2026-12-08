import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// A missing "}" makes the browser drop every rule after it without an error. This happened
// when two branches were merged (.sr-live lost its closing brace), so check the balance here.
describe("renderer stylesheet", () => {
  it("has balanced braces, so no rule swallows the rest of the file", () => {
    const css = fs
      .readFileSync(path.join(__dirname, "..", "src", "renderer", "src", "styles.css"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
    let depth = 0;
    let line = 1;
    for (const ch of css) {
      if (ch === "\n") line++;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        expect(depth, `unexpected "}" near line ${line}`).toBeGreaterThanOrEqual(0);
      }
    }
    expect(depth).toBe(0);
  });
});
