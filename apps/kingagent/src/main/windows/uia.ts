/**
 * Windows UI Automation helper (Phase 5.1). A fixed PowerShell script using .NET
 * System.Windows.Automation and a few user32 calls. The model never supplies script text:
 * one JSON request per line goes in over stdin, one JSON answer per line comes out.
 *
 * Every operation on a window first re-validates its identity (the HWND still exists and
 * still belongs to the same process), so a closed window whose handle was reused by another
 * program is refused instead of acted on. Password elements are refused here as well as in
 * the policy (defence in depth).
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import os from "node:os";
import { scrubbedEnv } from "../childEnv";
import { windowsPowerShell } from "../exeResolve";

export const UIA_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
function Out-Result($obj) { [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 6)) }
$reader = New-Object System.IO.StreamReader ([Console]::OpenStandardInput()), $utf8
  # Client-side providers give Win32/WinForms controls their real roles and IsPassword (else all are "pane").
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
  # The client must be initialised (RootElement) before the registration, or it throws.
  [void][System.Windows.Automation.AutomationElement]::RootElement
  [System.Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly((New-Object System.Reflection.AssemblyName 'UIAutomationClientsideProviders, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35'))
  Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class KAU {
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, int d, UIntPtr e);
}
"@
$AE = [System.Windows.Automation.AutomationElement]
  function Fail($code) { throw "KA:$code" }
  function Get-Rect($el) { $r = $el.Current.BoundingRectangle; if ($r.IsEmpty) { return $null }; @{ x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height } }
  function Get-Win {
    $h = [IntPtr][long]$req.hwnd
    if (-not [KAU]::IsWindow($h)) { Fail 'window_gone' }
    $p = [uint32]0; [void][KAU]::GetWindowThreadProcessId($h, [ref]$p)
    if ([long]$p -ne [long]$req.pid) { Fail 'identity_changed' }
    return $AE::FromHandle($h)
  }
  function Get-Rid($el) { ($el.GetRuntimeId() -join '.') }
  function Find-El($win) {
    if (-not $req.elementId) { Fail 'element_required' }
    foreach ($el in $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) {
      if ((Get-Rid $el) -eq $req.elementId) { Assert-Same $el; return $el }
    }
    Fail 'element_gone'
  }
  # Phase 5.3: the element must still be what the inspection (and the approval) described.
  function Assert-Same($el) {
    if ($req.expectRole -and ($el.Current.ControlType.ProgrammaticName.Replace('ControlType.', '').ToLower() -cne [string]$req.expectRole)) { Fail 'element_changed' }
    if ($null -ne $req.expectName) {
      $n = [string]$el.Current.Name; if ($n.Length -gt 200) { $n = $n.Substring(0, 200) }
      $n = ($n -replace '[‎‏‪-‮⁦-⁩]', '').Trim()
      if ($n -cne [string]$req.expectName) { Fail 'element_changed' }
    }
  }
  function Focus-Win {
    $h = [IntPtr][long]$req.hwnd
    if ([KAU]::IsIconic($h)) { [void][KAU]::ShowWindow($h, 9) }
    [void][KAU]::SetForegroundWindow($h)
    Start-Sleep -Milliseconds 150
    if ([KAU]::GetForegroundWindow() -ne $h) { Fail 'focus_refused' }
  }
  function Assert-NotPassword($el) { if ($el.Current.IsPassword) { Fail 'password_field' } }
while (($line = $reader.ReadLine()) -ne $null) {
 try {
  $req = $line | ConvertFrom-Json
  $fg = [KAU]::GetForegroundWindow()
  switch ($req.op) {
    'list' {
      $out = @()
      foreach ($w in $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
        $c = $w.Current
        if ($c.NativeWindowHandle -eq 0 -or -not $c.Name) { continue }
        $pn = ''; try { $pn = (Get-Process -Id $c.ProcessId -ErrorAction Stop).ProcessName } catch {}
        $out += @{ id = [string]$c.NativeWindowHandle; title = $c.Name; appName = $pn; pid = $c.ProcessId; isActive = ([IntPtr]$c.NativeWindowHandle -eq $fg); rect = (Get-Rect $w) }
      }
      Out-Result @{ ok = $true; r = @($out) }
    }
    'check' {
      $w = Get-Win
      Out-Result @{ ok = $true; r = @{ title = $w.Current.Name; isActive = ([IntPtr][long]$req.hwnd -eq $fg) } }
    }
    'inspect' {
      $w = Get-Win
      $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
      $out = @(); $queue = New-Object System.Collections.Queue; $queue.Enqueue(@($w, 0))
      while ($queue.Count -gt 0 -and $out.Count -lt 300) {
        $item = $queue.Dequeue(); $el = $item[0]; $depth = $item[1]
        if ($el -ne $w) {
          $c = $el.Current; $name = [string]$c.Name; if ($name.Length -gt 200) { $name = $name.Substring(0, 200) }
          $out += @{ id = (Get-Rid $el); role = $c.ControlType.ProgrammaticName.Replace('ControlType.', '').ToLower(); name = $name; enabled = $c.IsEnabled; focused = $c.HasKeyboardFocus; isPassword = $c.IsPassword; rect = (Get-Rect $el) }
        }
        if ($depth -lt 8) { $ch = $walker.GetFirstChild($el); while ($ch -ne $null) { $queue.Enqueue(@($ch, ($depth + 1))); $ch = $walker.GetNextSibling($ch) } }
      }
      Out-Result @{ ok = $true; r = @($out) }
    }
    'focus' { [void](Get-Win); Focus-Win; Out-Result @{ ok = $true; r = @{ focused = $true } } }
    'click' {
      $w = Get-Win; $el = Find-El $w; Assert-NotPassword $el
      if (-not $el.Current.IsEnabled) { Fail 'element_disabled' }
      $p = $null; $method = ''
      if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { $p.Invoke(); $method = 'invoke' }
      elseif ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { $p.Toggle(); $method = 'toggle' }
      elseif ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { $p.Select(); $method = 'select' }
      else {
        Focus-Win
        $pt = New-Object System.Windows.Point
        if (-not $el.TryGetClickablePoint([ref]$pt)) { Fail 'not_clickable' }
        [void][KAU]::SetCursorPos([int]$pt.X, [int]$pt.Y)
        [KAU]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); [KAU]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
        $method = 'mouse'
      }
      Out-Result @{ ok = $true; r = @{ method = $method } }
    }
    'type' {
      $w = Get-Win; $el = Find-El $w; Assert-NotPassword $el
      Focus-Win; $el.SetFocus()
      $text = [string]$req.text
      $esc = [regex]::Replace($text, '[+^%~(){}\[\]]', { param($m) '{' + $m.Value + '}' })
      $esc = $esc -replace "\r?\n", '{ENTER}'
      [System.Windows.Forms.SendKeys]::SendWait($esc)
      $verified = $null; $vp = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) { $verified = ([string]$vp.Current.Value).Contains(($text -replace "\r?\n", "")) -or ($text -match "\n") }
      Out-Result @{ ok = $true; r = @{ verified = $verified } }
    }
    'keys' {
      if ($req.keys -notmatch '^[\^+]?(\{[A-Z]+\}|[a-z])$') { Fail 'keys_not_allowed' }
      [void](Get-Win); Focus-Win
      [System.Windows.Forms.SendKeys]::SendWait([string]$req.keys)
      Out-Result @{ ok = $true; r = @{ sent = $true } }
    }
    'scroll' {
      $w = Get-Win; Focus-Win
      $r = $w.Current.BoundingRectangle
      [void][KAU]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
      [KAU]::mouse_event(0x0800, 0, 0, [int](-1 * [int]$req.deltaY), [UIntPtr]::Zero)
      Out-Result @{ ok = $true; r = @{ scrolled = $true } }
    }
    default { Fail 'unknown_op' }
  }
 } catch {
  $m = [string]$_.Exception.Message
  if ($m.StartsWith('KA:')) { Out-Result @{ ok = $false; code = $m.Substring(3) } } else { Out-Result @{ ok = $false; code = 'helper_error'; message = $m.Substring(0, [Math]::Min(300, $m.Length)) } }
 }
}
`;

export interface UiaRequest {
  op: "list" | "check" | "inspect" | "focus" | "click" | "type" | "keys" | "scroll";
  hwnd?: number;
  pid?: number;
  elementId?: string;
  /** click/type: refuse with element_changed when the element no longer has this name/role. */
  expectName?: string;
  expectRole?: string;
  text?: string;
  keys?: string;
  deltaY?: number;
}

