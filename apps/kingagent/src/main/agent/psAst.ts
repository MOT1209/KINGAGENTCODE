// PowerShell command analysis with PowerShell's own parser (Windows).
//
// The pattern rules in permissionPolicy.ts read a command as text. PowerShell's grammar
// is richer than any pattern: argument arrays (`a,b`), typographic quotes and dashes,
// provider paths, expressions inside arguments. This module asks PowerShell itself:
// a long-lived helper process parses each command with
// System.Management.Automation.Language.Parser and reports its structure. Only a
// strict subset counts as plain: pipelines of commands with literal arguments. Every
// other construct (variables, sub-expressions, script blocks, member calls, type
// literals, redirections, assignments, `&`/`.` invocation, parse errors) is reported
// as dynamic and the command needs approval.
//
// The result can only make a command stricter than the pattern rules (see
// analyzeCommand's astClass); when the helper is unavailable the pattern rules apply alone.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import os from "node:os";
import { scrubbedEnv } from "../childEnv";
import { windowsPowerShell } from "../exeResolve";
import { classifyTokens, stricterClass, type CommandClass } from "./permissionPolicy";

/** A literal argument value, an array of literals, or something computed (`x`). */
export type PsValue = { t: "s"; v: string } | { t: "a"; v: string[] } | { t: "x" };
export type PsArg = PsValue | { t: "p"; n: string; v: PsValue | null };
export type PsElement = { k: "c"; n: string | null; a: PsArg[] } | { k: "e" };

/** What the helper reports for one command. */
export interface PsAst {
  /** Number of parse errors (any error: the command is not plain). */
  errors: number;
  /** Why the command is dynamic (the first construct found), or null. */
  dyn: string | null;
  /** Statements, each a pipeline of elements. */
  st: PsElement[][];
}

/**
 * The helper script. Reads one JSON request per line ({id, command}) and writes one JSON
 * answer per line. Allowed node types are listed explicitly; anything else is dynamic.
 */
export const PS_HELPER = String.raw`
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
$reader = New-Object System.IO.StreamReader ([Console]::OpenStandardInput()), $utf8
$writer = New-Object System.IO.StreamWriter ([Console]::OpenStandardOutput()), $utf8
$writer.AutoFlush = $true
$allowed = @('ScriptBlockAst','NamedBlockAst','PipelineAst','CommandAst','CommandParameterAst','StringConstantExpressionAst','ConstantExpressionAst','ArrayLiteralAst','CommandExpressionAst')
function Describe-Value($e) {
  if ($e -is [System.Management.Automation.Language.StringConstantExpressionAst]) { return @{ t = 's'; v = $e.Value } }
  if ($e -is [System.Management.Automation.Language.ConstantExpressionAst]) { return @{ t = 's'; v = [string]$e.Value } }
  if ($e -is [System.Management.Automation.Language.ArrayLiteralAst]) {
    $items = New-Object System.Collections.ArrayList
    foreach ($x in $e.Elements) {
      $d = Describe-Value $x
      if ($d.t -ne 's') { return @{ t = 'x' } }
      [void]$items.Add($d.v)
    }
    return @{ t = 'a'; v = $items }
  }
  return @{ t = 'x' }
}
function Describe-Command($text) {
  $tokens = $null; $errors = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseInput($text, [ref]$tokens, [ref]$errors)
  $res = @{ errors = $errors.Count; dyn = $null; st = (New-Object System.Collections.ArrayList) }
  if ($errors.Count -gt 0) { return $res }
  foreach ($n in $ast.FindAll({ $true }, $true)) {
    $type = $n.GetType().Name
    if ($allowed -notcontains $type) { $res.dyn = $type; return $res }
    if ($type -eq 'ScriptBlockAst' -and $n -ne $ast) { $res.dyn = 'ScriptBlockAst'; return $res }
    if ($type -eq 'NamedBlockAst' -and $n.Parent -ne $ast) { $res.dyn = 'NamedBlockAst'; return $res }
    if ($type -eq 'CommandAst' -and $n.InvocationOperator -ne 'Unknown') { $res.dyn = 'Invocation:' + $n.InvocationOperator; return $res }
  }
  if ($ast.ParamBlock -or $ast.BeginBlock -or $ast.ProcessBlock -or $ast.DynamicParamBlock) { $res.dyn = 'Block'; return $res }
  if ($null -eq $ast.EndBlock) { return $res }
  foreach ($s in $ast.EndBlock.Statements) {
    if (-not ($s -is [System.Management.Automation.Language.PipelineAst])) { $res.dyn = $s.GetType().Name; return $res }
    $pipe = New-Object System.Collections.ArrayList
    foreach ($el in $s.PipelineElements) {
      if ($el -is [System.Management.Automation.Language.CommandExpressionAst]) {
        $v = Describe-Value $el.Expression
        if ($v.t -eq 'x') { $res.dyn = 'Expression'; return $res }
        [void]$pipe.Add(@{ k = 'e' })
        continue
      }
      $argList = New-Object System.Collections.ArrayList
      $first = $true
      foreach ($ce in $el.CommandElements) {
        if ($first) { $first = $false; continue }
        if ($ce -is [System.Management.Automation.Language.CommandParameterAst]) {
          $pv = $null
          if ($null -ne $ce.Argument) { $pv = Describe-Value $ce.Argument }
          [void]$argList.Add(@{ t = 'p'; n = $ce.ParameterName; v = $pv })
        } else {
          [void]$argList.Add((Describe-Value $ce))
        }
      }
      [void]$pipe.Add(@{ k = 'c'; n = $el.GetCommandName(); a = $argList })
    }
    [void]$res.st.Add($pipe)
  }
  return $res
}
while ($true) {
  $line = $reader.ReadLine()
  if ($null -eq $line) { break }
  $id = $null
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    $r = Describe-Command ([string]$req.command)
    $answer = @{ id = $id; ok = $true; r = $r }
  } catch {
    $answer = @{ id = $id; ok = $false; e = $_.Exception.Message }
  }
  $writer.WriteLine(($answer | ConvertTo-Json -Compress -Depth 12))
}
`;

