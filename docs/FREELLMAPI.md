# FreeLLMAPI in KingAgent

FreeLLMAPI is a **gateway you run yourself**. It sits in front of many LLM providers (Groq, Gemini, OpenRouter, Cerebras, Mistral, …). You give it your own upstream provider keys. It hands out **one unified key** and one OpenAI-compatible endpoint, and it routes each request to a provider that can serve it.

KingAgent supports it as its own provider ("FreeLLMAPI gateway", category *AI gateways & model aggregators*). It is not a renamed OpenAI entry.

> **"Free" is not automatic.** FreeLLMAPI only forwards to the providers whose keys *you* added. Whether a model costs money depends on those providers and your plans. KingAgent marks a model as free only when the gateway reports pricing for it. FreeLLMAPI v0.16.x does not report pricing in `/v1/models`, so every model shows **Unknown**. KingAgent never guesses from a model's name.

## 1. Install and run FreeLLMAPI

Follow the project's README: <https://github.com/tashfeenahmed/freellmapi>.

| How you run it | Default base URL |
|---|---|
| Server / Docker | `http://localhost:3001/v1` |
| Desktop app | `http://127.0.0.1:31415/v1` |

Your port may differ. KingAgent never assumes one; use whatever your instance prints.

## 2. Add upstream keys, then copy the unified key

1. Open the FreeLLMAPI dashboard and add the provider keys you own under **Keys**.
2. Copy the **unified API key** that the dashboard shows.

KingAgent only ever needs the unified key. Upstream keys stay inside FreeLLMAPI.

## 3. Connect KingAgent

Go to **Settings → Providers → Add provider → FreeLLMAPI**.

| Field | Notes |
|---|---|
| Base URL | Pick a suggestion or type your own. It is normalized when the field loses focus: `/v1` is added if missing, and anything after `/v1` is cut. Only `http`/`https` URLs are accepted, with no user name, password, query or fragment. Plain `http` to a non-local host shows a warning, because the key would travel unencrypted. |
| Unified API key | Encrypted with Windows DPAPI (`secrets.json`). It never reaches the renderer: the UI only knows whether a key exists. Use **Show/Hide** while you type it. |
| Timeout | 1–120 seconds, default 15. Applies to connection tests and model listing. |
| Refresh the model list automatically | Fetches the catalog when the settings panel opens. |
| Enabled | A disabled provider stays configured but cannot be selected or run. |

**Disconnect** removes only the stored key. **Delete configuration** removes the provider, its key and its cached catalog.

## 4. Test the connection

**Test connection** sends a single `GET /v1/models` and never runs a completion, so it costs nothing. Possible results:

| Result | Meaning |
|---|---|
| Connected | At least one model is ready. |
| No usable models | Every model is exhausted (rate limited or out of quota). |
| Upstream configuration required | No upstream keys are configured, or the configured ones are missing. |
| Auth failed | The unified key was rejected (HTTP 401/403). |
| Network error / Timeout | Nothing is listening at the URL, or it did not answer in time. |
| Unexpected response | The address is not a FreeLLMAPI server, or it redirected. KingAgent does not follow redirects, so the key never goes elsewhere. |

The panel shows the counts (models, routers, ready, needs key, exhausted) and the time of the last check.

## 5. Discover and pick a model

- **Fetch all models** lists the whole catalog. **Fetch available models** asks for `?available=true`.
- Statuses come from the gateway's `execution_status`: **ready**, **needs key**, **exhausted** or **unknown**. They are a snapshot from the last refresh, not live.
- Filters: All Models · Available Now · Verified Free · Paid · Unknown Pricing · Requires Configuration · Temporarily Unavailable. A search box matches id, name and platform.
- The **tools** chip means the gateway lists `tools` in the model's `supported_parameters`.
- The catalog is cached per provider and URL. When a refresh fails, the last good copy is kept and marked stale. The cache file is re-validated when it is read; pricing written into it by hand is ignored.
- In Unify mode a gateway-owned entry shows "unified group (several providers)" instead of a platform.

