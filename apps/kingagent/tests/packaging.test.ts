import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { unpackedPath } from "../src/rea/main/reaLauncher";

const require_ = createRequire(__filename);
const config = require_("../electron-builder.config.cjs") as { extends: string; asarUnpack: string[] };
const { reaDependencyNames } = require_("../scripts/rea-dependencies.cjs") as { reaDependencyNames: () => string[] };
const yml = fs.readFileSync(path.join(__dirname, "..", "electron-builder.yml"), "utf8");

describe("packaging (asar)", () => {
  it("packs the app into asar and extends the yml settings", () => {
    expect(/^asar:\s*true\s*$/m.test(yml)).toBe(true);
    expect(config.extends).toBe("./electron-builder.yml");
  });

  it("unpacks REA and every package REA depends on, and node-pty", () => {
    const names = reaDependencyNames();
    expect(names).toContain("rea-agents");
    expect(names.length).toBeGreaterThan(50);
    for (const n of names) expect(config.asarUnpack).toContain(`**/node_modules/${n}/**`);
    expect(config.asarUnpack).toContain("**/node_modules/@lydell/**");
  });

  it("keeps files that run or that licenses need", () => {
    // REA reads skills/*.md at run time; only README/CHANGELOG/HISTORY are dropped.
    expect(yml).not.toMatch(/"!\*\*\/node_modules\/\*\*\/\*\.md"/);
    expect(yml).not.toMatch(/"![^"]*LICENSE/);
  });

  it("starts REA from app.asar.unpacked", () => {
    expect(unpackedPath("C:\\Users\\a\\AppData\\Local\\Programs\\KingAgent-Alking\\resources\\app.asar\\node_modules\\rea-agents\\scripts\\rea.mjs")).toBe(
      "C:\\Users\\a\\AppData\\Local\\Programs\\KingAgent-Alking\\resources\\app.asar.unpacked\\node_modules\\rea-agents\\scripts\\rea.mjs",
    );
    expect(unpackedPath("/opt/k/resources/app.asar/node_modules/rea-agents/scripts/rea.mjs")).toBe("/opt/k/resources/app.asar.unpacked/node_modules/rea-agents/scripts/rea.mjs");
    expect(unpackedPath("/opt/k/resources/app.asar.unpacked/node_modules/x.mjs")).toBe("/opt/k/resources/app.asar.unpacked/node_modules/x.mjs");
    expect(unpackedPath("/home/dev/kingagent/node_modules/rea-agents/scripts/rea.mjs")).toBe("/home/dev/kingagent/node_modules/rea-agents/scripts/rea.mjs");
  });
});
