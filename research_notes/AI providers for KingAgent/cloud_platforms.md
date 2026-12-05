# Enterprise Cloud AI Platforms for KingAgent (Electron/TypeScript) — state as of 2026-12-05

Scope: how a desktop app authenticates to and calls models on Azure OpenAI / Microsoft Foundry (including Claude in Foundry), AWS Bedrock (bedrock-runtime, bedrock-mantle, API keys), Google Cloud Vertex AI / "Gemini Enterprise Agent Platform" (Gemini + Claude), and the Anthropic-operated cloud offerings (Claude Platform on AWS, Claude Models on Google Cloud, Anthropic managed). KingAgent already has an Anthropic SDK client and a generic OpenAI-compatible chat-completions client, so the notes focus on which paths can reuse those two clients.

Naming note: Google now calls Vertex AI "Gemini Enterprise Agent Platform" / "Agent Platform" in its docs and in Anthropic's docs. Hostnames still use `aiplatform.googleapis.com` — [Google OpenAI-compat doc](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/start/openai); [Anthropic Google-managed doc](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)

---

## Q1. Endpoint URL patterns and required auth (and what is practical for a desktop app without a heavy SDK)

### Takeaway
Every platform now has at least one **static-bearer-token** path that a desktop app can use with plain `fetch`:
- Azure / Foundry: `api-key` header.
- Bedrock: Bedrock API key, sent as `Authorization: Bearer`.
- Claude Platform on AWS: AWS-console API key, also sent as a Bearer token.

Google Cloud is the exception. It needs OAuth access tokens, which come from ADC or gcloud and expire after about 1 hour. Without the Google auth library you have to refresh them yourself, for example by shelling out to `gcloud auth print-access-token`.

### Cited Findings

**Microsoft Foundry — Claude (Anthropic Messages API)**
- Endpoint: `https://{resource}.services.ai.azure.com/anthropic/v1/*`, for example `/anthropic/v1/messages`. The same base serves both auth methods — [Claude in Microsoft Foundry](https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry)
- API key auth: send the key in either the `api-key` or `x-api-key` header. You copy the key from the deployment's **Details** tab, along with its **Target URI** — [Claude in Microsoft Foundry](https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry)
- Entra ID auth: send `Authorization: Bearer {TOKEN}`. The token scope/resource is `https://ai.azure.com` (`.default`). The CLI example is `az account get-access-token --resource https://ai.azure.com`. Tokens "typically expire after 1 hour". Claude Mythos models require Entra ID tokens — [Claude in Microsoft Foundry](https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry)
- Required RBAC role: Foundry User or Cognitive Services User — [Claude in Microsoft Foundry](https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry)
- There are two hosting options: "Hosted on Azure" (Anthropic-operated, running on Azure infrastructure) and "Hosted on Anthropic". Hosted on Azure does not support code execution, newer web search/fetch tool versions, Agent Skills, programmatic tool calling, or the Files API (these return 400) — [Claude in Microsoft Foundry](https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry)

**Azure OpenAI / Foundry — OpenAI v1 API**
- Base URL: `https://YOUR-RESOURCE-NAME.openai.azure.com/openai/v1/`. The `https://YOUR-RESOURCE-NAME.services.ai.azure.com/openai/v1/` form is also accepted. `api-version` is no longer required — [Azure OpenAI v1 API](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle)
- Auth: the `api-key: $AZURE_OPENAI_API_KEY` header, or `Authorization: Bearer <Entra token>` with scope `https://ai.azure.com/.default`. Entra auth needs the `Cognitive Services OpenAI User` role — [Azure OpenAI v1 API](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle)

**AWS Bedrock — bedrock-runtime (InvokeModel / Converse; AWS event-stream encoding)**
- Host: `bedrock-runtime.{region}.amazonaws.com` — [Claude Platform on AWS comparison table](https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws)
- Converse URL pattern: `https://bedrock-runtime.{region}.amazonaws.com/model/{modelId}/converse`. The example is `.../model/us.anthropic.claude-sonnet-4-6/converse` with `Authorization: Bearer $AWS_BEARER_TOKEN_BEDROCK` — [Bedrock API keys](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html)
- Auth: SigV4 (signing service `bedrock`) or a Bedrock API key. "Calling the InvokeModel API with AWS credentials requires SigV4 request signing" — [Claude on Bedrock (bedrock-runtime)](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy); [Bedrock Chat Completions](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-chat-completions.html)
- Streaming on bedrock-runtime uses AWS event-stream encoding, not SSE — [Claude on Bedrock (bedrock-runtime)](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy)

