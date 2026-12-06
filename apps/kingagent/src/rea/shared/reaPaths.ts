/**
 * REA's path arguments are validated as "absolute local filesystem path" and, in
 * rea-agents 7.0.0, reject Windows paths written with backslashes
 * (`C:\dir\file.exe`) while accepting the same path with forward slashes
 * (`C:/dir/file.exe`). Models and users on Windows naturally write backslashes,
 * so KingAgent rewrites them before calling REA. Windows accepts both forms.
 *
 * Only top-level arguments that name a path are touched (`path`, `paths`,
 * `program`, `*_path`), and only values that are absolute Windows paths
 * (drive-letter or UNC). Everything else passes through unchanged.
 */
const PATH_KEY = /^(path|paths|program|.+_path)$/i;
const WINDOWS_ABSOLUTE = /^(?:[A-Za-z]:\\|\\\\[^\\])/;

function normalizeValue(value: unknown): unknown {
  if (typeof value === "string" && WINDOWS_ABSOLUTE.test(value)) return value.replace(/\\/g, "/");
  if (Array.isArray(value)) return value.map(normalizeValue);
  return value;
}

export function normalizeReaPathArgs(args: Record<string, unknown>): Record<string, unknown> {
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    const next = PATH_KEY.test(key) ? normalizeValue(value) : value;
    if (next !== value) changed = true;
    out[key] = next;
  }
  return changed ? out : args;
}
