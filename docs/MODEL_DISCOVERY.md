# Model discovery, model selection and provider tests

This applies to the API providers: **Anthropic**, every **OpenAI-compatible** preset (OpenAI, OpenRouter, Groq, local servers, …), **OpenCode Zen** and **OpenCode Go**. **FreeLLMAPI** has its own catalog panel (`docs/FREELLMAPI.md`), which follows the same rules. Claude Code CLI and ACP agents choose their model themselves.

## Discovery

| Provider | Source | Pagination | Metadata read |
|---|---|---|---|
| Anthropic (first party, or an Anthropic-compatible URL) | `GET /v1/models` through the SDK | SDK cursor | display name, input context, max output |
| OpenAI-compatible | `GET {base}/models` | `has_more` + `last_id` → `?after=` (at most 25 pages) | `owned_by`, `context_length`/`context_window`, `supported_parameters` (tools), `architecture` modalities, OpenRouter-style `pricing` |
| OpenCode Zen / Go | the public catalog (see `docs/OPENCODE.md`) | none (one list) | type, family, context/output limits, tools, modalities, cost, wire + API root |

Every model list is validated before use: it must be an object with `data` (or Ollama's `models`), ids are checked and deduplicated (first one wins), and the list is capped at 5,000 rows and 20 MB. Requests time out after 20 s, never follow redirects, and their errors are scrubbed of the key.

**Cache.** The last good catalog for each provider is saved in `%APPDATA%\KingAgent\model-catalog.json`, tied to the provider's kind and base URL. It contains no keys.

- The picker shows the cached copy at once.
- **Refresh** fetches a new one. If the refresh fails, the old copy stays on screen with the error.
- The file is untrusted when it is read back: a pricing class without its source is downgraded to Unknown, and an OpenCode row whose API root does not pass the guard is made unusable.
- Deleting a provider removes its entry.

**Manual entry** always works. Type any model id; a model missing from the catalog gets a warning, but it is still accepted.

## Pricing classes

| Class | Meaning | Evidence required |
|---|---|---|
| **Free** | zero price | the provider's own pricing fields are 0 (for example OpenRouter `pricing.prompt` and `completion`) |
| **Free tier** | free up to a quota | FreeLLMAPI's own catalog (`monthlyTokenBudget`) |
| **Trial / promo** | free for a limited time | the provider documents zero-cost models as temporary (OpenCode) |
| **Paid** | price above zero | the provider's pricing fields |
| **Unknown** | no machine-readable pricing | the default |

Names never decide the class: `…:free` and `…-free` are ignored. **Find free models** lists only *Free* and *Free tier* models that are usable here; it never shows Unknown or Trial.

## Model picker

The picker has:

- search by id, name or family;
- a provider/family filter, shown when the catalog has more than one owner;
- the filters All, Usable here, Tool support, Verified free, Trial/promo, Paid and Unknown pricing;
- a **Find free models** button.

Each row shows chips for tools (yes, no or `?`), the pricing class (with its source on hover), a `restricted` chip, the context size, and non-text input modalities. Models KingAgent cannot use stay visible, greyed out, with the reason.

**The picker never changes your selection on its own.** The old "Fetch models" behaviour, which picked the first listed model when none was set, was removed. A saved model that disappears from the catalog stays selected, with a warning.

## Provider tests (Settings → Providers → Tests)

Tests run **only when clicked**. They use the **saved** key and the **saved** base URL: if the URL has unsaved edits, the key is withheld and the test asks you to save first.

| Button | What it sends | Cost |
|---|---|---|
| **Test connection** | Anthropic/OpenAI-compatible: one authenticated model-list GET. OpenCode Zen: catalog GET. OpenCode Go: `/usage` then catalog. | none (no completion) |
| **Test selected model** | one streamed completion, at most 16 output tokens, no tools | a fraction of a cent, or a little quota |
| **Test tool support** | one request offering the harmless tool `get_vault_word`. The tool is **never executed**, and there is no second round trip. | a few hundred tokens |

Results use one set of statuses: **Connected · Invalid API key · Invalid endpoint · Model not found · Rate limited · Service unavailable · Unsupported · Error**. The tool test also reports **Tools verified** (the model called the tool), **Tools unverified** (it answered without calling the tool; the model may still support tools) or **Tools unsupported** (the provider rejected tools). Claude Code and ACP agents report *Unsupported*, because there is no network endpoint to test.

Code: `src/main/modelDiscovery.ts` (discovery, cache, tests), `src/main/httpJson.ts` (guarded GET), `src/shared/modelCatalog.ts` (types, parsing, filters, status mapping), `src/renderer/src/catalogPicker.tsx` (picker and tests panel).
