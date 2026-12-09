// Terminal shells: PowerShell 7, Windows PowerShell, cmd and Git Bash.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectProfiles, WINDOWS_POWERSHELL_UTF8 } from "../src/main/terminalProfiles";

const winEnv = {
  SystemRoot: "C:\\Windows",
  ComSpec: "C:\\Windows\\system32\\cmd.exe",
  ProgramFiles: "C:\\Program Files",
  "ProgramFiles(x86)": "C:\\Program Files (x86)",
  LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
  PATH: "",
};

describe("detectProfiles on Windows", () => {
  it("offers what is installed, PowerShell 7 first, every path absolute", () => {
    const present = new Set([
      "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      "C:\\Windows\\system32\\cmd.exe",
      "C:\\Program Files\\Git\\bin\\bash.exe",
    ]);
    const p = detectProfiles({ platform: "win32", env: winEnv, exists: (f) => present.has(f) });
    expect(p.map((x) => x.id)).toEqual(["pwsh", "powershell", "cmd", "gitbash"]);
    expect(p.map((x) => x.file)).toEqual([...present]);
    expect(p.find((x) => x.id === "powershell")!.args).toEqual(["-NoLogo", "-NoExit", "-Command", WINDOWS_POWERSHELL_UTF8]);
    expect(p.find((x) => x.id === "cmd")!.args).toEqual(["/K", "chcp 65001 >nul"]);
    expect(p.find((x) => x.id === "gitbash")).toMatchObject({ args: ["--login", "-i"], env: { CHERE_INVOKING: "1" } });
  });

  it("without PowerShell 7 the default is Windows PowerShell; a strange ComSpec is not used", () => {
    const present = new Set(["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "C:\\Windows\\System32\\cmd.exe"]);
    const p = detectProfiles({ platform: "win32", env: { ...winEnv, ComSpec: "C:\\project\\evil.exe" }, exists: (f) => present.has(f) });
    expect(p.map((x) => x.id)).toEqual(["powershell", "cmd"]);
    expect(p[1]!.file).toBe("C:\\Windows\\System32\\cmd.exe");
  });

  it("finds Git Bash next to git on PATH (portable or custom installs)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-git-"));
    const norm = (f: string) => f.replace(/\\/g, "/");
    const bash = norm(path.join(dir, "bin", "bash.exe"));
    try {
      fs.mkdirSync(path.join(dir, "cmd"));
      fs.writeFileSync(path.join(dir, "cmd", "git.exe"), "");
      const env = { ...winEnv, PATH: path.join(dir, "cmd"), PATHEXT: ".EXE" };
      // resolveOnPath uses the real file system; bash.exe is "found" through `exists`.
      const p = detectProfiles({ platform: "win32", env, exists: (f) => norm(f) === bash });
      expect(norm(p.find((x) => x.id === "gitbash")?.file ?? "")).toBe(bash);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("detectProfiles elsewhere", () => {
  it("uses $SHELL", () => {
    expect(detectProfiles({ platform: "linux", env: { SHELL: "/usr/bin/zsh", PATH: "" } })).toEqual([{ id: "default", file: "/usr/bin/zsh", args: [] }]);
    expect(detectProfiles({ platform: "linux", env: { SHELL: "zsh", PATH: "" } })[0]!.file).toBe("/bin/bash");
  });
});

describe.runIf(process.platform === "win32")("detectProfiles on this Windows machine", () => {
  it("finds Windows PowerShell and cmd, and every file exists", () => {
    const p = detectProfiles();
    expect(p.map((x) => x.id)).toEqual(expect.arrayContaining(["powershell", "cmd"]));
    for (const x of p) expect(fs.existsSync(x.file), x.file).toBe(true);
  });
});
