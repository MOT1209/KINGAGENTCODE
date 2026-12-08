// Release hardening: debugging switches in packaged builds, Electron fuses in the build config.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { debuggingSwitches, shouldRefuseDebugging } from "../src/main/debugGuard";

describe("debugging switches", () => {
  it("finds remote-debugging and inspect switches in any form", () => {
    const argv = ["C:\\KingAgent.exe", "--remote-debugging-port=9222", "--inspect", "--inspect-brk=0.0.0.0:9229", "--REMOTE-DEBUGGING-PIPE", "--allow-file-access"];
    expect(debuggingSwitches(argv)).toEqual(["--remote-debugging-port=9222", "--inspect", "--inspect-brk=0.0.0.0:9229", "--REMOTE-DEBUGGING-PIPE"]);
    expect(debuggingSwitches(["KingAgent.exe", "C:\\projects\\--inspect-notes", "--inspector-theme"])).toEqual([]);
  });

  it("refuses them only in packaged builds without the support switch", () => {
    const argv = ["KingAgent.exe", "--remote-debugging-port=9222"];
    expect(shouldRefuseDebugging(argv, true, {})).toBe(true);
    expect(shouldRefuseDebugging(argv, false, {})).toBe(false);
    expect(shouldRefuseDebugging(argv, true, { KINGAGENT_DEVTOOLS: "1" })).toBe(false);
    expect(shouldRefuseDebugging(["KingAgent.exe"], true, {})).toBe(false);
  });
});

describe("electron fuses", () => {
  const yml = fs.readFileSync(path.join(__dirname, "..", "electron-builder.yml"), "utf8");
  const fuse = (name: string) => new RegExp(`^\\s+${name}:\\s*(true|false)\\s*$`, "m").exec(yml)?.[1];
  it("turns off inspect arguments and NODE_OPTIONS, keeps run-as-node for REA", () => {
    expect(fuse("enableNodeCliInspectArguments")).toBe("false");
    expect(fuse("enableNodeOptionsEnvironmentVariable")).toBe("false");
    expect(fuse("enableCookieEncryption")).toBe("true");
    expect(fuse("runAsNode")).toBe("true");
  });
});
