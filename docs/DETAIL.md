# OpenRouter routing

Choose, per model, which upstream provider or specific endpoint OpenRouter uses. The plugin applies to models already configured on an OpenRouter route in DeepSeek Harness and leaves the route, model and credential visible in DSH unchanged.

The interface is available in **English**, **French** and **European Portuguese**. Under **Plugins → OpenRouter routing**, the **Interface language** field selects one of these three languages, or **Automatic** to follow the DeepSeek Harness language. The choice applies to the whole plugin (configuration page, right-sidebar panel, button, notices and live tab title) and is stored in the profile.

## Use

1. Open **Plugins → OpenRouter routing**.
2. Click **Add rule**.
3. Confirm the route and model (pre-filled with the current default model where possible). You can type an exact id, a prefix such as `deepseek`, or a wildcard such as `deepseek/*`.
4. Choose the mode:
   - **Only the chosen providers** — sends `provider.only`; no alternatives are allowed unless you tick the alternative-provider box.
   - **Prefer in this order** — sends `provider.order`; alternatives are allowed by default. Untick the box to try only the providers in your ordered list.
5. Choose providers or endpoints from the list loaded for the model (or type a routing slug by hand). The list includes whole providers such as `fireworks` and specific endpoints such as `fireworks/spot/flex` or `deepinfra/fp8`. Use the arrows to reorder when the mode is ordered preference.
6. Click **Save**.

Rules are evaluated top to bottom and the first match decides. A rule with no providers opts that model out of routing. If no configured OpenRouter model matches a rule, the page warns that the rule has no effect.

## What to expect

After saving, **Provider preference active for: …** confirms the rule is applied. Requests for that model go through the native pi-ai adapter with OpenRouter's `provider` field filled in. The model selector does not show duplicate internal providers.

The **Last upstream providers observed** section shows which upstream provider OpenRouter reported for each rerouted request (route, model, serving provider, the preference sent and the routing summary). It is populated from OpenRouter's `openrouter_metadata`, which the plugin requests on rerouted calls, and refreshes automatically. Observations are in-memory only: they start empty after a restart and cover requests made since the plugin started.

The optional **adaptive** policy walks the rule's provider list in the configured order, tries the next candidate on a pre-content failure or cooldown, and marks slow or failing endpoints for a cooldown that starts at 3 minutes and grows exponentially with repeated failures (`180000 ms` base, ×2 per streak, up to 6 h; HTTP 400/413/422, 429 and 5xx cool down immediately and back off the same way). A **sticky provider** (`adaptive.sticky`, on by default) remembers the provider that last served a healthy request and tries it first for 30 minutes (`stickyMs`), so later requests do not walk back to the top of the list and retry providers that keep failing; editing the rules/adaptive config clears that memory. Write-guard warnings are deduplicated per session/slug for 5 minutes. The first-token cut-off uses a budget that grows with the estimated prompt (`2500 ms + 40 ms per 1k tokens`, ~10.5 s at 200k tokens), only applies when another available candidate remains, and never cuts the last available candidate; when every candidate is cooling down the first candidate in the preferred order is probed rather than refusing the request. `paidFallback: false` (default) stops and warns once the configured list is exhausted instead of sending a request outside that list. It also records, per route/model, an actionable recovery offer instead of changing routing silently. The composer/sidebar offer proposes **Try again from the first provider** (clears sticky memory and that model's cooldowns and restarts at the top of the list), **Use OpenRouter directly** for 10/30/60 min, or **Keep my order, allow fallback** for the same duration (`order` with `allow_fallbacks: true`). Timed modes show a persistent notice with minutes left and **Back to my providers**; they apply only to that route/model, live in memory, and are cleared by editing the rules/adaptive config or disabling routing.  The right-sidebar panel also shows a **Provider health (public catalog)** card: every 15 minutes (and at startup or when the configured models change) the plugin performs one public metadata GET per concrete configured model, records status and uptime (5 min / 30 min / 24 h) for the provider slugs in the rule, and shows when the last check happened and when the next is due. A **Check now** button triggers the same free check. Null uptime is displayed as —; a status other than 0 is displayed as unavailable. This is not a liveness probe and does not spend tokens. A manual **Check now** has a 15-second server-enforced cooldown (HTTP 429 with the remaining time). A whole-provider slug that expands to several endpoints is summarised by worst case and can be expanded for every variant; the last 8 in-memory snapshots per route/model produce a falling/stable/recovering trend once two values are reported. The recovery card shows each configured provider's recent 5/30-minute uptime for that route/model (`—` when absent) and never changes the recovery mode by itself. The public catalog already includes per-endpoint pricing; the same health check keeps a baseline and warns in the health card/composer when a reported price changes (before → after per 1M tokens), without changing routing. Breaker cooldowns, warnings, sticky providers and log status are in a separate **Diagnostics** sidebar tab; the main panel scrolls vertically inside the host sidebar. Health history and cooldowns are cleared on plugin unload or policy change; with `sidebar: false` background polling stops. The right sidebar panel shows the effective provider, fallback flag, tokens, cache, TTFT, tok/s and turn/session cost; `usage.cost` values from the API are kept separate from local catalog estimates. A large-context resend to a candidate without a known warm cache raises a warning in the panel/composer.

An opt-in JSONL log (`log: true`) is written to `$DSH_HOME/logs/openrouter-routing/`, one file per day, deleted after 10 days.

The route name (`openrouter-primalabs` in this profile) is only a label; it does not force traffic to PrimaLabs. Selecting `fireworks/spot/flex` sends that exact endpoint slug in `provider.only` or `provider.order`.

A whole provider slug such as `fireworks` covers all eligible Fireworks endpoints. A full endpoint slug such as `fireworks/spot/flex` targets that specific endpoint. If you want Fireworks Spot/Flex first but not to fail when its shared pool is rate-limited, use **Prefer in this order**, put `fireworks/spot/flex` first, add one or two reliable endpoints after it (for example `deepinfra/fp8` and `together/spot`), and leave the alternative-provider box unticked so only those listed endpoints are used.

## Limitations

- Only `openai-completions` models on routes whose base URL is `openrouter.ai` (or a subdomain) or whose route id is `openrouter`.
- Only models already configured in **Settings → Models**.
- No quantization, `service_tier` or compression-proxy options. A tier endpoint can still be targeted with its full slug, for example `fireworks/spot/flex`.
- The adaptive policy cannot switch providers after text or tool arguments were emitted, cannot guarantee a cache hit or a warm cache on another endpoint, and cannot know provider-side TTFT/throughput from the catalog; those metrics are local clock measurements.
- API-reported cost is only available when OpenRouter includes `usage.cost`; otherwise it is shown as missing. Catalog estimates use cached endpoint prices and may assume the input price for cache writes when the endpoint does not advertise one.
- Built for DSH `0.4.0-rc.1`; retest after upgrading DSH.
- The endpoint list comes from OpenRouter's public API and may be stale. OpenRouter still validates every request; a listed endpoint can be temporarily rate-limited (429) or reject a request (400). Use ordered alternatives or the alternative-provider box when that happens.
