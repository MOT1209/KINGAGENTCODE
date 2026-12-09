// PowerShell's own parser as a second opinion on agent commands (psAst.ts).
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifyPsAst, normalizePsAst, PowerShellAnalyzer, PS_HELPER, type PsAst } from "../src/main/agent/psAst";
import { analyzeCommand, decide } from "../src/main/agent/permissionPolicy";
import { defaultSettings } from "../src/main/settings";

const root = "C:\\work\\proj";
const inside = (a: string) => {
  const r = path.win32.resolve(root, a);
  return r === root || r.startsWith(root + "\\");
};
const cmd = (n: string, ...a: PsAst["st"][number][number] extends infer E ? (E extends { a: infer A } ? A : never) : never): PsAst => ({ errors: 0, dyn: null, st: [[{ k: "c", n, a }]] });

describe("classifyPsAst", () => {
  it("plain workspace reads stay read-only", () => {
    expect(classifyPsAst(cmd("Get-Content", { t: "s", v: "src\\app.ts" }), inside)).toBe("read-only");
    expect(classifyPsAst(cmd("Get-Content", { t: "p", n: "Path", v: { t: "s", v: "src\\app.ts" } }), inside)).toBe("read-only");
    expect(classifyPsAst(cmd("Get-ChildItem", { t: "p", n: "Recurse", v: null }, { t: "s", v: "src" }), inside)).toBe("read-only");
  });

  it("each item of an argument array is checked (a,b)", () => {
    expect(classifyPsAst(cmd("Get-Content", { t: "a", v: ["src\\a.ts", "C:\\secret.txt"] }), inside)).toBe("normal");
    expect(classifyPsAst(cmd("Get-Content", { t: "a", v: ["src\\a.ts", "HKCU:\\Software"] }), inside)).toBe("normal");
    expect(classifyPsAst(cmd("Get-Content", { t: "p", n: "Path", v: { t: "a", v: ["src\\a.ts", "..\\..\\x"] } }), inside)).toBe("normal");
    expect(classifyPsAst(cmd("Get-Content", { t: "a", v: ["src\\a.ts", "src\\b.ts"] }), inside)).toBe("read-only");
  });

  it("typographic quotes are already resolved by the parser: the real value is checked", () => {
    // `gc “C:\secret.txt”` parses to the string C:\secret.txt
    expect(classifyPsAst(cmd("gc", { t: "s", v: "C:\\secret.txt" }), inside)).toBe("normal");
  });

  it("anything dynamic, unparsed or unnamed is never read-only", () => {
    expect(classifyPsAst({ errors: 1, dyn: null, st: [] }, inside)).toBe("normal");
    expect(classifyPsAst({ errors: 0, dyn: "VariableExpressionAst", st: [] }, inside)).toBe("normal");
    expect(classifyPsAst(cmd("Get-Content", { t: "x" }), inside)).toBe("normal");
    expect(classifyPsAst({ errors: 0, dyn: null, st: [[{ k: "c", n: null, a: [] }]] }, inside)).toBe("normal");
    expect(classifyPsAst({ errors: 0, dyn: null, st: [] }, inside)).toBe("normal");
  });

  it("pipelines take the strictest element; literal expressions are harmless", () => {
    const ast: PsAst = { errors: 0, dyn: null, st: [[{ k: "e" }, { k: "c", n: "Select-Object", a: [{ t: "p", n: "First", v: { t: "s", v: "5" } }] }]] };
    expect(classifyPsAst(ast, inside)).toBe("read-only");
    const two: PsAst = { errors: 0, dyn: null, st: [[{ k: "c", n: "Get-ChildItem", a: [] }], [{ k: "c", n: "git", a: [{ t: "s", v: "status" }] }]] };
    expect(classifyPsAst(two, inside)).toBe("inspect");
  });
});

