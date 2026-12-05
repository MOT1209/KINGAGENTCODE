# Chinese / Asia-based Model Providers: Integration Facts for KingAgent (as of 2026-12-05)

Scope: DeepSeek, Alibaba Model Studio (Qwen), Moonshot/Kimi, Zhipu/Z.ai (GLM), MiniMax, ByteDance Volcengine Ark / BytePlus ModelArk (Doubao), Baidu Qianfan, StepFun, 01.AI.
Research run on 2026-12-05 with WebSearch and WebFetch against vendor docs. **Warning:** model lineups have moved well past the IDs in the brief. DeepSeek is on V4, Kimi on K3.1, GLM on 5.4, MiniMax on M4 and Qwen on 4. Older IDs like `deepseek-chat`, `kimi-k2`, `glm-4.x` and `MiniMax-M2` are legacy or retired. Do not hard-code model IDs. Use each provider's model-list endpoint, or a user-editable model field.

## Q1. OpenAI-compatible base URLs (intl + China), auth, key sources

### Takeaway
Every active vendor exposes an OpenAI-compatible Chat Completions endpoint with `Authorization: Bearer <key>`, so KingAgent's generic client covers them all. The main traps are separate international and China hosts (keys are not interchangeable) and separate "coding plan" hosts that need plan-specific keys.

