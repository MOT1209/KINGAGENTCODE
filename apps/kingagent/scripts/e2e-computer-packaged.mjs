// Phase 5.2 Gate D: end-to-end run of the PACKAGED KingAgent on Windows against a real
// desktop window (Notepad). The model is a local scripted OpenAI-compatible server, so the
// run is reproducible and needs no paid provider; everything else is the real app: the
// packaged exe, IPC, the Permission Gateway, the approval dialog, the UIA helper, screen
// capture and the Computer panel. Driven over CDP (KINGAGENT_DEVTOOLS=1, the documented
// support switch), with its own --user-data-dir so the user's settings are never touched.
//
//   npm run dist:dir
//   node scripts/e2e-computer-packaged.mjs <out-dir>
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const WebSocket = require("ws");
const OUT = path.resolve(process.argv[2] ?? "e2e-out");
fs.mkdirSync(OUT, { recursive: true });
const EXE = path.resolve("release/win-unpacked/KingAgent-Alking.exe");
const PORT = 9333;
const MARK = "ka-e2e-target";
const log = [];
const step = (name, ok, detail = "") => { log.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- scripted model ---------- */
const VISION_JSON = JSON.stringify({ summary: "Notepad with a text document", elements: [{ label: "File", role: "menu", confidence: 0.9 }], warnings: [], confidence: 0.85 });
let script = "main";
const visionRequests = [];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const b = JSON.parse(body);
    const msgs = b.messages ?? [];
    const all = JSON.stringify(msgs);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    const text = (t) => { send({ choices: [{ delta: { content: t } }] }); send({ choices: [{ delta: {}, finish_reason: "stop" }] }); res.end("data: [DONE]\n\n"); };
    if (all.includes("You describe a screenshot")) {
      visionRequests.push({ hasImage: all.includes("data:image/png;base64,"), bytes: all.length });
      return text(VISION_JSON);
    }
    if (!b.tools?.length) return text("E2E"); // titles and other side requests
    const tools = msgs.filter((m) => m.role === "tool");
    const last = String(tools.at(-1)?.content ?? "");
    const id = new RegExp(`id=(\\d+)[^\\n]*${MARK}`).exec(tools.map((t) => String(t.content)).join("\n"))?.[1];
    const plan = script === "main"
      ? [
          ["computer_observe", { action: "list_windows" }],
          ["computer_observe", { action: "select_window", window_id: id ?? "0" }],
          ["computer_observe", { action: "screenshot", analyze: true }],
          ["computer_act", { action: "focus" }],
          ["computer_act", { action: "key", keys: ["ctrl", "a"] }], // the driver DECLINES this one
          ["computer_act", { action: "scroll", delta_y: 120 }], // the driver presses Stop instead
        ]
      : [["computer_observe", { action: "list_windows" }]];
    if (tools.length >= plan.length) return text(`Done. Last result: ${last.slice(0, 200)}`);
    const [name, args] = plan[tools.length];
    send({ choices: [{ delta: { tool_calls: [{ index: 0, id: `c${tools.length}`, function: { name, arguments: JSON.stringify(args) } }] } }] });
    send({ choices: [{ delta: {}, finish_reason: "tool_calls" }] });
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;

/* ---------- target window ---------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ka-e2e-"));
const project = path.join(tmp, "project");
fs.mkdirSync(project);
const note = path.join(tmp, `${MARK}.txt`);
fs.writeFileSync(note, "KingAgent Phase 5.2 E2E target window.\r\n");
const notepad = spawn("notepad.exe", [note], { detached: true, stdio: "ignore" });
await sleep(2500);

/* ---------- packaged app over CDP ---------- */
const userData = path.join(tmp, "userdata");
// Packaged builds ignore --user-data-dir; KINGAGENT_USER_DATA (with KINGAGENT_DEVTOOLS=1) isolates the profile.
const app = spawn(EXE, [`--remote-debugging-port=${PORT}`], { env: { ...process.env, KINGAGENT_DEVTOOLS: "1", KINGAGENT_USER_DATA: userData }, stdio: "ignore" });
let page;
for (let i = 0; i < 60 && !page; i++) {
  await sleep(1000);
  try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === "page"); } catch { /* starting */ }
}
step("1 packaged app launches", !!page, EXE);
if (!page) { app.kill(); try { process.kill(notepad.pid); } catch { /* gone */ } server.close(); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.once("open", r));
let seq = 0;
const waiting = new Map();
ws.on("message", (m) => { const d = JSON.parse(m); waiting.get(d.id)?.(d); waiting.delete(d.id); });
const cdp = (method, params = {}) => new Promise((r) => { const id = ++seq; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => {
  const r = await cdp("Runtime.evaluate", { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? "eval failed");
  return r.result?.result?.value;
};
const shot = async (name) => { const r = await cdp("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(r.result.data, "base64")); };
const until = async (expr, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await js(expr).catch(() => null); if (v) return v; await sleep(250); } return null; };
const snap = () => js("return await window.king.computer.state()");

await until("return !!window.king && document.readyState === 'complete'");
// Safety: refuse to write anything unless the running app really uses the throw-away profile.
const actualUserData = await js("return (await window.king.app.info()).userDataPath");
const isolated = path.resolve(actualUserData ?? "").toLowerCase() === path.resolve(userData).toLowerCase();
step("0 isolated profile in use (user settings untouched)", isolated, `app userData=${actualUserData}`);
if (!isolated) { app.kill(); try { process.kill(notepad.pid); } catch { /* gone */ } server.close(); process.exit(1); }
await js(`
  const s = await window.king.settings.get();
  s.providers = s.providers.map((p) => p.id === "ollama" ? { ...p, baseUrl: ${JSON.stringify(baseUrl)}, model: "e2e-scripted", disabled: false } : p);
  s.activeProviderId = "ollama";
  s.permissions = { ...s.permissions, computerUse: "ask" };
  await window.king.settings.update(s);
  await window.king.project.openRecent(${JSON.stringify(project)});
  window.__events = [];
  window.king.on("agent:event", (e) => window.__events.push(e));
`);
await sleep(1500);

// 2–6: the user's own path in the Computer panel.
console.log("after setup:", await js("const s = await window.king.settings.get(); return JSON.stringify({ active: s.activeProviderId, recent: s.recentProjects, cu: s.permissions.computerUse })"));
// Open the project like a user: reload so the welcome screen lists it, then click it.
await cdp("Page.reload");
await sleep(4000);
await until("return !!window.king && document.readyState === 'complete'");
await js(`window.__events = []; window.king.on("agent:event", (e) => window.__events.push(e));`);
await until(`const el = document.querySelector('button[title=' + JSON.stringify(${JSON.stringify(project)}) + ']'); el?.click(); return !!el`, 15000);
if (!(await until(`return !!document.querySelector('[data-ui="side-computer"]')`, 30000))) {
  await shot("00-no-sidebar");
  console.log("DIAG buttons:", await js("return [...document.querySelectorAll('button[title]')].map((b) => b.title).slice(0, 15).join(' | ')"));
}
await js(`document.querySelector('[data-ui="side-computer"]').click()`);
step("2 Computer Workspace opens", !!(await until(`return !!document.querySelector('.computer-workspace-panel')`)));
await js(`document.querySelector('[data-ui="computer-refresh"]').click()`);
const listed = await until(`const s = await window.king.computer.state(); return s.windows.find((w) => w.title.includes(${JSON.stringify(MARK)}))`);
step("3 windows are discovered", !!listed, listed ? `${(await snap()).windows.length} windows; target "${listed.title}" id=${listed.id}` : "");
await js(`[...document.querySelectorAll('.computer-workspace-panel .list-item')].find((e) => e.textContent.includes(${JSON.stringify(MARK)}))?.querySelector('button')?.click()`);
step("4 target window selected in the panel", !!(await until(`return (await window.king.computer.state()).target?.title.includes(${JSON.stringify(MARK)})`)));
await js(`document.querySelector('[data-ui="computer-capture"]').click()`);
const img = await until(`const i = document.querySelector('.computer-shot img'); return i && i.src.startsWith('data:image/png;base64,') && i.naturalWidth > 0 && (i.naturalWidth + 'x' + i.naturalHeight)`);
step("5 screenshot captured", !!(await snap()).screenshot, JSON.stringify((await snap()).screenshot));
step("6 screenshot displayed in the renderer", !!img, img ?? "");
await shot("06-panel-screenshot");

// 7–14: an agent task through the real runtime (sessions → AgentManager → executeTool → gate).
const sid = await js(`const r = await window.king.sessions.create("manual"); await window.king.sessions.send(r.id, "Operate the ${MARK} Notepad window."); return r.id`);
const answered = new Set();
const dialogShown = [];
let stopped = false;
for (let i = 0; i < 240 && !stopped; i++) {
  await sleep(300);
  for (const r of await js("return await window.king.approvals.pending()")) {
    if (answered.has(r.id)) continue;
    await sleep(300); // let the dialog render
    const inDom = await js(`const d = document.querySelector('.dialog[role=dialog]'); return d ? d.textContent : null`);
    if (inDom) dialogShown.push(r.tool);
    if (r.tool === "computer/scroll") {
      await shot("12-pending-approval-before-stop");
      await js(`document.querySelector('[data-ui="computer-stop"]').click()`);
      stopped = true;
      break;
    }
    const approve = r.tool !== "computer/keyboard_shortcut";
    if (r.tool === "computer/capture_screen") await shot("08-approval-dialog");
    if (inDom && approve) await js(`document.querySelector('.dialog .btn.primary').click()`);
    else if (inDom) {
      await js(`[...document.querySelectorAll('.dialog-foot .btn')].find((b) => !/primary|ghost|danger/.test(b.className)).click()`);
      await sleep(200);
      await js(`document.querySelector('.dialog-foot .btn.danger').click()`);
    } else await js(`await window.king.approvals.respond({ id: ${JSON.stringify(r.id)}, approved: ${approve} })`);
    answered.add(r.id);
  }
}
const s1 = await snap();
const hist = s1.history.map((h) => `${h.action}:${h.outcome}`);
step("7 vision ran through the configured provider (image sent, observations shown)", visionRequests.some((v) => v.hasImage), `requests=${JSON.stringify(visionRequests)} snapshot vision=${JSON.stringify(s1.vision)}`);
step("8–9 approval requests shown in the approval dialog", dialogShown.length > 0, `dialogs: ${[...new Set(dialogShown)].join(", ")}`);
step("10 approved action executed and verified", hist.includes("focus:executed") && hist.includes("focus:verified"));
step("11 declined action not executed", hist.includes("keyboard_shortcut:rejected") && !hist.includes("keyboard_shortcut:executed"));
step("12 Stop pressed in the panel during a pending approval", stopped);
await sleep(1500);
const s2 = await snap();
const h2 = s2.history.map((h) => `${h.action}:${h.outcome}`);
const pendingAfter = await js("return (await window.king.approvals.pending()).length");
step("13 pending operation cancelled, never executed", s2.status === "cancelled" && !h2.includes("scroll:executed") && pendingAfter === 0, `status=${s2.status}, pending approvals=${pendingAfter}`);
step("14 session lock released", s2.ownerSessionId === null);
const done = await until(`return window.__events.find((e) => e.type === "done" && e.sessionId === ${JSON.stringify(sid)})`, 15000);
step("14b the owning agent task ended", !!done, done ? `done: ${done.reason}` : "");
await shot("13-after-stop");

// 15: stable after errors — reset, a second task acquires the desktop, the UI still answers.
await js(`document.querySelector('[data-ui="computer-reset"]')?.click()`);
await until(`return (await window.king.computer.state()).status === "idle"`);
script = "second";
const sid2 = await js(`const r = await window.king.sessions.create("manual"); await window.king.sessions.send(r.id, "List windows."); return r.id`);
for (let i = 0; i < 80; i++) {
  await sleep(250);
  for (const r of await js("return await window.king.approvals.pending()")) await js(`await window.king.approvals.respond({ id: ${JSON.stringify(r.id)}, approved: true })`);
  if (await js(`return !!window.__events.find((e) => e.type === "done" && e.sessionId === ${JSON.stringify(sid2)})`)) break;
}
const s3 = await snap();
step("15 app stable: a new task controls the desktop after Stop", s3.history.some((h) => h.action === "list_windows" && h.outcome === "executed") && s3.ownerSessionId === null && (await js("return 1 + 1")) === 2, `status=${s3.status}`);
await shot("15-second-task");
fs.writeFileSync(path.join(OUT, "history.json"), JSON.stringify({ first: s1.history, afterStop: s2.history, second: s3.history }, null, 1));

/* ---------- cleanup: the UIA helper must go with the app ---------- */
const helpersOf = () => execFileSync("powershell", ["-NoProfile", "-Command", `@(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.ParentProcessId -eq ${app.pid} }).Count`]).toString().trim();
const helpersRunning = helpersOf();
// A normal quit (window closed → before-quit → disposeUia), not a process-tree kill.
const exited = new Promise((r) => app.once("exit", () => r(true)));
await js("window.close()").catch(() => undefined);
ws.close();
const quit = await Promise.race([exited, sleep(15000).then(() => false)]);
step("app quits normally", quit === true);
if (!quit) execFileSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore" });
const count = () => execFileSync("powershell", ["-NoProfile", "-Command", `@(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.ParentProcessId -eq ${app.pid} }).Count`]).toString().trim();
const quitAt = Date.now();
let orphans = count();
while (orphans !== "0" && Date.now() - quitAt < 10000) { await sleep(500); orphans = count(); }
const helperGoneMs = Date.now() - quitAt;
step("cleanup: no helper process left after the app exits", orphans === "0", `helpers while running=${helpersRunning}; all gone ${helperGoneMs} ms after quit`);
try { process.kill(notepad.pid); } catch { /* gone */ }
try { execFileSync("taskkill", ["/FI", `WINDOWTITLE eq ${MARK}*`, "/F"], { stdio: "ignore" }); } catch { /* already closed */ }
server.close();
fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify(log, null, 1));
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
const failed = log.filter((l) => !l.ok).length;
console.log(`\n${log.length - failed}/${log.length} passed`);
process.exit(failed ? 1 : 0);