/** A helper failure with a stable code (window_gone, identity_changed, password_field, focus_refused …). */
export class UiaError extends Error {
  constructor(readonly code: string, message?: string) {
    super(message ? `${code}: ${message}` : code);
  }
}

export type UiaRunner = (req: UiaRequest, signal: AbortSignal) => Promise<unknown>;

const ENCODED = () => Buffer.from(UIA_SCRIPT, "utf16le").toString("base64");

/**
 * One long-lived helper process (start-up compiles C# and loads UIA: seconds, paid once).
 * Requests are serialized; an abort kills the process, so an operation stuck in a hung
 * window ends at once and the next request starts a fresh helper.
 */
class UiaHost {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private onLine: ((line: string) => void) | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  run(req: UiaRequest, signal: AbortSignal): Promise<unknown> {
    const p = this.chain.then(() => this.once(req, signal));
    this.chain = p.catch(() => undefined);
    return p;
  }

  private start(): ChildProcessWithoutNullStreams {
    if (this.child) return this.child;
    const child = spawn(windowsPowerShell(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", ENCODED()], {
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
        if (line) this.onLine?.(line);
      }
    });
    child.stderr.on("data", () => {});
    child.stdin.on("error", () => {});
    const gone = () => {
      if (this.child !== child) return;
      this.child = null;
      this.buffer = "";
      this.onLine?.(JSON.stringify({ ok: false, code: "helper_exited" }));
    };
    child.on("exit", gone);
    child.on("error", gone);
    child.unref();
    for (const s of [child.stdin, child.stdout, child.stderr] as unknown as Array<{ unref?: () => void }>) s.unref?.();
    this.child = child;
    return child;
  }

  private once(req: UiaRequest, signal: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(new UiaError("cancelled"));
      let child: ChildProcessWithoutNullStreams;
      try {
        child = this.start();
      } catch (e) {
        return reject(new UiaError("helper_unavailable", (e as Error).message));
      }
      const settle = () => {
        this.onLine = null;
        signal.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        settle();
        this.kill(); // a late answer cannot reach anyone: the process is gone
        reject(new UiaError("cancelled"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.onLine = (line) => {
        let msg: { ok?: unknown; r?: unknown; code?: unknown; message?: unknown };
        try {
          msg = JSON.parse(line) as typeof msg;
        } catch {
          return; // not an answer (stray output)
        }
        settle();
        if (msg.ok === true) resolve(msg.r);
        else reject(new UiaError(String(msg.code ?? "helper_error"), typeof msg.message === "string" ? msg.message : undefined));
      };
      child.stdin.write(JSON.stringify(req) + "\n");
    });
  }

  kill(): void {
    const child = this.child;
    this.child = null;
    this.buffer = "";
    try {
      child?.stdin.end();
      child?.kill();
    } catch {
      /* already gone */
    }
  }
}

const host = new UiaHost();

/** Runs one helper operation. Rejects on abort (the helper is killed) or with the helper's error code. */
export const runUia: UiaRunner = (req, signal) => host.run(req, signal);

/** Ends the helper (app quit). */
export function disposeUia(): void {
  host.kill();
}
