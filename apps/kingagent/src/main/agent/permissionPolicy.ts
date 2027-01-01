/**
 * Permission policy: decides, for one operation the agent wants to perform, whether it
 * runs without asking ("allow"), needs the user's approval ("ask") or is refused ("deny").
 *
 * It combines the session's mode with the permission settings (Settings → Permissions),
 * which stay the baseline in every mode:
 *  - A category set to "deny" is refused in every mode.
 *  - Plan never writes, and runs only read-only inspection commands, with approval.
 *  - Manual asks exactly as the settings say (the behavior of the former Build mode).
 *  - Accept Edits approves ordinary workspace edits; everything else is as in Manual.
 *  - Auto also runs commands that the rules below recognise as read-only.
 *  - Sensitive targets (credential files, CI and editor configs that run code, agent
 *    instruction files), deleting files and high-risk commands (deleting, publishing,
 *    network, installs, system changes) always ask, whatever the mode or setting.
 *
 * This is a deterministic, rule-based policy, not a classifier. It errs towards asking:
 * a command it cannot parse with certainty is never treated as read-only, and it cannot
 * see what a program does once it runs. Workspace confinement (pathGuard) is enforced
 * separately and applies in every mode.
 */
import path from "node:path";
import type { PermissionMode, ToolPermissions } from "../../shared/types";
import type { SessionMode } from "../../shared/modes";
import type { MessageKey } from "../../shared/i18n";
import { approvalRequired } from "../windows/policy";

export type PolicyAction = "allow" | "ask" | "deny";
export type RiskLevel = "low" | "medium" | "high";

export type Operation =
  | { kind: "read"; tool: string; path?: string }
  | { kind: "git-read"; tool: string }
  | { kind: "write"; tool: string; path: string; outsideWorkspace?: boolean }
  | { kind: "delete"; tool: string; path?: string }
  | {
      kind: "command";
      command: string;
      isInsideWorkspace?: (arg: string) => boolean;
      /** Class from PowerShell's own parser (psAst.ts), when available; it can only make the result stricter. */
      astClass?: CommandClass;
      /** The user chose "Always allow" for exactly this text in this project. */
      userAllowed?: boolean;
    }
  | { kind: "mcp"; tool: string; permission: PermissionMode }
  /** Reading the web: `target` (address or search words) leaves this computer. */
  | { kind: "web"; tool: string; target: string }
  /** A click or keystroke on a web page in the agent's browser. */
  | { kind: "browser"; tool: string; target: string }
  /** A note that will be given to the model in every later conversation. */
  | { kind: "memory"; tool: string }
  /** A desktop action of the Computer Agent (windows/policy.ts says which ones change the desktop). */
  | { kind: "computer"; action: string; consequential: boolean; /** windows/policy.ts lowRiskInput: cannot send, delete, pay or sign in. */ lowRisk?: boolean };

export interface PolicyDecision {
  action: PolicyAction;
  risk: RiskLevel;
  /** Stable rule id, recorded in the activity log and used by tests. */
  rule: string;
  /** English, sent to the model when the action is refused and kept in the log. */
  reason: string;
  /** Localised explanation for the approval dialog and the activity log. */
  reasonKey: MessageKey;
  reasonVars?: Record<string, string | number>;
}

const d = (
  action: PolicyAction,
  risk: RiskLevel,
  rule: string,
  reason: string,
  reasonKey: MessageKey,
  reasonVars?: Record<string, string | number>,
): PolicyDecision => ({ action, risk, rule, reason, reasonKey, reasonVars });

/* ---------- sensitive paths ---------- */

/** Files that usually hold credentials; reading them sends their content to the model provider. */
const SECRET_FILE = [
  /^\.env(\..+)?$/i,
  /\.(pem|key|pfx|p12|jks|keystore|kdbx|ppk|gpg)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^\.(npmrc|pypirc|netrc|git-credentials|pgpass)$/i,
  /^(credentials|secrets?|service-account)(\.[a-z0-9_-]+)?\.(json|ya?ml|toml|ini|txt)$/i,
  /^credentials$/i,
];
/** Templates that by convention hold no real values. */
const SECRET_TEMPLATE = /^\.env\.(example|sample|template|dist|defaults)$/i;