describe("combining with the pattern rules", () => {
  it("the parser can only make a command stricter", () => {
    expect(analyzeCommand("Get-Content src\\a.ts", inside, "normal").cls).toBe("normal");
    expect(analyzeCommand("Remove-Item x", inside, "read-only").cls).toBe("high");
    expect(analyzeCommand("Some-Unknown x", inside, "read-only").cls).toBe("normal");
    const perms = defaultSettings().permissions;
    expect(decide({ kind: "command", command: "Get-Content src\\a.ts", isInsideWorkspace: inside }, "auto", perms).action).toBe("allow");
    expect(decide({ kind: "command", command: "Get-Content src\\a.ts", isInsideWorkspace: inside, astClass: "normal" }, "auto", perms).action).toBe("ask");
  });

  it("without the parser, commas and typographic quotes/dashes are no longer read-only", () => {
    expect(analyzeCommand("Get-Content src\\a.ts,C:\\secret.txt", inside).cls).toBe("normal");
    expect(analyzeCommand("gc src\\a.ts,HKCU:\\Software", inside).cls).toBe("normal");
    expect(analyzeCommand("gc “C:\\secret.txt”", inside).cls).toBe("normal");
    expect(analyzeCommand("gc –Path C:\\secret.txt", inside).cls).toBe("normal");
  });
});

describe("normalizePsAst", () => {
  it("accepts PowerShell 5.1's single-item lists and rejects junk", () => {
    const one = normalizePsAst({ errors: 0, dyn: null, st: { k: "c", n: "gc", a: { t: "s", v: "a.ts" } } });
    expect(one).toEqual({ errors: 0, dyn: null, st: [[{ k: "c", n: "gc", a: [{ t: "s", v: "a.ts" }] }]] });
    expect(normalizePsAst({ errors: 0, st: [[{ k: "c", n: "gc", a: [{ t: "a", v: ["a", 1] }] }]] })!.st[0]![0]).toEqual({ k: "c", n: "gc", a: [{ t: "x" }] });
    expect(normalizePsAst(null)).toBeNull();
    expect(normalizePsAst({})!.errors).toBe(1);
  });

  it("the helper script reads requests line by line and never uses the project folder", () => {
    expect(PS_HELPER).toContain("Parser]::ParseInput");
    expect(PS_HELPER).not.toMatch(/\$args\b/);
    expect(Buffer.from(PS_HELPER, "utf16le").toString("base64").length).toBeLessThan(30_000); // fits a command line
  });

  it("answers null when PowerShell cannot be started", async () => {
    const a = new PowerShellAnalyzer(path.join(root, "no-such-powershell.exe"), 500);
    await expect(a.analyze("Get-ChildItem")).resolves.toBeNull();
    a.dispose();
  });
});

describe.runIf(process.platform === "win32")("the real PowerShell parser (Windows)", () => {
  const analyzer = new PowerShellAnalyzer();
  const cls = async (c: string) => {
    const ast = await analyzer.analyze(c);
    expect(ast, c).not.toBeNull();
    return classifyPsAst(ast!, inside);
  };

  it("parses plain commands and their arguments", async () => {
    expect(await cls("Get-Content src\\app.ts")).toBe("read-only");
    expect(await cls("Get-ChildItem -Recurse -Path src | Select-Object -First 5")).toBe("read-only");
    expect(await cls("git status")).toBe("inspect");
    expect(await cls("Write-Output 'مرحبا'")).toBe("read-only");
  });

  it("catches what patterns cannot", async () => {
    for (const c of [
      "Get-Content src\\a.ts,C:\\Users\\me\\secret.txt",
      "gc “C:\\Users\\me\\secret.txt”",
      "gc –Path C:\\Users\\me\\secret.txt",
      "Get-Content (Join-Path $HOME secret.txt)",
      "Get-Content $env:USERPROFILE\\secret.txt",
      "& 'Get-Content' src\\a.ts",
      ". .\\script.ps1",
      "[IO.File]::ReadAllText('C:\\secret.txt')",
      "Get-ChildItem src > out.txt",
      "$x = 1; Get-ChildItem",
      "Get-ChildItem src | ForEach-Object { Remove-Item $_ }",
      "Get-Content @params",
      "Get-Content src\\a.ts -Stream {",
    ]) {
      expect(await cls(c), c).toBe("normal");
    }
    analyzer.dispose();
  });
});
