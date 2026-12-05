# Subscription-based coding-model access for KingAgent (driving vendor CLIs/agents headlessly)

Research date: 2026-12-05. All facts cite the page fetched that day. Anything marked "UNVERIFIED" comes from prior knowledge or secondary sources and was not confirmed on a primary page in this pass.

## Q1. Claude Code (Pro/Max/Ultra subscription): headless mode, auth, and Anthropic's terms

### Takeaway
`claude -p ... --output-format stream-json` is a documented, supported headless interface, and Anthropic explicitly allows "an end user signing in to the unmodified Claude Code binary with their own Claude subscription." It explicitly forbids third-party apps from offering claude.ai login themselves, routing requests through Free/Pro/Max/Ultra credentials on the user's behalf, or collecting, storing or intermediating claude.ai credentials or tokens. So spawning the user's own installed, unmodified `claude` binary, which the user logged into via Anthropic's flow, is the defensible path. Reading `~/.claude` OAuth tokens and calling the API directly, or using the Agent SDK with subscription login, is not allowed.

### Cited Findings
**Invocation and output**
- Non-interactive mode is `-p`/`--print`, for example `claude -p "Find and fix the bug in auth.py" --allowedTools "Read,Edit,Bash"`. It exits 0 on success and non-zero on failure. Failures inside the run, such as missing authentication, are printed as the result on stdout. — [Claude Code headless docs](https://code.claude.com/docs/en/headless)
- `--output-format` accepts `text` (the default), `json` (`result`, `session_id`, metadata, `total_cost_usd`, per-model cost breakdown) and `stream-json` (NDJSON). `--json-schema` puts schema-conforming output in `structured_output`. — [headless](https://code.claude.com/docs/en/headless)
- Token streaming is `claude -p "..." --output-format stream-json --verbose --include-partial-messages`. Text deltas come as `type=="stream_event"` with `.event.delta.type=="text_delta"`. Find `result` messages by `type`, because a task notification can follow a result and start another turn. — [headless](https://code.claude.com/docs/en/headless)
- The other stream events and fields:
  - `system/init` is the first event. It carries the model, tools, `mcp_servers`, `plugins`, `plugin_errors`, `mcp_server_errors` and a `capabilities` array (for example `interrupt_receipt_v1`).
  - `system/api_retry` carries `attempt`, `max_retries`, `retry_delay_ms`, `error_status`, and an `error` category such as `authentication_failed`, `oauth_org_not_allowed`, `rate_limit` or `billing_error`.
  - Subagent messages carry `parent_tool_use_id`.
  - Permission denials appear as `permission_denied` system messages and in the final result's `permission_denials`.
  - Source: [headless](https://code.claude.com/docs/en/headless)
- Sessions: `--continue` resumes the most recent session. `--resume <session_id>` (or the path to a session's `.jsonl` file) resumes a specific one. Get the ID from `.session_id` in the json output. — [headless](https://code.claude.com/docs/en/headless)
- Permissions: `--allowedTools "Bash,Read,Edit"` uses rule syntax such as `Bash(git diff *)`. `--permission-mode` takes `auto`, `dontAsk` or `acceptEdits`. `--permission-prompt-tool` delegates approvals to an MCP tool. `--permission-prompts none` (v2.1.259+) is for unattended runs. Since v2.1.302, `-p` runs start in Manual mode, where calls that need approval are denied unless something approves them. — [headless](https://code.claude.com/docs/en/headless)
- `--input-format stream-json` exists for bidirectional streaming input. — [headless](https://code.claude.com/docs/en/headless)
- **`--bare` warning:** bare mode "never reads OAuth credentials or the system keychain" and needs `ANTHROPIC_API_KEY`, so it cannot use a subscription. Without `--bare`, `-p` runs project hooks and `.mcp.json` servers "even in a folder you've never trusted", with no trust dialog. — [headless](https://code.claude.com/docs/en/headless)
- `/login` is not available in `-p` mode, so the user must log in interactively first. — [headless](https://code.claude.com/docs/en/headless)

**Agent SDK**
- The Agent SDK (Python/TypeScript) "runs the Claude Code binary". From other languages you can run the CLI as a subprocess with `-p --output-format json`. — [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)
- "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK. Use the API key authentication methods…" — [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)
- The SDK is governed by the Commercial Terms. Branding rules: "Claude Agent" or "{YourAgentName} Powered by Claude" are allowed. "Claude Code" and look-alike visuals are not. — [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)
- Model selection: `/model sonnet` works as a prompt command in `-p`. — [headless](https://code.claude.com/docs/en/headless). UNVERIFIED: a `--model` CLI flag exists per the CLI reference, which was not fetched.

**Terms**
- Free, Pro, Max and Ultra users are under the Consumer Terms. Team, Enterprise and API users are under the Commercial Terms. — [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- On OAuth:
  - OAuth "is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team, and Enterprise subscription plans and is designed to support ordinary use of Claude Code and other native Anthropic applications."
  - "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users. Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow."
  - "Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code…"
  - "Anthropic reserves the right to take measures to enforce these restrictions and may do so without prior notice."
  - Source: [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- "Can customers offer Claude Code in their products?" Preinstalling or running Claude Code in products requires agreeing to the Commercial Terms, and:
  - "The Claude Code binary must not be modified… may not remove, disable, or restrict any authentication method".
  - Customers "may not pay for, resell, or intermediate Claude usage". Each end user authenticates with their own API key, subscription credentials or 3P credential.
  - Plain-text statements such as "runs Claude Code" are allowed. Using Anthropic names or logos in product names is not.
  - Source: [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK." — [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- Press coverage: the docs were updated on 2026-02-19 to state that consumer OAuth tokens cannot be used in third-party tools or the Agent SDK. Third-party harnesses were blocked, starting with OpenClaw. — [The Register](https://www.theregister.com/2026/02/20/anthropic_clarifies_ban_third_party_claude_access), [VentureBeat](https://venturebeat.com/technology/anthropic-cracks-down-on-unauthorized-claude-usage-by-third-party-harnesses). The enforcement dates vary between secondary sources (Jan 9 vs Apr 4, 2026) and are unconfirmed.

**ACP**
- The Claude ACP adapter is `@agentclientprotocol/claude-agent-acp` (preview: `npm install @agentclientprotocol/claude-agent-acp@preview`). Standalone archives ship a `claude-agent-acp` executable. `CLAUDE_CODE_EXECUTABLE` points it at an existing CLI. It "needs a Claude login". — [claude-agent-acp repo](https://github.com/zed-industries/claude-agent-acp)

### Inferences
- **Safe:** KingAgent detects the user's own `claude` install. It asks the user to run `claude` and log in through Anthropic's flow in their terminal. Then it spawns `claude -p --output-format stream-json --verbose [--include-partial-messages] --resume <id>` and parses NDJSON.
  - Don't bundle a modified binary.
  - Don't use `--bare` (it disables the subscription).
  - Don't read or copy `~/.claude/.credentials.json`.
  - Don't brand the feature "Claude Code".
- **Grey zone:** the "Can customers offer Claude Code in their products" clause says running Claude Code in your product requires the Commercial Terms. Whether a free desktop app that shells out to a CLI the user installed counts as "running Claude Code in your products" is not stated. The "on behalf of their users" wording also creates some risk if KingAgent automates heavy, non-"ordinary individual" use. Recommend contacting Anthropic sales for written confirmation before shipping commercially.
- **Do not** embed the Agent SDK with subscription login. The docs explicitly prohibit this unless approved. An Agent SDK path must use the user's own API key.
- The ACP adapter route (claude-agent-acp) wraps the Agent SDK. Using it with subscription login in a third-party client is the same grey zone. Zed does it, but Zed may have approval; this is unconfirmed.

### Gaps
- The exact `--model` flag text in the CLI reference was not fetched.
- There is no explicit Anthropic statement about a desktop app that spawns a user-installed CLI, as distinct from "hosting".
- It is unknown whether the claude-agent-acp project or Zed has Anthropic's prior approval.

## Q2. OpenAI Codex CLI (ChatGPT plan sign-in)

### Takeaway
`codex exec --json` and `codex app-server` (JSON-RPC over stdio) are documented headless interfaces, and they reuse the CLI's saved ChatGPT login by default. OpenAI recommends API keys for automation. OpenAI also runs a formal "Sign in with ChatGPT" program that lets participating apps use a user's ChatGPT plan, with app-server listed under "ChatGPT plan usage". That makes OpenAI the most permissive vendor, but formal app participation goes through their developer program.

### Cited Findings
**`codex exec` invocation and output**
- `codex exec "<task>"` streams progress to stderr and prints only the final agent message to stdout. Piped stdin is added as context. — [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode) (developers.openai.com/codex/noninteractive now 308-redirects here)
- `--json` turns stdout into JSONL. Event types are `thread.started`, `turn.started`, `turn.completed` (with `usage`), `turn.failed`, `item.*` and `error`. Item types cover agent messages, reasoning, command executions, file changes, MCP tool calls, web searches and plan updates. — [non-interactive](https://learn.chatgpt.com/docs/non-interactive-mode)
- `-o/--output-last-message <path>` writes the final message to a file. `--output-schema <file>` requests a final answer that matches a JSON Schema. — [non-interactive](https://learn.chatgpt.com/docs/non-interactive-mode)
- Resume: `codex exec resume --last "<prompt>"` or `codex exec resume <SESSION_ID>`. Put `-C`, `--sandbox` or `--add-dir` before `resume`. — [non-interactive](https://learn.chatgpt.com/docs/non-interactive-mode)
- Sandbox flags:
  - The default is read-only. `--sandbox workspace-write` allows edits and `--sandbox danger-full-access` allows broader access.
  - "`--full-auto` is no longer supported". Use `--sandbox workspace-write` or `--approve-for-me` instead.
  - Other flags: `--ephemeral`, `--skip-git-repo-check`, `--ignore-user-config`.
  - Source: [non-interactive](https://learn.chatgpt.com/docs/non-interactive-mode)
- The page shows no model flag. UNVERIFIED: `-m/--model` exists in the CLI.

**Authentication**
- Auth for `codex exec`:
  - `codex exec` reuses saved CLI auth by default.
  - `CODEX_API_KEY=<key> codex exec` sets a key for a single run.
  - "ChatGPT-managed auth in CI/CD is an advanced path", and API keys are the right default for automation.
  - Source: [non-interactive](https://learn.chatgpt.com/docs/non-interactive-mode)
- Login commands:
  - `codex login` opens a browser for ChatGPT login.
  - `printenv OPENAI_API_KEY | codex login --with-api-key` logs in with an API key.
  - `codex login --device-auth` (beta) uses a device code.
  - `codex login --with-access-token` uses an access token, "intended for trusted scripts, schedulers, and private CI runners".
  - `codex login status` and `codex logout` check and clear the login.
  - Credentials are stored in `~/.codex/auth.json` (plaintext) or the OS keyring, set by `cli_auth_credentials_store`. "Treat `~/.codex/auth.json` like a password." "Don't expose Codex execution in untrusted or public environments."
  - Source: [Codex auth](https://learn.chatgpt.com/docs/auth)

**app-server and SDK**
- `codex app-server` speaks JSON-RPC 2.0 over stdio JSONL (the `jsonrpc` header is omitted on the wire). `--listen ws://...` (WebSocket) is "experimental and unsupported". The flow is `initialize` → `initialized`, then `thread/start` and `turn/start`. For CI automation, OpenAI points to the Codex SDK instead. — [Codex app-server](https://learn.chatgpt.com/docs/app-server). UNVERIFIED: the SDK package is `@openai/codex-sdk`.

**Sign in with ChatGPT**
- How it works:
  - "Sign in with ChatGPT lets you sign in to participating apps… Signing in and using your plan are separate permissions."
  - Plan usage is for "eligible ChatGPT Go, Plus, Pro, and Business subscribers".
  - Apps are either "partners with plan usage", "partners with sign-in only", or "open-source integrations".
  - Users approve plan usage per app. Usage counts toward existing plan limits.
  - The developer docs are at developers.openai.com/siwc.
  - Source: [Sign in with ChatGPT](https://learn.chatgpt.com/docs/sign-in-with-chatgpt)
- ACP: Codex CLI is supported through the `codex-acp` adapter. — [ACP agents list](https://agentclientprotocol.com/overview/agents), [codex-acp](https://github.com/agentclientprotocol/codex-acp)

### Inferences
- Spawning the user's own `codex exec --json` or `codex app-server` with their saved ChatGPT login is consistent with OpenAI's docs (the default behavior). OpenAI also openly sanctions third-party apps using ChatGPT plans via Sign in with ChatGPT.
- To be listed as a partner with plan usage, KingAgent probably needs to register through developers.openai.com/siwc. Partner criteria are unknown.
- Reading `~/.codex/auth.json` directly and calling OpenAI backends is not endorsed anywhere found ("treat like a password").

### Gaps
- The siwc developer page and its terms and approval requirements were not fetched.
- The Codex SDK page was not fetched.
- The `account/login` method of app-server was not confirmed (the page was truncated).
- No explicit OpenAI ToS clause on third-party reuse of auth.json was found.

## Q3. Google Gemini CLI (Google account / Code Assist)

### Takeaway
Gemini CLI has documented headless JSON and streaming JSON output and an ACP mode. Its terms explicitly forbid "directly accessing the services powering Gemini CLI" with third-party software using Gemini CLI OAuth, citing OpenClaw as the example, with possible account suspension. Spawning the official `gemini` binary is the only defensible route. Even that should be treated cautiously for free-tier Google-account login.

### Cited Findings
- Headless mode runs in a non-TTY environment or with `-p/--prompt`. `--output-format` takes `json` (a single object: `response`, `stats`, optional `error`) or streaming JSONL. Stream events are `init` (session ID, model), `message`, `tool_use`, `tool_result`, `error` and `result` (aggregated stats, per-model tokens). Exit codes: 0 success, 1 error, 42 input error, 53 turn limit exceeded. — [Gemini CLI headless doc](https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/headless.md)
- Flags:
  - `-m/--model`: default `auto`, aliases `pro`, `flash`, `flash-lite`.
  - `-o/--output-format`: `text`, `json` or `stream-json`.
  - `--approval-mode`: `default`, `auto_edit`, `yolo` or `plan`. `-y/--yolo` is deprecated.
  - `-r/--resume`: `latest` or an index.
  - `--experimental-acp`, `--include-directories`, `-s/--sandbox`.
  - Source: [Gemini CLI reference](https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/cli-reference.md)
- ACP: the ACP registry lists `gemini --acp`. — [ACP agents](https://agentclientprotocol.com/overview/agents), [geminicli.com ACP mode](https://geminicli.com/docs/cli/acp-mode/). The CLI reference only lists `--experimental-acp`, so the flag name may differ by version.
- Terms depend on how the user signs in:
  - Google-account login falls under "Gemini Code Assist for individuals: Google Terms of Service" and its Privacy Notice.
  - A Gemini API key falls under the Gemini API ToS.
  - Vertex AI falls under the GCP Service Terms.
  - Source: [Gemini CLI ToS/privacy doc](https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/resources/tos-privacy.md)
- "Directly accessing the services powering Gemini CLI (e.g., the Gemini Code Assist service) using third-party software, tools, or services (e.g., using OpenClaw with Gemini CLI OAuth) is a violation of applicable terms and policies… may be grounds for suspension or termination of your account." — [tos-privacy.md](https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/resources/tos-privacy.md)

### Inferences
- Spawning the unmodified `gemini` binary is not "directly accessing the services". The CLI itself does the access. Reusing `~/.gemini/oauth_creds.json` in KingAgent's own HTTP client clearly is forbidden.
- Offering `GEMINI_API_KEY` as an alternative is safe.

### Gaps
- The install command was not confirmed on a fetched page. UNVERIFIED: `npm install -g @google/gemini-cli`.
- The auth env vars (`GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENAI_USE_VERTEXAI`) were not confirmed this pass.
- There is no explicit Google statement on third-party apps spawning the CLI.

## Q4. GitHub Copilot (CLI programmatic mode, Copilot SDK, third-party use)

### Takeaway
GitHub is the clearest "yes". The Copilot SDK documents an OAuth GitHub App method that "enables your application to make Copilot API requests on behalf of users who authorize your app", and that method uses the user's Copilot subscription. Copilot CLI also has a documented `-p` programmatic mode with JSONL output and an ACP server mode.

### Cited Findings
**Copilot CLI programmatic mode**
- Flags:
  - `-p` executes a prompt non-interactively.
  - `--output-format json` emits JSONL. No schema for `-p` events is documented; only `workflow.result` is.
  - `-s` outputs only the agent response.
  - `--model` (or `COPILOT_MODEL`) picks the model, e.g. `claude-haiku-4.5`.
  - Tool permissions: `--allow-tool`, `--deny-tool`, and `--allow-all` (= `--allow-all-tools --allow-all-paths --allow-all-urls`).
  - `--no-ask-user` stops the agent from pausing for input.
  - Resume uses `copilot --resume=SESSION-ID` (printed as a hint in the exit summary).
  - Source: [Copilot CLI programmatic reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference)
- Auth token precedence: `COPILOT_GITHUB_TOKEN` > `GH_TOKEN` > `GITHUB_TOKEN`. The npm package is `@github/copilot`. — [programmatic reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference)
- `--allow-all-tools` is required for programmatic use (env `COPILOT_ALLOW_ALL`). The guide warns against `--allow-all` outside sandboxes. — [CLI command reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference), [Run CLI programmatically](https://docs.github.com/en/copilot/how-tos/copilot-cli/automate-copilot-cli/run-cli-programmatically). These come from search snippets; the pages were not fully fetched.
- ACP: `copilot --acp --stdio` (public preview). — [ACP agents](https://agentclientprotocol.com/overview/agents), [Copilot ACP server ref](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server)

**Copilot SDK**
- Auth methods:
  - Signed-in user, OAuth GitHub App, and env vars all require a Copilot subscription.
  - Server-to-server auth relies on organization policy instead.
  - BYOK requires no subscription and "bypasses GitHub Copilot authentication entirely". It supports Foundry, OpenAI, Anthropic and OpenAI-compatible providers.
  - The OAuth App method accepts `gho_`, `ghu_` and `github_pat_` tokens (not classic `ghp_`) and supports a per-session token provider with `expiresIn`.
  - Package: `@github/copilot-sdk`.
  - Source: [Copilot SDK auth](https://docs.github.com/en/copilot/how-tos/copilot-sdk/authenticate-copilot-sdk/authenticate-copilot-sdk)
- The Copilot SDK is in public preview. — [BYOK doc](https://docs.github.com/en/copilot/how-tos/copilot-sdk/authenticate-copilot-sdk/bring-your-own-key)

### Inferences
- For KingAgent, either drive `copilot -p --output-format json` or `copilot --acp --stdio` with the user's existing CLI login, or embed `@github/copilot-sdk` with a GitHub OAuth App for "Sign in with GitHub". Both are vendor-sanctioned. Premium-request billing applies to the user's plan; the billing details were not confirmed.

### Gaps
- The JSONL event schema for `-p` is not documented.
- Billing for premium requests made via the SDK was not covered on the fetched page.
- The GitHub Copilot product-specific terms for third-party apps were not fetched.

## Q5. Cursor CLI (now Grok Build / SpaceXAI), Qwen Code, Amp, Kimi, opencode, Aider

### Takeaway
- **Cursor:** its docs now redirect to xAI/Grok docs after the SpaceX/xAI acquisition. The `cursor-agent` details should be re-verified, and the successor is `grok -p --output-format json|streaming-json`, with ACP via `grok agent stdio`.
- **Qwen:** its free Qwen OAuth tier ended on 2026-04-15, so it is not a subscription path any more.
- **Amp:** uses its own access tokens (`AMP_API_KEY`) in execute mode.
- **Kimi and opencode:** expose ACP.
- **Aider:** a pure BYO-key tool.

### Cited Findings
**Cursor → Grok**
- `https://cursor.com/docs/cli/headless` 308-redirects to `https://docs.grok.com/build/cli/headless-scripting`, as observed on 2026-12-05 via WebFetch. — [docs.grok.com headless](https://docs.grok.com/build/cli/headless-scripting)
- The Grok CLI page documents:
  - Invocation: `grok -p "prompt"` (`-p, --single`).
  - Output: `--output-format plain|json|streaming-json`. No stream event schema is documented.
  - Approvals: `--always-approve`.
  - Model and sessions: `-m/--model`, `-r/--resume <ID>`, `-c/--continue`, `-s/--session-id`, `--cwd`.
  - ACP: `grok agent stdio`.
  - Auth: "Run `grok login` first, or set XAI_API_KEY". The ACP auth methods are `xai.api_key` and `cached_token`.
  - Subscription terms: none stated.
  - Source: [docs.grok.com](https://docs.grok.com/build/cli/headless-scripting)
- SpaceX acquired Cursor (Anysphere), reportedly for $60B. Cursor's own post is "joining SpaceX". Reports say the Cursor brand was folded into Grok Build. — [Cursor blog](https://cursor.com/blog/joining-spacex), [The New Stack](https://thenewstack.io/spacex-cursor-grok-build/), [Engadget](https://www.engadget.com/2237655/spacex-officially-acquired-ai-coding-startup-cursor/). The dates and details are inconsistent across secondary sources.
- The ACP registry still lists Cursor with a guide at cursor.com/docs/cli/acp. — [ACP agents](https://agentclientprotocol.com/overview/agents)

**Qwen Code**
- The official auth docs say the Qwen OAuth free tier was discontinued on 2026-04-15. The alternatives are the Alibaba Cloud Coding Plan, OpenRouter and similar providers, or BYO API key. — [Qwen Code auth docs](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/)
- ACP: Qwen Code is listed, with Zed setup docs. — [ACP agents](https://agentclientprotocol.com/overview/agents), [Qwen Zed integration](https://qwenlm.github.io/qwen-code-docs/en/users/integration-zed/)
- The headless flags were not confirmed. UNVERIFIED: Qwen Code is a Gemini CLI fork with `-p` and `--output-format`.

**Amp**
- Execute mode is `amp -x "..."` or `--execute`. It runs to the end of the turn, prints the final message and exits. Piped input works.
- `--stream-json` is supported. A failed run ends with a `result` message where `is_error: true`.
- For scripts, set `AMP_API_KEY` to a Settings access token (`sgamp_...`). "The CLI rejects the short-lived session token that `amp login` stores."
- Source: [Amp execute mode](https://ampcode.com/docs/cli/execute-mode)
- The Amp manual mentions an optional ChatGPT subscription link for OpenAI models. — [Amp manual](https://ampcode.com/manual)
- Amp is not on the ACP agents list. — [ACP agents](https://agentclientprotocol.com/overview/agents)

**Kimi CLI**
- `kimi acp` runs JSON-RPC over stdio. ACP `authenticate` validates `method_id='login'`. Logs go to `~/.kimi-code/logs/`. — [Kimi ACP reference](https://moonshotai.github.io/kimi-code/en/reference/kimi-acp.html)
- The install command and print-mode flags were not on the page.

**opencode**
- `opencode run "..."` is the non-interactive mode. `--server http://localhost:4096` connects to a background server, and `--standalone` starts a private one. — [opencode CLI docs](https://opencode.ai/docs/cli/)
- ACP: `opencode acp`. — [ACP agents](https://agentclientprotocol.com/overview/agents), [opencode ACP docs](https://opencode.ai/docs/cli/acp/)
- The fetched page did not show the `run` flags (`--format json`, `--model`).

**Aider (BYO key example)**
- `aider --message "..." file` (`-m/--msg`) processes the reply and exits. Also available: `--yes` and `--no-auto-commits`. Options map to env vars such as `AIDER_MESSAGE` and `AIDER_YES`. — [Aider scripting](https://aider.chat/docs/scripting.html)

### Inferences
- Cursor/Grok: treat as an xAI product. Spawning `grok -p` with the user's `grok login` seems the intended use, but no terms on third-party apps were found.
- Qwen: drop "free Qwen OAuth" from KingAgent's plans and offer the Coding Plan or API-key config instead.
- opencode: it is itself a multi-provider harness. Routing Claude subscriptions through it falls under Anthropic's ban.

### Gaps
- No current `cursor-agent -p` documentation exists (it is redirected). Whether the `cursor-agent` binary still ships is unknown.
- Amp's `--stream-json` schema page and pricing/terms were not fetched.
- The Kimi install command, login, membership and print mode are unknown.
- The `opencode run` flags were not shown.
- Qwen headless flags are unknown.
- No vendor terms on third-party spawning were found for Amp, Kimi, Qwen or Grok.

## Q6. Agent Client Protocol (ACP) as the standard way to drive agents

### Takeaway
ACP (JSON-RPC over stdio) is now broadly adopted, with about 55 agents listed. KingAgent could implement one ACP client and launch each vendor's own agent, which keeps auth inside the vendor binary. Native ACP launch commands exist for Gemini, Copilot, Grok, Kimi and opencode, and adapters exist for Claude and Codex.

### Cited Findings
- Registry launch commands — [ACP agents page](https://agentclientprotocol.com/overview/agents):

  | Agent | How to launch |
  |---|---|
  | Claude Agent SDK | `claude-agent-acp` adapter |
  | Codex CLI | `codex-acp` adapter |
  | Gemini CLI | `gemini --acp` |
  | GitHub Copilot CLI | `copilot --acp --stdio` (preview) |
  | Grok Build | `grok agent stdio` |
  | Kimi CLI | `kimi acp` |
  | OpenCode | `opencode acp` |
  | Augment | `auggie --acp` |
  | Junie | `junie --acp true` |
  | Kiro | `kiro-cli acp` |
  | Qoder | `qoder --acp` |
  | Mistral Vibe | `vibe-acp` |
  | OpenHands | `openhands acp` |
  | Goose, Cursor, Qwen Code, Cline, Factory Droid | Listed with setup guides only |

- Amp is not listed. — [ACP agents page](https://agentclientprotocol.com/overview/agents)
- The ACP agent flow is `initialize`, then optionally `authenticate`, then session methods. Grok, for example, checks `authMethods` (`xai.api_key`, `cached_token`) and then calls `authenticate`. Streaming arrives as `session/update` with `agent_message_chunk`. — [Grok ACP example](https://docs.grok.com/build/cli/headless-scripting), [Kimi ACP](https://moonshotai.github.io/kimi-code/en/reference/kimi-acp.html)

### Inferences
- ACP gives one client implementation for most agents. The per-vendor `-p` JSON parsers above are the fallback.
- ACP does not change terms. The Claude adapter still wraps the Agent SDK, so the Anthropic subscription restriction applies in the same way.

### Gaps
- The ACP spec pages (method list, permission-request flow) were not fetched this pass.
- The Gemini `--acp` vs `--experimental-acp` flag name conflicts between the registry and the CLI reference.