/** Workspace files that make other programs run code, or that instruct coding agents. */
const CODE_RUNNING_PATH = [
  /^\.github\/(workflows|actions)\//i,
  /^\.gitlab-ci\.ya?ml$/i,
  /^\.circleci\//i,
  /^azure-pipelines\.ya?ml$/i,
  /^jenkinsfile$/i,
  /^\.husky\//i,
  /^\.githooks\//i,
  /^\.vscode\/(tasks|launch|settings)\.json$/i,
  /^\.devcontainer\//i,
  /^\.envrc$/i,
  /^\.gitmodules$/i,
  /^\.gitattributes$/i,
  /^(agents|kingagent|claude)\.md$/i,
  /^\.claude\//i,
];

function normalizeRel(p: string): string {
  return p.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
}

export function isSecretPath(p: string): boolean {
  const base = path.posix.basename(normalizeRel(p));
  if (SECRET_TEMPLATE.test(base)) return false;
  return SECRET_FILE.some((re) => re.test(base));
}

/** Why a write to `p` (relative to the workspace root) needs approval in every mode, or null. */
export function sensitiveWriteReason(p: string): "secret" | "code" | null {
  const rel = normalizeRel(p);
  if (isSecretPath(rel)) return "secret";
  if (CODE_RUNNING_PATH.some((re) => re.test(rel))) return "code";
  return null;
}

/* ---------- commands ---------- */

/**
 * read-only: lists, prints metadata or reads explicitly named, non-secret workspace files.
 * inspect:   reads only, but may read many files (content search) or run helpers (git).
 * normal:    anything else, including everything the rules cannot parse.
 * high:      deletes, rewrites git history, publishes, uses the network, installs packages,
 *            runs dynamic code, changes the system or reads credentials.
 */
export type CommandClass = "read-only" | "inspect" | "normal" | "high";

export interface CommandAnalysis {
  cls: CommandClass;
  /** What made a command high-risk; empty otherwise. */
  flags: string[];
}

const READ_ONLY_PROGRAMS = new Set([
  "ls", "dir", "pwd", "cat", "type", "head", "tail", "wc", "tree", "echo",
  "get-childitem", "gci", "get-content", "gc", "get-location", "get-item", "gi", "test-path", "resolve-path", "rvpa",
  "measure-object", "measure", "select-object", "select", "sort-object", "format-list", "fl", "format-table", "ft",
  "write-output", "out-string", "get-date", "get-filehash", "split-path", "join-path",
]);

/** Content search reads many files at once (possibly credential files), so it is "inspect". */
const SEARCH_PROGRAMS = new Set(["grep", "rg", "findstr", "select-string", "sls"]);

/** Programs whose `--version` is harmless. */
const VERSION_PROGRAMS = new Set(["node", "npm", "npx", "pnpm", "yarn", "python", "python3", "py", "pip", "git", "dotnet", "java", "go", "cargo", "rustc", "tsc", "deno", "bun"]);

/**
 * Git subcommands that only read. They are "inspect", not "read-only": git runs helper
 * programs named in the repository's own config (fsmonitor, pager, diff drivers), so in an
 * untrusted repository even `git status` can run code. The built-in git_status and git_diff
 * tools switch those helpers off; shell git asks in Auto.
 */
const GIT_READ = new Set(["status", "diff", "log", "show", "rev-parse", "ls-files", "blame", "describe", "shortlog", "grep", "cat-file", "ls-tree", "show-ref", "merge-base"]);

/** A word in command position: at the start, or after whitespace or a separator, and followed by whitespace or the end. */
const cmd = (words: string) => new RegExp(`(^|[\\s;&|(])(${words})(\\.exe)?(?=\\s|$)`, "i");

