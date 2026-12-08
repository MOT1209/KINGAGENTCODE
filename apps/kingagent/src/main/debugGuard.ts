// Packaged builds refuse to start with debugging switches. --remote-debugging-port /
// --remote-debugging-pipe open the UI, and --inspect* the main process, to any program
// of the same Windows user, which could then read decrypted keys or drive the agent.
// The Electron fuse EnableNodeCliInspectArguments (electron-builder.yml) also disables
// --inspect at the runtime level; this check covers the Chromium switches no fuse controls.
// KINGAGENT_DEVTOOLS=1 (the documented support switch) lets them through.

const BLOCKED = /^--(?:remote-debugging-port|remote-debugging-pipe|remote-debugging-address|inspect|inspect-brk|inspect-port|inspect-publish-uid|debug|debug-brk)(?:=|$)/i;

/** Debugging switches present on a command line (Electron's own argv form). */
export function debuggingSwitches(argv: readonly string[]): string[] {
  return argv.filter((a) => BLOCKED.test(a));
}

export function shouldRefuseDebugging(argv: readonly string[], packaged: boolean, env: NodeJS.ProcessEnv): boolean {
  return packaged && env.KINGAGENT_DEVTOOLS !== "1" && debuggingSwitches(argv).length > 0;
}
