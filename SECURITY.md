# Security Policy

KingAgent is a Windows desktop application (Electron) that runs an AI coding
agent with user-approved file edits and commands, a reverse-engineering
workbench (REA), MCP server connections (local and remote, including OAuth),
and phone/web remote control. Because it can read and write local files, run
commands, hold provider API keys, and accept remote connections, security
reports are taken seriously.

## Supported Versions

Only the latest release receives security fixes.

| Version | Supported          |
| ------- | ------------------ |
| 0.3.4   | :white_check_mark: |
| < 0.3.4 | :x:                |

If you are on an older version, please update to 0.3.4 (or newer, if
available) before reporting, and check whether the issue still reproduces.

## Reporting a Vulnerability

**Do not open a public GitHub issue for a security vulnerability**, and do
not post exploit details in public discussions, pull requests, or commits.

Report privately through GitHub Security Advisories (private vulnerability
reporting) on this repository:

- Go to the **Security** tab of
  [MOT1209/KINGAGENTCODE](https://github.com/MOT1209/KINGAGENTCODE/security),
  choose **Report a vulnerability**, or open
  <https://github.com/MOT1209/KINGAGENTCODE/security/advisories/new>
  directly.
- The report stays private between you and the maintainer until a fix is
  released and an advisory is published.

### What to include

- Affected version (e.g. 0.3.4) and your Windows version.
- The affected component (see scope below) and a clear description of the
  vulnerability and its impact — what an attacker gains, and what access or
  user interaction they need first.
- Step-by-step reproduction instructions, and a minimal proof of concept if
  you have one.
- Relevant logs or screenshots, with secrets removed. **Never include real
  API keys, tokens, passwords, pairing codes, or personal data** in a
  report; use dummy values.
- Any suggested fix or mitigation, if you have one.

### What to expect

- The maintainer will review the report in the private advisory thread and
  may ask follow-up questions there. Please keep all discussion of the
  vulnerability in that thread until a fix is published.
- If the report is accepted, a fix will be prepared and released, and a
  GitHub Security Advisory will be published describing the issue; credit is
  given to the reporter unless anonymity is requested.
- If the report is declined (for example, it is not a vulnerability, is out
  of scope, or only affects an unsupported version), you will be told why in
  the advisory thread.
- Please allow a reasonable time for a fix before any public disclosure.

## Scope

In scope — vulnerabilities in KingAgent itself, including:

- The Electron app: main/preload/renderer boundary, IPC validation, and the
  approval/permission model (file edits, command execution, session modes,
  workspace path guard).
- Windows-specific behaviour: command and PowerShell execution, terminal
  handling, secret storage (DPAPI), installer and in-app updates.
- REA integration: how the bundled reverse-engineering workbench is launched,
  connected, and constrained.
- MCP connections: local server launch, remote servers, OAuth flow and token
  storage, tool allowlists/permissions.
- Remote control: device pairing, authentication, session handling, the
  phone/web interface, and its network exposure (including the home Wi-Fi
  HTTPS route).
- Provider integrations insofar as KingAgent handles credentials, requests,
  or responses unsafely.

Out of scope:

- Vulnerabilities in third-party services or models themselves (AI
  providers, MCP servers you connect to, GitHub, etc.) — report those to the
  respective vendor. If KingAgent's handling of them creates the risk, that
  part is in scope.
- Issues that require an already-compromised machine, physical access, or a
  user deliberately approving a clearly-described dangerous action in the
  approval dialog.
- Social engineering, spam, and denial of service against GitHub or other
  third-party infrastructure.
- Reports against unsupported versions (< 0.3.4) that do not reproduce on
  the supported version.