### Cited Findings
**DeepSeek**
- OpenAI-format base URL: `https://api.deepseek.com` — [DeepSeek pricing/models](https://api-docs.deepseek.com/quick_start/pricing)
- The page lists no separate China and international hosts. One host serves everyone. — [DeepSeek pricing/models](https://api-docs.deepseek.com/quick_start/pricing)

**Alibaba Cloud Model Studio (Qwen / DashScope)**: the official base-URL table — [Model Studio Base URL overview](https://www.alibabacloud.com/help/en/model-studio/base-url)
- Singapore (international): `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`
- US (Virginia): `https://dashscope-us.aliyuncs.com/compatible-mode/v1`
- China (Beijing): `https://dashscope.aliyuncs.com/compatible-mode/v1`
- China (Hong Kong): `https://cn-hongkong.dashscope.aliyuncs.com/compatible-mode/v1`
- Workspace-dedicated hosts follow `{WorkspaceId}.{region}.maas.aliyuncs.com/compatible-mode/v1`. Region segments include `ap-southeast-1`, `ap-northeast-1` (Tokyo), `eu-central-1` (Frankfurt), `us-east-1`, `cn-beijing` and `cn-hongkong`.
- Trial hosts for testing at lower limits, e.g. `https://trial.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1`
- The key must match both the region and the plan. A mismatch returns 401. The page does not document the auth header.
- Native DashScope API (non-OpenAI): `https://dashscope-intl.aliyuncs.com/api/v1` and its regional equivalents.

**Moonshot AI (Kimi)**
- `platform.moonshot.ai` now 301-redirects to `platform.kimi.ai`, which hosts the console, keys and docs. — [Kimi platform agent-support guide](https://platform.kimi.ai/docs/guide/agent-support) (redirect observed from platform.moonshot.ai/docs/guide/agent-support)
- OpenAI-compatible base URL (Chat Completions and Responses): `https://api.moonshot.ai/v1`. The examples read the key from `MOONSHOT_API_KEY`. — [Kimi platform agent-support guide](https://platform.kimi.ai/docs/guide/agent-support)

**Zhipu / Z.ai (GLM)**
- General API: `https://api.z.ai/api/paas/v4/`, i.e. `https://api.z.ai/api/paas/v4/chat/completions`. Auth is `Authorization: Bearer YOUR_API_KEY`. — [Z.ai quick start](https://docs.z.ai/guides/overview/quick-start)
- GLM Coding Plan OpenAI endpoint (different path): `https://api.z.ai/api/coding/paas/v4`. — [Z.ai devpack quick start](https://docs.z.ai/devpack/quick-start)
- Plan keys (Individual and Team) and standard API keys "are not interchangeable". — [Z.ai devpack quick start](https://docs.z.ai/devpack/quick-start)

**MiniMax**
- OpenAI-compatible base URL: `https://api.minimax.io/v1`. — [MiniMax text generation guide](https://platform.minimax.io/docs/guides/text-generation)

**BytePlus ModelArk (international) / Volcengine Ark (China)**
- BytePlus general inference base URL: `https://ark.ap-southeast.bytepluses.com/api/v3`. — [BytePlus base URL & auth](https://docs.byteplus.com/en/docs/ModelArk/base-url-and-authentication) (seen via search result summary)
- BytePlus Coding Plan OpenAI-compatible base URL: `https://ark.ap-southeast.bytepluses.com/api/coding/v3`. Calls to `/api/v3` do not use plan quota and are billed separately. — [BytePlus ModelArk docs](https://docs.byteplus.com/en/docs/ModelArk/2188959) (search summary)
- Volcengine China Coding Plan: `https://ark.cn-beijing.volces.com/api/coding/v3`. The general `/api/v3` route is billed pay-as-you-go. — [Volcengine developer article (OpenClaw + CodingPlan)](https://developer.volcengine.com/articles/7615528054736945158)

**Baidu Qianfan**
- OpenAI-compatible base URL: `https://qianfan.baidubce.com/v2`. — [OpenClaw Qianfan provider docs](https://docs.openclaw.ai/providers/qianfan) (third party, not Baidu)
- v2 uses a single Bearer token. The old v1 OAuth access_token flow is deprecated. — [Apidog ERNIE 5.1 guide (JP)](https://apidog.com/jp/blog/how-to-use-ernie-5-1-api/) (third party)

**StepFun**
- China: `https://api.stepfun.com/v1`. — [StepFun platform quickstart (zh)](https://platform.stepfun.com/docs/zh/quickstart/overview)
- International: `https://api.stepfun.ai/v1`. The two domains share no auth state, so global and China keys are separate. — [DEV Community: Step 3.7 Flash](https://dev.to/creeta/step-37-flash-is-a-drop-in-except-for-one-endpoint-detail-bcf) (third party)

### Inferences
- KingAgent needs per-provider "region" presets (intl/US/CN) rather than a single base URL, plus a separate "coding plan" preset where one exists (Z.ai, Alibaba, BytePlus/Volcengine, Kimi, StepFun).
- A 401 from Alibaba most often means a region or plan mismatch. Surface that hint in the UI.

### Gaps
- Mainland China hosts for Moonshot (`api.moonshot.cn`), Z.ai/Zhipu (`open.bigmodel.cn`) and MiniMax (`api.minimaxi.com`) were **not confirmed** in this session. The pages fetched listed international hosts only. They are widely known but need verifying against current docs.
- I found no official Baidu Qianfan documentation. All Qianfan facts come from third parties.
- The auth header is stated explicitly only for Z.ai. Others are presumed `Authorization: Bearer` because they claim OpenAI compatibility.

## Q2. Anthropic-compatible endpoints (for the Anthropic Messages client)

### Takeaway
Nearly all major Chinese vendors now ship an Anthropic Messages-compatible endpoint, for both pay-as-you-go and coding plans. KingAgent's Anthropic client can target them via a custom base URL.

### Cited Findings
- **DeepSeek:** `https://api.deepseek.com/anthropic`. Both current models support the "Anthropic API". — [DeepSeek pricing/models](https://api-docs.deepseek.com/quick_start/pricing)
- **Alibaba Model Studio (pay-as-you-go):** `https://dashscope-intl.aliyuncs.com/apps/anthropic` (Singapore), `https://dashscope-us.aliyuncs.com/apps/anthropic` (US), `https://dashscope.aliyuncs.com/apps/anthropic` (Beijing), `https://cn-hongkong.dashscope.aliyuncs.com/apps/anthropic` (HK). — [Model Studio Base URL overview](https://www.alibabacloud.com/help/en/model-studio/base-url)
- **Alibaba Coding Plan (Singapore only):** `https://coding-intl.dashscope.aliyuncs.com/apps/anthropic`. OpenAI variant: `https://coding-intl.dashscope.aliyuncs.com/v1`. **Token Plan (Singapore only):** `https://token-plan.ap-southeast-1.maas.aliyuncs.com/apps/anthropic` and `/compatible-mode/v1`. — [Model Studio Base URL overview](https://www.alibabacloud.com/help/en/model-studio/base-url)
- **Z.ai Coding Plan:** `https://api.z.ai/api/anthropic`. Claude Code sets `ANTHROPIC_AUTH_TOKEN` to the Z.ai key and recommends `API_TIMEOUT_MS=3000000`. — [Z.ai Claude Code guide](https://docs.z.ai/scenario-example/develop-tools/claude); [Z.ai devpack quick start](https://docs.z.ai/devpack/quick-start). The Claude Code guide still shows `GLM-4.7` as the default Opus/Sonnet mapping, which is stale next to GLM-5.4.
- **Z.ai also offers an OpenAI Responses endpoint:** `https://api.z.ai/api/v1`. — [Z.ai devpack quick start](https://docs.z.ai/devpack/quick-start)
- **MiniMax:** `https://api.minimax.io/anthropic`, labelled "recommended" over the OpenAI endpoint. Thinking arrives as a `thinking` content block. — [MiniMax text generation guide](https://platform.minimax.io/docs/guides/text-generation)
- **Kimi Code (membership plan):** `ANTHROPIC_BASE_URL=https://api.kimi.ai/coding/` with `ANTHROPIC_API_KEY` = Kimi Code key. — [Kimi Code Claude Code guide](https://www.kimi.com/code/docs/en/third-party-tools/claude-code.html). A search summary of the Kimi Code overview also shows `https://api.kimi.com/coding/` (Anthropic) and `https://api.kimi.com/coding/v1` (OpenAI). — [Kimi Code overview](https://www.kimi.com/coding/docs/en/). The `.com` vs `.ai` host conflict is unresolved, so verify.
- **Kimi pay-as-you-go platform:** the docs say the Messages API is "Anthropic Messages API compatible" but the fetched page gave no URL. — [Kimi platform agent-support guide](https://platform.kimi.ai/docs/guide/agent-support)
- **BytePlus ModelArk Coding Plan:** `https://ark.ap-southeast.bytepluses.com/api/coding`, model `ark-code-latest` or a specific model name. — [BytePlus ModelArk docs](https://docs.byteplus.com/en/docs/ModelArk/2188959) (search summary). One Japanese BytePlus page conflicts by putting `/api/coding/v3` under Anthropic. — [BytePlus JA page](https://docs.byteplus.com/ja/docs/ModelArk/2188959)
- **Volcengine China Coding Plan:** `https://ark.cn-beijing.volces.com/api/coding`. — [x-cmd guide (JA)](https://www.x-cmd.com/ja/mod/claude/cookbook-12) (third party). Another tutorial shows `/api/compatible` instead (search summary). Sources disagree.

### Inferences
- The Anthropic path convention differs per vendor: `/anthropic`, `/apps/anthropic`, `/api/anthropic`, `/coding/`, `/api/coding`. Store a full base URL per preset rather than deriving it.
- Anthropic-compatible endpoints usually map Anthropic thinking and tool_use blocks. They are the safest route for "Claude-Code-like" agent loops on GLM, MiniMax, Kimi Code and Qwen plans.

### Gaps
- Kimi pay-as-you-go Anthropic URL, and Baidu/StepFun Anthropic endpoints: not found.
- How completely each vendor's Anthropic layer supports prompt caching headers, `cache_control`, extended thinking and image blocks was not verified.

## Q3. Streaming, tool calling, model-list endpoint

### Takeaway
Tool calling and streaming are standard across the active vendors. Reasoning output is the main divergence: `reasoning_content` on OpenAI-compatible routes, and `reasoning_effort` controls whose values differ by vendor. Model-list endpoints were mostly not documented on the pages fetched.

### Cited Findings
- DeepSeek: tool calls, JSON output, Responses API, Anthropic API, chat-prefix completion (beta) and FIM (beta, non-thinking only) are all supported. The pricing page does not mention streaming. — [DeepSeek pricing/models](https://api-docs.deepseek.com/quick_start/pricing)
- MiniMax: `stream: true` enables streaming. OpenAI route: reasoning in `reasoning_content`, final answer in `content`. Anthropic route: a `thinking` block. Effort is `low|medium|high|xhigh|max`, default `max`, sent as `output_config.effort` (Anthropic) or `reasoning_effort` (OpenAI). **Thinking cannot be disabled.** `thinking: {type: "disabled"}` or `effort: "none"` returns HTTP 400. — [MiniMax text generation guide](https://platform.minimax.io/docs/guides/text-generation)
- Kimi K3.1 Pro: top-level `reasoning_effort` of `"low"|"high"|"max"`, default `"max"`. — [Kimi platform agent-support guide](https://platform.kimi.ai/docs/guide/agent-support)
- Qwen on the Anthropic-compatible service: `qwen3-coder-plus`, `qwen3-coder-plus-2025-09-23` and `qwen3-coder-flash` do not support thinking mode. — [Model Studio Anthropic-compatible Messages](https://help.aliyun.com/en/model-studio/anthropic-api-messages) (search summary)
- Kimi Code: thinking-disabled requests are served by different models (K2.8 Preview, K2.7 Code HighSpeed). — [Kimi Code Claude Code guide](https://www.kimi.com/code/docs/en/third-party-tools/claude-code.html)

### Inferences
- KingAgent must not send `thinking: disabled` or `reasoning_effort: "none"` blindly. MiniMax returns 400. Make reasoning parameters per-provider capability flags.
- Expect `reasoning_content` in OpenAI-format streams from DeepSeek, MiniMax and likely Kimi and Qwen. The client should parse it and not send it back in history unless the vendor requires that.

### Gaps
- `GET /models` endpoints were not confirmed on any fetched page. Treat them as probable but unverified for all vendors. DeepSeek, Moonshot and DashScope compatible-mode have historically exposed `/models`.
- I did not verify tool-calling details (parallel calls, `tool_choice`) for Qianfan or StepFun.

## Q4. Current coding-oriented model IDs, context windows, indicative prices

### Takeaway
Current flagships as of 2026-12: DeepSeek `deepseek-flash` / `deepseek-v4-pro` (1M ctx), Z.ai `glm-5.4`, Kimi `kimi-k3.1-pro`, MiniMax `MiniMax-M4` (1M ctx), Qwen `qwen4-max`. All are far cheaper than Western frontier models.

### Cited Findings
**DeepSeek** — [DeepSeek pricing/models](https://api-docs.deepseek.com/quick_start/pricing)
- `deepseek-flash` (= DeepSeek-V4.1-Flash-1017): 1M context, up to 384K output, thinking on by default (non-thinking also available), vision supported. Price per 1M (off-peak/peak): input cache-hit $0.003/$0.006, cache-miss $0.15/$0.30, output $0.60/$1.20.
- `deepseek-v4-pro` (= DeepSeek-V4-Pro-0813): 1M context, up to 384K output, no vision. Price per 1M (off-peak/peak): cache-hit $0.022/$0.044, cache-miss $0.66/$1.32, output $1.98/$3.96.
- Peak hours are 01:00–04:00 and 06:00–10:00 UTC, Mon–Fri. Off-peak is half price.
- The legacy names `deepseek-v4-flash` and `deepseek-v4-flash-vision-exp` are still accepted but retired, and are served by V4.1-Flash. The page does not mention `deepseek-chat` or `deepseek-reasoner`.
- From 2026-11-18, server-side search and fetch tool calls are no longer billed separately. Their results are billed as input tokens.

**Alibaba Qwen** — [Model Studio recommended models (updated 2026-12-03)](https://www.alibabacloud.com/help/en/model-studio/models)
- `qwen4-max` ("Complex reasoning and coding"), `qwen3.7-plus` (balanced), `qwen3.8-flash` (fast and cheap).
- Model Studio also hosts third-party models: `deepseek-v4-pro-0813`, `deepseek-v4.1-flash`, `glm-5.3`, `kimi-k3`, `MiniMax-M2.5`.
- Coder models still referenced in docs: `qwen3-coder-plus`, `qwen3-coder-flash`, `qwen3-coder-next`. The Claude Code page uses `qwen3.5-plus` as its default. — [Model Studio Claude Code](https://www.alibabacloud.com/help/en/model-studio/claude-code) (search summary)
- I did not retrieve context windows or prices.

**Moonshot / Kimi**
- Platform: `kimi-k3.1-pro` (K3.1 flagship) and `kimi-k3.1-pro-highspeed`. Kimi K3 accepts text, image and video input. — [Kimi platform agent-support guide](https://platform.kimi.ai/docs/guide/agent-support)
- Kimi Code plan IDs: `k3.1-pro` (256K request cap), `k3.1-pro[1m]` (1M), `k3.1-pro-highspeed`, `k3`, `k3-256k`, `kimi-for-coding`, `kimi-for-coding-highspeed`. — [Kimi Code Claude Code guide](https://www.kimi.com/code/docs/en/third-party-tools/claude-code.html)
- I did not retrieve pay-as-you-go prices.

**Z.ai GLM**: USD per 1M tokens (input / cached / output) — [Z.ai pricing](https://docs.z.ai/guides/overview/pricing)
- GLM-5.4 $1.40/$0.26/$4.40. GLM-5.3, 5.2 and 5.1 are the same. GLM-5 $1.00/$0.20/$3.20.
- GLM-5.3-Flash $0.15/$0.03/$0.50. GLM-5.3-FlashX $0.37/$0.075/$1.25.
- GLM-4.7 and 4.6 $0.60/$0.11/$2.20. GLM-4.7-Flash and GLM-4.5-Flash are free. GLM-4.5-Air $0.20/$0.03/$1.10.
- The API model ID in examples is lowercase `glm-5.4`. — [Z.ai quick start](https://docs.z.ai/guides/overview/quick-start). The pricing page lists no context lengths.

**MiniMax** — [MiniMax text generation guide](https://platform.minimax.io/docs/guides/text-generation); [MiniMax pay-as-you-go pricing](https://platform.minimax.io/docs/guides/pricing-paygo)
- `MiniMax-M4`: 1M context ("2.74T natively multimodal open-weight flagship"). $0.80 in / $3.10 out / $0.05 cache read per 1M.
- `MiniMax-M3.1-Flash`: 1M context, tunable thinking. $0.15 / $0.60 / $0.015.
- `MiniMax-M3` (legacy, permanently 50% off): ≤512K input costs $0.30 / $1.20 / $0.06. A priority tier (`service_tier: "priority"`) costs 1.5x.
- The page does not list MiniMax-M2.x as current. Alibaba still hosts `MiniMax-M2.5`.

**BytePlus / Volcengine Doubao**
- Coding Plan alias `ark-code-latest`. — [BytePlus ModelArk docs](https://docs.byteplus.com/en/docs/ModelArk/2188959) (search summary)
- China Coding Plan models include `doubao-seed-code`, `doubao-seed-2.0-code` and `ark-code-latest`. — [Volcengine developer article](https://developer.volcengine.com/articles/7615528054736945158)
- Doubao-Seed-Code supports 256K context. — [Volcengine developer article (Doubao-Seed-Code)](https://developer.volcengine.com/articles/7575416316241117203)

**Baidu Qianfan**
- `ernie-5.1` was reported released 2026-05-09 and is paid. Third-party sources only, conflicting. — [Apidog ERNIE 5.1 guide](https://apidog.com/blog/how-to-use-ernie-5-1-api/)
- OpenClaw's catalog lists `ernie-5.0-thinking-preview` and `deepseek-v3.2`. — [OpenClaw Qianfan provider docs](https://docs.openclaw.ai/providers/qianfan)

**StepFun**
- `step-3` is a multimodal reasoning model. The docs suggest temperature 0.1–1.0 and leaving max_tokens unset. — [StepFun quickstart (zh)](https://platform.stepfun.com/docs/zh/quickstart/overview)
- Newer models `step-3.5-flash` and `step-3.7-flash` appear in third-party integrations. — [Vercel AI Gateway: Step 3.7 Flash](https://vercel.com/ai-gateway/models/step-3.7-flash/api)

**01.AI (Yi)**
- Reported to be shutting down its self-serve developer platform: no new sign-ups, API calls ending 3 Sept 2026, per an Aug 3, 2026 notice. — [usagepricing.com tracker](https://www.usagepricing.com/blueprint/activity/01-ai-2026-08-03-self-serve-api-shutdown)
- An Aug 10, 2026 report says services, API calls and top-ups would be gradually discontinued. — [news18a](https://english.news18a.com/news/english_284744.html)
- Both are secondary sources. Official confirmation was not retrieved.

### Inferences
- Drop 01.AI from KingAgent's provider list, or mark it deprecated.
- Baidu and StepFun are lower priority. Their docs are China-centric and the facts here are partly third-party.
- Cheapest strong coding options: DeepSeek `deepseek-flash` (especially off-peak), MiniMax-M3.1-Flash and GLM-5.3-Flash.

### Gaps
- No pricing or context windows retrieved for Qwen, Kimi pay-as-you-go, Doubao, ERNIE or StepFun.
- GLM context windows were not stated on the pricing page.

## Q5. Subscription coding plans and third-party tool permission

### Takeaway
Z.ai, Alibaba, Kimi, BytePlus/Volcengine and StepFun all sell coding subscriptions with dedicated endpoints and keys. All restrict them to interactive coding tools, so they are not for backend or service use. A desktop coding agent like KingAgent is in the intended category, but it may not be on the "officially supported" lists, and Kimi in particular appears to enforce client identity.

### Cited Findings
- **Z.ai GLM Coding Plan:** Lite starts at $18/month. Pro and Max prices were not shown. All plans include GLM-5.4, GLM-5.3 and GLM-5.3-Flash. Quotas are per 5 hours / per week: Lite 2,000/10,000 credits, Pro 12,000/60,000, Max 28,000/140,000. Off-peak usage is charged 50%; peak is Mon–Fri 14:00–18:00 UTC+8. Named tools: ZCode, Claude Code, Codex, OpenCode, Cline and others ("20+ agent tools"). — [Z.ai devpack overview](https://docs.z.ai/devpack/overview)
- Z.ai: the plan is "strictly limited to use within officially supported tools and products". — [Z.ai devpack quick start](https://docs.z.ai/devpack/quick-start)
- **Alibaba Coding Plan and Token Plan:** Singapore only, "interactive coding tools only, not backend services", plan-dedicated key required. — [Model Studio Base URL overview](https://www.alibabacloud.com/help/en/model-studio/base-url)
- Alibaba FAQ: using the general base URL with a plan key causes errors. — [Coding plan FAQ](https://help.aliyun.com/en/model-studio/coding-plan-faq) (search summary)
- Alibaba publishes a "Generic Integration Guide / more tools" page for other tools. — [Model Studio more tools](https://www.alibabacloud.com/help/en/model-studio/more-tools)
- **Kimi Code membership tiers:** Go (no coding quota), Andante (legacy), Plus/Moderato, and Pro+/Allegretto+ (adds the highspeed models). — [Kimi Code Claude Code guide](https://www.kimi.com/code/docs/en/third-party-tools/claude-code.html)
- The Chinese Kimi Code docs say altering the client User-Agent is a violation and can suspend benefits. — [Kimi Code 概览 / benefits (zh)](https://www.kimi.com/code/docs/benefits.html) (search summary)
- A community report says the coding plan's OpenAI `/chat/completions` is gated by a User-Agent whitelist, while the Anthropic route worked. — [GitHub issue kodus-ai #1257](https://github.com/kodustech/kodus-ai/issues/1257) (unofficial)
- **BytePlus ModelArk Coding Plan:** use `/api/coding` (Anthropic) or `/api/coding/v3` (OpenAI). `/api/v3` does not consume plan quota. Enterprise and Team keys differ from platform API keys. — [BytePlus ModelArk docs](https://docs.byteplus.com/en/docs/ModelArk/2188959); [BytePlus Coding Plan page](https://www.byteplus.com/en/activity/codingplan) (search summary)
- **StepFun Step Plan:** OpenAI-compatible endpoint `https://api.stepfun.ai/step_plan/v1`. — [StepFun Step Plan quick start](https://platform.stepfun.ai/docs/en/step-plan/quick-start) (search summary)
- **MiniMax:** the pay-as-you-go pricing page mentions only an "M Plan" quota. It has no coding or token plan details. — [MiniMax pay-as-you-go pricing](https://platform.minimax.io/docs/guides/pricing-paygo)

### Inferences
- KingAgent can let users plug in coding-plan keys, but should show a ToS notice, because only Claude Code, Cline, OpenCode etc. are officially listed. Do not spoof User-Agents. Kimi explicitly treats that as a violation.
- For Kimi Code, the Anthropic route (`/coding/`) is reportedly more permissive than the OpenAI route, but that is unofficial.

### Gaps
- No vendor publishes a process for getting a new third-party tool whitelisted. I found none for Z.ai, Kimi or Alibaba.
- Plan prices were not retrieved for Kimi, Alibaba, BytePlus or StepFun, nor for Z.ai Pro and Max.
- Whether MiniMax offers a coding-specific plan as of 2026-12 was not confirmed.
