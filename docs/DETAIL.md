# OpenRouter routing

Choose, per model, which upstream provider or specific endpoint OpenRouter uses. The plugin applies to models already configured on an OpenRouter route in DeepSeek Harness and leaves the route, model and credential visible in DSH unchanged.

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

The route name (`openrouter-primalabs` in this profile) is only a label; it does not force traffic to PrimaLabs. Selecting `fireworks/spot/flex` sends that exact endpoint slug in `provider.only` or `provider.order`.

A whole provider slug such as `fireworks` covers all eligible Fireworks endpoints. A full endpoint slug such as `fireworks/spot/flex` targets that specific endpoint. If you want Fireworks Spot/Flex first but not to fail when its shared pool is rate-limited, use **Prefer in this order**, put `fireworks/spot/flex` first, add one or two reliable endpoints after it (for example `deepinfra/fp8` and `together/spot`), and leave the alternative-provider box unticked so only those listed endpoints are used.

## Limitations

- Only `openai-completions` models on routes whose base URL is `openrouter.ai` (or a subdomain) or whose route id is `openrouter`.
- Only models already configured in **Settings → Models**.
- No quantization, `service_tier` or compression-proxy options. A tier endpoint can still be targeted with its full slug, for example `fireworks/spot/flex`.
- Built for DSH `0.4.0-rc.1`; retest after upgrading DSH.
- The endpoint list comes from OpenRouter's public API and may be stale. OpenRouter still validates every request; a listed endpoint can be temporarily rate-limited (429) or reject a request (400). Use ordered alternatives or the alternative-provider box when that happens.