### Free tiers (evidence-based)

`/v1/models` reports no pricing, so every model starts as **Unknown pricing**. Nothing is ever marked free from its name.

**Read free tiers** (FreeLLMAPI desktop app, loopback only) signs in to FreeLLMAPI's local dashboard for a moment (`POST /api/auth/desktop-session`), reads its model catalog (`GET /api/models`, the `monthlyTokenBudget` column), and signs out (`POST /api/auth/logout`). The session token is never stored or shown. Each catalog model is matched by id **and** platform:

| Budget label | Shown as |
|---|---|
| `~6M`, `~50-100M`, `free·…` | Free tier (quota), with the label |
| `credits`, `trial`, `promo` | Trial / credits |
| empty, `~? (anon)`, anything else | Unknown pricing |

Routing modes are never classified. The chip's tooltip names the source and the time it was read. A free tier still has quotas, and an upstream key on a paid plan is still billed by its provider. These labels are FreeLLMAPI's own catalog estimates, not a guarantee.

## 6. Routing modes

The **Routing mode** section (confirmed against FreeLLMAPI 0.16.66) offers `auto`, `auto:balanced`, `auto:smart`, `auto:fast`, `auto:reliable` and `auto:cheap`, plus any router entries the gateway lists. FreeLLMAPI picks the actual model for each request.

## 7. Running

KingAgent sends OpenAI Chat Completions to `<base>/chat/completions`, with streaming, tools, the system prompt and the full history. The model id is sent unchanged.

- **Tool capability is enforced.** The agent needs tools. A model the catalog lists *without* `tools` is refused before any request, with a message telling you to choose another model or a routing mode. Routers (catalog entries owned by `freellmapi`, and `auto`/`auto:<x>`/`fusion`) are exempt, because the router skips models without tools on its own. A model whose capabilities are unknown is allowed to run.
- **No model selected:** the run is refused with "pick a model marked tools or a routing mode such as auto". No request is sent.
- **Never silently replaced:** KingAgent sends the model id you chose and never switches to another model or provider.
- **Errors**

  | Error | Message |
  |---|---|
  | 401 / 403 | The unified key was rejected |
  | 400 on a routing mode | The mode or profile is not available on this gateway; the gateway's reason is shown |
  | 404 | The model is unknown; refresh the catalog |
  | 429 / 503 | Upstream keys are rate-limited, out of quota or missing |
  | Error frame after streaming started | Shown as an error, not silently dropped |

  The key is removed from every message.
- **Stop** cancels the request mid-stream.

### Test selected model

Under the selected model, **Test selected model** sends **one** tiny streamed request (no tools, at most 16 output tokens) to that exact model through FreeLLMAPI, and shows the time and the reply. It runs only when you click it, and it may use a little quota. Test connection never generates text.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Nothing is listening at …" | FreeLLMAPI is not running, or the port is wrong. |
| Auth failed | Copy the unified key again from the dashboard. Upstream keys will not work here. |
| Upstream configuration required | Add provider keys in the FreeLLMAPI dashboard. |
| Every model is exhausted | Wait for the quota to reset, add more keys, or use `auto`. |
| "does not support tool calls" | Pick a model marked **tools**, or a routing mode. |
| Verified Free is empty | Click **Read free tiers** (desktop app). Server installs without the desktop sign-in keep Unknown. |
| "cannot route … (HTTP 400)" | That routing mode is not available on your gateway. Use `auto`. |
| "Save the provider first" | Test and fetch use the stored key only for the saved URL. Save after changing the URL. |

## Gate 4J notes

- The model panel has a **Find free models** button. It applies the *Verified free* filter, which shows only models FreeLLMAPI's own catalog reports as free or free tier; unknown pricing is never shown as free.
- An opt-in live check that needs only the URL (`KINGAGENT_LIVE_FREELLMAPI_URL`) confirms that a fake key is rejected as `auth-failed`, and is not echoed back.