**AWS Bedrock — bedrock-mantle (Anthropic Messages API + OpenAI-compatible APIs)**
- Anthropic Messages endpoint: `https://bedrock-mantle.{region}.api.aws/anthropic/v1/messages`. It uses standard SSE streaming and the same request body as the Claude API — [Claude in Amazon Bedrock (mantle)](https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock)
- There are three auth paths:
  - Bedrock service role (recommended).
  - IAM assumed roles, with a 12-hour maximum session.
  - Bearer tokens (Bedrock API keys), which are the least preferred. Send them as `x-api-key` or `Authorization: Bearer <token>`.

  SigV4 signing uses the service name `bedrock-mantle` (cURL: `--aws-sigv4 "aws:amz:us-east-1:bedrock-mantle"`). Required IAM permissions are `bedrock-mantle:CreateInference`, plus `bedrock-mantle:CallWithBearerToken` when using bearer tokens — [Claude in Amazon Bedrock (mantle)](https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock)
- The mantle Messages endpoint is available in many commercial regions, including us-east-1, us-east-2, us-west-2 and eu-west-1 (full table at the source) — [Claude in Amazon Bedrock (mantle)](https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock)

**AWS Bedrock API keys (bearer tokens)**
- Short-term keys last up to 12 hours (or the session length, if shorter), inherit the generating principal's permissions, are "Recommended for production use", and are valid only in the region where they were generated. Long-term keys create an IAM user and are "Recommended only for exploration" — [Bedrock API keys](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html)
- Usage: set the `AWS_BEARER_TOKEN_BEDROCK` env var, or send the header `Authorization: Bearer ${api-key}` — [Bedrock API keys](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html)
- JS token generator for short-term keys: `npm install @aws/bedrock-token-generator`, then `getTokenProvider()`. The provider caches the token and auto-refreshes it — [Bedrock API keys](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html)
- Usage is controlled by the IAM actions `bedrock:CallWithBearerToken` (runtime) and `bedrock-mantle:CallWithBearerToken` (mantle). Admins can deny `LONG_TERM` keys with the `bearerTokenType` condition — [Bedrock API keys](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html)

**Claude Platform on AWS (Anthropic-operated, billed through AWS Marketplace)**
- It exists and is distinct from Bedrock. Anthropic operates the stack, and AWS provides auth (SigV4 or API key), IAM and billing — [Claude Platform on AWS](https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws)
- Base URL: `https://aws-external-anthropic.{region}.api.aws`, which serves the standard Claude API paths (`/v1/messages` etc.). Every inference request needs the header `anthropic-workspace-id: wrkspc_...`. The SigV4 service name is `aws-external-anthropic`. All AWS commercial regions are supported — [Claude Platform on AWS](https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws)
- API keys are generated in the AWS Console under "Claude Platform on AWS → API keys" and sent as `Authorization: Bearer`. Keys from platform.claude.com do NOT work. The calling principal needs `aws-external-anthropic:CreateInference`, `aws-external-anthropic:CallWithBearerToken`, `sts:GetWebIdentityToken` and `sts:TagGetWebIdentityToken` — [Claude Platform on AWS](https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws)
- Short-term (≤12 h) API keys can be generated from AWS credentials with `@aws/token-generator-for-aws-external-anthropic` (JS) — [Claude Platform on AWS](https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws)
- OAuth authentication is not supported — [Claude Platform on AWS](https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws)

**Google Cloud — Claude Models on Google Cloud (Google managed = "Claude on Vertex")**
- Endpoint: `https://aiplatform.googleapis.com/v1/projects/{PROJECT}/locations/global/publishers/anthropic/models/{model}:rawPredict`. Streaming uses `:streamRawPredict` — [Google-managed doc](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)
- There are three endpoint types: global (`aiplatform.googleapis.com`, location `global`), multi-region (`aiplatform.us.rep.googleapis.com` / `aiplatform.eu.rep.googleapis.com`, location `us`/`eu`) and regional (`{region}-aiplatform.googleapis.com`). Regional endpoints serve only Claude Sonnet 4.6 and earlier models. Multi-region and regional cost 10% more — [Google-managed doc](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)
- The body differs from the standard Messages API: there is no `model` in the body (the model is in the URL), and `anthropic_version` goes in the body, set to `vertex-2023-10-16` or `2026-10-21` — [Google-managed doc](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)
- Auth: `Authorization: Bearer $(gcloud auth print-access-token)` or ADC (`gcloud auth application-default login`). The caller needs IAM `aiplatform.endpoints.predict`, for example `roles/aiplatform.user` — [Google-managed doc](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)