const asArray = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : v === null || v === undefined ? [] : [v as T]);

/** Normalise the helper's JSON (PowerShell 5.1 may serialise a one-item list as the item). */
export function normalizePsAst(raw: unknown): PsAst | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { errors?: unknown; dyn?: unknown; st?: unknown };
  const value = (v: unknown): PsValue => {
    const o = v as { t?: unknown; v?: unknown } | null;
    if (o?.t === "s" && typeof o.v === "string") return { t: "s", v: o.v };
    if (o?.t === "s" && (typeof o.v === "number" || typeof o.v === "boolean")) return { t: "s", v: String(o.v) };
    if (o?.t === "a") {
      const items = asArray<unknown>(o.v);
      return items.every((x) => typeof x === "string") ? { t: "a", v: items as string[] } : { t: "x" };
    }
    return { t: "x" };
  };
  return {
    errors: typeof r.errors === "number" ? r.errors : 1,
    dyn: typeof r.dyn === "string" ? r.dyn : null,
    st: asArray<unknown>(r.st).map((p) =>
      asArray<unknown>(p).map((e): PsElement => {
        const el = e as { k?: unknown; n?: unknown; a?: unknown };
        if (el?.k === "e") return { k: "e" };
        return {
          k: "c",
          n: typeof el?.n === "string" ? el.n : null,
          a: asArray<unknown>(el?.a).map((a): PsArg => {
            const x = a as { t?: unknown; n?: unknown; v?: unknown };
            if (x?.t === "p") return { t: "p", n: typeof x.n === "string" ? x.n : "", v: x.v === null || x.v === undefined ? null : value(x.v) };
            return value(a);
          }),
        };
      }),
    ),
  };
}

/**
 * Class of a parsed command. Arguments become the same tokens the pattern rules check
 * (`-Name`, `-Name:value`, each array item separately), so the same allow-lists apply.
 */
