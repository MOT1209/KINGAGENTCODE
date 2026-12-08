// rea-agents@7.0.0 ships its own copy of cross-spawn 7.0.6 inside its tarball
// (bundleDependencies), so npm `overrides` cannot replace it. That version has
// Windows command-injection advisories (GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh,
// GHSA-w3gc-668g-rf8f). This script replaces the bundled copy with the patched
// cross-spawn KingAgent already depends on. Same major version, same
// dependencies, so the swap is drop-in. Runs after every `npm install` / `npm ci`.
// Remove it once rea-agents ships cross-spawn >= 7.1.1.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "node_modules", "cross-spawn");
const target = path.join(root, "node_modules", "rea-agents", "node_modules", "cross-spawn");

function version(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).version;
  } catch {
    return null;
  }
}

function atLeast(v, min) {
  const a = v.split(".").map(Number);
  const b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

const have = version(target);
const patched = version(source);
if (!have) {
  console.log("[patch-bundled-deps] rea-agents' cross-spawn not found; nothing to do.");
} else if (atLeast(have, "7.1.1")) {
  console.log(`[patch-bundled-deps] rea-agents' cross-spawn is ${have}; already safe.`);
} else if (!patched || !atLeast(patched, "7.1.1")) {
  console.error(`[patch-bundled-deps] patched cross-spawn missing (found ${patched}); rea-agents keeps ${have}.`);
  process.exitCode = 1;
} else {
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(source, target, { recursive: true, filter: (src) => !src.includes(`${path.sep}node_modules${path.sep}`, source.length) });
  console.log(`[patch-bundled-deps] rea-agents' cross-spawn ${have} -> ${patched}.`);
}