const HIGH_RISK: Array<[string, RegExp]> = [
  ["delete", cmd("rm|del|erase|rmdir|rd|ri|remove-item|clear-content|clc|move-item|mv|move|rename-item|ren")],
  ["delete", /\bgit\s+(clean|rm|mv)\b/i],
  // .NET calls: [IO.File]::Delete(…), [IO.Directory]::Move(…), (Get-Item x).Delete()
  ["delete", /\]\s*::\s*(delete|move)\w*\s*\(|\)\s*\.\s*(delete|moveto)\s*\(/i],
  ["git-history", /\bgit\s+(push|reset\s+--hard|rebase|filter-branch|filter-repo|update-ref|reflog\s+(delete|expire)|gc\s+--prune)\b/i],
  ["git-history", /\bgit\s+(checkout|restore)\s+(--\s|\.|-f\b|--force\b)/i],
  ["git-history", /\bgit\s+(branch|tag)\s+(-d|-D|--delete)\b/i],
  ["publish", /\b(npm|pnpm|yarn|bun)\s+publish\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bvsce\s+publish\b|\bdocker\s+push\b|\bnuget\s+push\b|\bgh\s+(release|pr\s+merge|repo\s+(create|delete))\b/i],
  ["network", cmd("curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer|bitsadmin|scp|sftp|ftp|ssh|nc|ncat|telnet")],
  ["network", /\bcertutil(\.exe)?\s.*-urlcache\b|net\.webclient|downloadstring|downloadfile/i],
  ["install", /\b(npm|pnpm|yarn|bun)\s+(i|install|add|ci|update|up|dlx|exec)\b|(^|[\s;&|(])npx\s|\bpip3?\s+install\b|\buv\s+(pip|add)\b|\bcargo\s+install\b|\bgo\s+(install|get)\b|\b(choco|winget|scoop)\s+(install|upgrade|uninstall)\b|\bdotnet\s+(add|tool\s+install)\b/i],
  ["dynamic-code", cmd("iex|invoke-expression|invoke-command|icm|start-job|add-type")],
  ["dynamic-code", /\bdiagnostics\.process\s*\]\s*::\s*start\b/i],
  ["dynamic-code", /\|\s*(sh|bash|zsh|pwsh|powershell|cmd)\b|\s-(enc|encodedcommand|e)\s+[A-Za-z0-9+/=]{16,}/i],
  ["system", cmd("format|diskpart|bcdedit|shutdown|restart-computer|stop-computer|schtasks|set-executionpolicy|takeown|icacls|cacls|runas|sudo|new-service|set-service|stop-process|kill|taskkill|setx")],
  ["system", /\breg(\.exe)?\s+(add|delete|import)\b|set-itemproperty\s.*hk(lm|cu)|\bsc(\.exe)?\s+(create|config|delete)\b|\bnet\s+(user|localgroup)\b|start-process\s.*-verb\s+runas/i],
  ["secrets", /\$env:|\bprintenv\b|(get-childitem|gci|ls|dir)\s+env:|\[environment\]::getenvironmentvariable|(^|[\s;&|(])(cmdkey|vaultcmd|get-storedcredential)(?=\s|$)/i],
  ["secrets", /%[A-Z][A-Z0-9_]{2,}%/],
];

/** Split on command separators. A quoted separator also splits, which only makes the result stricter. */
function segments(command: string): string[] {
  return command
    .split(/&&|\|\||[;\n\r|]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function tokens(segment: string): string[] {
  return (segment.match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? []).map((t) => t.replace(/^(["'])(.*)\1$/, "$2"));
}

/** Git's global options that take their value as the next word (`git -C dir push`). */
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env", "--super-prefix", "--attr-source"]);

/** The program a word names: no call operator or bracket in front, no folder, no extension. */
function programName(word: string): string {
  return word.replace(/^[({&]+/, "").replace(/^.*[\\/]/, "").replace(/\.(exe|cmd|bat|ps1)$/i, "");
}

/**
 * Other spellings of the same command, in the plain form the HIGH_RISK patterns expect.
 * They are checked in addition to the text itself, so they can only add a flag.
 */
function plainForms(command: string): string[] {
  // PowerShell's escape character inside a word: Remove`-Item
  const text = command.replace(/(?<=[\w-])`(?=[\w-])/g, "");
  // The call operators run a program given as a string or a path: & 'C:\Program Files\Git\git.exe' push
  const called = text.replace(/(^|[\s;&|({])[&.]\s*("[^"]*"|'[^']*'|[^\s"';&|]*[\\/][^\s"';&|]*)/g, (_m, before: string, target: string) => {
    return `${before} ${programName(target.replace(/^(["'])(.*)\1$/, "$2"))}`;
  });
  const forms = [text, called];
  for (const segment of segments(called)) {
    // Quotes may start inside a word: --git-dir="C:/my repo/.git"
    const words = (segment.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? []).map((w) => w.replace(/["']/g, ""));
    words.forEach((word, i) => {
      if (programName(word).toLowerCase() !== "git") return;
      let next = i + 1;
      while (words[next]?.startsWith("-")) next += GIT_VALUE_OPTIONS.has(words[next]!) ? 2 : 1;
      forms.push(["git", ...words.slice(next)].join(" "));
    });
  }
  return forms;
}

/** Flags that write a file, run a program or delete; they make any command "normal". */
const UNSAFE_FLAG = /^-{1,2}(o|out|output|outfile|outputfile|delete|exec|execdir|ok|fprint|fls|remove|force|pre|ext-diff|textconv|upload-pack|receive-pack)(?![a-z])/i;

/**
 * PowerShell provider paths reach outside the workspace whatever the path looks like:
 * `FileSystem::C:\…`, `Microsoft.PowerShell.Core\FileSystem::…`, and drives of other
 * providers such as `HKCU:`, `HKLM:`, `Env:`, `Cert:`, `Variable:`, `Function:`, `WSMan:`
 * (a single letter before ":" is an ordinary drive, refused separately).
 */
const PROVIDER_PATH = /::|^[A-Za-z][A-Za-z0-9_.-]+:/;

/** An argument a read-only command may take: a safe flag, or a plain path inside the workspace that is not a credential file. */
function safeArg(arg: string, isInside?: (arg: string) => boolean): boolean {
  if (!arg) return true;
  if (/^-/.test(arg)) {
    if (UNSAFE_FLAG.test(arg)) return false;
    // PowerShell's "-Path:value" form carries a path in the flag itself.
    const colon = arg.indexOf(":");
    return colon < 0 || safeArg(arg.slice(colon + 1), isInside);
  }
  if (PROVIDER_PATH.test(arg)) return false;
  // PowerShell reads "a,b" as two arguments and accepts typographic quotes and dashes.
  if (/[,\u2018\u2019\u201A\u201B\u201C\u201D\u201E\u2013\u2014\u2015]/.test(arg)) return false;
  if (/[*?[\]]/.test(arg)) return false; // a wildcard can match credential files
  if (/^[a-z]:/i.test(arg) || arg.startsWith("/") || arg.startsWith("\\") || arg.startsWith("~")) return false;
  if (arg.split(/[\\/]/).includes("..")) return false;
  if (isSecretPath(arg)) return false;
  if (isInside && !isInside(arg)) return false; // e.g. a link that leads out of the workspace
  return true;
}

/** Characters that let a shell run or expand something other than what the words say. */
const SHELL_META = /[`$(){}<>&@%^!]/;

function segmentClass(segment: string, isInside?: (arg: string) => boolean): CommandClass {
  if (SHELL_META.test(segment)) return "normal";
  return classifyTokens(tokens(segment), isInside);
}

/** Class of one command given as words: the program, then its arguments (as the shell passes them). */
export function classifyTokens(words: readonly string[], isInside?: (arg: string) => boolean): CommandClass {
  const [prog, ...args] = words;
  if (!prog) return "normal";
  const name = prog.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
  if (args.length === 1 && /^(--version|-v|-V|version)$/.test(args[0]!) && VERSION_PROGRAMS.has(name)) return "read-only";
  if (name === "git") {
    if (!GIT_READ.has((args[0] ?? "").toLowerCase())) return "normal";
    return args.slice(1).every((a) => safeArg(a, isInside) || (!/^-/.test(a) && /^[\w./:@^~-]+$/.test(a) && !a.includes(".."))) ? "inspect" : "normal";
  }
  if (SEARCH_PROGRAMS.has(name)) {
    const ok = (a: string): boolean =>
      /^-/.test(a)
        ? !UNSAFE_FLAG.test(a) && (a.indexOf(":") < 0 || ok(a.slice(a.indexOf(":") + 1)))
        : !/^[a-z]:|^[\\/~]/i.test(a) && !PROVIDER_PATH.test(a) && !a.split(/[\\/]/).includes("..");
    return args.every(ok) ? "inspect" : "normal";
  }
  if (!READ_ONLY_PROGRAMS.has(name)) return "normal";
  return args.every((a) => safeArg(a, isInside)) ? "read-only" : "normal";
}

const CLASS_RANK: Record<CommandClass, number> = { "read-only": 0, inspect: 1, normal: 2, high: 3 };

export function stricterClass(a: CommandClass, b: CommandClass): CommandClass {
  return CLASS_RANK[a] >= CLASS_RANK[b] ? a : b;
}

/** Classify a shell command. Unknown or unparseable means "normal", never read-only. */
export function analyzeCommand(command: string, isInsideWorkspace?: (arg: string) => boolean, astClass?: CommandClass): CommandAnalysis {
  const base = analyzeByPattern(command, isInsideWorkspace);
  // The parser's view can only make a command stricter, never looser.
  return astClass && base.cls !== "high" ? { cls: stricterClass(base.cls, astClass), flags: base.flags } : base;
}

function analyzeByPattern(command: string, isInsideWorkspace?: (arg: string) => boolean): CommandAnalysis {
  const forms = [command, ...plainForms(command)];
  const flags = [...new Set(HIGH_RISK.filter(([, re]) => forms.some((f) => re.test(f))).map(([flag]) => flag))];
  if (flags.length) return { cls: "high", flags };
  const parts = segments(command);
  if (!parts.length) return { cls: "normal", flags };
  const classes = parts.map((s) => segmentClass(s, isInsideWorkspace));
  if (classes.every((c) => c === "read-only")) return { cls: "read-only", flags };
  if (classes.every((c) => c === "read-only" || c === "inspect")) return { cls: "inspect", flags };
  return { cls: "normal", flags };
}

/* ---------- decisions ---------- */

export const MODE_LABEL: Record<SessionMode, string> = { auto: "Auto", acceptEdits: "Accept Edits", plan: "Plan", manual: "Manual" };

function fromSetting(setting: PermissionMode, risk: RiskLevel, rule: string, what: string): PolicyDecision {
  if (setting === "allow") return d("allow", risk, `${rule}:setting-allow`, `${what}: allowed by the permission settings.`, "main.policy.settingAllow");
  if (setting === "deny") return d("deny", risk, `${rule}:setting-deny`, `Blocked by KingAgent permission settings (${what}).`, "main.policy.settingDeny");
  return d("ask", risk, `${rule}:setting-ask`, `${what}: the permission settings ask first.`, "main.policy.settingAsk");
}

/** The policy's decision for one operation in one mode. Pure: same input, same answer. */
export function decide(op: Operation, mode: SessionMode, perms: ToolPermissions): PolicyDecision {
  switch (op.kind) {
    case "read":
    case "git-read": {
      if (op.kind === "git-read" && perms.git === "deny") return fromSetting("deny", "low", "git", "Git operations");
      if (perms.readFiles === "deny") return fromSetting("deny", "low", "read", "Reading files");
      if (op.kind === "read" && op.path && isSecretPath(op.path)) {
        return d("ask", "medium", "read:secret-file", "This file may contain credentials; its content would be sent to the model provider.", "main.policy.secretRead", { path: op.path });
      }
      return fromSetting(perms.readFiles, "low", "read", "Reading files");
    }
    case "write": {
      if (mode === "plan") return d("deny", "medium", "write:plan", "Plan mode is read-only. Finish the plan; the user approves it before implementation.", "main.policy.planNoWrite");
      if (perms.writeFiles === "deny") return fromSetting("deny", "medium", "write", "Editing files");
      // KingAgent's own tools cannot write outside the workspace at all; this is for external agents.
      if (op.outsideWorkspace) return d("ask", "high", "write:outside-workspace", "This change is outside the workspace, so it always needs approval.", "main.policy.outsideWrite");
      const sensitive = sensitiveWriteReason(op.path);
      if (sensitive === "secret") return d("ask", "high", "write:secret-file", "This file may hold credentials, so changing it always needs approval.", "main.policy.secretWrite", { path: op.path });
      if (sensitive === "code") return d("ask", "high", "write:code-config", "This file makes tools or agents run code or follow instructions, so changing it always needs approval.", "main.policy.codeConfigWrite", { path: op.path });
      if (mode === "acceptEdits" || mode === "auto") {
        return d("allow", "low", `write:${mode}`, `${MODE_LABEL[mode]} mode accepts workspace edits.`, "main.policy.modeAcceptsEdits", { mode: MODE_LABEL[mode] });
      }
      return fromSetting(perms.writeFiles, "medium", "write", "Editing files");
    }
    case "delete": {
      if (mode === "plan") return d("deny", "high", "delete:plan", "Plan mode is read-only. Finish the plan; the user approves it before implementation.", "main.policy.planNoWrite");
      if (perms.writeFiles === "deny") return fromSetting("deny", "high", "delete", "Editing files");
      return d("ask", "high", "delete:always-ask", "Deleting or moving files always needs approval.", "main.policy.deleteAsk");
    }
    case "command": {
      if (perms.runCommands === "deny") return fromSetting("deny", "medium", "command", "Running commands");
      const a = analyzeCommand(op.command, op.isInsideWorkspace, op.astClass);
      if (mode === "plan") {
        if (a.cls === "read-only" || a.cls === "inspect") {
          return perms.runCommands === "allow"
            ? fromSetting("allow", "low", "command:plan-inspect", "Running commands")
            : d("ask", "low", "command:plan-inspect", "Plan mode runs read-only inspection commands with the user's approval.", "main.policy.planInspect");
        }
        return d("deny", a.cls === "high" ? "high" : "medium", "command:plan", "Plan mode runs only read-only inspection commands (listing, reading, searching, git status/diff/log). Finish the plan instead.", "main.policy.planNoCommand");
      }
      if (a.cls === "high") {
        return d("ask", "high", `command:high:${a.flags.join("+")}`, `High-risk command (${a.flags.join(", ")}): always needs approval.`, "main.policy.highRisk", { flags: a.flags.join(", ") });
      }
      // After Plan mode, the deny setting and the high-risk rules, which it cannot lift.
      if (op.userAllowed) return d("allow", "low", "command:user-allowed", "The user always allows this command in this project.", "main.policy.userAllowed");
      if (mode === "auto" && a.cls === "read-only") return d("allow", "low", "command:auto-read-only", "Auto mode runs read-only inspection commands.", "main.policy.autoReadOnly");
      if (mode === "auto" && perms.runCommands === "ask") {
        return a.cls === "inspect"
          ? d("ask", "low", "command:auto-inspect", "Content search and shell git can read many files or run helpers from the repository's config, so they ask first.", "main.policy.inspectAsk")
          : d("ask", "medium", "command:auto-normal", "Not a recognised read-only command, so it needs approval.", "main.policy.notReadOnly");
      }
      return fromSetting(perms.runCommands, a.cls === "normal" ? "medium" : "low", "command", "Running commands");
    }
    case "web": {
      const setting = perms.web ?? "ask";
      if (setting === "deny") return fromSetting("deny", "medium", "web", "Web access");
      // A page or file can ask the agent to send data away inside an address.
      if (redactSecrets(op.target) !== op.target) return d("ask", "high", "web:secret-like", "The address or search contains something that looks like a key or password.", "main.policy.webSecret");
      return fromSetting(setting, setting === "allow" ? "low" : "medium", "web", "Web access");
    }
    case "browser": {
      if ((perms.web ?? "ask") === "deny") return fromSetting("deny", "high", "browser", "Web access");
      if (mode === "plan") return d("deny", "high", "browser:plan", "Plan mode is read-only: nothing can be clicked or typed.", "main.policy.planNoBrowser");
      // A click can send, buy or delete, so no setting or mode lifts the question.
      return d("ask", "high", "browser:always-ask", "Clicking and typing on web pages always need the user's approval.", "main.policy.browserAsk");
    }
    case "memory":
      return mode === "plan"
        ? d("deny", "medium", "memory:plan", "Plan mode is read-only.", "main.policy.planNoWrite")
        : d("ask", "medium", "memory:always-ask", "Saved notes affect later conversations, so each one needs approval.", "main.policy.memoryAsk");
    case "mcp": {
      if (op.permission === "deny") return fromSetting("deny", "medium", "mcp", "This MCP tool");
      if (mode === "plan" && op.permission !== "allow") {
        return d("deny", "medium", "mcp:plan", "Plan mode is read-only: MCP tools that need approval are not available until the plan is approved.", "main.policy.planNoMcp");
      }
      return fromSetting(op.permission, op.permission === "allow" ? "low" : "medium", "mcp", "This MCP tool");
    }
    case "computer": {
      const setting = perms.computerUse ?? "ask";
      if (setting === "deny") return fromSetting("deny", "high", "computer", "Computer use");
      if (mode === "plan" && op.consequential) {
        return d("deny", "high", "computer:plan", "Plan mode is read-only: the Computer Agent cannot click, type or press keys until the plan is approved.", "main.policy.planNoComputer");
      }
      if (!approvalRequired({ kind: op.action as "list_windows" })) return fromSetting(setting, "low", "computer", "Computer use");
      // Only the user's explicit "allow" lifts the prompt, and only for input that cannot send, delete, pay or sign in.
      if (setting === "allow" && op.consequential && op.lowRisk === true) {
        return d("allow", "low", `computer:${op.action}:low-risk`, "Low-risk desktop input, allowed by the permission settings.", "main.policy.computerLowRisk");
      }
      // Screenshots leave the window's content with the model; input changes the desktop. Always ask.
      return d("ask", op.consequential ? "high" : "medium", `computer:${op.action}`, "Desktop actions and screenshots always need the user's approval.", "main.policy.computerAsk");
    }
  }
}

/* ---------- secrets in approval dialogs ---------- */

const HIDDEN = "••••••";
const TOKEN_PATTERNS: RegExp[] = [
  /\b(sk-ant-|sk-proj-|sk-or-|sk-)[A-Za-z0-9_-]{16,}/g,
  /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bhf_[A-Za-z0-9]{30,}/g,
];

/**
 * Hide credential values in text shown in an approval dialog (commands, tool arguments).
 * The operation itself is unchanged; only what is displayed is masked.
 */
export function redactSecrets(text: string): string {
  let out = text
    .replace(/(\b(?:bearer|basic|token)\s+)[A-Za-z0-9._~+/=-]{8,}/gi, `$1${HIDDEN}`)
    .replace(/(:\/\/[^/\s:@]+:)[^@\s/]+@/g, `$1${HIDDEN}@`)
    .replace(
      /(\b[\w-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret)\b["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s&;,"']+)/gi,
      `$1${HIDDEN}`,
    );
  for (const re of TOKEN_PATTERNS) out = out.replace(re, HIDDEN);
  return out;
}

/** Copy of MCP tool arguments for display: values under credential-like keys and token-shaped strings are hidden. */
export function redactArgs(value: unknown, depth = 0): unknown {
  if (depth > 8) return "…";
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.map((v) => redactArgs(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = /password|passwd|secret|token|api_?key|apikey|credential|private_?key|authorization|cookie/i.test(k) && v !== null && v !== "" ? HIDDEN : redactArgs(v, depth + 1);
    }
    return out;
  }
  return value;
}
