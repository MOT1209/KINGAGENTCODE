/** REA and every package it depends on, by name, as installed (used for asarUnpack). */
const fs = require("node:fs");
const path = require("node:path");

const REA = "rea-agents";

/** Names of REA and every package it depends on (dependencies + optionalDependencies), as installed. */
function reaDependencyNames(projectDir = path.join(__dirname, "..")) {
  const root = path.resolve(projectDir);
  const findPkg = (from, name) => {
    for (let d = from; ; d = path.dirname(d)) {
      const c = path.join(d, "node_modules", name);
      if (fs.existsSync(path.join(c, "package.json"))) return c;
      if (d === root || path.dirname(d) === d) return null;
    }
  };
  const names = new Set();
  const seen = new Set();
  const walk = (dir) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    names.add(pkg.name);
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
      const found = findPkg(dir, dep);
      if (found) walk(found); // a missing optional dependency (another platform) is fine
    }
  };
  const start = findPkg(root, REA);
  if (!start) throw new Error(`${REA} is not installed; run npm ci first.`);
  walk(start);
  return [...names].sort();
}

module.exports = { reaDependencyNames };
