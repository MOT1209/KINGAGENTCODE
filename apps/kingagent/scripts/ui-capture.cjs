// Development-only visual check of the REAL Electron app (no browser, no stubbed bridge).
//
//   npm run build
//   npx electron scripts/ui-capture.cjs <outDir> <lang en|ar|de> <theme dark|light> <projectDir>
//
// It starts the built app (out/main/index.js) with a throw-away profile (KINGAGENT_USER_DATA, a
// dev-only switch of main/index.ts), so the user's settings, keys and sessions are never read or
// changed. It opens <projectDir> through the welcome screen, then for each size and scenario it
// screenshots the window and records layout problems found by DOM measurement.
//
// The main window cannot be smaller than 1040×640 (main/index.ts). Smaller CSS viewports, which
// users reach with View → Zoom in, are produced the same way: a larger zoom factor on a window at
// least 1040×640. The effective CSS size is what the file names and report show.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const [outDir, lang, theme, projectDir] = process.argv.slice(-4).map(String);
const SIZES = [
  [760, 600],
  [800, 600],
  [1024, 768],
  [1280, 720],
  [1440, 900],
  [1920, 1080],
];
const MIN_W = 1040;
const MIN_H = 640;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ka-ui-"));
fs.writeFileSync(path.join(profile, "settings.json"), JSON.stringify({ language: lang, theme, recentProjects: [path.resolve(projectDir)] }));
process.env.KINGAGENT_USER_DATA = profile;
fs.mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];

// Runs in the page: problems a user would see. Scroll containers are allowed to overflow.
const MEASURE = `(() => {
  const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
  const out = [];
  const de = document.documentElement;
  if (de.scrollWidth > vw + 1) out.push("page scrolls horizontally (" + de.scrollWidth + " > " + vw + ")");
  const inScroller = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const cs = getComputedStyle(p); if (/(auto|scroll)/.test(cs.overflowX + " " + cs.overflowY)) return true; } return false; };
  for (const el of document.querySelectorAll("button, input, select, textarea, [role=button], [role=tab]")) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden") continue;
    if ((r.right > vw + 1 || r.left < -1 || r.bottom > vh + 1) && !inScroller(el)) {
      out.push("control outside the window: " + (el.getAttribute("aria-label") || el.textContent.trim().slice(0, 30) || el.tagName));
    }
  }
  for (const el of document.querySelectorAll(".dialog, .overlay > *")) {
    const r = el.getBoundingClientRect();
    if (r.width && (r.right > vw + 1 || r.left < -1 || r.bottom > vh + 1 || r.top < -1)) out.push("dialog clipped: " + Math.round(r.left) + "," + Math.round(r.top) + " " + Math.round(r.width) + "×" + Math.round(r.height));
  }
  return [...new Set(out)];
})()`;

const js = (win, code) => win.webContents.executeJavaScript(code, true);

async function waitFor(win, expr, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await js(win, `Boolean(${expr})`).catch(() => false)) return true;
    await sleep(200);
  }
  return false;
}

async function run(win) {
  const report = { lang, theme, method: "real Electron window, built app, throw-away profile", shots: [] };
  win.webContents.on("console-message", (_e, level, message) => level >= 3 && errors.push(message));
  win.webContents.on("render-process-gone", (_e, d) => errors.push(`renderer gone: ${d.reason}`));
  await waitFor(win, `document.querySelector(".welcome, .body")`);
  // Open the project from the welcome screen's recent list (the normal user path).
  const name = path.basename(path.resolve(projectDir));
  await js(win, `[...document.querySelectorAll("button")].find((b) => b.textContent.includes(${JSON.stringify(name)}))?.click()`);
  if (!(await waitFor(win, `document.querySelector(".body .center")`, 30000))) throw new Error("the project did not open");
  await sleep(1500);

  const scenarios = [
    ["workspace", null],
    ["agents", `document.querySelector('[data-ui="side-agents"]')?.click()`],
    ["settings", `document.querySelector(".activitybar > button:last-of-type")?.click()`],
  ];
  for (const [W, H] of SIZES) {
    const zoom = Math.max(1, MIN_W / W, MIN_H / H);
    win.setContentSize(Math.round(W * zoom), Math.round(H * zoom));
    win.webContents.setZoomFactor(zoom);
    for (const [scenario, action] of scenarios) {
      if (action) await js(win, action);
      await sleep(700);
      const css = await js(win, `[document.documentElement.clientWidth, document.documentElement.clientHeight]`);
      const issues = await js(win, MEASURE);
      const file = `${lang}-${theme}-${scenario}-${W}x${H}.png`;
      fs.writeFileSync(path.join(outDir, file), (await win.webContents.capturePage()).toPNG());
      report.shots.push({ scenario, target: `${W}x${H}`, cssViewport: `${css[0]}x${css[1]}`, zoom: Number(zoom.toFixed(3)), file, issues });
      // back to the workspace for the next scenario
      if (scenario === "settings") await js(win, `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      if (scenario === "agents") await js(win, `document.querySelector(".tabs [role=tab]")?.click()`);
      await sleep(300);
    }
  }
  report.consoleErrors = errors;
  fs.writeFileSync(path.join(outDir, `report-${lang}-${theme}.json`), JSON.stringify(report, null, 2));
}

app.on("browser-window-created", (_e, win) => {
  // The splash window has no minimum size; the main window does.
  win.webContents.once("did-finish-load", () => {
    if (win.getMinimumSize()[0] < MIN_W) return;
    run(win)
      .catch((e) => {
        fs.writeFileSync(path.join(outDir, `report-${lang}-${theme}.json`), JSON.stringify({ lang, theme, fatal: String(e && e.stack ? e.stack : e), consoleErrors: errors }, null, 2));
      })
      .finally(() => {
        fs.rmSync(profile, { recursive: true, force: true });
        app.exit(0);
        // Child processes (for example the REA server) can keep Electron alive: make sure it ends.
        setTimeout(() => process.exit(0), 3000).unref?.();
      });
  });
});

require(path.join(__dirname, "../out/main/index.js"));
