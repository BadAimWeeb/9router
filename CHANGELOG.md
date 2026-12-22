# v0.6.4-beta.15 (2026-12-22)

- GPT-6.3 Astra on OpenAI and Codex accepts client-side video reads through `/v1/responses`. The bundled OMP extension discovers support automatically. The original file stays on the client; only requested frames and audio are sent.
- Add an optional local MCP server and omp extension for 9Router processing tools, including speech, images, video generation, decisions, search, and document processing.
- omp discovers speech, transcription, and image models from 9Router at runtime without changing existing model roles.


# v0.6.4-beta.14 (2026-12-20)

- Choose a default upstream for supported NanoGPT Pay-As-You-Go chat models, or override it per request with a trailing `[provider]` tag. NanoGPT Pro remains subscription-only.


# v0.6.4-beta.13 (2026-12-17)

- OMP's `/usage` Overview shows the next partial refill amount and uses its time for the countdown. Details retain the full reset time when it differs.
- OMP and Pi show the refill amount as a share of the total quota.


# v0.6.4-beta.12 (2026-12-17)

- Anonymized aggregate quotas account for exhausted broader windows on Codex, Claude Code, Antigravity, OpenCode Go, Command Code, and ClinePass.
- The quota API and bundled OMP and Pi extensions show the next known partial refill amount and time.
- Token Harbor quota rows use the same used / total display as Codex.


# v0.6.4-beta.11 (2026-12-17)

- Token Harbor Quota Tracker shows weekly Pass and free-model allowances, including reset times. The prepaid wallet balance remains in the Token Harbor dashboard.
- Token Harbor now routes `/v1/messages` and `/v1/responses` natively, for both streaming and non-streaming requests.
- Added Token Harbor image generation with live model discovery. No image models are bundled.


# v0.6.4-beta.10 (2026-12-17)

- Added native DeepRelay web search as `dr/search`, including Open WebUI compatibility.
- Added DeepRelay batch jobs for Chat Completions, Responses, and Anthropic Messages, plus image editing via `/v1/images/edits`.
- Removed the native compaction flag for DeepRelay, which does not support `/v1/responses/compact`.


# v0.6.4-beta.9 (2026-12-17)

- DeepRelay now supports image generation, asynchronous video generation, and embeddings, with automatic model discovery.
- DeepRelay quota tracking now shows subscription token and search allowances alongside the prepaid wallet balance.


# v0.6.4-beta.8 (2026-12-17)

## Pricing and usage
- NanoGPT Pro reports the catalog-based estimate as the final cost. Request details still show the upstream charge when available. NanoGPT Pay-As-You-Go continues to prefer the billed amount.

# v0.6.4-beta.7 (2026-12-17)

## Reranking and document parsing
- Added `/v1/rerank` for Cohere, OpenRouter, and NVIDIA. Discover models at `/v1/models/rerank`.
- Added `/v1/parse` for Cohere Parse, Mistral OCR, and Firecrawl, with an Open WebUI External Extraction endpoint at `/v1/parse/process`.
- Renamed Parallel's System One model to Decisions Fast. Replace `parallel/web-decisions` with `parallel/decisions-fast` in saved configurations.

# v0.6.4-beta.6 (2026-12-17)

## Pricing and usage
- Cost estimates prefer published rates for the exact provider and model before falling back to built-in pricing. Manual overrides still take precedence for estimates.
- Usage request details show the calculation method, provider-billed amount, and USD estimate separately.
- Token Harbor exact response-cache hits are recorded as billed $0. NanoGPT Chat Completions request settled usage, and charges in XNO are not counted as USD.

# v0.6.4-beta.5 (2026-12-16)

## Provider updates
- NanoGPT Pro now supports its included text-to-image and System One decision models. The quota view shows daily images separately from weekly input tokens.
- NanoGPT Pay-As-You-Go now supports image and video generation, speech synthesis and transcription, embeddings, System One decisions, and batches. Poll video, pending transcription, and batch jobs with the same 9Router key used to submit them.
- Fixed TokenHarbor model auto-update. The provider page, model pickers, and `/v1/models` now read the catalog using the saved connection. Use **Refresh models** to reload it immediately.
- DeepRelay now discovers chat models from the saved connection. Add custom models using bare IDs; 9Router applies the upstream `deeprelay/` prefix automatically.
- Enabled automatic model discovery for Agnes AI, B.AI, BazaarLink, Dahl, LLM7, OpenDesign Go, Perplexity Agent, Synthetic, TokenRouter, Venice, and Vercel AI Gateway. Fixed routing for Perplexity Agent's `pa/` alias.

# v0.6.4-beta.4 (2026-12-16)

## Context compaction
- Added server-side compaction for OpenAI models on NanoGPT Pay-As-You-Go. Set `context_management` on `/v1/responses`. NanoGPT has no standalone `/v1/responses/compact` endpoint, and NanoGPT Pro has no Responses API.
- Custom OpenAI-compatible Responses providers no longer advertise `/v1/responses/compact` by default. Many gateways, including Sail Research, implement `/v1/responses` without it. Turn it on per model under **Providers → Available Models** after confirming support.

# v0.6.4-beta.3 (2026-12-16)

## Sail Research and Inference.net
- Added Batch API support for both providers. Sail batches run on the Flex tier; Inference.net batches use file upload and are estimated at the documented 25% discount when no cost is reported.
- Added Inference.net embeddings and completed System One decision support, including account-specific model discovery.
- Added quota tracking: Sail shows organization credit and spend, and Inference Pass shows allowance windows, resets and overage. Prepaid Inference.net balances are only available in the provider's billing dashboard.
- Custom models can now be added to both providers alongside automatic model discovery.
- Added provider logos.

# v0.6.4-beta.2 (2026-12-16)

## Providers and background inference
- Added Sail Research and Inference.net for Chat Completions, Messages and Responses, with model capabilities and pricing.
- Sail clients can discover ASAP and Balanced pricing in `/v1/models` and background tiers in `/v1/models/async`. Submit Flex jobs to `/v1/responses` with `background: true` and poll by response ID.
- Add custom System One endpoints under Media Providers or register an Inference.net decision model. Decision models work with Smart Router and stay separate from the chat catalog.

## Parallel search
- Added a separate Parallel API connection for authenticated search modes. Anonymous Parallel stays free and never upgrades to paid access automatically.
- Use `/v1/search` with `search_type` set to `images`, `verticals` or `vertical` to find images, discover structured sources or query a source directly.

# v0.6.4-beta.1 (2026-12-15)

## Privacy
- Removed Google Analytics from all pages, including the login screen and dashboard.

## Upstream v0.6.3
- Edit model access alongside key details. Changes take effect only on Save. Model groups and provider wildcards remain available, and budgets stay under Manage key quotas.
- Use named prompt presets with example conversations or override the prompt per key. Claude Code can use a separate compaction model when the key allows both models.
- Track concurrent requests in the live usage view and sort grouped rows by displayed totals. Accounts with the same name remain separate.
- Model tests select an allowed API key, including for extended-context variants. The dashboard loads a smaller icon font that includes fork-specific controls.

# v0.6.3-beta.8 (2026-12-15)

## Keys, quotas and billing
- Manage key budgets, personal quotas and reusable templates in one place. Existing limits remain weighted.
- Combine personal quotas and multiple ordered templates on one API key. Existing assignments migrate automatically and retain their balances.
- Assign reusable quota sets to API keys. Scope budgets to models or groups, charge equal-weight limits together, and fall back to lower weights or stop when exhausted.
- Set global or model-specific hard caps in USD or tokens. Exhausted caps block matching requests, including new async jobs.
- Customize model charges with fixed prices, token rates or multipliers. Set fallback prices for missing provider and catalog rates.
- Every active, unexpired key can now read its own usage and local quotas, including keys that previously had local reporting turned off.
- View upstream quotas alongside local balances on `/api/v1/key` and in omp and pi. Upstream visibility remains off by default and respects the key’s anonymization settings.
- Select which providers’ quotas a key can see independently of which models it can use, or keep following model access.
- View usage in the compact API key table. Set `DISABLE_TUNNEL_CREATION=true` to block new tunnels without disabling existing connections. Login and Endpoint respect environment-configured passwords.
- Compare total usage across providers and see exact token counts in the Usage breakdown. Model rows show their provider directly, and account headers match the row order.
- Prefer published model rates and distinguish upstream costs from estimates in usage reporting. Show cache-weighted OpenRouter input pricing and leave upstream selection automatic.
- **Codex**: add opt-in quota-weighted account balancing with custom 5h and weekly usage ceilings or usage-to-priority rules; the worse window determines traffic weight alongside account priority, with separate Spark quotas, cached account-bound usage reads, and reset-aware fallback
- **Quota balancing**: preserves strict-proxy policy; cached readings and in-flight requests make ceilings best-effort, and quota API outages fail open after stale readings expire
- Choose NanoGPT Pro (`nanogpt/`) or Pay-As-You-Go (`nanogpt-payg/`) explicitly. Sync eligible models and track subscription usage or wallet balances without switching billing modes automatically.
- NanoGPT Pro now estimates missing costs from list prices instead of assuming zero. Estimates count toward local USD quotas without switching upstream billing modes.
- Enforce per-key model restrictions and usage limits on realtime requests.