export function classifyPsAst(ast: PsAst, isInside?: (arg: string) => boolean): CommandClass {
  if (ast.errors > 0 || ast.dyn) return "normal";
  if (ast.st.length === 0) return "normal";
  let cls: CommandClass = "read-only";
  for (const pipeline of ast.st) {
    for (const el of pipeline) {
      if (el.k === "e") continue;
      if (!el.n) return "normal";
      const tokens = [el.n];
      for (const a of el.a) {
        if (a.t === "p") {
          if (!a.n) return "normal";
          if (a.v === null) tokens.push(`-${a.n}`);
          else if (a.v.t === "s") tokens.push(`-${a.n}:${a.v.v}`);
          else if (a.v.t === "a") tokens.push(...a.v.v.map((v) => `-${a.n}:${v}`));
          else return "normal";
        } else if (a.t === "s") tokens.push(a.v);
        else if (a.t === "a") tokens.push(...a.v);
        else return "normal";
      }
      cls = stricterClass(cls, classifyTokens(tokens, isInside));
      if (cls === "normal") return cls;
    }
  }
  return cls;
}

interface Pending {
  resolve: (v: PsAst | null) => void;
  timer: NodeJS.Timeout;
}

/** One helper process, started on first use and restarted after it exits. */
export class PowerShellAnalyzer {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private disposed = false;

  constructor(
    private readonly exe: string = windowsPowerShell(),
    private readonly timeoutMs = 5_000,
  ) {}

  private start(): ChildProcessWithoutNullStreams {
    if (this.child) return this.child;
    const encoded = Buffer.from(PS_HELPER, "utf16le").toString("base64");
    const child = spawn(this.exe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
      // Not the project folder, and no credentials: the helper only parses text.
      cwd: os.tmpdir(),
      env: scrubbedEnv(),
      windowsHide: true,
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      let nl: number;
      while ((nl = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (line) this.onLine(line);
      }
    });
    child.stderr.on("data", () => {});
    const gone = () => {
      if (this.child !== child) return;
      this.child = null;
      this.buffer = "";
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer);
        p.resolve(null);
        this.pending.delete(id);
      }
    };
    child.on("exit", gone);
    child.on("error", gone);
    child.stdin.on("error", () => {});
    // The helper never keeps KingAgent (or a test run) alive on its own.
    child.unref();
    for (const s of [child.stdin, child.stdout, child.stderr] as unknown as Array<{ unref?: () => void }>) s.unref?.();
    this.child = child;
    return child;
  }

  private onLine(line: string): void {
    let msg: { id?: unknown; ok?: unknown; r?: unknown };
    try {
      msg = JSON.parse(line) as typeof msg;
    } catch {
      return;
    }
    const id = typeof msg.id === "number" ? msg.id : Number(msg.id);
    const p = this.pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(id);
    p.resolve(msg.ok === true ? normalizePsAst(msg.r) : null);
  }

  /** The parsed command, or null when the helper cannot answer in time (callers then use the pattern rules alone). */
  analyze(command: string): Promise<PsAst | null> {
    if (this.disposed) return Promise.resolve(null);
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.start();
    } catch {
      return Promise.resolve(null);
    }
    const id = this.nextId++;
    return new Promise((resolve) => {
      // The first request also waits for PowerShell to start.
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(null);
      }, id === 1 ? this.timeoutMs * 3 : this.timeoutMs);
      this.pending.set(id, { resolve, timer });
      child.stdin.write(JSON.stringify({ id, command }) + "\n");
    });
  }

  dispose(): void {
    this.disposed = true;
    const child = this.child;
    this.child = null;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.resolve(null);
    }
    this.pending.clear();
    try {
      child?.stdin.end();
      child?.kill();
    } catch {
      // already gone
    }
  }
}

let shared: PowerShellAnalyzer | null = null;

/** The app-wide analyzer (Windows only); null elsewhere. */
export function sharedPowerShellAnalyzer(): PowerShellAnalyzer | null {
  if (process.platform !== "win32") return null;
  shared ??= new PowerShellAnalyzer();
  return shared;
}

export function disposeSharedPowerShellAnalyzer(): void {
  shared?.dispose();
  shared = null;
}