**Google Cloud — Claude Models on Google Cloud (Anthropic managed)**
- Endpoint: `https://claude.googleapis.com/v1/projects/{PROJECT}/locations/global/workspaces/{WORKSPACE_ID}/invoke/v1/messages`. It uses the standard Claude API body (`model` in the body) and the `anthropic-version` header, and streams with `"stream": true` — [Google-managed doc, migration section](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed); [Overview](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/overview)
- Auth: `Authorization: Bearer $(gcloud auth application-default print-access-token)`. IAM roles are `roles/claude.admin`, `roles/claude.user` and `roles/claude.viewer`. Signing up creates a new Anthropic org, managed in the Claude Console and billed through Google Cloud Marketplace, with rate limits managed by Anthropic — [Overview](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/overview)

**Google Cloud — Gemini via the OpenAI-compatible endpoint**
- Auth: "Only Google Cloud Auth is supported using the OpenAI library". You pass an ADC access token as the `api_key`. "Access tokens live for 1 hour by default. After expiration, they must be refreshed." That page does not mention API keys or express mode — [Google OpenAI-compat doc](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/start/openai)

### Inferences
- **Easiest for a desktop app, using static keys and plain HTTP:**
  - Foundry, with `api-key` for both `/openai/v1` and `/anthropic/v1`.
  - Bedrock mantle `/anthropic/v1/messages`, with a Bedrock API key as Bearer.
  - Claude Platform on AWS, with a Bearer API key plus the workspace header.
- **Second tier:**
  - Bedrock bedrock-runtime, with a Bedrock API key. It works, but streaming uses AWS event-stream framing, so it is better reached through an SDK.
  - Any SigV4 path. These need `@aws-sdk/*` credential providers and a signer, which is heavier.
- **Google paths:** these need an OAuth token. A pragmatic desktop approach is to run `gcloud auth print-access-token` (or `application-default print-access-token`) in a child process and refresh about every 50 minutes. Alternatively, depend on `google-auth-library`, which `@anthropic-ai/vertex-sdk` uses internally per Anthropic's comment "Goes through the standard google-auth-library flow".
- KingAgent should store short-term Bedrock keys with their 12-hour expiry and region binding, and prompt the user to regenerate them.

### Gaps
- Whether Google offers any API-key (non-OAuth) path for Claude on Vertex/Agent Platform: not found. The Vertex express-mode API key was not covered by the pages fetched.
- The exact Entra token lifetime, beyond "typically 1 hour", was not verified from Microsoft docs.

---

## Q2. OpenAI-compatible endpoints: exact URLs, streaming, tool calling, and whether Claude is reachable through them

### Takeaway
- **Azure `/openai/v1/`:** OpenAI-compatible, so it works with KingAgent's generic client using a static `api-key`. It serves Azure OpenAI and other "sold by Azure" models.
- **Bedrock:** has OpenAI Chat Completions and Responses on both bedrock-runtime (`/openai/v1`) and bedrock-mantle (`/v1`). **Claude models are NOT supported through Bedrock's Chat Completions or Responses APIs.** For Claude on Bedrock, use Messages (mantle), Invoke or Converse.
- **Vertex `/endpoints/openapi`:** serves Gemini with streaming and function calling. It needs an OAuth token, and Claude support through it is undocumented.
- **Claude Platform on AWS:** explicitly has no OpenAI-compatible endpoints.

So for Claude on any cloud, KingAgent should use the Anthropic-shaped client, not the OpenAI one.

### Cited Findings

**Azure OpenAI / Foundry v1**
- Base URL: `https://YOUR-RESOURCE-NAME.openai.azure.com/openai/v1/`. Endpoints shown: `POST .../openai/v1/responses` and `POST .../openai/v1/chat/completions`. It works with the plain `OpenAI` client (not `AzureOpenAI`) via `baseURL` plus `apiKey`, or via env vars `OPENAI_BASE_URL` / `OPENAI_API_KEY` — [Azure OpenAI v1 API](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle)
- For Entra auth in JS, pass `apiKey: getBearerTokenProvider(new DefaultAzureCredential(), 'https://ai.azure.com/.default')` to `new OpenAI({...})`. The v1 API adds automatic token refresh to the plain `OpenAI()` client — [Azure OpenAI v1 API](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle)
- The v1 API "allows you to make chat completions calls with models from other providers like DeepSeek and Grok". Microsoft recommends the Responses API for Azure OpenAI models. The `model` field is the **deployment name** (for example `MAI-DS-R1`, `gpt-4.1-nano`) — [Azure OpenAI v1 API](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle)
- The v1 GA launch supports "only a subset of the inference and authoring API capabilities". The spec is at the v1 OpenAPI 3.0 spec link on that page — [Azure OpenAI v1 API](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle)

**AWS Bedrock OpenAI-compatible**
- Chat Completions URLs:
  - bedrock-runtime (recommended): `https://bedrock-runtime.{region}.amazonaws.com/openai/v1/chat/completions`, with SigV4 or Bedrock API key.
  - bedrock-mantle (compatibility): `https://bedrock-mantle.{region}.api.aws/v1/chat/completions`, with Bedrock API key or AWS credentials.
  
  On mantle some models live under `/openai/v1` instead of `/v1`. A wrong prefix returns "model `<id>` isn't supported on this route" — [Bedrock Chat Completions](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-chat-completions.html)