## Model discovery and routing
- Based on upstream v0.6.2. Codex keeps the client-compatible `gpt-6.3-astra-1m` model name.
- Add System One routing preferences, improved Antigravity search snippets, and model display names and prices in `/v1/models`.
- Fix the Model Groups picker freezing on open. Share its model catalog with the CLI tools and keep saved display names separate from routing IDs.
- Restore document, audio, and video filtering in the Vision Adapter model pickers.
- Manage linked API-key model groups and grant individual models, combos, or all models of a provider via `provider/*`.
- Refresh compatible-provider context sizes on reimport without overriding manual limits.
- **Combos**: add the `sticky-fallback` strategy — after the original first model fails and traffic moves to a later member, keep starting there to keep its upstream prompt cache warm; repeated failures on the parked member (`comboStickyRoundRobinLimit`) rotate back to the original first model, and unused positions expire after 2h / on combo or settings change
- **Per-key token savers & system prompt**: the API Endpoint page gains two more per-key controls — a token-saver mode ("Follow global settings" or "Always off for this key": `tokenSaverOverride`, which disables RTK, headroom, caveman and ponytail for that key's requests regardless of global settings or the client `x-9router-token-saver` header) and a custom system prompt override (`customPromptOverride`, `{ enabled, prompt }` replaces the global custom prompt for that key; null follows global). Both persist in the apiKeys table (schema v5), round-trip through database backups, and are validated on `PUT /api/keys/[id]`.
- **Codex 1M variants**: requests may use either the `-1m` catalog id or the Claude Code `[1m]` marker (`cx/gpt-6.2-sol[1m]` routes as `cx/gpt-6.2-sol-1m`); `/v1/models` keeps listing the `-1m` ids, and a per-key "Announce 1M Codex models as `[1m]`" toggle (API Endpoint page, `announce1mVariants` on `PUT /api/keys/[id]`) swaps those entries to the `[1m]` form instead. Non-Codex `[1m]` markers keep their existing strip-and-beta-header behavior.
- Fix saving per-key system prompts and show prices for Codex extended-context variants.
- **Thinking**: map an `ultra` effort to `high` on Gemini level-based models without an `xhigh` tier, instead of letting it fall through to the lowest level.

## Compaction and client setup
- Compact conversation history through `/v1/responses/compact` or `/v1/compact` with OpenAI, Codex and supported Responses providers. Claude models use native compaction on `/v1/messages`.
- Discover and override native compaction per model. Generate compatible omp and Pi configurations and refresh omp support with `/9router-sync`.
- Install the omp plugin in the active profile from the dashboard with a key-free prompt that identifies the BadAimWeeb/9router repository and selected gateway. The plugin loads automatically.
- The plugin setup uses live model discovery instead of copying per-model compaction settings into `models.yml`. Standard setup still generates static settings for users without the plugin.
- Set a browser-local demo key for curl, omp and pi examples. Previews mask the key; copied configurations include it when selected.
- Update the 9Router omp extension to refresh quotas with `r` in `/usage` while keeping automatic background polling enabled. `/9router-sync` now refreshes usage and compaction together.
- Keep exhausted upstream accounts and alternative budgets from marking unrelated quota windows as blocked in omp.
- View weighted budgets and hard caps in omp and pi. The dashboard also includes Kimi and LiteLLM reporting examples.

## Web search and decisions
- Use `parallel/web-decisions` for web-grounded System One questions with shared citations. Only submit public information.
- Use `parallel/search` and `parallel/fetch` through the existing web REST endpoints without a Parallel account. Anonymous rate limits apply; requests never fall back to paid APIs.
- Search and fetch without upstream credentials using Exa MCP, Keenable and Firecrawl. Jina Reader also supports anonymous fetch.
- Search Hacker News stories and comments, or try DuckDuckGo and Startpage HTML search. Browser challenges return HTTP 429.
- Connect Keenable API and Sofya for search and fetch, or search with existing Firecrawl and Jina Reader keys. Anonymous routes never switch to keyed billing automatically.
- **Cloudflare System One**: add Clef, Clef Omni and Clairic extraction, `fields` payloads, and persisted custom upstream model IDs (PR #5749).
- Resolve Antigravity search model aliases and default to Gemini 3.8 Flash.

## Async jobs and batches
- Configure Batch providers alongside TTS, STT, and Realtime. Batch reuses existing OpenAI and OpenRouter connections and has its own model pool.
- **Breaking:** Submit `model` and `requests` to `/v1/batches` and read results from `/v1/batches/{id}/results` for either provider. The gateway chooses the provider’s inference endpoint and handles OpenAI file uploads internally. Provider-native submission formats and `/v1/files` are no longer exposed.
- Use `/v1/responses` with a public OpenAI API-key connection to create, retrieve, and cancel background responses, including eligible `2h` and `8h` completion windows.
- Use background Responses with OpenAI-compatible providers configured for the Responses API. Pass `service_tier` on each request, or set a default in the provider’s Custom Body JSON. Supported tiers and completion windows are determined by the upstream.
- Use GPT-6.3 Astra persistent reasoning through public OpenAI Responses with `reasoning.experimental.persistent.deadline: "24h"` and the hosted `clock` tool. Leave reasoning effort unset.
- Request experimental Astra persistent reasoning through Codex OAuth in foreground Responses requests using the same `24h` deadline and `clock` tool. Codex backend support is not guaranteed; use public OpenAI for background jobs.
- Async jobs require an active 9Router key and are accessible only to their owner. Limited keys must opt in. Reading results charges balances once, even on repeated reads. Outstanding jobs can exceed limits; upstream billing and retention apply.

## Providers, media and streaming
- Keep OpenCode Go and Zen decision and embedding models out of chat lists and route them through System One and embeddings.
- Use OpenCode Zen for speech, transcription and video jobs. Track member budgets when Console permissions allow it.
- Add regional Alibaba Model Studio connections, console sign-in for quotas, and optional read-only Studio balance tracking.
- Refresh Alibaba chat model catalogs automatically, with a manual refresh option and a bundled fallback.
- **Antigravity**: add Gemini 4 Neon with low/medium/high/xhigh thinking and model-specific pricing; keep account availability controlled by live model discovery.
- **Antigravity**: strip/rewrite Claude Code prompt fingerprints that trigger fake 429 responses (PR #5733); use the live per-account catalog and hide disabled/internal models in provider model discovery (PR #5734).
- **Kimi Code**: recognize K3.1 Pro and Highspeed IDs with 1,048,576-token context metadata (PR #5722).
- **OpenCode Go validation**: include a stable key-derived session header in API-key probes (PR #5747).
- **OpenCode free tier**: isolate upstream sessions by client identity/User-Agent; conceal additional gated tool names and Claude Code Edit/Read schema fingerprints with collision-safe request/response name restoration (PR #5725). Native OpenCode session IDs remain unchanged.
- **Free-tier providers**: add Cohere chat, multimodal embeddings and transcription using evaluation API keys; add Pollinations chat, embeddings, images/edits, speech, transcription, decisions and realtime, with native video job routing when an eligible model is available. Populate supported models automatically from the live catalogs in provider pages, selectors and `/v1/models`; exclude deprecated/ineligible Cohere models and Pollinations paid-only models. Free-tier allowances, key permissions and account budgets still apply.
- **Pollinations pricing**: automatically list only explicitly zero-priced models; Quest-eligible or unknown-price models are opt-in suggestions, never automatically enabled.
- **Pollinations**: recognize currency-only Pollen pricing as charge-free, so `stealth/glyph-cluster` appears automatically; missing pricing and nonzero charges remain suggestions.
- **Model discovery**: load Pollinations' public catalog without requiring a saved connection, populate Cohere/Pollinations media model cards from live discovery, preserve successful empty catalogs and display discovery failures.
- Configure per-model upstream TTS codecs, PCM sample rates and channels; convert PCM to WAV or MP3 instead of returning raw PCM.
- Add experimental Codex speech synthesis, MP3 and base64 MP3 output, provider realtime websocket routing, and realtime model categories.
- Support custom OpenRouter speech models and display account credits, applicable budgets, and daily request limits.
- Expose supported reasoning effort metadata alongside upstream `thinking_levels`.
- Upgrade direct Anthropic API-key requests to API version 2026-10-21, remove retired sampling parameters and Claude Code beta headers, and refresh the model catalog and key probes. Non-default sampling settings no longer affect these requests.
- Record TTS, STT, image/video generation, embeddings, and System One decisions (including smart-router evaluations) in usage even when no token counts are returned; retain account/API-key attribution and failed attempts without counting video status polling as generation.
- Fix Muse Web browser startup and session refresh rejecting `__Host-` cookies with “Invalid cookie fields” by preserving their host-only domain.
- Display the realtime websocket endpoint, retry stalled initial Codex streams, and handle realtime turn completion.
- Use the correct Codex speech tester defaults and supported voices.
- Support OpenRouter models requiring the dedicated speech endpoint.
- Use client-compatible `-1m` suffixes for Codex extended-context models.
- Preserve reported cache token usage across response conversions and streaming diagnostics.
- Update OpenRouter smoke checks to mock the proxy transport boundary now that upstream fetch uses its own undici instance.
- Omit the unsupported `safeguards` field from Claude passthrough requests so the Messages API accepts them.
- Preserve Codex policy errors and incomplete Responses instead of reporting a disconnected stream or retrying a blocked request through a combo.
- Keep tagged Codex progress text and policy refusals separate from Chat Completions answer text.
- Add GPT-6.3 Astra to Codex, including its extended-context variant, and update the Codex client identity.
- Apply Standard and long-context pricing for GPT-6.2 Sol, GPT-6.2 Astra, and GPT-6.3 Astra.
- Keep queued Codex requests eligible for account failover even when the queue sends keep-alive events.
- **Codex**: strip unsupported `uniqueItems` while preserving property names/literals; correct GPT-6.2 Sol's default context to 500K and retain capabilities/pricing for thinking-suffixed 6.2 requests (referencing PR #5751). Preserve Astra's full Responses transport and existing token rates.
- **Codex GPT-6.2**: use the Responses Lite request shape and supported thinking levels for Sol; add Sol/Astra `-1m` catalog variants using the existing context convention and Codex-specific capability limits (adapted from PR #5741).
- **Claude streaming usage**: forward cache read/write details to OpenAI clients, including `message_stop` fallback; keep the client token buffer out of recorded usage and fold cache tokens into persisted totals only once (adapted from PR #5743).
- **GPT-6.2 pricing**: share rates across OpenAI API and Codex. Per million tokens (input/cached read/cache write/output): Sol $2/$0.10/$2.50/$10; Astra $8/$0.40/$10/$40. Reasoning uses the output rate.
- **Codex images**: resize individual inline and fetched images exceeding 30,000 32×32 patches before forwarding. Preserve aspect ratio and requested detail; images within the limit remain unchanged. Install Sharp directly for server and CLI image processing.
- **Codex**: add GPT-6.2 Sol and Astra upstream IDs; explicit `cx/` or `codex/` prefixes select OAuth while bare IDs retain OpenAI API routing.
- **OpenAI**: add GPT-6.2 Sol and Astra from PR #5737 with API-scoped capabilities/pricing and exact bare-ID routing, including thinking suffixes. Preserve explicit providers, aliases and neighboring Codex routes.
- **OpenAI translator**: default missing `function.parameters` to an empty object schema so strict upstreams no longer 400 with "missing field \`parameters\`" (#5222)
- **Responses streaming**: assign sequential output indices across reasoning, messages, and tool calls, and preserve terminal flushing through Gemini/Antigravity translation so Codex Desktop no longer rejects duplicate indices or misses `response.completed` when upstream omits a finish marker

## Dashboard, browser sessions and privacy
- Log in to web-cookie providers inside Docker through an embedded Chromium viewer, backed by Xvfb and DevTools screencasting with mouse, keyboard, paste, and popup-tab controls. Viewer capabilities expire when login finishes or is cancelled.
- Add a Browser workspace for independent, resumable browser sessions and persisted profile creation, renaming, and deletion, with an accessible icon toolbar, popup tabs, an address bar, and viewport-fitted streaming.
- **Dashboard**: hide the 9Remote and 9English sidebar promo buttons via environment — `NINEROUTER_HIDE_PROMOS=true` hides both, `NINEROUTER_HIDE_9REMOTE=true` / `NINEROUTER_HIDE_9ENGLISH=true` hide one; the flags surface through `/api/settings`.
- **Endpoint**: restructure the API keys management list — key names gain an inline rename editor (edit icon, Enter saves, Escape cancels; `PUT /api/keys/[id]` accepts a validated name) and delete refreshes the list and consent panel in place.
- **Usage**: log prompt-retention consent changes with attribution (key name + masked key, never the raw key) — dashboard toggles, key creation, pause/delete revocations, database imports, and server restarts all land in a 200-entry activity ring shown as a collapsible panel on the API Endpoint page and mirrored to the server log as `[PromptRetention]` lines.
- Add per-API-key opt-in chat prompt/request/response debugging retention, disabled for new and existing keys. Captures stay in process memory for at most one hour, bounded by observability record/JSON limits, and appear in Usage request details only for signed-in dashboard users. Enable "Retain prompts for debugging" on the API Endpoint page, or send `promptRetentionEnabled: true` when creating/updating a key. Enabling a key is sufficient; global observability/logging flags never grant consent.
- Disabling retention, pausing/deleting a key, importing keys, or restarting clears captured payloads; in-flight requests cannot restore data after revocation. Disk request details now hold metadata only; startup strips legacy request-detail payloads. Automatic unbounded `logs/` request dumps are removed. Previously created log files, external backups, and copies already downloaded by dashboard users are not erased.
- **Usage**: prompt-retention captures no longer break on large Anthropic `/v1/messages` requests. Retained payloads use a dedicated cap (`OBSERVABILITY_RETENTION_MAX_JSON_SIZE`, default 10MB) instead of the 5KB disk-observability limit, so Original/Client/Translated views stay renderable for real Claude Code bodies, and a client disconnect mid-stream now finalizes the capture instead of leaving the response placeholder empty forever.
- **Usage**: Original and Client views now show the system prompt. Anthropic `/v1/messages` carries it in a top-level `system` field (string or content-block array) that the message extractor ignored; it is prepended as the first system-role message, along with Responses `instructions` and Gemini `systemInstruction`. OpenAI-wire bodies (system already inside `messages[]`) are unchanged.

# v0.6.3 (2026-12-15)

## Features
- **Token Saver**: replace the single custom prompt with named presets that each hold a system prompt and example user/assistant conversations, managed and validated from the dashboard; the active preset's examples are prepended before the original messages across Messages, Responses, Chat Completions, Gemini, Kiro and Command Code request shapes (skipped when a conversation starts with tool output), and legacy single-prompt settings stay compatible.
- **Claude**: add a Compact Model option to the Claude Code CLI setup — compaction requests marked by Claude Code route to that model, the gateway validates it and enforces API key access for both the chat and compact targets, strips the private header before forwarding, and restores the previous Claude settings when the option is cleared.
- **API keys**: simplify the endpoint key editor — one pause/resume switch per key, a model-scope summary in the key list that opens the editor, and model access, usage limits and expiry saved together in one dialog with only changed fields sent; the model picker opens as a nested dialog so the editor keeps its state. (thanks @miqonee, #6114)

## Fixes
- **Dashboard rendering**: drop the full-screen ambient layer — three viewport-sized `blur(72px)` blobs with `will-change: transform` plus a `soft-light` noise overlay kept the GPU process busy on every page (hundreds of percent, under 10 FPS while moving the mouse) even when idle and with reduced motion/transparency; the static stage gradients remain, the poster-light layer stops animating, and `prefers-reduced-transparency` flattens its blend pass. (thanks @jerviscui, #6095)
- **Dashboard loading**: ship a subset Material Symbols icon font instead of the full 3.8 MB font, defer Google Analytics until the browser is idle, keep provider registry data out of lightweight config imports, import the dashboard layout directly, stop preloading Usage charts on every dashboard page, and skip runtime i18n DOM scanning on English while caching locale files.
- **Usage performance**: simplify topology effects and particle count with reduced-motion support, batch live SSE updates so period tables/charts recompute only when their data changes, share one relative-time clock, and isolate the Quota auto-refresh countdown.
- **Dashboard visuals**: replace the animated landing background with static gradients, remove the navigation backdrop blur, drop the scrim backdrop blur and use a fade for modals, and remove the full-viewport light-theme blend layer.
- **Usage**: sync live topology connections with chat requests — track concurrent requests independently, publish activity separately from batched usage stats, clear a connection as soon as its stream reaches a terminal event without dropping long-running streams, and keep in-flight requests alive with a 15-minute idle timeout.
- **Usage**: keep provider topology nodes and edges visible during live activity updates — persist the node dimensions React Flow reports and force a DOM re-measure for any node still unmeasured after 250 ms. (thanks @minhtan143, #6092)
- **Usage**: sort grouped rows by their displayed totals (cost, tokens, requests, last used) instead of the first detail row, sort the grouping column by its displayed name, and sort the Costs view Input and Output headers by the allocated cost fields. (thanks @kalaso, #6103)
- **Models**: when every active API key is restricted, model tests select a key whose allow list matches the requested model (including the chat context marker), and test errors show under compatible-provider model rows. (thanks @mj10612, #6109)
- **Providers**: count OAuth connections on API Key provider cards for dual-auth providers such as OpenDesign Go and OpenCode Go/Zen so card stats, status filters and toggles match the detail page. (thanks @hafizhlf, #6112)
- **Command Code**: send CLI version 1.96.1 in the `x-command-code-version` identity header so requests pass the upstream version gate. (thanks @shroomgaze, #6107)

# v0.6.2 (2026-12-13)

## Features
- **Cursor**: route AgentService streams through the configured HTTP proxy, support IDE session import on macOS and refresh eligible sessions automatically. Add Grok 4.7, 4.6, 4.5, 4 and 3, plus Grok Composer 2.5 and 2.
- **Codex**: add GPT 6.3 Astra (`gpt-6.3-astra`) and its extended-context variant (`gpt-6.3-astra[1m]`), and update the Codex client version to 0.177.1 for model access.
- **ChatGPT**: add a preview provider (`cgt`) for ChatGPT plans, separate from Codex and ChatGPT Web, with browser sign-in and one automatic retry if authorization fails with `invalid_grant`.
- **Google AI Plan**: show the shared monthly allowance in Usage, including remaining quota and reset times for supported models.
- **OpenDesign Go**: add device-code sign-in alongside API keys and let users enter a Control Key and Workspace ID directly on the quota card.
- **MiniMax (China)**: add `MiniMax-M3.1-Flash`.

## Fixes
- **Codex**: keep queued requests eligible for failover for up to four minutes so an overload after a long wait no longer produces an empty HTTP 200 response.
- **Pricing**: add rates for GPT 6.3 Astra and correct zero-cost estimates for GPT 6.2 Astra and Sol, including the pricing tier above 272K input tokens.
- **Google AI Plan**: handle sign-in callbacks on the server, avoid repeated consent prompts and show authorization errors instead of a success page. An unsupported per-user quota check no longer marks a valid connection as failed.
- **Antigravity**: request a Cloud Code project when an account has none and use the returned project ID to avoid first-use 403 errors.
- **Kimi**: validate and route Moonshot Platform API keys through `api.moonshot.ai` instead of the Kimi Code endpoint, which rejected them with 401.
- **Kiro**: translate OpenAI reasoning effort into a thinking budget for Claude models while preserving explicit Kiro settings and native GPT reasoning options.
- **Ollama**: preserve accented text, CJK characters and emoji when a UTF-8 character spans two streaming chunks.
- **Cursor**: report AgentService authentication errors instead of returning an empty reply.
- **Dashboard**: remove the empty column from CLI tool cards, align sidebar spacing, simplify the total cost display and hide pagination on single-page quota lists.

# v0.6.1 (2026-12-11)

## Features
- **Google AI Plan**: add the `google-ai-plan` (`gaip`) OAuth provider that serves Gemini 4 and Flash-Lite from a Google AI Ultra allowance through Gemini Interactions — PKCE + OIDC sign-in with a per-sign-in DPoP key bound to the refresh token, Gemini-shaped routing with thought signatures replayed across turns, a billing fence that sends only the plan bearer, Google's 429/403 error matrix, and a dashboard Test that probes the plan quota.
- **OpenCode Go / Zen**: add OpenCode Console sign-in (device code) as a second auth mode next to API keys; tokens refresh through the Console and the access token is used as the inference bearer.
- **MiniMax**: discover models live from the OpenAI and Anthropic model endpoints (cached 10 minutes per connection, static list as fallback), publish them in `/v1/models` with MiniMax's own output limits, and add MiniMax-M4 (1M context, 262144 output) plus M3.1 Flash to the API-key catalogs.
- **API keys**: per-key usage limits in USD or tokens per period (daily/weekly/monthly) and optional expiry — `/v1` answers `401 key_expired` / `429 quota_exceeded` with `x-should-retry: false`; edit a key's name and note, and see a usage meter on each key row.
- **TTS**: add Eleven v4 Turbo and Fish Audio Drama 3, and accept the voice from the request body.
- **Dashboard**: liquid-glass restyle across usage, endpoint, provider, combo, quota and CLI tool screens with polished mobile layouts; provider status filter moved into the header; clear button on inputs; new connections prefilled with the next free `<provider> <n>` name; toggle media provider connections from their cards.
- **i18n**: translate the Combos and Token Saver pages (vi, zh-CN, id, th), including placeholders, titles and aria labels.

## Fixes
- **Auth**: release a 429 lock as soon as a fresh usage read shows quota is back (reset or bought outside 9Router), and run Claude/Codex lock probes in the background while another account serves; 401/403 and soft failures keep the lock.
- **Claude**: probe the live OAuth usage endpoint to clear locks reset in claude.ai or Claude Code (at most once per connection every 5 minutes), and clear model locks after the dashboard reset consumes a grant.
- **Token Saver**: keep the Claude Code identity block first on single-block system prompts so OAuth-backed Anthropic nodes stop 429-locking Opus/Sonnet.
- **Codex**: hold the Responses handshake through `response.metadata` so an in-stream overload fails over or returns a real 503 instead of an empty 200; strip regex lookahead/lookbehind from tool schema `pattern` that Codex rejects.
- **Responses**: time out stalled upstream SSE while buffering a JSON reply and return a routable 504 so combos fall back (default 120s, `RESPONSES_JSON_IDLE_TIMEOUT_MS`).
- **OpenRouter**: route TTS through `/api/v1/audio/speech` and return the binary audio with the upstream content type.
- **OpenCode Go**: omit `stop` when forwarding requests to Muse Ember 1.1 Free so the upstream accepts clients that send stop sequences.
- **Headroom**: resolve the pipx venv before probing so extras detection and install target the right Python, and handle paths with spaces.
- **Security**: bump node-forge, dompurify, ws, cross-spawn and minimatch to patched versions; `npm audit` is clean for root and CLI.

# v0.5.131 (2026-12-09)

## Features
- **Claude**: ride the Claude Code TLS wire to first-party Anthropic — replay the captured ClientHello and handshake through wreq-js and write request headers in Claude Code's order and casing, falling back to the native path while wreq-js loads or when a TLS-inspecting proxy makes the handshake fail; bump wreq-js to 3.3.0 and reinstall a runtime copy below the declared floor instead of importing it.
- **xAI**: add Grok speech synthesis and file transcription.
- **Search**: add the Desearch web search provider.

## Fixes
- **Claude**: keep signed thinking across turns and signature format changes — recognise the CAIS/CAQS envelope, stop dropping signed-but-textless blocks Anthropic accepts, remember signatures issued through the gateway so a future format replays without a code change, keep signed thinking server-side for clients that only receive reasoning text, and resend once without restored blocks when Anthropic rejects them.
- **OpenDesign Go**: lift the chat-lane reasoning alias so `delta.reasoning` reaches OpenAI-shaped clients as thinking, matching the Responses lane.
- **Codex**: strip the unsupported `uniqueItems` tool schema keyword on dispatch; return image token usage in JSON, the final streaming done event and binary response headers.
- **Muse Web**: seed `__Host-` cookies host-only so Chrome stops rejecting the whole `addCookies()` batch with "Invalid cookie fields".
- **Mistral**: route Vibe-scoped keys through `metadata.call_source = "vibe_code"` so requests bill against `vibe_budget` instead of failing with HTTP 402 once `api_budget` is exhausted.
- **Tailscale**: probe the daemon with `execFileSync` so pgrep no longer matches its own `/bin/sh` wrapper on dash systems, restoring Enable and the watchdog.
- **TTS**: fall back to `ttsConfig.models` and forward the body voice for config-driven providers such as Fish Audio, and clear the unavailable account state after a successful speech request.
- **STT**: use the Gemini Live `BidiGenerateContent` wire protocol for audio uploads — stream PCM as `realtimeInput.audio`, wait for the `setupComplete` ack, close with `audioStreamEnd`, and register `gemini-3.5-transcribe-live` with TEXT response modality.
- **HuggingFace**: send fal's own JSON through the Inference Providers router for `fal-ai` paths while self-hosted endpoints keep the legacy `{ inputs }` payload and binary reply.
- **Kiro**: send `TokenType` in catalog refresh for API-key and external-IdP credentials so the live catalog populates instead of falling back to the static one.
- **Capabilities**: GLM-5.4 accepts image, video and document input; honor the capabilities a user declares for a custom model by reading the `customModels` kv scope server-side and applying only explicit booleans.
- **Models**: show registered custom models in typed pickers by filtering the catalog and registrations by the requested kind before deduplicating.
- **Fallback**: back off on provider quota wording the rules table missed — `rate_limit_exceeded`, tokens/requests per minute and "exceeded your current quota" now lock the model and skip the throttled member instead of retrying it for the whole quota window.
- **Proxy**: cap keep-alive and replay stale sockets on the proxy dispatcher.

# v0.5.128 (2026-12-05)

## Features
- **RTK**: add pytest and `go test -json` filters that keep failures verbatim (whole FAILURES/ERRORS section, every line of a failed test, package and build errors) while dropping passing output; normalize ANSI/OSC, carriage-return redraws and trailing blanks upstream-style, and exempt Read/read_file/view results so a later Edit still matches the bytes on disk.
- **Dashboard**: add Reconnect to an OAuth connection — rerun the provider login and write the new tokens onto the same row, keeping id, name, priority, settings and clearing stale errors and locks.
- **OpenCode Go**: register `jev-1.14` as a System One model and route `/v1/systemone` through the Go lane.

## Fixes
- **Claude**: keep one device and account uuid per connection — the uuid read from the OAuth profile, cached 12 hours — so a token refresh no longer looks like a new machine, and UA, entrypoint and billing stay identical.
- **Claude**: add the Claude Code identity line for other clients, keep native tool names unsuffixed, and close empty tool calls with `"{}"`.
- **Claude**: drop what Anthropic 400s on — forced `tool_choice` with thinking, `top_k`, invalid `top_p` — falling back to `auto` where thinking cannot be disabled.
- **Claude**: advertise 2.1.337 and its measured betas, keep `Accept: application/json` while streaming, and lock a unified 429 only for its real reset window.
- **Pricing**: bill Claude at its published rates (Sonnet 5.5 cache reads, Fable 5.1, Opus 5/4.8/4.7, Mythos 5.x), bill 1-hour cache writes at 2x input, apply the long-context tier, and keep models.dev costs in the daily catalog sync.
- **Command Code**: seed `zai-org/GLM-5.4` so `/api/models` and the Combo selector list it, and advertise the enforced 200K output cap instead of 384K on the generic fallback.
- **NVIDIA NIM**: coerce string-typed numeric schema constraints so tools no longer return an empty completion, drop `thinking` for minimax, and add `minimax-m3.1-flash` with the OpenAI thinking format.
- **Antigravity**: mirror native request identity (`trajectory_id`, step labels, Claude tool-result turns), bound upstream 429 re-sends and answer an identical refused body locally, preserve inline text attachments with their charset, restore persisted Gemini tool signatures, and strip Claude Code/Codex/ZCode identity lines that trigger fake 429s.
- **Codex**: hold the Responses handshake so a startup overload can rotate accounts before the stream is committed, and probe the usage endpoint to clear locks reset outside 9Router.
- **Kiro**: treat `auto` as vision-capable, resolve provider aliases in the capacity adapter, and catch network/parse errors in `refreshKiroToken` instead of returning an empty 500.
- **Gemini**: walk schema nodes and property maps separately so a parameter named `required`, `items` or `properties` is no longer dropped, and keep only fields the proto defines.
- **Stream**: exempt Ollama's native NDJSON streaming from the non-SSE guard, so `ollama.com/api/chat` streams again while HTML error pages stay blocked.
- **TLS**: default to `X25519:P-256:P-384` so networks that reset the PQ-hybrid ClientHello still connect; `NINEROUTER_TLS_ECDH_CURVE` still wins.
- **Azure**: add opt-in deployment pools — publish every active deployment in `/v1/models` and route a request to the connection that serves it.
- **CodeBuddy**: emit exactly one `[DONE]` and normalize finish reasons without inventing success after an upstream error.
- **MiniMax**: configure the response-header timeout for both Code regions and surface a connect timeout as a timeout, not a client abort.
- **Models**: publish context and output limits for custom catalog gateways, recognize hyphenated GLM ids, and bump the catalog schema so the next sync repopulates them.
- **Quota**: classify unreported Ollama Cloud limits as unknown, exclude them from bulk enable/disable, and keep undated accounts in order when sorting by reset time.
- **Search**: let the deployment-configured SearXNG endpoint (loopback or private network) pass the SSRF guard while client-supplied URLs and redirects stay re-validated.
- **Web Fetch**: move Firecrawl scraping to v2 and reject the unsupported plain-text format locally.
- **Zed**: require the PKCS#1 v1.5 fallback to yield 16+ printable ASCII characters, so random bytes are no longer accepted as an access token.
- **CLI**: default Claude Code Sonnet to `claude-sonnet-5-5` ahead of the 4.5 retirement.
- **Dashboard**: persist the chosen language in the browser and fall back to the cookie, then English.
- **Build**: re-export `getCodexUsage` so the CLI build resolves the import used by Codex quota recovery.

# v0.5.123 (2026-11-22)

## Features
- **Antigravity**: add Gemini 4 Hydrogen in low/medium/high/xhigh tiers plus a bare alias resolving to high, and track the tiers in the usage quota list; run CONTINUATION hops so a `max_tokens` above 64K can reach 1M output in one turn. Hydrogen is the only Gemini 4 model with an xhigh thinking level, so `xhigh` is advertised for Hydrogen only and downgrades to `high` on Carbon/Argon.
- **Antigravity**: lead every generation request with the official 2.33.0 agent identity inside `systemInstruction`, keeping the client's own prompt after it and skipping the block when the prompt already carries it, so AG MITM traffic is not duplicated.
- **Kiro**: fall back to CreateResponse (`/v1/responses`) when `/generateAssistantResponse` answers 429 `USER_REQUEST_RATE_EXCEEDED` — conversation state, tool results, images, tool specs and thinking config are converted, and both streaming and non-streaming clients keep working (`NINEROUTER_KIRO_CREATE_RESPONSE=auto|always|off`). The bearer token only follows the connection region when it is a Kiro-served runtime region.
- **OpenDesign Go / DeepRelay**: add OpenDesign Go (OpenAI, Anthropic and Responses lanes over one `sk-amr` key, credits parsed as BigInt, quota read through a control key that is stripped from API responses) and DeepRelay (wallet balance, hourly burn rate and best-effort spend history) with quota tracking; Synthetic quota now also reports the subscription, hourly search and weekly pool from `/v2/quotas`.
- **Codex**: add GPT 6.2 Sol and Astra with their `[1m]` variants.
- **ElevenLabs**: offer the current TTS models (v4, v4_turbo, flash v2/v2.5, multilingual v2, v3) and `scribe_v3` for STT, load the TTS list live from `/v1/models` with a 24h per-key cache, honor the OpenAI-style `voice` field, and pass `response_format`, `language`, `voice_settings`, `seed`, text normalization and pronunciation dictionaries through. ElevenLabs 400/404/422 answers stay request-scoped instead of locking the account.
- **NVIDIA NIM**: register the 8 live embedding models and support `input_type` (`query`/`passage`) for the asymmetric ones, with a dashboard select rendered only for models that declare it.
- **Token Saver**: add the REA allow prompt toggle — strips the built-in security-policy paragraphs from CLI system prompts and appends shared REA guidance for every wire format (claude/openai/responses/gemini/kiro); fail-open, idempotent and off by default.

## Fixes
- **Kiro**: identify as Kiro IDE 1.4.154 on inference, token refresh, model catalog, usage, profile lookup and API-key validation — Kiro's client-version gate rejected the old `kiro-ide/1.0.0` / `KiroIDE-0.10.32` identities with "This version of Kiro is no longer supported" (#5613). All callers now share one identity builder, so they cannot drift apart again.
- **Antigravity**: correct the model ids and thinking tiers — Carbon, Argon and Hydrogen default to high and Claude 5.5 to medium, Sonnet/Opus 5.5 gain their `max` tiers, the Gemini 4 Neon family is added, and quota lookups, MITM slots and CLI menus follow the new ids.
- **Antigravity**: align the client identity with the live Hub (2.33.0) and keep the incoming User-Agent shape, so `antigravity/hub/<version>` keeps its `hub/` segment and platform suffix; streaming calls carry `Accept: text/event-stream` again.
- **Antigravity**: stop the fake 429s — remove the seven Hermes Agent prompt lines and rewrite the OpenClaw header that make the backend answer a request-scoped 429 with quota available, classify a bare 429 as a request-scoped 400 instead of quota exhaustion, read upstream error bodies once on the DNS-bypass path, and retry a refused prompt with its system text moved into the first user turn.
- **Antigravity**: resolve the dashboard model list from the per-account `v1internal:fetchAvailableModels` catalog with the Hub fingerprint headers, falling back to the static registry rows.
- **Cloudflare AI**: drop the Workers AI models retired on 2026-11-20 (HTTP 410) plus the ids that never existed in the live catalog, and add the recommended replacements (`deepseek-v4.1-flash-1017`, `gemma-4-26b-a4b-it`, `qwen3.8-27b`, `glm-5.3`, `gpt-oss-120b/20b`, `llama-4-scout-17b-16e-instruct`); add the `clef`, `clef-omni` and `clairic` System One models with a custom `upstreamModelId`.
- **System One**: unwrap Cloudflare's `result` envelope so answers reach clients and usage is recorded for Cloudflare models.
- **Translator**: strip the per-turn `x-anthropic-billing-header` line from system text before it is merged into the cached Claude prompt, so a session's prompt cache is no longer split in two (#5739).
- **Alibaba Token Plan**: add claude/openai transports for `alitp-intl` and `qwencloud` to skip translation, handle the cache accounting pattern in `mergeUsage`, canonicalize usage in `formatDoneLine`, and add 10 models (`qwen4-max`, `glm-5.3`, the deepseek variants) with provider-specific capabilities.
- **NVIDIA NIM**: advertise tools and the 1M window for hosted Nemotron 3 Ultra, which accepts a 1M prompt and completes tool-calling rounds.
- **Kimi**: recognize the `k3.1-pro` and `k3.1-pro-highspeed` Code ids with the K3.1 Pro profile (1,048,576 context, 131,072 output, thinking, vision and video input).
- **Mistral**: emit a string `text_delta` for array content chunks and route thinking parts to `thinking_delta`, so Claude-format clients stop receiving arrays and leaked reasoning; advertise the 1M window for the native Large 4 ids.
- **OpenCode Go**: send `x-opencode-session` on the key-validation probe, derived from the key with SHA-256 and never logged, so wrong keys no longer look valid.
- **Qoder**: sign image uploads over the ASCII multipart length while the body-integrity headers keep describing the binary body, so uploads no longer return 403.
- **Models**: strip a trailing thinking-level override like `(max)` from combo seats before the capability lookup, and add the missing OpenCode free models with a live resolver for their catalog windows.
- **Usage**: format billion and trillion token counts with K/M/B/T units and boundary promotion, so labels no longer overflow the chart axis (#5670).
- **Proxy Pools**: upload the Cloudflare worker as a hand-built multipart body with an explicit boundary and Content-Type, instead of a `FormData` the patched fetch serialized as `[object FormData]` (415); add the missing id on the status filter select.
- **CLI Tools**: configure Pi model input, reasoning and thinking-level maps from `/api/models` caps while leaving unsupported levels unset; offer commandcode and claude live catalogs in the Combo and CLI-tool pickers from one shared provider list.
- **i18n**: translate the leftover Vietnamese quota labels, status messages and auth hints to English.

# v0.5.119 (2026-11-11)

## Features
- **Synthetic**: add Synthetic (`syn`) — OpenAI-compatible upstream on `api.synthetic.new` with the always-on `hf:` models as a static fallback, model passthrough, live model discovery, and a usage tracker reading `GET /v2/quotas`
- **Claude**: add Claude Fable 5.2 ($8/$40) as the Fable flagship and `claude-haiku-5-5` ($0.10/$0.50, 1M/128K); the advertised Claude Code version now auto-tracks the latest npm release (floor 2.1.322, pin with `CLAUDE_CLI_VERSION`), and the dashboard lists live models through the OAuth bearer
- **Antigravity**: add Gemini 4 Carbon in low/medium/high tiers plus a bare alias resolving to medium, and track the tiers in the usage quota list
- **CommandCode**: add `google/gemini-4-carbon` and `claude-fable-5-2`, and resolve the model list from the CLI's live catalog (`GET /provider/v1/models?view=client`) in the dashboard and `GET /v1/models`
- **ClinePass**: add a quota tracker mapping the five-hour/weekly/monthly plan windows into the usage-limits dashboard
- **Proxy Pools**: All/Enabled/Disabled status filter and Shift+click range selection; bulk actions and Select All now target only visible rows
- **Models**: `/v1/models` publishes `thinking_levels`, and opencode settings derive the effort variants from the same source

## Fixes
- **Transport**: keep undici on 7.30.2 — undici 8 requires Node 22.19+, so 0.5.116 crashed every outbound `fetch` on older runtimes (`createZstdDecompress.bind` is undefined below Node 22.15). 7.30.2 carries the same security fixes and the stale-socket/happy-eyeballs transport work.
- **Node floor**: declare `engines.node >= 20.18.1` in both packages (the root manifest had none, the CLI claimed `>=18`).
- **SenseNova**: add `sensenova-intl` provider on `token.sensenova.ai` for international keys (the `.cn` host returns 401 Forbidden for them)
- **Claude**: retire Fable 5.1 from the claude, GitHub Copilot and OpenCode Zen catalogs now that 5.2 replaces it; the capabilities and pricing rows stay so an existing `claude-fable-5-1` config still translates and bills correctly
- **Claude**: rename `tool_reference` blocks when cloaking tools, so tool search stays enabled instead of 400-ing and resending every definition each turn
- **Pricing**: bill gemini-4 models at their real rate ($2/$10 instead of the generic `gemini-*` $0.50/$3.00) across commandcode, antigravity and vertex ids
- **Stream**: emit a single framed `[DONE]` sentinel in passthrough streams instead of `data: [DONE]data: [DONE]` (strict SSE clients errored out)
- **OpenCode**: keep the selected Proxy Pool on the wreq-js transport, with the session cache keyed by proxy so rotation takes effect; retry the free-lane "overloaded" 429 with backoff and drop rejected session ids
- **Qoder**: keep catalog entries marked `enable:false` (still usable in the IDE) and sync upstream display names
- **Codex Image**: send GPT Image edits to the native `images/edits` endpoint, and fall back to `gpt-5.6-terra` when the account rejects `gpt-6-sol` before it locks the model
- **Codex**: advertise Codex CLI 0.167.1 — the backend rejects `0.159.0` identities with 400
- **STT**: build multipart bodies with undici's `FormData` so fetch serializes the file and model fields instead of sending `[object FormData]`
- **Muse Web**: accept Cookie-Editor JSON exports for credentials, normalized on read
- **Fal**: validate new API keys through the model catalog instead of failing with "Provider validation not supported"
- **NVIDIA NIM**: strip the params NIM 400s on, enable `dropClientMetadata`, cap the connect timeout, add the current catalogue, and cool down degraded clusters for 15m
- **Compatibility**: advertise zstd only when the runtime can decode it (Node < 22.15 returns raw compressed bytes)
- **Translator**: always emit `tool_result.is_error` for the Zed Anthropic wire, which 400s without it
- **Translator**: show SearXNG in the combo Web Search model picker by deriving the no-auth list from the full registry
- **Antigravity**: drop `~optional` from tool schemas (400 Unknown name)
- **Quota**: catch a Claude reset missed between auto-ping ticks and retry it after the failure cooldown
- **Routing**: route bare `claude-*` ids to Claude OAuth when no anthropic connection is active
- **Usage**: display Claude `output_tokens` in request details instead of 0
- **Synthetic**: validate keys through `/v2/quotas` (the public `/openai/v1/models` answers 200 for any Bearer value, so a revoked key was stored as valid) and route the Test button through `validateUrl` instead of answering "Provider test not supported"
- **Xiaomi Token Plan**: replace the retired catalog (`mimo-v2.5-pro/flash`, `mimo-v2-pro`, `mimo-v2-omni`, `mimo-v2-tts` and the `mimo-v2.5-pro-claude` alias) with `mimo-v2.6-pro`, `mimo-v2.6-flash`, `mimo-v2.5-asr` and the three TTS variants, whose ids resolve upstream
- **Usage**: show usage for a MiniMax Code desktop lease connection (`authType: "mcode-lease"`) in Provider Limits and the usage route, and forward `authType` through the dispatch so lease mode is detected instead of answering "Usage API not implemented"
- **Dashboard**: replace the custom model capability toggle with an explicit Model type selector (Chat / LLM by default) — enabling Speech to text no longer flips a chat model to STT and drops it from Available Models (#5602)
- **UI**: link explicit input ids to their labels

# v0.5.116 (2026-11-08)

## Features
- **CommandCode**: align data bridge with official CLI v1.88.5 and add credential auto-import
- **Antigravity**: track and display a separate Gemini 4 Argon weekly/session quota
- **Codex Image**: add GPT Image 2.6 models (`gpt-image-2.6-flare`, `gpt-image-2.6-sunburst`)
- **SenseNova**: add `sensenova-6.8-flash` and `glm-5.3`

## Fixes
- **Transport**: claude provider survives DPI-shaped networks (happy-eyeballs, undici 8, configurable TLS curve)
- **Lazy Runtime**: fix lost named exports when loading CJS deps from the runtime dir
- **OpenCode Go**: send Claude reasoning on the Messages transport
- **Codex Image**: use native OAuth image generation safely
- **Thinking**: keep thinking config on OpenAI tool-result turns (#5171)
- **OpenCode Free**: alias "terminal" tool names the free tier 429-rejects (#5319)
- **TTS**: list public voices without dashboard self-fetch auth (#1551)
- **Translator**: retain Claude cache markers for DashScope targets (#2069)
- **CLI**: launcher startup ~2.5x faster via PID-file process handling
- **Gemini**: send concrete MIME for remote images instead of `image/*`
- **Translator**: keep all Gemini tool results and follow-up parts (#2393)
- **Codex Image**: drop `reasoning.effort` on tool requests, surface real upstream errors
- **CLI**: ship `deepseek-pow-hash.js` next to the PoW worker (#5460)
- **Web Fetch**: forward the selected output format to Jina and Tavily (#2239)
- **Kiro**: stop splicing unserved regions into service hostnames; add `KIRO_INTEGRITY_GATE=off`
- **Thinking**: preserve explicit DeepSeek thinking budgets on compat nodes (#5108)
- **Tray**: report a tray that never started instead of claiming success
- **Fetch**: stop reusing dead keep-alive sockets silently dropped by upstream edges
- **CodeBuddy**: preserve client system prompts and sanitize CLI agent identity (intl WAF)
- **OpenCode Go**: use current inference endpoints (`/zen/go/v1` retired)
- **CLI Tools**: Add All Active Models now includes no-auth, alias and custom models (#5449)
- **Runtime**: pass `--global=false` so npm hooks can't create stray global installs (#5443)
- **Dedupe**: drop `tool_reference` blocks naming tools stripped by MCP dedupe (z.ai 400)

# v0.5.112 (2026-10-28)

## Features
- **MiniMax Code**: add lease auth mode that rides the desktop app's sign-in through a named-pipe/unix-socket broker (length-prefixed JSON protocol, broker-owned token refresh — no refresh token held locally since MiniMax tokens are single-use), with a dashboard lease button and usage attribution
- **Nace Drex**: add the `nace` provider to the System One lane with `drex`, `drex-v2.0` and `drex-max`
- **CommandCode**: align request headers with the official CLI 1.88.0 through a shared `commandCodeHeaders` service
- **Codex**: add `gpt-6.1-terra` (responses-lite lane, GPT-6-Lite thinking levels)

## Fixes
- **NVIDIA NIM**: normalize assistant `reasoning` aliases to `reasoning_content` before forwarding, avoiding NIM's duplicate-field 400 when clients send both.
- **Lazy Runtime**: make the on-demand wreq-js/playwright-core installer work inside published builds — fetch `createRequire` at runtime instead of the bundler-stubbed static import, mark the runtime-dir `import()` calls `webpackIgnore` so file URLs are not captured as bundle chunks, anchor npm to the runtime dir with a minimal `package.json`, and wipe + reinstall once when npm exits 0 on a partially-extracted package (#5245)
- **Docker**: bake `wreq-js` and `playwright-core` into the runner image's `node_modules` (builder-stage isolated install) so OpenCode Free resolves without runtime downloads (#5245)
- **Chat**: surface upstream SSE `error` frames in non-streaming responses — answer with the upstream status (4xx/5xx) and message instead of swallowing them into a generic 502
- **Translator**: enforce Gemini protobuf type predicates on schema `items` and `properties` instead of forwarding shapes the upstream would silently mistype
- **Providers**: keep full `LLM|id|secret` (Muse) key strings opaque in bulk-add instead of splitting on the first pipe into name/key, auto-naming them LLM 1, LLM 2, …
- **DeepSeek**: replace the vendored PoW hash implementation with a noble-hashes keccak port (DeepSeekHashV1, SHA3-256 with round 0 skipped), shrinking `deepseek-pow-hash.js` by ~430 lines
- **GitHub Copilot**: apply Claude 5.5 thinking rules to Copilot's dotted model ids (`claude-opus-5.5*`, `claude-sonnet-5.5`) and make `claude-haiku-5.5` adaptive-only on its Anthropic-native shim, whose budget-shaped thinking comes back 400

# v0.5.111 (2026-10-26)

## Features
- **Ollama**: add `ollama-local` TTS provider serving the Phonon family (15 tags, 38 preset voices), normalizing the requested format to wav/pcm, falling back to an installed tag and the `default` voice, and wrapping raw PCM in a WAV header so the dashboard can preview it
- **Ollama**: add `ollama-local` embedding adapter for `/v1/embeddings`, normalizing a saved host that carries a `/v1` or `/v1/embeddings` suffix and sending a bearer token only when an API key is configured; catalog the 14 embedding model families with their dimensions
- **Providers**: add Runcrate (`rc`) — OpenAI-compatible upstream serving DeepSeek, GLM, Qwen and gpt-oss models, validated through `GET /api/v1/billing/balance` because the public `/v1/models` answers 200 for any key
- **CommandCode**: add Kimi K3.1 Pro to the catalog with the upstream id kept verbatim, riding the existing NDJSON `/alpha/generate` lane
- **OpenCode Go**: add Kimi K3.1 Pro on the chat lane with vision/video input, 1,048,576 context, 131,072 max output and dedicated K3 pricing

## Fixes
- **CLI Tools**: stop the Pi card from resetting every `contextWindow`/`maxTokens` in `~/.pi/agent/models.json` on Apply, add per-model context-window and max-output selectors, and sanitize corrupt cap values instead of writing them back
- **CLI Tools**: treat `name === id` as unset on Apply so a hand-edited Pi model label is no longer overwritten
- **OpenCode**: normalize a caller tool that collides with the OpenCode fingerprint in place (keeping the caller's name and adopting the fingerprint schema) instead of aliasing it to `<name>_client` and restoring it on the response (#4971, #5011)
- **OpenCode Free**: restore the free tier by sending the TLS ClientHello the upstream accepts (via optional `wreq-js`, fail-open to native fetch), minting session ids from the current time instead of a sha256 digest, and always pairing the CLI `<env>` system marker with a declared tool list
- **OpenCode Free**: cap the published context window of `oc/deepseek-v4.1-flash-free` at 330k so clients compact before the backend's limit (#5097)
- **Translator**: convert `image_url` parts inside `role:"tool"` messages to Claude image blocks instead of forwarding them verbatim and failing with a 400 (#5125)
- **Headroom**: compress only text leaves and copy them back into the original fields, preserving native Claude documents, tool-use ids/inputs, tool results, signed thinking, citations and cache controls (#4670)
- **DeepSeek**: send `deepseek-flash` upstream for `deepseek-v4.1-flash`, whose catalog id the API rejects (#4940)
- **Claude**: keep adaptive thinking for Haiku 5.5 and downgrade to `enabled/10000` only below major version 5 (#5183)
- **Thinking**: keep `reasoning_effort: max` for GPT-5.6 / GPT-6 served through OpenAI Compatible nodes instead of clamping it to `xhigh` (#5186)
- **Codex Image**: drive the `image_generation` tool call from `gpt-6-sol` instead of the legacy `gpt-5.6-terra` host, and add `cx/gpt-6-sol-image`; drop the `gpt-5.6-{sol,terra,luna}-image` aliases they supersede
- **Capabilities**: match `*gpt-6*image*` before the generic `gpt-6` family pattern so `gpt-6-sol-image` resolves as an image model instead of inheriting the chat caps (vision/reasoning/1.05M window) and losing `imageOutput`

# v0.5.109 (2026-10-23)

## Features
- **Combos**: add Smart Router (System One) evaluation with adaptive session stickiness (Smart Switch, Strict Lock, Per-Turn) to retain prompt cache; introduce SmartPolicyModal and System One router picker in dashboard (#4975)
- **Combos**: add search box for combo list with case-insensitive filtering by name and model IDs, filtered count, clear action, and selective bulk actions (#9b4ea9e)
- **Image & MITM**: support reference image inputs (base64 and data URIs) for Gemini and Antigravity image generation; ensure MITM directory is auto-created on startup (#4981)
- **Web Providers**: add web provider executors (`deepseek-web`, `gemini-web`, `muse-web`, `chatgpt-web`, `uc-web`, `veoaifree-web`), shared browser pool (`browserPool`), TLS impersonation via `wreq-js` for `grok-web`, lazy runtime installer for Playwright/wreq-js, and browser session cookie capture (#38a0c44)
- **Providers**: add SenseNova provider support (`sensenova-6.8-flash-lite`, U1.5 image models) with image configuration options and connection validation (#5079)
- **Ollama**: support System One decision models (`clef`, `clef-flash`) with host path normalization (#4731)
- **RTK**: support user-authored custom system prompt injected across OpenAI, Responses, Claude, Gemini, and Kiro request shapes (#8a84204)
- **STT**: add Codex OAuth transcription provider (`cx/transcribe`), reusing existing Codex OAuth chat connections with 24 kHz PCM16 WAV conversion and bounded private temp files (#5074)

## Fixes
- **CodeBuddy**: send the plugin's request/conversation id headers (`X-Request-ID`, `X-Conversation-ID`, `X-Conversation-Request-ID`, `X-Conversation-Message-ID`) on CN and intl chat requests — without them the gateway's channel check rejects every call with `400 / 11128 "request illegal"`
- **CodeBuddy**: align the `#5024` backoff tests with the current request-scoped contract — `checkFallbackError` reports `requestScoped: true` for unclassified 4xx, and a combo now advances past a malformed CodeBuddy body instead of stopping on the first member
- **Combos**: advance past request-scoped 4xx rejections (validation, unsupported parameter, context overflow) instead of terminating combo (#5057)
- **Combos**: fall through to next member when streaming response returns HTTP 200 but produces zero content frames (#ca7b540)
- **Combos**: try next model when provider returns HTTP 400 for insufficient credits or balance too low (#4713)
- **Antigravity**: dynamically resolve unadorned models to tiered variants from client `reasoning_effort` (#82aeb90)
- **Antigravity**: update User-Agent to `hub/2.24.0` resolving HTTP 404 on Gemini 4 Argon; add `gemini-4-argon-medium` and `gemini-4-argon-low` tiers, including them in quota tracking (#4816)
- **OpenCode**: send `reasoning_effort` instead of `thinking` object for `glm-5.3-flash-free` to prevent upstream 400 rejection (#32c5f30)
- **OpenCode Free**: honor `low|high|max` reasoning efforts for `oc/deepseek-v4.1-flash-free` instead of collapsing `low` to `high` (#313559f)
- **OpenCode Free**: full reasoning support for `oc/mimo-v2.6-flash-free` across plain OpenAI `reasoning_effort` enum and SSE aggregation / translators (#b833128)
- **Transports**: allow transports to declare thinking format; nest `reasoning:{effort,summary}` for OpenCode Go and Muse on `/responses` routes (#3014)
- **Streaming**: synthesize missing `id` on streamed tool-call fragments so strict OpenAI clients do not abort (#4992)
- **Streaming**: restore original caller tool names on OpenAI passthrough path when renamed by OpenCode fingerprinting (#4986, #4994)
- **DB**: strip NUL bytes from bound strings across all SQLite drivers to prevent write errors or truncation on raw binary values (#5055, #4917)
- **Usage**: support `/api/balance` for Ollama Cloud quota tracking (session 5h, weekly 7d resets, allowance/credits) (#5026)
- **CommandCode**: resolve short plan IDs (`go`, `individual-go-v1`) with 10-credit cap, colored percentages, and dedicated `/alpha/whoami` connection probe (#4a76b8d)
- **CodeBuddy**: back off and advance combo on international connection errors (HTTP 400 "request illegal" / "conversation id missing") (#5024)
- **Codex**: skip ChatGPT Free accounts for image generation and use Go-compatible `gpt-5.6-terra` main model (#b08f12d)
- **Qoder**: treat 10605 queue capacity signals as transient rather than billing blocks; add static model config for Sonus/Cantus; restore `PROVIDER_CAPABILITIES` table (#2720cd2)
- **Capabilities**: advertise 500k context window for Grok 4.7 matching upstream limit (#b065531)
- **GitHub**: refresh Copilot fallback model catalog with current models and set default fallback to `gpt-5-mini` (#dbdbb64)
- **OpenAI**: strip and rename `max_tokens` to `max_completion_tokens` to prevent 400 rejections on modern models (#7c42d8f)
- **Kiro**: normalize Anthropic model IDs and snapshot dates to Kiro-accepted upstream aliases; fix MiniMax casing to `minimax-m2.5` (#3ce2b82)
- **Headroom**: compress native Gemini, Antigravity, and Responses tool output text (#4070)
- **Headroom**: support native CommandCode requests stored under `params.messages` (#4552)
- **Security**: bump `undici` to 7.30.1 and bind Headroom port to `127.0.0.1` in docker-compose.yml (#08ef047)
- **Docker**: pin `node:22.23.4-alpine` and `.nvmrc` to address October 2026 security CVEs (CVE-2026-111497) (#32a064e)
- **Dependencies**: upgrade Monaco editor to 0.57.0 (DOMPurify 3.4.15) and pin CDN loader copy (#5883110)
- **Dashboard**: clarify API Key Created modal guidance that keys can be viewed or copied later from the list (#a3ca2f9)
- **Media Providers**: keep connection card for OAuth providers with API-key media lanes (#00dd3df)
- **Search**: reset regex state between model matches in search filters (#5853a88)
- **Pi Settings**: declare `existingProvider` before use in POST handler to prevent ReferenceError 500 (#342ecb0)
- **Tests**: triage master test suite (GLM-5.2 effort, gpt-6.1-sol codex capabilities, image SSRF mocks, refresh known-fails) (#b6a9ca4)

# v0.5.104 (2026-10-15)

## Features
- **Gemini**: add Gemini 4 Argon (`gemini`/`vertex`, plus a `high` tier on Antigravity) — non-dismissible gemini-level thinking, 1M context, Vertex defaults to `global` location
- **Usage**: Cursor IDE quota via DashboardService (spend + request buckets) (#4689)
- **Cursor**: resolve Auto (Server Picks) to the account's default agent model (#4692)
- **Quota**: anchored auto-ping schedule at fixed local times with timezone/DST support and schedule modal (#4848); unify mode selection into a 3-way toggle, default timezone to local, bring schedule config to the quota page
- **Providers**: add Nous Research OAuth + free-tier provider
- **UI**: model picker regex/negation search, Select/Deselect All, provider filtering, and per-provider wildcards

## Fixes
- **Streaming**: fill a missing `id` on streamed tool-call fragments so strict OpenAI-compatible clients stop aborting the turn with "Expected 'id' to be a string" (#4992)
- **OpenCode**: restore the caller's tool name on the openai→openai passthrough path, so a fingerprint-renamed tool (`read` → `read_client`) no longer reaches the client as a tool it never declared (#4986, #4994)
- **Nous**: add missing attribution tags to API-key requests through compatible Chat Completions connections, preserving caller tags and identities (#4745)
- **Cursor**: recover long sessions from empty AgentService turns (#4690); hold strictProxy on the AgentService h2 path (#4696)
- **OpenCode**: encode inverted timestamp in translated session IDs so non-OpenCode clients pass Zen free-tier checks (#4780); inject `reasoning_content` placeholder for Zen multi-turn chats (#4805); move free tier to `/inference/v1` with the v2 client fingerprint (#4842)
- **OpenCode Zen**: use attested free-tier identity for `-free` models on keyed lane (#4784)
- **OpenCode Go**: route `claude-haiku-5-5` to `/messages` with adaptive thinking (#4727); drop `response_format` for the deepseek family (relay rejects with a bare 400)
- **Capabilities**: add missing OpenCode Free reasoning entries (space-bunny & co) so `reasoning_effort` stops being silently stripped; advertise PDF input for current Claude models (#4761)
- **Combos**: fallback when a model returns HTTP 200 with zero usable content (#4750)
- **Qoder**: surface add-on (free-credit promo) quota in the quota tracker (#4758)
- **Translator**: return Claude messages for forced SSE JSON responses (#4789)
- **Vertex**: honor API-key project/location for Gemini 4 Argon (#4821)
- **GitHub**: route Copilot embeddings to `api.githubcopilot.com` (#4793)
- **Codex**: drop retired gpt-5.5 from registry, image, and auto-ping; CLI preset default to `gpt-6.1-sol`
- **Gemini**: drop sampling params and order functionResponse-last for Gemini 4 (#4802)
- **Models**: expose no-auth free providers in `/v1/models`; prune custom models on node deletion
- **Usage**: token fallback for `input_tokens` rows in 24h/today stats; stable key masking
- **Dashboard**: unclip proxy dropdown and tooltips via body portal

# v0.5.99 (2026-10-08)

## Features
- **Antigravity**: refresh model catalog with Gemini 3.8 Flash (High/Medium/Low), Gemini 3.6 Flash, and Gemini 3.1 Pro High; remove deprecated 3.5/3-flash models; update MITM default to `gemini-3.8-flash-medium`
- **Antigravity**: add Claude Sonnet 5.5 and Opus 5.5 support with reasoning effort variants, pricing, and family quota routing
- **Bedrock**: add Amazon Bedrock (`bedrock` and `bedrock-xai`) provider with static keys, AWS SSO profiles, native SigV4 signer, and shared EventStream decoder (#4157)
- **Hermes**: per-profile configuration across API, Dashboard card, and CLI menu with bulk apply, scoped reset, and auxiliary roles (#4660)
- **Hermes**: audio transcription via 9router — an "Audio STT" toggle in the card points the profile's `stt.openai.base_url` at `/v1/audio/transcriptions` with an STT-kind model picker (#4763)
- **API Keys**: per-API-key access control — restrict keys to allowed combos and models via interactive modal
- **ElevenLabs**: add Scribe speech-to-text support (#4537)
- **Proxy Pools**: add Netlify serverless relay proxy pool with digest-deploy API and dashboard management modal
- **Providers**: add MiniMax Code (`mcode`) credits provider
- **System One**: support Cloudflare AI `clef-flash` endpoint
- **Codebuddy CN**: sync catalog with 2026-09-30 server config
- **Dashboard**: open 9Remote sidebar item directly to website

## Fixes
- Avoid Headroom compression warnings caused by large unchanged tool schemas (#4809).
- **Dashboard**: fix mobile layouts for API Keys card (alignment, code wrap), header breadcrumbs (overflow collision), model chips (full width, break-all), and Claude CLI settings
- **Gemini**: do not treat properties map as schema node when tool parameter is named `properties` (#4620); rename `$ref` keys in `functionResponse` payloads
- **Translator**: uniquify duplicate `tool_call_ids` for Gemini (#4532)
- **Capabilities**: mark GLM-5.3 as unable to disable thinking (#4656); correct GLM-5.2/5.3 context window to 1M (#4544)
- **Combos**: show compatible node models in picker without an active connection (#4659)
- **CLI**: take `connect` models from server; add `show`, `--save`, Pi and Oh My Pi; store full model IDs in TUI combos
- **Kimi**: route Responses clients to Kimi Code `/responses` endpoint
- **Cursor**: forward reasoning effort to AgentService Run; reject empty turns without successful stop
- **Codex**: preserve explicit tool strict flags; track exact image token usage
- **Ollama**: report `prompt_eval_cached_count` as cached tokens in usage tracking
- **Muse**: route Responses-only models to declared transport and nest reasoning effort
- **TTS**: accept server model and voice in self-hosted example

# v0.5.95 (2026-10-01)

## Features
- **Hermes**: sync the auxiliary role picker with Hermes 0.21.5 (`hermes_cli/config_defaults.py`) — add TTS Audio Tags, Triage Specifier, Kanban Decomposer, Profile Describer, Review and Goal Judge; drop Web Extract, which stopped calling an LLM
- **CLI**: Hermes profile selection in the settings menu — per-profile status header, Quick Setup and Reset scoped to the picked profile, plus "Apply to All Profiles"
- **Dashboard**: per-profile Hermes config — profile selector with status dots and run command, Apply/Reset scoped to the selected profile, per-profile Manual Config paths, and an "Apply to All Profiles" action
- **Hermes**: profile-aware settings API — target a profile with `?profile=`/body, list them via `GET /api/cli-tools/hermes-profiles`, and apply endpoint + API key to every profile in one call (`applyToAll`)
- **Providers**: add Meta Muse provider with OAuth login and model catalog; add v1m System One provider
- **GLM**: add Z.ai OAuth login to GLM Coding (dual-auth)
- **Codex**: add GPT-6.1 Sol; expose 1M context variants for GPT-6 and GPT-5.6; add gpt-daybreak/reserve models and route bare `gpt-5.x`/`gpt-6.x` slugs to codex
- **Claude**: add Claude Sonnet 5.5 (plus `claude-opus-5.5` models in the Kiro registry)
- **CLI**: add `connect` command for remote 9Router servers
- **Providers**: per-provider custom header overrides from the registry
- **Agnes**: seed the 2.5/3.0 model ids in the registry
- **Usage**: sync `?provider=` URL param with provider filter for bookmarkable deep links (#4395)
- **Dashboard**: drop NEW badges in sidebar, mark 9Remote as HOT

## Fixes
- **Hermes**: stop breaking the config write when an earlier save left the `model: ""` sentinel behind (duplicate-key handling in `config.yaml`)
- **Claude**: preserve intentional prefill from non-messages[] source formats; keep a trailing user turn so cleanup never yields assistant prefill
- **Claude**: cache a tool loop's final tool results with the 4th breakpoint
- **Claude**: resolve Sonnet 5.x to adaptive thinking so no forged thinking placeholders are sent; inject unsigned thinking placeholders for opencode-go DeepSeek `/messages` (#4436)
- **Thinking**: add `xhigh` to claude-adaptive thinking levels
- **Claude**: keep a user turn whose only block is `container_upload`
- **Capabilities**: publish real GPT-6/GPT-5.4+ context windows and combo token limits
- **Responses**: wait for real usage before emitting `response.completed`, bounded by a 3s watchdog
- **Codex**: stop refresh-token reuse that logs accounts out on auto-ping; preserve hosted web search on GPT-6 Sol/Luna; remove ghost models
- **Grok CLI**: send Grok CLI 1.0.44 so proxy stops returning HTTP 426
- **Proxy**: auto-fallback to insecure TLS on self-signed cert errors; hold strictProxy when no proxy resolves
- **Translator**: strip `errorMessage` and other non-standard schema keywords from Gemini tool schemas; dedupe same-name tools for DeepSeek models (#3333)
- **Codebuddy**: parse the 6004 rate limit error and extract `resetsAtMs`; forward `recurring` for codebuddy-intl quota packs (#4422)
- **CLI Tools**: replace `sk_9router` placeholder with first active dashboard API key
- **Dashboard**: exclude hidden providers from usage stats provider list
- **Capabilities**: add deepseek-v4-1-flash vision alias; add zed to live catalog providers
