// Pure renderer helpers (no DOM): the Markdown block parser and the stored layout preferences.
import { describe, expect, it } from "vitest";
import { parseMarkdown, splitRow } from "../src/renderer/src/markdown";
import { LIMITS, parseLayout } from "../src/renderer/src/layout";

describe("markdown parser", () => {
  it("keeps the fence language and the code verbatim", () => {
    const b = parseMarkdown("```ts\nconst a = 1;\n  b();\n```");
    expect(b).toEqual([{ type: "code", lang: "ts", text: "const a = 1;\n  b();" }]);
  });

  it("treats an unterminated fence (streaming) as code to the end", () => {
    expect(parseMarkdown("```py\nprint(1)")).toEqual([{ type: "code", lang: "py", text: "print(1)" }]);
  });

  it("parses GFM tables with alignment and pads short rows", () => {
    const b = parseMarkdown("| File | Change | n |\n| :--- | :---: | --: |\n| a.ts | add | 1 |\n| b.ts | x |");
    expect(b).toEqual([
      {
        type: "table",
        header: ["File", "Change", "n"],
        align: ["left", "center", "right"],
        rows: [
          ["a.ts", "add", "1"],
          ["b.ts", "x", ""],
        ],
      },
    ]);
  });

  it("keeps escaped pipes inside table cells", () => {
    expect(splitRow("| a \\| b | c |")).toEqual(["a | b", "c"]);
  });

  it("parses horizontal rules", () => {
    expect(parseMarkdown("a\n\n---\n\nb").map((x) => x.type)).toEqual(["para", "hr", "para"]);
  });

  it("nests indented list items one level", () => {
    const b = parseMarkdown("1. one\n2. two\n   - a\n   - b\n3. three");
    expect(b).toEqual([
      {
        type: "list",
        ordered: true,
        start: 1,
        items: [{ text: "one" }, { text: "two", children: { ordered: false, items: ["a", "b"] } }, { text: "three" }],
      },
    ]);
  });

  it("keeps an ordered list's start number", () => {
    const [b] = parseMarkdown("3. c\n4. d");
    expect(b).toMatchObject({ type: "list", start: 3 });
  });

  it("ends a paragraph at a following block", () => {
    expect(parseMarkdown("intro\n- item\n# Head\n> quote").map((x) => x.type)).toEqual(["para", "list", "heading", "quote"]);
  });

  it("does not mistake a pipe in prose for a table", () => {
    expect(parseMarkdown("use a | b here\nnext line")).toEqual([{ type: "para", text: "use a | b here\nnext line" }]);
  });
});

describe("layout preferences", () => {
  it("falls back to defaults for missing or broken storage", () => {
    for (const raw of [null, "", "not json", "[]", "42"]) {
      expect(parseLayout(raw)).toEqual({ sideW: 290, rightW: 320, rightOpen: true, termH: 260 });
    }
  });

  it("clamps stored sizes to their limits", () => {
    const p = parseLayout(JSON.stringify({ sideW: 10, rightW: 9999, rightOpen: false, termH: "x" }));
    expect(p).toEqual({ sideW: LIMITS.sideW[0], rightW: LIMITS.rightW[1], rightOpen: false, termH: 260 });
  });
});
