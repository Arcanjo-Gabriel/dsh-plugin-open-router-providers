# OpenRouter routing for DeepSeek Harness

**English** | [Português](README.pt.md)

A DeepSeek Harness (DSH) bundle that chooses **which OpenRouter upstream provider** serves each model already configured on an OpenRouter route. It uses the native `@deepseek-ai/dsh-llm-pi-ai` adapter, so messages, tools, images and reasoning keep working.

## What it adds

- A configuration page under **Plugins → OpenRouter routing**.
- Per-model rules: OpenRouter route (or any OpenRouter route), model id/prefix/wildcard, `only` or `order` mode, optional fallback to other providers, and an ordered list of provider slugs.
- Provider/endpoint suggestions fetched from OpenRouter for the selected model, with manual slug entry when offline. The list includes base provider slugs (`fireworks`, all Fireworks endpoints) and specific variants (`fireworks/spot/flex`, `deepinfra/fp8`, `together/spot`).
- Rules are stored in the profile through DSH's configuration editor (`cordis.patch.yml`), not in a plugin-owned file.
- A **Last upstream providers observed** section that shows which upstream provider OpenRouter reported for each rerouted route/model, taken from OpenRouter's own routing metadata alongside the preference sent.

## Usage

1. Configure an OpenRouter route in **Settings → Models** (base URL on `https://openrouter.ai/api/v1`, at least one model). The credential reference may have any name; the plugin reuses it.
2. Open **Plugins → OpenRouter routing**.
3. Click **Add rule**, choose the mode, pick providers and click **Save**.
4. "Provider preference active for: …" confirms the rule is applied. A rule that matches no configured OpenRouter model is flagged as having no effect.
5. Send a message with a routed model. The **Last upstream providers observed** section refreshes itself every few seconds and shows the provider OpenRouter reported for that request (and the attempts list when fallback occurred).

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

   DSH installs the bundle from GitHub (the short form
   `github:Arcanjo-Gabriel/dsh-plugin-open-router-providers` and a local clone via
   **local path** also work).
2. Restart DSH if the plugin does not appear immediately; its page is under **Plugins → OpenRouter routing**.

Disable it from its plugin page, or uninstall it from the `…` menu.

## Tests

```powershell
node --test test\smoke.mjs
```

The tests use a fake `llm` service and make no network calls or profile writes.

## Security

- The API key is never copied into plugin configuration; pi-ai resolves it from the original credential reference.
- The plugin only stores route/model/mode/providers.
- The plugin's only network calls query the public OpenRouter API to list providers for a model. Routing metadata arrives in the responses of requests DSH already makes.