- Responses API: `https://bedrock-runtime.{region}.amazonaws.com/openai/v1` (recommended) and `https://bedrock-mantle.{region}.api.aws/v1`. On bedrock-runtime, requests are always synchronous (`background=true` is rejected), server-side tools are unavailable (except web search), and the default project only — [Bedrock Responses API](https://docs.aws.amazon.com/bedrock/latest/userguide/bedrock-mantle.html)
- Streaming via `stream: true` is shown for both Chat Completions and Responses — [Bedrock Chat Completions](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-chat-completions.html); [Bedrock Responses API](https://docs.aws.amazon.com/bedrock/latest/userguide/bedrock-mantle.html)
- "Client-side tool use works on both endpoints" (Responses API) — [Bedrock Responses API](https://docs.aws.amazon.com/bedrock/latest/userguide/bedrock-mantle.html)
- **Claude support:** the Bedrock API compatibility table lists every Anthropic model (Fable 5.2 through Claude 3 Haiku) with **Chat Completions = no, Responses = no**. Invoke and Converse = yes. Messages = yes for Fable 5.x, Mythos 5.x, Opus 5.5/5/4.8/4.7, Sonnet 5.5/5, Haiku 5.5/4.5. Messages = no for Opus 4.6/4.5/4.1, Sonnet 4.6/4.5/4 and Claude 3 Haiku — [Bedrock API compatibility](https://docs.aws.amazon.com/bedrock/latest/userguide/models-api-compatibility.html)
- Example OpenAI-compatible model IDs: `openai.gpt-oss-120b-1:0` (runtime), `openai.gpt-oss-120b` (mantle), and `global.openai.gpt-5.6-sol` / `us.openai.gpt-5.6-sol` (closed-weight GPT on runtime, which must use an inference profile) — [Bedrock Responses API](https://docs.aws.amazon.com/bedrock/latest/userguide/bedrock-mantle.html)

**Vertex / Agent Platform OpenAI-compatible**
- URL: `https://aiplatform.googleapis.com/v1/projects/{project_id}/locations/{location}/endpoints/openapi` (example location `global`). Model names are publisher-prefixed, for example `google/gemini-3.5-flash` — [Google OpenAI-compat doc](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/start/openai)
- Supported features:
  - Streaming (`stream=True`).
  - Function calling (`tools` with `type: "function"`, `tool_choice="auto"`).
  - `reasoning_effort` (`minimal`/`low`/`medium`/`high`, which maps to Gemini 3 `thinking_level`), with finer control via `extra_body.google.thinking_config`.
  - Image and audio input.
  - Structured output.
  
  Source: [Google OpenAI-compat doc](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/start/openai)
- Google's OpenAI-library docs say Chat Completions supports Gemini models and "select self-deployed models from Model Garden". No official statement was found that Claude MaaS works through `/endpoints/openapi`. Claude is called via `publishers/anthropic/models/...:rawPredict` — [Using OpenAI libraries with Vertex AI](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/migrate/openai/overview); [Use partner models](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/partner-models/use-partner-models)

**Anthropic-operated cloud offerings**
- Claude Platform on AWS: "OpenAI-compatible API endpoints: Not available on Claude Platform on AWS" — [Claude Platform on AWS](https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws)

### Inferences
- **Mapping KingAgent's generic OpenAI client:**
  - Azure: `baseURL = https://{res}.openai.azure.com/openai/v1/`, with `api-key`. The OpenAI JS SDK sends `Authorization: Bearer`. Microsoft's JS example passes the key as `apiKey`, which suggests Bearer with the key is accepted. This was not explicitly confirmed; the REST example uses the `api-key` header.
  - Bedrock: `baseURL = https://bedrock-runtime.{region}.amazonaws.com/openai/v1`, with a Bedrock API key, for non-Claude models (GPT-OSS, GPT-5.x, etc.).
  - Vertex: `baseURL = .../endpoints/openapi`, with an OAuth token that is refreshed hourly. This is for Gemini.
- Claude in Foundry is reached through `/anthropic/v1`, not `/openai/v1`. No evidence was found that Foundry's `/openai/v1` chat completions serves Claude deployments (flagged as uncertain).

### Gaps
- Whether Azure `/openai/v1/chat/completions` accepts Claude deployments: not documented in the pages fetched.
- A per-model list of which Bedrock non-Anthropic models support Chat Completions on runtime vs mantle: see the source table. It was not extracted beyond Anthropic.
- Whether Vertex `/endpoints/openapi` supports Claude or other MaaS partner models as of late 2026: unconfirmed.

---

## Q3. Official TypeScript SDK clients and their configuration

### Takeaway
Anthropic ships a separate TS package per cloud:
- `@anthropic-ai/bedrock-sdk`, with two classes: `AnthropicBedrock` for runtime and `AnthropicBedrockMantle` for mantle.
- `@anthropic-ai/vertex-sdk` (`AnthropicVertex`).
- `@anthropic-ai/foundry-sdk` (`AnthropicFoundry`).
- `@anthropic-ai/aws-sdk` (`AnthropicAws`) for Claude Platform on AWS, in beta.
- `@anthropic-ai/google-cloud-sdk` (`AnthropicGoogleCloud`) for Google Cloud (Anthropic managed).

For OpenAI-shaped endpoints, the plain `openai` package with `baseURL` is now the recommended path on Azure and Bedrock.

### Cited Findings
- **`@anthropic-ai/foundry-sdk`:** `new AnthropicFoundry({ apiKey, resource })`, or `baseURL` instead of `resource` (the two are mutually exclusive). Env vars are `ANTHROPIC_FOUNDRY_API_KEY`, `ANTHROPIC_FOUNDRY_RESOURCE` and `ANTHROPIC_FOUNDRY_BASE_URL` (for example `https://example-resource.services.ai.azure.com/anthropic/`). For Entra auth, pass `azureADTokenProvider: getBearerTokenProvider(new DefaultAzureCredential(), "https://ai.azure.com/.default")`, which needs `@azure/identity` — [Claude in Microsoft Foundry](https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry)
- **`@anthropic-ai/bedrock-sdk` → `AnthropicBedrock` (bedrock-runtime):** takes `awsAccessKey`, `awsSecretKey`, `awsSessionToken` and `awsRegion`. It falls back to the default AWS credential providers. Region comes from `AWS_REGION`, otherwise defaults to us-east-1, and it "does not read ~/.aws/config for the region". Bearer auth uses `apiKey: "your-bearer-token"` or the `AWS_BEARER_TOKEN_BEDROCK` env var — [Claude on Bedrock (bedrock-runtime)](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy)
- **API-version caveat (important):** "The latest version of the SDK sends API version `2026-10-21` by default, including through Amazon Bedrock. The models numbered 4.6 or lower ... don't support `2026-10-21` on Bedrock, and requests to them ... can return a 400 error". For those models Anthropic says to pin `npm install @anthropic-ai/bedrock-sdk@0` (the last major version before that API version) — [Claude on Bedrock (bedrock-runtime)](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy)
- **`@anthropic-ai/bedrock-sdk` → `AnthropicBedrockMantle` (mantle):** `new AnthropicBedrockMantle({ awsRegion: "us-east-1" })`. Region comes from the client option, then `AWS_REGION`, then `AWS_DEFAULT_REGION`. Credentials come from the client options first; otherwise `AWS_BEARER_TOKEN_BEDROCK` takes priority over the AWS credential chain — [Claude in Amazon Bedrock (mantle)](https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock)
- **No-extra-SDK option for mantle:** use the standard `Anthropic` client with `baseURL: "https://bedrock-mantle.{region}.api.aws/anthropic"` and `apiKey: <bearer token>`. This supports bearer tokens only; SigV4 needs `AnthropicBedrockMantle` — [Claude in Amazon Bedrock (mantle)](https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock)
- **`@anthropic-ai/vertex-sdk` → `AnthropicVertex`:** `new AnthropicVertex({ projectId, region })`, where region is `"global"`, `"us"`/`"eu"`, or a specific region. It authenticates through the standard `google-auth-library` flow (ADC) and moves `model` into the URL automatically — [Google-managed doc](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)
- **`@anthropic-ai/google-cloud-sdk` → `AnthropicGoogleCloud`:** `new AnthropicGoogleCloud()`. The cURL equivalent uses env vars `ANTHROPIC_GOOGLE_CLOUD_PROJECT` and `ANTHROPIC_GOOGLE_CLOUD_WORKSPACE_ID` — [Google-managed doc, migration section](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)
- **`@anthropic-ai/aws-sdk` → `AnthropicAws` (beta):** reads `AWS_REGION` and `ANTHROPIC_AWS_WORKSPACE_ID`, or takes the `awsRegion` / `workspaceId` options. Credential precedence:
  1. `apiKey`, sent as Bearer.
  2. `awsAccessKey` + `awsSecretAccessKey`, signed with SigV4.
  3. `awsProfile`.
  4. The `ANTHROPIC_AWS_API_KEY` env var.
  5. The default AWS chain.
  
  With an API key and `ANTHROPIC_AWS_BASE_URL` set, no region is needed — [Claude Platform on AWS](https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws)
- **OpenAI SDK on Azure:** `new OpenAI({ baseURL: "https://YOUR-RESOURCE-NAME.openai.azure.com/openai/v1/", apiKey })`. Microsoft says "`OpenAI()` client is used instead of `AzureOpenAI()`" for v1 — [Azure OpenAI v1 API](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle)
- **OpenAI SDK on Bedrock:** set `OPENAI_BASE_URL` to the runtime or mantle URL and `OPENAI_API_KEY` to a Bedrock API key. A "Bedrock API key (required for OpenAI SDK)" — [Bedrock Responses API](https://docs.aws.amazon.com/bedrock/latest/userguide/bedrock-mantle.html)

### Inferences
- KingAgent's existing Anthropic client can cover **Foundry**, **Bedrock mantle** (bearer), **Claude Platform on AWS** (bearer) and **Google Cloud Anthropic-managed** (OAuth Bearer) with only a base URL change plus custom headers or auth, without the platform SDKs:
  - Foundry: `baseURL: https://{res}.services.ai.azure.com/anthropic`, with `x-api-key` sent automatically as `apiKey`.
  - Bedrock mantle: `baseURL: https://bedrock-mantle.{region}.api.aws/anthropic`, with `apiKey` set to the Bedrock API key.
  - Claude Platform on AWS: `baseURL: https://aws-external-anthropic.{region}.api.aws`, with the Bearer key and the `anthropic-workspace-id` header. Sending the key as `authToken` gives Bearer, which is inferred to work but not verified.
  - Google Cloud Anthropic-managed: `baseURL` of the `claude.googleapis.com/.../invoke` path, with `authToken` set to the gcloud token. This is inferred from the cURL example and not verified with the plain SDK.
- Vertex Google-managed Claude needs URL and body rewriting (`:rawPredict`, `anthropic_version` in the body). Use `@anthropic-ai/vertex-sdk` there rather than hand-rolling it.
- Version pinning risk: if KingAgent bundles a new `@anthropic-ai/sdk` or `bedrock-sdk` that sends `2026-10-21`, calls to Claude ≤4.6 models on Bedrock may fail with 400. Pin, or restrict the model list.

### Gaps
- The current npm version numbers of each `@anthropic-ai/*-sdk` package were not retrieved.
- Whether `@anthropic-ai/vertex-sdk` accepts a custom access-token or `GoogleAuth` instance (useful for desktop OAuth) was not verified in this pass.

---

## Q4. Model ID formats and currently available coding models

### Takeaway
- **Bedrock bedrock-runtime:** needs inference-profile IDs, `{global|us|eu|jp|au}.anthropic.<model>`.
- **Bedrock mantle:** uses bare `anthropic.<model>`.
- **Vertex (Google managed):** uses plain Claude API IDs for 4.6+ and `@YYYYMMDD` for older models.
- **Foundry:** uses the **deployment name**, which defaults to the Claude API ID.
- **Claude Platform on AWS and Google Cloud (Anthropic managed):** use first-party Claude API IDs.
- **Azure OpenAI and other Foundry models:** use deployment names.

The current top Claude coding models across clouds are Claude Opus 5.5, Sonnet 5.5, Haiku 5.5 and the Fable 5.x line. Fable 5.2 is on bedrock-runtime and Foundry ("Hosted on Anthropic") but not on mantle.

### Cited Findings
- **Bedrock runtime:** "pass its inference profile ID: a prefix, a period, and the base model ID", for example `global.anthropic.claude-opus-5-5`. Passing a base ID without a prefix fails in most regions with a 400 error ("on-demand throughput isn't supported"). A full ARN `arn:aws:bedrock:{region}:{account-id}:inference-profile/{id}` also works — [Claude on Bedrock (bedrock-runtime)](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy)
- **Bedrock runtime base IDs** (current, non-deprecated):

  | Model | Base ID | Profile prefixes |
  | --- | --- | --- |
  | Fable 5.2 | `anthropic.claude-fable-5-2` | global/us |
  | Mythos 5.2 (limited) | `anthropic.claude-mythos-5-2` | global/us |
  | Fable 5.1 | `anthropic.claude-fable-5-1` | global/us |
  | Fable 5 | `anthropic.claude-fable-5` | global/us |
  | Opus 5.5 | `anthropic.claude-opus-5-5` | global/us/eu/jp/au |
  | Opus 5 | `anthropic.claude-opus-5` | not extracted |
  | Opus 4.8 | `anthropic.claude-opus-4-8` | not extracted |
  | Opus 4.7 | `anthropic.claude-opus-4-7` | not extracted |
  | Opus 4.6 | `anthropic.claude-opus-4-6-v1` | not extracted |
  | Sonnet 5.5 | `anthropic.claude-sonnet-5-5` | not extracted |
  | Sonnet 5 | `anthropic.claude-sonnet-5` | not extracted |
  | Sonnet 4.6 | `anthropic.claude-sonnet-4-6` | not extracted |
  | Haiku 5.5 | `anthropic.claude-haiku-5-5` | not extracted |
  | Haiku 4.5 | `anthropic.claude-haiku-4-5-20251001-v1:0` | not extracted |

  Deprecated: Opus 4.5, Opus 4.1, Sonnet 4.5 — [Claude on Bedrock (bedrock-runtime)](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy)
- Regional (CRIS) prefixes carry a 10% premium over `global.` for Claude 4.5+ — [Claude on Bedrock (bedrock-runtime)](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy)
- **Bedrock mantle IDs:** `anthropic.` prefix with no inference-profile prefix, for example `anthropic.claude-opus-5-5`, `anthropic.claude-sonnet-5-5`, `anthropic.claude-haiku-4-5`. "Claude Fable 5.2 and Claude Mythos 5.2 aren't available in Claude in Amazon Bedrock" (mantle); they are runtime-only. Open-access models on mantle: Fable 5.1, Fable 5, Opus 4.8, Opus 4.7, Sonnet 5, Haiku 4.5 — [Claude in Amazon Bedrock (mantle)](https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock)
- **Vertex / Google-managed IDs:** `claude-fable-5-2`, `claude-fable-5-1`, `claude-fable-5`, `claude-opus-5-5`, `claude-opus-5`, `claude-opus-4-8`, `claude-opus-4-7`, `claude-opus-4-6`, `claude-sonnet-5-5`, `claude-sonnet-5`, `claude-sonnet-4-6`, `claude-haiku-5-5`, `claude-haiku-4-5@20251001`. Deprecated: `claude-opus-4-5@20251101`, `claude-opus-4-1@20250805`, etc. Rule: "If you use a model earlier than Claude 4.6, replace the hyphen before the snapshot date in its ID with `@`" — [Google-managed doc](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)
- **Foundry:** default deployment names equal model IDs: `claude-fable-5-2`, `claude-fable-5-1`, `claude-fable-5`, `claude-opus-5-5`, `claude-opus-5`, `claude-opus-4-8`, `claude-opus-4-7`, `claude-opus-4-6`, `claude-sonnet-5-5`, `claude-sonnet-5`, `claude-sonnet-4-6`, `claude-haiku-5-5`, `claude-haiku-4-5`.
  - Hosted on Azure: only Opus 5.5, Opus 5, Opus 4.8, Sonnet 5.5, Sonnet 5, Haiku 5.5, Haiku 4.5.
  - Hosted on Anthropic: everything listed.
  
  "Use the deployment name (not necessarily the model ID) in your API requests" — [Claude in Microsoft Foundry](https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry)
- **Claude Platform on AWS:** "Model IDs are identical to the first-party Claude API. There are no Bedrock-style ARNs or `anthropic.` prefixes" (for example `claude-haiku-4-5`) — [Claude Platform on AWS](https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws)
- **Context windows:**
  - Bedrock runtime: Claude 4.6+ have 1M tokens; Opus 4.5/4.1, Sonnet 4.5 and Haiku 4.5 have 200k. Bedrock payload limit is 20 MB — [Claude on Bedrock (bedrock-runtime)](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy)
  - Vertex: payload limit 30 MB — [Google-managed doc](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)
  - Foundry: 1M for all except Opus 4.5 and Haiku 4.5 — [Claude in Microsoft Foundry](https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry)
- **Azure OpenAI and other Foundry models:** the `model` field equals the deployment name. Examples: `gpt-4.1-nano`, `gpt-4o`, `MAI-DS-R1` — [Azure OpenAI v1 API](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle)
- **Gemini on Vertex OpenAI-compat:** format `google/<model>`, for example `google/gemini-3.5-flash` — [Google OpenAI-compat doc](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/start/openai)
- **OpenAI GPT on Bedrock:** `openai.gpt-oss-120b-1:0` (runtime) and `openai.gpt-oss-120b` (mantle). Closed GPT requires a profile such as `global.openai.gpt-5.6-sol` — [Bedrock Responses API](https://docs.aws.amazon.com/bedrock/latest/userguide/bedrock-mantle.html)

### Inferences
- KingAgent needs a per-provider model-ID mapper:
  - Bedrock runtime: `{geo}.anthropic.{id}`.
  - Bedrock mantle: `anthropic.{id}`.
  - Vertex: `{id}`, with `@date` for models before 4.6.
  - Foundry: a user-entered deployment name.
  - AWS-Platform and GCP-Anthropic-managed: `{id}`.
- Foundry deployment names are user-defined, so the UI must let users enter them rather than relying on a fixed catalog.

### Gaps
- The full current Gemini model list on Vertex (beyond `gemini-3.5-flash`) and the Azure OpenAI GPT model catalog as of December 2026 were not retrieved.
- Per-region Claude availability on Vertex is only referenced via Model Garden, not enumerated.

---

## Q5. Model-listing APIs

### Takeaway
None of the clouds expose Anthropic's `/v1/models` for Claude, except Claude Platform on AWS, which serves the full Claude API but this was not explicitly confirmed. Each listing route:
- Bedrock runtime: use the AWS control plane (`ListFoundationModels`, `ListInferenceProfiles`).
- Bedrock mantle: OpenAI-style `GET /v1/models`.
- Foundry: Models API not supported for Claude, so list deployments yourself or have the user enter them.
- Vertex: Models API not supported for Claude; use Model Garden.

### Cited Findings
- **Bedrock control plane:** `aws bedrock list-foundation-models --by-provider anthropic` and `aws bedrock list-inference-profiles --region us-west-2`. In TS: `@aws-sdk/client-bedrock` `ListFoundationModelsCommand({ byProvider: "anthropic" })` — [Claude on Bedrock (bedrock-runtime)](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy)
- bedrock-runtime "doesn't implement the OpenAI-compatible `GET /models` operation". Calling it returns `404 UnknownOperationException`. The OpenAI-compatible Models API is available only on bedrock-mantle (`GET $OPENAI_BASE_URL/models` with a Bearer Bedrock API key) — [Bedrock Chat Completions](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-chat-completions.html); [Bedrock Responses API](https://docs.aws.amazon.com/bedrock/latest/userguide/bedrock-mantle.html)
- Anthropic Models API ("API endpoints (Message Batches, Models, ...)") is listed as **not supported** on:
  - Bedrock runtime — [bedrock-runtime](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy)
  - Bedrock mantle — [mantle](https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock)
  - Vertex Google-managed — [Google-managed](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)
  - Foundry ("Models API" in the unsupported list) — [Foundry](https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry)
- **Vertex Claude availability:** "search 'Claude' in Model Garden" or see Google's Claude partner-models page — [Google-managed doc](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)
- **Claude Platform on AWS:** "uses the same API endpoints as the first-party Claude API". Its unsupported list (parts of the Admin API, workspace member management, Claude Code workspace, OAuth, fast mode, OpenAI-compat endpoints, MCP tunnels, linked billing) does **not** list the Models API — [Claude Platform on AWS](https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws)

### Inferences
- For Bedrock, KingAgent can list mantle models with one bearer-token `GET https://bedrock-mantle.{region}.api.aws/v1/models` and no AWS SDK. For runtime profiles it needs the SigV4-signed control plane, so a static list is a pragmatic fallback.
- For Claude Platform on AWS, `GET /v1/models` (with the workspace header) probably works, inferred from "same API endpoints" and its absence from the unsupported list. Verify at implementation time.
- For Foundry and Vertex, ship a curated static model list and allow free-text deployment or model names.

### Gaps
- Azure: whether `GET /openai/v1/models` exists on the v1 API and lists deployments was not checked. Microsoft's management-plane deployment listing (ARM) was not researched.
- Vertex: a REST model-listing endpoint for publisher models (for example `publishers/*/models`) was not verified.
- The Google Cloud Anthropic-managed offering's support for `/v1/models` was not checked (that page's feature-support section was not fetched).

---

## Feature-support quick reference (relevant to a coding agent)

**Tool use**
- Supported on all three AWS/Google/Microsoft Claude paths.
- Bedrock runtime and mantle: bash, text-editor, computer-use and memory tools — [bedrock-runtime](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy); [mantle](https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock)
- Vertex: the same, plus the web search tool — [Google-managed](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)

**Not available on Bedrock (runtime and mantle) or Vertex:**
- Files API, URL image/document sources.
- Code execution, web fetch, advisor. Web search is also unavailable on Bedrock.
- Agent Skills, MCP connector, programmatic tool calling.
- Message Batches, Models API.
- Server-side `fallbacks`.

Same sources as above.

**Bedrock runtime specifics**
- Automatic prompt caching (top-level `cache_control`) is unsupported; use explicit breakpoints — [bedrock-runtime](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy)

**Claude Platform on AWS**
- Feature availability is "typically same-day as Claude API". Beta headers pass through. It runs on a separate capacity pool, so it can serve as failover — [Claude Platform on AWS](https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws)

**Bedrock mantle quotas**
- Default 2M input TPM. Up to 5M input / 500k output TPM can be requested without Anthropic approval — [mantle](https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock)

**Foundry**
- No `anthropic-ratelimit-*` headers. Debug using the `request-id` and `apim-request-id` headers — [Foundry](https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry)
