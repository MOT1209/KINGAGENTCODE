// Windows command hardening: programs are never taken from the project folder, and
// PowerShell provider paths cannot pass as read-only workspace reads.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gitExecutable, resolveOnPath, safeCommand, system32, taskkillPath, windowsPowerShell } from "../src/main/exeResolve";
import { analyzeCommand, decide } from "../src/main/agent/permissionPolicy";
import { defaultSettings } from "../src/main/settings";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-exec-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function file(p: string, mode = 0o755): string {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, "");
  fs.chmodSync(p, mode);
  return p;
}

describe("resolveOnPath (Windows rules)", () => {
  it("finds a program through PATH and PATHEXT, never in the working or project folder", () => {
    const project = path.join(dir, "project");
    const bin = path.join(dir, "Git", "cmd");
    file(path.join(project, "git.exe")); // planted in the repository
    file(path.join(project, "npx.cmd"));
    const realGit = file(path.join(bin, "git.exe"));
    const realNpx = file(path.join(dir, "nodejs", "npx.cmd"));
    const cwd = process.cwd();
    process.chdir(project);
    try {
      const env = { Path: `.;;relative\\dir;${bin};${path.join(dir, "nodejs")}`, PATHEXT: ".COM;.EXE;.BAT;.CMD" };
      expect(resolveOnPath("git", { platform: "win32", env })).toBe(realGit);
      expect(resolveOnPath("npx", { platform: "win32", env })).toBe(realNpx);
      expect(resolveOnPath("git.exe", { platform: "win32", env })).toBe(realGit);
      // Only the planted copy exists: not found, rather than the project's file.
      expect(resolveOnPath("git", { platform: "win32", env: { PATH: `.;${project.replace(dir, "")}`, PATHEXT: ".EXE" } })).toBeNull();
    } finally {
      process.chdir(cwd);
    }
  });

  it("keeps explicit paths, and leaves other platforms to the OS", () => {
    expect(safeCommand("C:\\tools\\agent.exe", { platform: "win32", env: { PATH: "" } })).toBe("C:\\tools\\agent.exe");
    expect(safeCommand(".\\agent.cmd", { platform: "win32", env: { PATH: "" } })).toBe(".\\agent.cmd");
    expect(safeCommand("missing-tool", { platform: "win32", env: { PATH: dir } })).toBeNull();
    expect(safeCommand("npx", { platform: "linux", env: { PATH: "" } })).toBe("npx");
  });

  it("uses Windows' own PowerShell and taskkill from the system folder", () => {
    const env = { SystemRoot: "D:\\WINDOWS" };
    expect(system32(env)).toBe("D:\\WINDOWS\\System32");
    expect(windowsPowerShell(env)).toBe("D:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(taskkillPath(env)).toBe("D:\\WINDOWS\\System32\\taskkill.exe");
    expect(windowsPowerShell({ SystemRoot: "relative" })).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  });

  it("git: found on PATH, otherwise a path that cannot exist (never a bare name on Windows)", () => {
    const bin = path.join(dir, "Git", "cmd");
    const realGit = file(path.join(bin, "git.exe"));
    expect(gitExecutable({ platform: "win32", env: { PATH: bin, PATHEXT: ".EXE" } })).toBe(realGit);
    const missing = gitExecutable({ platform: "win32", env: { PATH: path.join(dir, "none"), SystemRoot: "C:\\Windows" } });
    expect(path.win32.isAbsolute(missing)).toBe(true);
    expect(missing).toContain("kingagent-git-not-found");
    expect(gitExecutable({ platform: "linux" })).toBe("git");
  });
});

describe("PowerShell provider paths are not read-only workspace reads", () => {
  const root = "C:\\work\\proj";
  const inside = (a: string) => {
    const r = path.win32.resolve(root, a);
    return r === root || r.startsWith(root + "\\");
  };
  const cls = (c: string) => analyzeCommand(c, inside).cls;

  it("refuses provider-qualified and provider-drive paths", () => {
    for (const c of [
      "Get-Content FileSystem::C:\\Users\\me\\Documents\\passwords.txt",
      "gc Microsoft.PowerShell.Core\\FileSystem::C:\\Users\\me\\notes.txt",
      "Get-ChildItem HKCU:\\Software\\SimonTatham\\PuTTY\\Sessions",
      "Get-Item HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion",
      "Get-ChildItem Cert:\\CurrentUser\\My",
      "Get-Content env:USERNAME",
      "type Variable:PSVersionTable",
      "Get-Content -Path:FileSystem::C:\\secret.txt",
      "Get-ChildItem -LiteralPath:HKCU:\\Software",
      "Get-Content -Path:C:\\Users\\me\\x.txt",
    ]) {
      expect(cls(c), c).not.toBe("read-only");
    }
    expect(cls("Select-String -Pattern token -Path FileSystem::C:\\Users\\me\\notes.txt")).toBe("normal");
  });

  it("still treats ordinary workspace reads as read-only", () => {
    expect(cls("Get-Content src\\app.ts")).toBe("read-only");
    expect(cls("Get-ChildItem -Recurse src")).toBe("read-only");
    expect(cls("Get-Content -Path:src\\app.ts")).toBe("read-only");
    expect(cls("git show HEAD:src/app.ts")).toBe("inspect");
  });

  it("Auto mode asks for them instead of running them", () => {
    const perms = defaultSettings().permissions;
    const d = decide({ kind: "command", command: "Get-Content FileSystem::C:\\Users\\me\\Documents\\passwords.txt", isInsideWorkspace: inside }, "auto", perms);
    expect(d.action).not.toBe("allow");
  });
});

describe.runIf(process.platform === "win32")("planted programs on Windows (real processes)", () => {
  it("runGit and agent commands ignore git.exe / powershell.exe placed in the project", async () => {
    const { runGit } = await import("../src/main/git");
    const { runShellCommand } = await import("../src/main/commandRunner");
    // hostname.exe prints the machine name: if a planted copy ran, its output would show up.
    const hostname = path.join(system32(), "hostname.exe");
    fs.copyFileSync(hostname, path.join(dir, "git.exe"));
    fs.copyFileSync(hostname, path.join(dir, "powershell.exe"));
    const g = await runGit(dir, ["--version"]);
    expect(g.stdout).toMatch(/^git version/);
    const r = await runShellCommand("Write-Output kingagent-ok", dir);
    expect(r.output.trim()).toBe("kingagent-ok");
    expect(r.exitCode).toBe(0);
  });
});
