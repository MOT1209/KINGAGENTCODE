/**
 * Smoke test for a packaged KingAgent (electron-builder --dir output), run in CI.
 *
 *   node scripts/check-packaged.mjs release/win-unpacked
 *
 * Checks, with the packaged executable itself (ELECTRON_RUN_AS_NODE, as the app starts REA):
 *  - the app is in resources/app.asar and REA is in app.asar.unpacked;
 *  - REA starts from app.asar.unpacked and answers MCP initialize and tools/list
 *    (proves every module it loads at start is unpacked);
 *  - node-pty loads from inside app.asar and runs a shell in a pseudo-terminal.
 * Prints the file count of resources/ (what the installer writes and antivirus scans).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const dir = path.resolve(process.argv[2] ?? "");
const resources = path.join(dir, "resources");
const fail = (msg) => {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
};

const exe = fs
  .readdirSync(dir)
  .filter((f) => (process.platform === "win32" ? f.endsWith(".exe") && !/^(Uninstall|elevate)/i.test(f) : f === "kingagent"))
  .map((f) => path.join(dir, f))[0];
if (!exe) fail(`no app executable in ${dir}`);
if (!fs.statSync(path.join(resources, "app.asar")).isFile()) fail("resources/app.asar is missing");
const reaEntry = path.join(resources, "app.asar.unpacked", "node_modules", "rea-agents", "scripts", "rea.mjs");
if (!fs.existsSync(reaEntry)) fail("REA is not in app.asar.unpacked");

let files = 0;
const count = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) count(path.join(d, e.name));
    else files++;
  }
};
count(resources);
console.log(`resources/: ${files} files`);

const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };

function checkRea() {
  return new Promise((resolve) => {
    const p = spawn(exe, [reaEntry, "mcp"], { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let buf = "";
    let err = "";
    const timer = setTimeout(() => {
      p.kill();
      fail(`REA did not answer within 120 s.\n${err.slice(-3000)}`);
    }, 120_000);
    const send = (m) => p.stdin.write(`${JSON.stringify(m)}\n`);
    p.stderr.on("data", (d) => (err += d));
    p.on("exit", (code) => {
      if (code !== null && code !== 0) fail(`REA exited with ${code}.\n${err.slice(-3000)}`);
    });
    p.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let m;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m.id === 1) {
          console.log(`REA: ${m.result?.serverInfo?.name} ${m.result?.serverInfo?.version}`);
          send({ jsonrpc: "2.0", method: "notifications/initialized" });
          send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
        } else if (m.id === 2) {
          const n = m.result?.tools?.length ?? 0;
          if (!n) fail("REA listed no tools");
          console.log(`REA: ${n} tools`);
          clearTimeout(timer);
          p.removeAllListeners("exit");
          p.kill();
          resolve();
        }
      }
    });
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check-packaged", version: "1" } } });
  });
}

function checkPty() {
  const code = `
    const pty = require(${JSON.stringify(path.join(resources, "app.asar", "node_modules", "@lydell", "node-pty"))});
    const win = process.platform === "win32";
    const p = pty.spawn(win ? "cmd.exe" : "/bin/sh", win ? ["/c", "echo PTY_OK"] : ["-c", "echo PTY_OK"], { cols: 80, rows: 24 });
    let out = "";
    p.onData((d) => (out += d));
    p.onExit(() => { console.log(out.includes("PTY_OK") ? "node-pty: ok" : "node-pty: no output"); process.exit(out.includes("PTY_OK") ? 0 : 1); });
    setTimeout(() => { console.log("node-pty: timeout"); process.exit(1); }, 30000);
  `;
  return new Promise((resolve) => {
    const p = spawn(exe, ["-e", code], { env, stdio: ["ignore", "inherit", "inherit"], windowsHide: true });
    p.on("exit", (c) => (c === 0 ? resolve() : fail("node-pty did not run from app.asar")));
  });
}

await checkRea();
await checkPty();
console.log("Packaged app: OK");
process.exit(0);
