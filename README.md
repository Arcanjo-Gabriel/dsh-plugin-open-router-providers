# OpenRouter routing for DeepSeek Harness

**English** | [Português](README.pt.md)

A DeepSeek Harness (DSH) bundle that chooses **which OpenRouter upstream provider** serves each model already configured on an OpenRouter route. It uses the native `@deepseek-ai/dsh-llm-pi-ai` adapter, so messages, tools, images and reasoning keep working.

The plugin interface is available in **English**, **French** and **European Portuguese**. Under **Plugins → OpenRouter routing**, the **Interface language** field selects one of these three languages, or **Automatic** to follow the DeepSeek Harness language. The choice applies to the whole plugin — configuration page, right-sidebar panel, sidebar button, notices and live tab title — and is stored in the profile configuration (`language: auto | en | fr | pt`, default `auto`). No restart is needed.

## What it adds

- A configuration page under **Plugins → OpenRouter routing**.
- Per-model rules: OpenRouter route (or any OpenRouter route), model id/prefix/wildcard, `only` or `order` mode, optional fallback to other providers, and an ordered list of provider slugs.
- Provider/endpoint suggestions fetched from OpenRouter for the selected model, with manual slug entry when offline. The list includes base provider slugs (`fireworks`, all Fireworks endpoints) and specific variants (`fireworks/spot/flex`, `deepinfra/fp8`, `together/spot`).
- Rules are stored in the profile through DSH's configuration editor (`cordis.patch.yml`), not in a plugin-owned file.
- A **Last upstream providers observed** section that shows which upstream provider OpenRouter reported for each rerouted route/model, taken from OpenRouter's own routing metadata alongside the preference sent.
- **Opt-in adaptive routing** (`adaptive.enabled`, on by default in the profile): walks the rule's `providers` list in the configured order and only moves to the next provider after a failure, cooldown or slow first token **before any content is emitted**. The catalog never reorders the list.
- **Sticky provider** (`adaptive.sticky`, on by default): once a provider serves a healthy request it becomes the first candidate for that route/model (`stickyMs: 30 min`), so later requests no longer walk back to the top of the list and retry providers that keep failing. If the remembered provider stops working, the configured order resumes after it. Editing the rules or the adaptive policy clears the memory.
- **Circuit breaker** per route/model/endpoint: bounded cooldown after a request exceeds its first-token budget (2.5 s base plus 40 ms per 1k estimated prompt tokens, so ~200k tokens allows ~10.5 s), abnormally low output speed, repeated format/tool-call failures, HTTP 400/413/422 (`request`), 429 (`rate-limit`) or 5xx (`server`) errors. Cooldowns **grow exponentially** with repeated failures (`cooldownMs: 180000` base, `rateLimitCooldownMs: 180000`, `requestCooldownMs: 900000`, ×2 per streak, capped at `maxCooldownMs: 6 h`) and reset on any success or config edit.
- **Manual recovery instead of an automatic switch**: when all configured providers fail or are cooling down, the plugin keeps the configured rule and shows an actionable offer in the composer and sidebar, scoped to that route/model. The three choices are **Try again from the first provider** (clears sticky memory and that model's cooldowns, then restarts at the top of the list), **Use OpenRouter directly** for 10/30/60 min, or **Keep my order, allow fallback** for 10/30/60 min (`order` plus `allow_fallbacks: true`). A persistent notice shows the active mode and minutes left, with **Back to my providers**. Direct and fallback modes may use providers outside your list, with different cost/quantization; they never edit your saved rule.
- **Right-sidebar panel** (footer button in the left sidebar → **OpenRouter**): effective provider, fallback flag, tokens spent, cache hit/ratio, TTFT, tok/s and turn/session cost, with API values and local estimates kept **separate and labelled**. The main view has its own vertical scroll, so the whole panel can be scrolled inside the host sidebar. Breaker cooldowns, warnings, sticky providers and log status move to a separate **Diagnostics** sidebar tab, opened by its own button/kind or the in-panel link, to keep the daily view short.
- **Automatic free provider-health check**: every 15 minutes (and at startup, and whenever the configured models/rules change) the plugin reads OpenRouter's **public** endpoint catalog for each concrete configured route/model — one metadata GET per model. It sends no prompt, creates no generation and spends no tokens. Status and uptime (5 min / 30 min / 24 h) for the providers configured in the rule appear in the right-sidebar panel, grouped per route/model, with the last and next check times and a **Check now** button. Null uptime is shown as `—` ("insufficient data"), not as 100%. A manual check has a 15 s cooldown enforced by the server (`429` with `retryAfterMs`/`errorHealthCooldown`), and the button shows the remaining seconds. A whole-provider slug (`fireworks`) with several matching endpoints is shown as the **worst case** (lowest uptime; unavailable if any endpoint is unavailable; `—` for a series where any endpoint has no reported uptime) and can be expanded to every endpoint. The same public catalog already includes per-endpoint pricing (input, output, cache read, cache write, USD per token): the health check keeps one baseline per route/model/endpoint and raises a warning in the health card and composer when a reported price changes between checks, showing before → after per 1M tokens and the last known values. A missing price never creates or erases a warning. Price monitoring is detection only and never changes routing. The last 8 in-memory snapshots per route/model produce a simple 30-minute trend (falling/stable/recovering) only with two reported values; they are cleared when the plugin unloads/restarts or the policy changes and never feed routing, breakers or recovery. The check is metadata only: it never changes routing, breakers, recovery offers or the saved rules. Optional `healthCheck: true|false` (default `true`). With `sidebar: false` the card is hidden, background polling stops and the manual route returns the current snapshot without fetching.
- **Write containment warning**: before resending a large context (≥64k estimated tokens) to a candidate with no known warm cache, warns in the panel/composer to compact, clear or use a lighter route for short turns.
- **Temporary opt-in JSONL log** (`log: true`): one line per attempt with model, requested/effective provider, fallback reason, tokens, cache, latency, cost and generation ID; daily files in `$DSH_HOME/logs/openrouter-routing/`, removed after 10 days. Off by default.

## Adaptive policy

Profile configuration (every field has a sensible default):

```yaml
- id: openrouter-routing
  name: dsh-openrouter-routing
  config:
    enabled: true
    rules: [...]          # legacy shape, no migration needed
    adaptive:
      enabled: true
      cache: true         # local warm-cache heuristic per prefix
      grace: true         # slow before first token: try the next provider instead of waiting
      breaker: true       # cooldown on TTFT, tok/s or failures
      writeGuard: true    # warn before large cold-context resend
      paidFallback: false # false = stop and warn after the configured list
      sticky: true        # keep the last provider that worked first (30 min TTL)
    sidebar: true         # panel and sidebar button
    log: false            # opt-in JSONL, 10-day retention
    healthCheck: true     # free public metadata check every 15 min
    language: auto        # plugin interface: auto (follow DSH), en, fr or pt
```

- **Order**: `rules[].providers` is the primary source and is walked exactly as written. The catalog is never used to reorder; `orderCandidates` returns the list unchanged. For rules with explicit providers, each slug is tried with `provider.only: [slug]` and `allow_fallbacks: false`; when `mode: order` has `allowFallbacks: true`, OpenRouter's own fallback remains allowed inside each attempt.
- **Fallback**: when a provider fails/times out/is cooling down and nothing has been emitted to the caller, the next configured provider is tried. After text, reasoning or tool arguments have been emitted there is no automatic replay; the request finishes with an error and the breaker is updated.
- **End of list**: with all candidates exhausted and `paidFallback: false`, it stops and warns ("Paid fallback disabled"). With `paidFallback: true` it makes one final attempt using `order: [...]` + `allow_fallbacks: true` (may use a paid provider) and warns. When every candidate is cooling down it probes the first candidate in the preferred order instead of refusing the request.
- **Last candidate and TTFT**: the first-token cut-off only applies when another configured candidate is available to try; the last available candidate is never cut. The budget is `2500 ms + 40 ms per 1k estimated prompt tokens` (`ttftBudgetMs` in `lib/adaptive.js`), so a ~200k-token prompt gets ~10.5 s; otherwise healthy slow-context requests would be aborted.
- **Breaker**: `ttftMs: 2500` base (plus the context allowance above), `minTokPerSec: 15` (output ≥32 tokens), `cooldownMs: 180000`, `rateLimitCooldownMs: 180000`, `requestCooldownMs: 900000`, `cooldownBackoffFactor: 2`, `maxCooldownMs: 21600000` (6 h), 2 consecutive error/format failures (request/rate-limit/server cool down immediately). `stickyMs: 1800000` (30 min); `writeGuardDedupeMs: 300000` (one write-guard warning per session/slug every 5 min). Values in `lib/adaptive.js`; turn off with `adaptive.breaker: false` (sticky keeps working: it is independent of the breaker).
- **Recovery choices**: an exhausted rule records an in-memory offer per route/model in `/state` (`recovery.offers`); timed modes appear in `recovery.overrides`. `POST /api/openrouter-routing/recovery` with `{route, model, action}` accepts `retry-first`, `direct`, `allow-fallback` (plus `durationMs`: 600000, 1800000 or 3600000) and `clear`. `retry-first` clears only that model's sticky memory and breaker entries; `clear` ends a timed mode. Editing the rules/adaptive config or disabling routing clears offers/overrides, breakers and sticky memory. Offers and overrides are in memory only and are not restored after a plugin or DSH restart. `paidFallback: true` remains an explicit opt-in for an automatic final fallback; with the default `false`, the user chooses from the recovery card.
- **Recovery semantics**: `tried` lists providers actually attempted in the last request, while `order` is the ordered candidate list (including providers skipped because their breaker was cooling). The offer card names both the model and the route and shows minutes remaining; the sidebar button carries a `recoveryPending` marker while an offer is unanswered. `allow-fallback` starts at the configured top of the list even if another provider is sticky, then may use OpenRouter fallback. In `direct` mode the plugin does not intercept requests, so the telemetry panel can show older values until the override expires.
- **Health**: `HEALTH_INTERVAL_MS = 900000` (15 min) in `lib/health.js`. The scheduler runs immediately and then on the interval; the timer is `unref`'d and cleared on disable/plugin disposal. Only concrete route/model targets (models with a `/`, no `*`) are queried; wildcard/prefix rules are resolved against the configured OpenRouter models. A whole-provider slug (`fireworks`) matches that provider's endpoints (`fireworks/*`); an exact slug (`fireworks/spot/flex`) matches just it. `/state` includes `health`; `GET /api/openrouter-routing/health` runs or returns the current check (manual cooldown: 15 s). Health entries are keyed by route+model, so the same model on two routes never mixes providers. The recovery card shows each configured provider's 5/30-minute uptime from the match for its route+model, with `—` when absent, and never changes the recovery mode. **These are public metadata, not a liveness probe:** uptime excludes rate-limited requests and is null without enough traffic, so a 100% uptime does not guarantee that the next request will not get a 429.
- **`grace: false`**: no TTFT cut-off before the first token (wait for the candidate); failures and cooldown still follow the configured list.
- **Tests**: `node --test test/smoke.mjs test/adaptive.mjs test/i18n.mjs test/i18n.functional.mjs test/recovery-ui.mjs test/health.mjs test/health-ui.mjs` (fake `llm`/fetch, no network or profile writes). The recovery suite covers per-model retry-from-first, direct mode, ordered fallback with OpenRouter fallback, expiry, reset/validation and the composer's buttons and 10/30/60-minute payloads. The health suites cover public catalog parsing, provider matching, the 15-minute scheduler, no generation calls, `/state`/`/health`, config off, metadata errors, stale-result discarding and the sidebar health card.

### Honest limitations

- OpenRouter exposes no "guaranteed free cache", "current TTFT" or "warm cache" field. The `/models/{model}/endpoints` catalog has price, cache read, quantization and status/uptime, but `latency_last_30m` and `throughput_last_30m` were `null` for all 71 endpoints of the current model on 29-12-2026, and the catalog has no `input_cache_write`. TTFT/tok/s are local clock measurements; cache-warm and "large context" are local heuristics.
- `cache: true` enables the local warm-cache heuristic (a conversation key is marked warm after `cacheReadTokens > 0` was observed) and the write-guard warning. Pinning each candidate with `only: [slug]` + `allow_fallbacks: false` is part of the adaptive policy itself (it is what stops OpenRouter from bypassing the configured order). It cannot guarantee a cache hit or warm another endpoint's cache. The second "free" candidate is simply the next slug in your list.
- `usage.cost`/`cost_details` come from OpenRouter on the final chunk when present; without them real cost is "not reported by the API" (never a made-up zero). Estimates multiply reported tokens by the cached catalog price; when `input_cache_write` is missing, writes are estimated at the input price and flagged `cacheWriteUnknown`.
- `sidebar: false` hides the button/panel/notice at render time; `/api/openrouter-routing/state` remains available.
- Price change detection uses only the public endpoint catalog already fetched by the health check, so it sends no prompt and spends no tokens. It compares the last two checks per route/model/endpoint (changed only when both values are finite numbers), does not persist across plugin restarts, and resets when the rules/policy change. A missing price field is never treated as a change, and the public catalog can lag behind OpenRouter's billing.
- The JSONL log is opt-in, stores no prompts or keys, and write failures never affect requests.

## Usage

1. Configure an OpenRouter route in **Settings → Models** (base URL on `https://openrouter.ai/api/v1`, at least one model). The credential reference may have any name; the plugin reuses it.
2. Open **Plugins → OpenRouter routing**.
3. Click **Add rule**, choose the mode, pick providers and click **Save**.
4. "Provider preference active for: …" confirms the rule is applied. A rule that matches no configured OpenRouter model is flagged as having no effect.
5. Send a message with a routed model. The **Last upstream providers observed** section refreshes itself every few seconds and shows the provider OpenRouter reported for that request (and the attempts list when fallback occurred).
6. If every configured provider fails or is cooling down, the request stops without silently changing route. Use the recovery card in the composer or sidebar to retry from the first provider, use OpenRouter directly for 10/30/60 min, or keep your order with fallback allowed for that period. A timed choice shows a persistent notice with the remaining minutes and **Back to my providers**. These choices are runtime-only and affect only the selected route/model.

The route name (`openrouter-primalabs` in this profile) is only the label the DSH route has; it does not force traffic to PrimaLabs. The plugin sends the chosen slug in `provider.only`/`provider.order`, so selecting `fireworks/spot/flex` targets that Fireworks endpoint.

## How it works

pi-ai understands `compat.openRouterRouting` and sends it as OpenRouter's `provider` request field. DSH 0.4.0 withholds that field from its provider configuration. The plugin derives internal pi-ai routes whose model descriptors carry the routing preference, reroutes matching `llm/stream` calls through the native `PiAiAdapter`, and hides those internal routes from model pickers by returning an empty `listModels()`. The original route, model and credential reference stay visible and logged.

When alternative providers are allowed (`allowFallbacks: true`), OpenRouter may choose a different provider if the chosen ones are unavailable. The observations section then shows the provider OpenRouter reports as having served each request, rather than inferring it from the rule.

## Observed provider

Rerouted requests ask OpenRouter for router metadata with the `X-OpenRouter-Metadata: enabled` header; on the final streaming chunk OpenRouter returns `openrouter_metadata` with the selected endpoint (`endpoints.available[].selected`), the routing summary and the attempts. The plugin reads that field without changing what the adapter forwards, keeps the latest result per route/model in memory, and the page polls it every 4 seconds. If the metadata is absent (for example a cache hit or an error before the router), it falls back to the chunk's `provider` field when present; otherwise it shows "OpenRouter did not report the serving provider for this request."

Observations live only in process memory since the plugin started: restarting DSH clears the list, and requests made before the start do not appear. At most the 50 most recent are kept.

## If you get a 429 or 400

- **429 / RATE_LIMIT** (for example `Fireworks` with `limit_source: upstream_provider_shared_pool`): that endpoint's shared pool is temporarily rate-limited. The plugin cannot bypass the limit; use **Prefer in this order** with `fireworks/spot/flex` first and reliable alternatives after it (for example `deepinfra/fp8`, `together/spot`), leaving the alternative-provider box **unticked** so only the listed endpoints are tried. Without alternatives, turn routing off or pick another endpoint.
- **400 / invalid_request_error** (for example `Sail Research`): that endpoint rejected the request parameters. This is not a plugin bug; remove that endpoint from the rule or put it lower in an ordered list. The plugin lists the endpoints OpenRouter advertises, but OpenRouter validates each endpoint's real compatibility with a request.

## Limitations

- Only models using the `openai-completions` protocol on routes whose base URL is `openrouter.ai` (or a subdomain) or whose route id is `openrouter`.
- Only models already configured on an OpenRouter route; add models in **Settings → Models** first.
- No quantization, `service_tier` or compression proxy options.
- Relies on DSH 0.4.0 internals (`ctx.llm.adapters` and the `PiAiAdapter` export); `engines.dsh` is pinned to `^0.4.0-rc.1`. Retest after upgrading DSH.

## Installation / removal

Requires **DeepSeek Harness 0.4.0-rc.1** (`engines.dsh` is pinned to `^0.4.0-rc.1`).

1. Open **Plugins → Add plugin** and paste the repository URL:

   ```text
   https://github.com/Arcanjo-Gabriel/dsh-plugin-open-router-providers
   ```

   DSH installs the bundle from GitHub (the short form `github:Arcanjo-Gabriel/dsh-plugin-open-router-providers` and a local clone via **local path** also work).
2. Restart DSH if the plugin does not appear immediately; its page is under **Plugins → OpenRouter routing**.

Disable it from its plugin page, or uninstall it from the `…` menu.

## Tests

```sh
node --test test/smoke.mjs test/adaptive.mjs test/i18n.mjs test/i18n.functional.mjs test/recovery-ui.mjs test/health.mjs test/health-ui.mjs
```

The tests use fake `llm`/`fetch` services and make no network calls or profile
writes. `test/smoke.mjs` checks routing, hidden adapters and provider
observation. `test/adaptive.mjs` covers configured order, pre-content fallback,
breaker, `paidFallback`, API-vs-estimate telemetry, write guard, JSONL
rotation/cleanup, the defensive parser, manual recovery (per-model retry from
the first provider, direct mode, ordered fallback, expiry, validation) and
`tried` vs `order`. `test/recovery-ui.mjs` exercises the three recovery buttons
and 10/30/60-minute payloads. `test/health.mjs` covers public catalog parsing,
provider matching, the 15-minute scheduler, manual checks, disabled/error
states and plugin unload cleanup. `test/health-ui.mjs` exercises the sidebar
health card and its “Check now” button, plus the panel's vertical scroll, the separate Diagnostics tab and price-change alerts. `test/i18n.mjs` and
`test/i18n.functional.mjs` check that English, French and European Portuguese
dictionaries have identical keys and placeholders, that the language endpoint
validates and persists the selection, and that the client registers the three
dictionaries and all UI surfaces.

## Security

- The API key is never copied into plugin configuration; pi-ai resolves it from the original credential reference.
- The plugin stores only route/model/mode/providers plus `adaptive`, `sidebar`, `log`, `healthCheck` and the interface `language`.
- The plugin's network calls are read-only GETs to the public OpenRouter API: listing the providers for a model when the configuration page or the provider suggestions are opened, and reading the public endpoint catalog (status/uptime/pricing) for the configured concrete models every 15 minutes for the health card. No prompt or generation is sent by the health check. Routing metadata arrives in the responses of requests DSH already makes. Authentication and API keys stay in DSH/pi-ai; the plugin configuration never stores a key.
- Recovery offers/overrides, breaker cooldowns and provider health live only in memory and are not written to profile files; `healthCheck: false` disables the periodic public check. The health route requires the same authenticated DSH session as the other plugin routes.
