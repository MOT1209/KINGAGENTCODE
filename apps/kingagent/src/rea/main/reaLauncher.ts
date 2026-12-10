import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import type { McpServerConfig } from "../../shared/types";
import { REA_BUNDLED_COMMAND, REA_PACKAGE } from "../shared/reaConfig";

export interface LaunchSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/**
 * In the packaged app, require.resolve answers with a path inside app.asar even for files that
 * electron-builder unpacked. REA runs as its own Node process and loads its dependencies from
 * disk, so it must start from app.asar.unpacked, where it and its dependencies really are.
 */
export function unpackedPath(p: string): string {
  return p.replace(/([\\/])app\.asar([\\/])/, "$1app.asar.unpacked$2");
}

/** Path to the bundled REA CLI entry point, or null if the package is missing. */
export function bundledReaEntry(): string | null {
  try {
    const req = createRequire(__filename);
    const pkgJson = req.resolve(`${REA_PACKAGE}/package.json`);
    const entry = unpackedPath(path.join(path.dirname(pkgJson), "scripts", "rea.mjs"));
    return fs.existsSync(entry) ? entry : null;
  } catch {
    return null;
  }
}

/**
 * Resolve how to start an MCP server. The bundled REA server runs on the Node
 * runtime embedded in Electron (ELECTRON_RUN_AS_NODE), which meets REA's Node
 * requirement even when the system Node.js is older. Other servers run as configured.
 */
export function resolveLaunch(cfg: McpServerConfig): LaunchSpec {
  if (cfg.command !== REA_BUNDLED_COMMAND) {
    return { command: cfg.command, args: cfg.args, env: cfg.env ?? {} };
  }
  const entry = bundledReaEntry();
  if (!entry) {
    throw new Error(
      `The bundled ${REA_PACKAGE} package was not found. Reinstall KingAgent, or set the REA server command to "npx" with args "-y rea-agents@latest mcp".`,
    );
  }
  return {
    command: process.execPath,
    args: [entry, ...cfg.args],
    env: { ...(cfg.env ?? {}), ELECTRON_RUN_AS_NODE: "1" },
  };
}
