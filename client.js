/**
 * Client half of dsh-openrouter-routing: the configuration page registered in
 * the Plugins bundle page. It uses only React from the module table and the
 * Host's own HTTP routes for reading/saving config and looking up which
 * OpenRouter upstream providers currently serve a model.
 */
window.__ModuleLoader__.load({
  id: 'dsh-openrouter-routing',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useMemo, useRef, useCallback } = React

    const API_STATE = '/api/openrouter-routing/state'
    const API_PROVIDERS = '/api/openrouter-routing/providers'
    const NS = 'openrouter-routing'
    const PACKAGE_NAME = 'dsh-openrouter-routing'
    const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/

    let keyCounter = 0
    function newKey() {
      keyCounter += 1
      return `rule-${keyCounter}`
    }

    function fmt(template, params) {
      return String(template).replace(/\{(\w+)\}/g, (match, name) =>
        params !== undefined && Object.prototype.hasOwnProperty.call(params, name)
          ? String(params[name])
          : match)
    }

    const EN = {
      summary: 'Choose which OpenRouter upstream providers serve each model.',
      loading: 'Loading configuration…',
      retry: 'Try again',
      loadFailed: 'Could not load the configuration: {message}',
      enable: 'Enable routing',
      enableHint: 'When off, requests keep the default OpenRouter routing.',
      routesEmpty: 'No OpenRouter chat-completions model was found. Configure one first in Settings → Models: a route whose base URL points to openrouter.ai, with at least one model.',
      canSaveFalse: 'This profile does not expose the configuration editor, so changes cannot be saved from this page.',
      rules: 'Provider routing per model',
      rulesHint: 'The first matching rule decides. An exact model uses it directly; * is a wildcard. A prefix such as "deepseek" covers that namespace. Rules only affect models already configured on an OpenRouter route.',
      model: 'Model',
      modelPlaceholder: 'e.g. deepseek/deepseek-v4.1-flash-1214 or deepseek/*',
      route: 'OpenRouter route',
      routeAny: 'Any OpenRouter route',
      mode: 'Routing mode',
      modeOnly: 'Only the chosen providers',
      modeOrder: 'Prefer in this order',
      modeOnlyHint: 'Requests go only to providers that serve the model; if none can, the request fails. Other providers can be used only when the alternative-provider box is ticked.',
      modeOrderHint: 'Tries chosen providers in order, then uses the alternative-provider option below.',
      fallbackOnly: 'Allow other providers if none of the chosen ones is available',
      fallbackOrder: 'Allow other providers after the ordered list',
      fallbackNotice: 'With alternatives allowed, OpenRouter may use another provider; this does not confirm which provider served a request.',
      providers: 'Upstream providers',
      providersNone: 'None chosen. This model stays on the default OpenRouter routing.',
      providersHint: 'Sent as OpenRouter provider preferences. Choose a whole provider (for example fireworks) or one specific endpoint (for example fireworks/spot/flex); the chosen endpoint must serve this model.',
      chooseProvider: 'Choose a provider…',
      loadProviders: 'Load providers',
      refreshProviders: 'Refresh providers',
      providersLoading: 'Loading providers for this model…',
      providersLoaded: '{n} provider endpoint(s) available for this model.',
      providersEmpty: 'OpenRouter reported no endpoints for this model.',
      providersError: 'Could not load providers: {message}',
      customSlug: 'Provider identifier',
      customSlugPlaceholder: 'e.g. deepinfra',
      add: 'Add',
      addProvider: 'Add provider',
      addProviderHint: 'Pick from the endpoints that serve this model, or type a routing slug (for example deepinfra or fireworks/spot/flex).',
      remove: 'Remove',
      moveUp: 'Move up',
      moveDown: 'Move down',
      addRule: 'Add rule',
      removeRule: 'Remove rule',
      save: 'Save',
      saving: 'Saving…',
      discard: 'Discard changes',
      saved: 'Saved.',
      unsaved: 'Unsaved changes.',
      saveFailed: 'Save failed: {message}',
      ruleN: 'Rule {n}',
      activeInfo: 'Provider preference active for: {routes}',
      observed: 'Last upstream providers observed',
      observedHint: 'Taken from OpenRouter router metadata on requests rerouted by this plugin. Only requests since the plugin started are listed.',
      observedEmpty: 'No rerouted request observed yet. Send a message with a matching model and this list updates automatically.',
      observedServedBy: 'Served by',
      observedUnknown: 'OpenRouter did not report the serving provider for this request.',
      observedPreference: 'Preference sent',
      observedAttempt: 'Attempt {n}',
      observedFallbacks: '{n} route attempt(s)',
      observedAt: 'at {time}',
      observedRoute: 'Route',
      observedModel: 'Model',
      observedProviderModel: 'Upstream model',
      observedFallbacksAllowed: 'Fallbacks allowed',
      observedNoFallbacks: 'No fallbacks',
      ruleNoMatch: 'No configured OpenRouter model matches this rule; the rule has no effect.',
      defaultBadge: 'current default',
      noRulesHint: 'No rules yet. Add one to pick a provider for a model.',
      notKnownModel: 'This model is not one of the configured models listed here, so provider suggestions are unavailable. You can still type a slug by hand.',
      invalidSlug: 'Invalid provider slug: {slug}',
      providerAlready: 'Provider already selected.',
      modelRequired: 'Every rule needs a model before it can be saved.',
      sidebarTitle: 'OpenRouter routing',
      sidebarOpen: 'OpenRouter',
      sidebarTooltip: 'OpenRouter routing panel',
      panelTitle: 'OpenRouter routing',
      panelSubtitle: 'Effective provider, usage, latency and cost. API values and local estimates are labelled separately.',
      panelLoading: 'Loading telemetry…',
      panelError: 'Could not load telemetry: {message}',
      panelDisabled: 'Routing is disabled in the plugin configuration.',
      panelSafeMode: 'Routing paused automatically for {n} min after repeated failures ({message}). Requests now go straight through the OpenRouter route. Check the credential, model and providers, or edit the plugin config to resume immediately.',
      panelNoData: 'No routed request yet. Send a message with a routed model.',
      panelEffective: 'Effective provider',
      panelRequested: 'Requested provider',
      panelFallback: 'Fallback',
      panelYes: 'yes',
      panelNo: 'no',
      panelNotReported: 'OpenRouter did not report it',
      panelProviderSource: 'Source: OpenRouter API ({source})',
      panelProviderMissing: 'API did not report the provider; value unknown (never guessed).',
      panelTokens: 'Tokens',
      panelTurn: 'Turn',
      panelSession: 'Session',
      panelTokensSpent: 'Tokens spent',
      panelCache: 'Cache hit',
      panelCacheRatio: 'Cache read / prompt',
      panelInput: 'uncached in',
      panelOutput: 'out',
      panelCacheRead: 'cache read',
      panelCacheWrite: 'cache write',
      panelTtft: 'TTFT',
      panelTokSec: 'Output speed',
      panelLatency: 'Total latency',
      panelCost: 'Cost (USD)',
      panelActual: 'API real',
      panelEstimated: 'Est. catalog',
      panelActualMissing: 'not reported by API',
      panelEstimatedMissing: 'no catalog price',
      panelLocalNote: 'TTFT and tok/s are local clock measurements. Cache-warm and "large context" are local heuristics, not guarantees from OpenRouter.',
      panelCostNote: 'Real cost comes from OpenRouter usage.cost when present. Estimated cost multiplies tokens by the cached catalog price (cache-write price may be absent and is estimated at input price).',
      panelBreakers: 'Cooling down (circuit breaker)',
      panelBreakersEmpty: 'No provider cooling down.',
      panelWarnings: 'Warnings',
      panelWarningsEmpty: 'No warnings.',
      panelDismiss: 'Dismiss',
      panelBreakerRemaining: '{n}s left: {reason}',
      panelAttempts: '{n} attempt(s)',
      panelWarm: 'cache warm (local hint)',
      panelCold: 'cache cold (local hint)',
      panelUpdated: 'updated {time}',
      panelLogInfo: 'JSONL log: {state} (retention 10 days)',
      panelLogOn: 'opt-in enabled',
      panelLogOff: 'off (opt-in)',
      noticeDismiss: 'Dismiss notice',
      noticeTitle: 'OpenRouter routing',
      panelHidden: 'Warnings hidden until the panel is reopened.',
    }

    const PT = {
      ...EN,
      sidebarTitle: 'Roteamento OpenRouter',
      sidebarOpen: 'OpenRouter',
      sidebarTooltip: 'Painel de roteamento OpenRouter',
      panelTitle: 'Roteamento OpenRouter',
      panelSubtitle: 'Provedor efetivo, uso, latência e custo. Valores da API e estimativas locais são rotulados separadamente.',
      panelLoading: 'A carregar telemetria…',
      panelError: 'Não foi possível carregar a telemetria: {message}',
      panelDisabled: 'O roteamento está desativado na configuração do plugin.',
      panelSafeMode: 'Roteamento suspenso automaticamente durante {n} min após falhas repetidas ({message}). Os pedidos seguem agora directamente pela rota OpenRouter. Verifica a credencial, o modelo e os provedores, ou edita a configuração do plugin para retomar já.',
      panelNoData: 'Ainda não há pedido roteado. Envia uma mensagem com um modelo roteado.',
      panelEffective: 'Provedor efetivo',
      panelRequested: 'Provedor pedido',
      panelFallback: 'Fallback',
      panelYes: 'sim',
      panelNo: 'não',
      panelNotReported: 'O OpenRouter não informou',
      panelProviderSource: 'Fonte: API OpenRouter ({source})',
      panelProviderMissing: 'A API não informou o provedor; valor desconhecido (nunca inferido).',
      panelTokens: 'Tokens',
      panelTurn: 'Turno',
      panelSession: 'Sessão',
      panelTokensSpent: 'Tokens gastos',
      panelCache: 'Cache hit',
      panelCacheRatio: 'Cache lido / prompt',
      panelInput: 'entrada sem cache',
      panelOutput: 'saída',
      panelCacheRead: 'cache lido',
      panelCacheWrite: 'cache escrito',
      panelTtft: 'TTFT',
      panelTokSec: 'Velocidade de saída',
      panelLatency: 'Latência total',
      panelCost: 'Custo (USD)',
      panelActual: 'Real (API)',
      panelEstimated: 'Est. catálogo',
      panelActualMissing: 'não informado pela API',
      panelEstimatedMissing: 'sem preço no catálogo',
      panelLocalNote: 'TTFT e tok/s são medições locais de relógio. Cache quente e "contexto grande" são heurísticas locais, não garantias do OpenRouter.',
      panelCostNote: 'O custo real vem de usage.cost do OpenRouter quando presente. O custo estimado multiplica os tokens pelo preço do catálogo em cache (se falta preço de escrita de cache, usa o preço de entrada).',
      panelBreakers: 'Em cooldown (circuit breaker)',
      panelBreakersEmpty: 'Nenhum provedor em cooldown.',
      panelWarnings: 'Avisos',
      panelWarningsEmpty: 'Sem avisos.',
      panelDismiss: 'Dispensar',
      panelBreakerRemaining: 'faltam {n}s: {reason}',
      panelAttempts: '{n} tentativa(s)',
      panelWarm: 'cache quente (pista local)',
      panelCold: 'cache fria (pista local)',
      panelUpdated: 'atualizado {time}',
      panelLogInfo: 'Log JSONL: {state} (retenção 10 dias)',
      panelLogOn: 'opt-in ativo',
      panelLogOff: 'desligado (opt-in)',
      noticeDismiss: 'Dispensar aviso',
      noticeTitle: 'Roteamento OpenRouter',
      panelHidden: 'Avisos ocultos até reabrir o painel.',
    }

    // The plugin UI is English. Reuse the English baseline for the required zh
    // baseline too; `PT` is an alias so the fallback path is English as well.
    const ZH = EN

    const css = [
      '.orrt-form{display:flex;flex-direction:column;min-width:0}',
      '.orrt-field{display:flex;flex-direction:column;gap:6px;padding:12px 0}',
      '.orrt-field + .orrt-field{border-top:1px solid var(--dsw-alias-border-l2,#e5e7eb)}',
      '.orrt-label{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#1f2328);line-height:1.4}',
      '.orrt-hint{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary,#8b93a1)}',
      '.orrt-hint.orrt-warn{color:var(--dsw-alias-state-warn-primary,#b45309)}',
      '.orrt-hint.orrt-ok{color:var(--dsw-alias-state-success-primary,#16a34a)}',
      '.orrt-switchRow{display:flex;align-items:center;gap:10px}',
      '.orrt-switch{position:relative;flex:none;appearance:none;width:36px;height:20px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,#d0d5dd);background:var(--dsw-alias-bg-module-platform,#eef0f4);cursor:pointer;padding:0;transition:background .16s,border-color .16s}',
      '.orrt-switchOn{background:var(--dsw-alias-brand-primary,#4f6ef7);border-color:var(--dsw-alias-brand-primary,#4f6ef7)}',
      '.orrt-switchKnob{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-bg-layer-3,#fff);transition:transform .16s}',
      '.orrt-switchOn .orrt-switchKnob{transform:translateX(16px);background:var(--dsw-alias-label-primary-inverted,#fff)}',
      '.orrt-switch:disabled{opacity:.4;cursor:default}',
      '.orrt-switch:focus-visible,.orrt-form button:focus-visible,.orrt-form select:focus-visible,.orrt-form input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4f6ef7);outline-offset:1px}',
      '.orrt-ruleList{display:flex;flex-direction:column;gap:8px;margin-top:8px}',
      '.orrt-rule{border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:8px;padding:10px 12px;display:flex;flex-direction:column;gap:10px;min-width:0}',
      '.orrt-ruleHead{display:flex;align-items:center;gap:8px;min-width:0}',
      '.orrt-ruleTitle{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#6b7280)}',
      '.orrt-badge{flex:none;border-radius:999px;padding:1px 8px;font-size:11px;line-height:17px;font-weight:500;white-space:nowrap;background:var(--dsw-alias-bg-module-platform,#eef0f4);color:var(--dsw-alias-label-secondary,#6b7280)}',
      '.orrt-ruleRemove{margin-left:auto;flex:none;appearance:none;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:6px;background:none;color:var(--dsw-alias-label-secondary,#6b7280);padding:4px 10px;cursor:pointer;font-size:12px;font-family:inherit}',
      '.orrt-ruleRemove:hover{color:var(--dsw-alias-state-error-primary,#dc2626);border-color:var(--dsw-alias-state-error-primary,#dc2626)}',
      '.orrt-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}',
      '.orrt-subfield{display:flex;flex-direction:column;gap:5px;min-width:0}',
      '.orrt-subfield>span{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#6b7280)}',
      '.orrt-input,.orrt-select{box-sizing:border-box;width:100%;min-width:0;background:var(--dsw-alias-bg-layer-2,#f7f8fa);color:var(--dsw-alias-label-primary,#1f2328);border:1px solid var(--dsw-alias-border-l1,#d0d5dd);border-radius:6px;padding:7px 8px;font-size:13px;font-family:inherit;line-height:1.4}',
      '.orrt-select:disabled,.orrt-input:disabled{opacity:.5;cursor:default}',
      '.orrt-checkRow{display:flex;align-items:flex-start;gap:8px;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary,#1f2328);cursor:pointer}',
      '.orrt-checkRow input{flex:none;margin:2px 0 0;accent-color:var(--dsw-alias-brand-primary,#4f6ef7)}',
      '.orrt-providersBox{border:1px solid var(--dsw-alias-border-l1,#d0d5dd);border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:8px;background:var(--dsw-alias-bg-layer-2,#f7f8fa);min-width:0}',
      '.orrt-obsList{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.orrt-obsItem{border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:8px;padding:10px 12px;display:flex;flex-direction:column;gap:6px;min-width:0;background:var(--dsw-alias-bg-layer-2,#f7f8fa)}',
      '.orrt-obsHead{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}',
      '.orrt-obsProvider{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#1f2328);overflow-wrap:anywhere}',
      '.orrt-obsMeta{display:flex;flex-wrap:wrap;gap:4px 10px;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#8b93a1);min-width:0}',
      '.orrt-obsMeta code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;color:var(--dsw-alias-label-secondary,#6b7280);overflow-wrap:anywhere}',
      '.orrt-providersHead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280)}',
      '.orrt-chips{display:flex;flex-wrap:wrap;gap:6px;min-width:0}',
      '.orrt-chip{display:inline-flex;align-items:center;gap:4px;max-width:100%;border:1px solid var(--dsw-alias-border-l1,#d0d5dd);border-radius:999px;padding:3px 6px 3px 9px;background:var(--dsw-alias-bg-layer-3,#fff);font-size:12px;color:var(--dsw-alias-label-primary,#1f2328);line-height:1.4}',
      '.orrt-chipName{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.orrt-chipSlug{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;color:var(--dsw-alias-label-tertiary,#8b93a1);white-space:nowrap}',
      '.orrt-chipBtn{appearance:none;background:none;border:0;color:var(--dsw-alias-label-secondary,#6b7280);cursor:pointer;font:inherit;font-size:12px;line-height:1;padding:2px 3px;border-radius:4px}',
      '.orrt-chipBtn:hover{color:var(--dsw-alias-label-primary,#1f2328)}',
      '.orrt-chipBtn:disabled{opacity:.3;cursor:default}',
      '.orrt-chipBtn.orrt-chipRemove:hover{color:var(--dsw-alias-state-error-primary,#dc2626)}',
      '.orrt-providerActions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;min-width:0}',
      '.orrt-providerActions .orrt-select{flex:1 1 180px}',
      '.orrt-customRow{display:flex;gap:6px;align-items:center;min-width:0;flex:1 1 220px}',
      '.orrt-customRow .orrt-input{flex:1 1 auto}',
      '.orrt-linkBtn{appearance:none;background:none;border:0;color:var(--dsw-alias-brand-primary,#4f6ef7);font:inherit;font-size:12px;cursor:pointer;padding:0;white-space:nowrap}',
      '.orrt-linkBtn:disabled{opacity:.4;cursor:default}',
      '.orrt-addBtn{appearance:none;flex:none;border:1px solid var(--dsw-alias-border-l1,#d0d5dd);border-radius:6px;background:var(--dsw-alias-bg-layer-3,#fff);color:var(--dsw-alias-label-primary,#1f2328);padding:6px 12px;font:inherit;font-size:13px;cursor:pointer}',
      '.orrt-addBtn:disabled{opacity:.4;cursor:default}',
      '.orrt-ruleAdd{display:flex;margin-top:8px}',
      '.orrt-addRule{appearance:none;width:100%;border:1px dashed var(--dsw-alias-border-l1,#d0d5dd);border-radius:8px;background:none;color:var(--dsw-alias-label-secondary,#6b7280);padding:7px 12px;font:inherit;font-size:13px;cursor:pointer}',
      '.orrt-addRule:disabled{opacity:.4;cursor:default}',
      '.orrt-footer{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:12px 0 4px;border-top:1px solid var(--dsw-alias-border-l2,#e5e7eb)}',
      '.orrt-statusWrap{flex:1 1 160px;min-width:0}',
      '.orrt-status{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#8b93a1)}',
      '.orrt-status.ok{color:var(--dsw-alias-state-success-primary,#16a34a)}',
      '.orrt-status.error{color:var(--dsw-alias-state-error-primary,#dc2626)}',
      '.orrt-actions{display:flex;align-items:center;gap:8px;margin-left:auto}',
      '.orrt-discard,.orrt-save{appearance:none;border:1px solid transparent;border-radius:8px;padding:5px 14px;font:inherit;font-size:13px;line-height:1.5;cursor:pointer;white-space:nowrap}',
      '.orrt-discard{border-color:var(--dsw-alias-border-l2,#e5e7eb);background:none;color:var(--dsw-alias-label-secondary,#6b7280)}',
      '.orrt-save{background:var(--dsw-alias-label-primary,#1f2328);color:var(--dsw-alias-bg-layer-3,#fff)}',
      '.orrt-discard:disabled,.orrt-save:disabled{opacity:.4;cursor:default}',
      '.orrt-retry{appearance:none;align-self:flex-start;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:8px;background:none;color:var(--dsw-alias-label-primary,#1f2328);padding:5px 12px;font:inherit;font-size:13px;cursor:pointer}',
      '.orrt-sideBtn{display:flex;align-items:center;gap:8px;appearance:none;border:0;background:none;color:var(--dsw-alias-label-secondary,#6b7280);font:inherit;font-size:13px;padding:6px 8px;border-radius:6px;cursor:pointer;width:100%;min-width:0}',
      '.orrt-sideBtn:hover,.orrt-sideBtn:focus-visible{background:var(--dsw-alias-bg-module-platform,#eef0f4);color:var(--dsw-alias-label-primary,#1f2328);outline:none}',
      '.orrt-sideBtnGlyph{flex:none;width:16px;height:16px;display:inline-flex;align-items:center;justify-content:center;font-size:12px}',
      '.orrt-sideBtnLabel{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.orrt-panel{display:flex;flex-direction:column;gap:10px;padding:12px;min-width:0;color:var(--dsw-alias-label-primary,#1f2328);font-size:13px;line-height:1.45}',
      '.orrt-panelHead{display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap}',
      '.orrt-panelTitle{font-size:14px;font-weight:600;margin:0}',
      '.orrt-panelHint{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-tertiary,#8b93a1);margin:0}',
      '.orrt-panelCard{border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:8px;padding:9px 10px;display:flex;flex-direction:column;gap:4px;background:var(--dsw-alias-bg-layer-2,#f7f8fa);min-width:0}',
      '.orrt-panelRow{display:flex;align-items:baseline;justify-content:space-between;gap:10px;min-width:0}',
      '.orrt-panelKey{font-size:12px;color:var(--dsw-alias-label-tertiary,#8b93a1);flex:none}',
      '.orrt-panelVal{font-size:12px;text-align:right;overflow-wrap:anywhere;min-width:0;font-variant-numeric:tabular-nums}',
      '.orrt-panelVal code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px}',
      '.orrt-panelTag{display:inline-block;border-radius:999px;padding:0 6px;font-size:10px;line-height:16px;background:var(--dsw-alias-bg-module-platform,#eef0f4);color:var(--dsw-alias-label-secondary,#6b7280);vertical-align:middle}',
      '.orrt-panelWarn{border-color:var(--dsw-alias-state-warn-primary,#b45309);}',
      '.orrt-panelWarnText{font-size:12px;color:var(--dsw-alias-state-warn-primary,#b45309);white-space:pre-wrap;overflow-wrap:anywhere}',
      '.orrt-panelWarnHead{display:flex;align-items:center;gap:6px;justify-content:space-between}',
      '.orrt-panelDismiss{appearance:none;border:0;background:none;color:var(--dsw-alias-brand-primary,#4f6ef7);font:inherit;font-size:11px;cursor:pointer;padding:0}',
      '.orrt-panelSection{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#6b7280);margin:0}',
      '.orrt-noticeWrap{display:flex;flex-direction:column;gap:6px;padding:0 12px 8px;min-width:0}',
      '.orrt-notice{border:1px solid var(--dsw-alias-state-warn-primary,#b45309);border-radius:8px;padding:7px 10px;display:flex;gap:8px;align-items:flex-start;justify-content:space-between;background:var(--dsw-alias-bg-layer-2,#f7f8fa);font-size:12px;line-height:1.5;color:var(--dsw-alias-label-primary,#1f2328);min-width:0}',
      '.orrt-noticeText{min-width:0;overflow-wrap:anywhere}',
      '@media (max-width:640px){.orrt-actions{margin-left:0;width:100%;justify-content:flex-end}}',
    ].join('\n')

    async function requestJson(url, options) {
      const response = await fetch(url, options)
      const text = await response.text()
      let data = {}
      try {
        data = text.length > 0 ? JSON.parse(text) : {}
      } catch {
        data = {}
      }
      if (!response.ok) {
        const message = data !== null && typeof data === 'object' && typeof data.error === 'string'
          ? data.error
          : `HTTP ${response.status}${text.length > 0 ? `: ${text.slice(0, 160)}` : ''}`
        throw new Error(message)
      }
      return data
    }

    function uniqueStrings(values) {
      const seen = new Set()
      const result = []
      for (const value of values) {
        if (typeof value !== 'string') continue
        const trimmed = value.trim()
        if (trimmed.length === 0 || seen.has(trimmed)) continue
        seen.add(trimmed)
        result.push(trimmed)
      }
      return result
    }

    function escapeRegExp(text) {
      return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }

    function globMatches(pattern, value) {
      const source = pattern.split('*').map(escapeRegExp).join('.*')
      return new RegExp(`^${source}$`, 'i').test(value)
    }

    function routeMatches(pattern, route) {
      if (typeof pattern !== 'string' || pattern.trim().length === 0) return true
      const trimmed = pattern.trim()
      if (trimmed.includes('*')) return globMatches(trimmed, route)
      return trimmed.toLowerCase() === route.toLowerCase()
    }

    function modelMatches(pattern, modelId) {
      const trimmed = typeof pattern === 'string' ? pattern.trim() : ''
      if (trimmed.length === 0) return false
      if (trimmed.includes('*')) return globMatches(trimmed, modelId)
      const lowerPattern = trimmed.toLowerCase()
      const lowerModel = modelId.toLowerCase()
      return lowerModel === lowerPattern || lowerModel.startsWith(`${lowerPattern}/`)
    }

    function normalizeRule(raw) {
      const mode = raw !== null && typeof raw === 'object' && raw.mode === 'order' ? 'order' : 'only'
      return {
        _key: newKey(),
        route: raw !== null && typeof raw === 'object' && typeof raw.route === 'string' ? raw.route : '',
        model: raw !== null && typeof raw === 'object' && typeof raw.model === 'string' ? raw.model : '',
        mode,
        providers: raw !== null && typeof raw === 'object' && Array.isArray(raw.providers)
          ? uniqueStrings(raw.providers)
          : [],
        allowFallbacks: raw !== null && typeof raw === 'object' && typeof raw.allowFallbacks === 'boolean'
          ? raw.allowFallbacks
          : mode === 'order',
      }
    }

    function cleanRule(rule) {
      return {
        route: typeof rule.route === 'string' ? rule.route.trim() : '',
        model: typeof rule.model === 'string' ? rule.model.trim() : '',
        mode: rule.mode === 'order' ? 'order' : 'only',
        providers: Array.isArray(rule.providers) ? [...rule.providers] : [],
        allowFallbacks: rule.allowFallbacks === true,
      }
    }

    function snapshotOf(enabled, rules) {
      return JSON.stringify({ enabled, rules: rules.map(cleanRule) })
    }

    function payloadRules(rules) {
      return rules.map((rule) => {
        const clean = cleanRule(rule)
        const out = {
          model: clean.model,
          mode: clean.mode,
          providers: clean.providers,
          allowFallbacks: clean.allowFallbacks,
        }
        if (clean.route.length > 0) out.route = clean.route
        return out
      })
    }

    function BundleConfigView(props) {
      const t = useCallback((key, params) => {
        if (typeof props.t === 'function') return props.t(key, params)
        return fmt(PT[key] !== undefined ? PT[key] : key, params)
      }, [props.t])

      const [phase, setPhase] = useState('loading')
      const [loadError, setLoadError] = useState('')
      const [enabled, setEnabled] = useState(true)
      const [rules, setRules] = useState([])
      const [routes, setRoutes] = useState([])
      const [activeRoutes, setActiveRoutes] = useState([])
      const [observations, setObservations] = useState([])
      const [defaultSelection, setDefaultSelection] = useState(null)
      const [canSave, setCanSave] = useState(false)
      const [savedKey, setSavedKey] = useState('')
      const [savedSnapshot, setSavedSnapshot] = useState(null)
      const [saving, setSaving] = useState(false)
      const [status, setStatus] = useState({ kind: 'idle' })
      const [catalogs, setCatalogs] = useState({})
      const [customSlugs, setCustomSlugs] = useState({})
      const requested = useRef(new Set())
      const catalogsRef = useRef({})
      catalogsRef.current = catalogs

      const applyServerState = useCallback((data) => {
        const nextEnabled = data !== null && typeof data === 'object' && data.enabled === false ? false : true
        const nextRules = data !== null && typeof data === 'object' && Array.isArray(data.rules)
          ? data.rules.map(normalizeRule)
          : []
        setEnabled(nextEnabled)
        setRules(nextRules)
        setRoutes(data !== null && typeof data === 'object' && Array.isArray(data.routes) ? data.routes : [])
        setActiveRoutes(data !== null && typeof data === 'object' && Array.isArray(data.activeRoutes) ? data.activeRoutes : [])
        setObservations(data !== null && typeof data === 'object' && Array.isArray(data.observations) ? data.observations : [])
        setDefaultSelection(data !== null && typeof data === 'object' && data.defaultSelection !== null && typeof data.defaultSelection === 'object'
          ? data.defaultSelection
          : null)
        setCanSave(data !== null && typeof data === 'object' && data.canSave !== false)
        setSavedSnapshot({ enabled: nextEnabled, rules: nextRules.map(cleanRule) })
        setSavedKey(snapshotOf(nextEnabled, nextRules))
      }, [])

      const load = useCallback(async () => {
        setPhase('loading')
        setLoadError('')
        try {
          const data = await requestJson(API_STATE)
          applyServerState(data)
          setPhase('ready')
        } catch (error) {
          setLoadError(error instanceof Error ? error.message : String(error))
          setPhase('error')
        }
      }, [applyServerState])

      useEffect(() => {
        void load()
      }, [load])

      // Refresh only the observations so polling never discards unsaved edits.
      useEffect(() => {
        if (phase !== 'ready') return undefined
        let cancelled = false
        const poll = async () => {
          try {
            const data = await requestJson(API_STATE)
            if (cancelled) return
            if (data !== null && typeof data === 'object' && Array.isArray(data.observations)) {
              setObservations(data.observations)
            }
            if (data !== null && typeof data === 'object' && Array.isArray(data.activeRoutes)) {
              setActiveRoutes(data.activeRoutes)
            }
          } catch {
            // Keep the last observations; the next poll retries.
          }
        }
        const timer = setInterval(() => { void poll() }, 4000)
        return () => {
          cancelled = true
          clearInterval(timer)
        }
      }, [phase])

      const knownModels = useMemo(() => {
        const set = new Set()
        for (const route of routes) {
          if (!route || !Array.isArray(route.models)) continue
          for (const model of route.models) {
            if (model && typeof model.id === 'string') set.add(model.id)
          }
        }
        return set
      }, [routes])

      const knownModelsKey = useMemo(() => [...knownModels].sort().join('\n'), [knownModels])
      const fetchedModelsKey = useMemo(
        () => rules.map((rule) => rule.model.trim()).filter((model) => knownModels.has(model)).join('\n'),
        [rules, knownModels],
      )
      const ruleMatches = useMemo(() => {
        const counts = rules.map(() => 0)
        for (const route of routes) {
          if (!route || typeof route.provider !== 'string' || !Array.isArray(route.models)) continue
          for (const model of route.models) {
            if (!model || typeof model.id !== 'string') continue
            const index = rules.findIndex((rule) =>
              routeMatches(rule.route, route.provider) && modelMatches(rule.model, model.id))
            if (index >= 0) counts[index] += 1
          }
        }
        return counts
      }, [rules, routes])

      const ensureProviders = useCallback(async (rawModel, force = false) => {
        const model = typeof rawModel === 'string' ? rawModel.trim() : ''
        if (model.length === 0 || !model.includes('/') || model.includes('*')) return
        const existing = catalogsRef.current[model]
        if (existing?.loading) return
        if (!force && (requested.current.has(model) || Array.isArray(existing?.providers))) return
        requested.current.add(model)
        setCatalogs((prev) => ({ ...prev, [model]: { ...(prev[model] ?? {}), loading: true, error: '' } }))
        try {
          const data = await requestJson(`${API_PROVIDERS}?model=${encodeURIComponent(model)}`)
          const providers = Array.isArray(data.providers)
            ? data.providers.filter((provider) => provider !== null && typeof provider === 'object'
              && typeof provider.slug === 'string').map((provider) => ({
                slug: provider.slug,
                name: typeof provider.name === 'string' && provider.name.length > 0 ? provider.name : provider.slug,
              }))
            : []
          setCatalogs((prev) => ({ ...prev, [model]: { loading: false, error: '', providers } }))
        } catch (error) {
          setCatalogs((prev) => ({
            ...prev,
            [model]: { loading: false, error: error instanceof Error ? error.message : String(error), providers: prev[model]?.providers },
          }))
        }
      }, [])

      useEffect(() => {
        const models = fetchedModelsKey.split('\n').filter(Boolean)
        for (const model of models) void ensureProviders(model)
      }, [fetchedModelsKey, knownModelsKey, ensureProviders])

      const dirty = phase === 'ready' && snapshotOf(enabled, rules) !== savedKey
      const hasEmptyModel = rules.some((rule) => rule.model.trim().length === 0)
      const savingBlocked = !canSave || saving || hasEmptyModel || !dirty

      const touch = () => {
        if (status.kind !== 'idle') setStatus({ kind: 'idle' })
      }

      const updateRule = (index, patch) => {
        setRules((prev) => prev.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)))
        touch()
      }

      const removeRule = (index) => {
        setRules((prev) => prev.filter((_rule, i) => i !== index))
        touch()
      }

      const addRule = () => {
        if (routes.length === 0 || !canSave) return
        const preferredRoute = defaultSelection !== null && typeof defaultSelection.provider === 'string'
          ? routes.find((route) => route.provider === defaultSelection.provider)
          : undefined
        const chosenRoute = preferredRoute ?? routes[0]
        const preferredModel = defaultSelection !== null && typeof defaultSelection.model === 'string'
          && chosenRoute.models.some((model) => model.id === defaultSelection.model)
          ? defaultSelection.model
          : (chosenRoute.models[0]?.id ?? '')
        setRules((prev) => [...prev, {
          _key: newKey(),
          route: chosenRoute.provider,
          model: preferredModel,
          mode: 'only',
          providers: [],
          allowFallbacks: false,
        }])
        touch()
      }

      const addProvider = (index, rawSlug) => {
        const slug = typeof rawSlug === 'string' ? rawSlug.trim() : ''
        if (slug.length === 0) return
        if (!SLUG_RE.test(slug)) {
          setStatus({ kind: 'error', key: 'invalidSlug', params: { slug } })
          return
        }
        const current = rules[index]
        if (current === undefined) return
        if (current.providers.includes(slug)) {
          setStatus({ kind: 'info', key: 'providerAlready' })
          return
        }
        updateRule(index, { providers: [...current.providers, slug] })
      }

      const removeProvider = (index, slug) => {
        const current = rules[index]
        if (current === undefined) return
        updateRule(index, { providers: current.providers.filter((entry) => entry !== slug) })
      }

      const moveProvider = (index, providerIndex, direction) => {
        const current = rules[index]
        if (current === undefined) return
        const target = providerIndex + direction
        if (target < 0 || target >= current.providers.length) return
        const providers = [...current.providers]
        const [moved] = providers.splice(providerIndex, 1)
        providers.splice(target, 0, moved)
        updateRule(index, { providers })
      }

      const save = async () => {
        if (savingBlocked) return
        setSaving(true)
        setStatus({ kind: 'idle' })
        try {
          const data = await requestJson(API_STATE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ enabled, rules: payloadRules(rules) }),
          })
          applyServerState(data)
          setStatus({ kind: 'ok', key: 'saved' })
        } catch (error) {
          setStatus({ kind: 'error', key: 'saveFailed', params: { message: error instanceof Error ? error.message : String(error) } })
        } finally {
          setSaving(false)
        }
      }

      const discard = () => {
        if (savedSnapshot === null) return
        setEnabled(savedSnapshot.enabled)
        setRules(savedSnapshot.rules.map(normalizeRule))
        setStatus({ kind: 'idle' })
      }

      if (props.view === 'summary') return t('summary')

      if (phase === 'loading') {
        return h('div', { className: 'orrt-form' },
          h('p', { className: 'orrt-hint' }, t('loading')))
      }

      if (phase === 'error') {
        return h('div', { className: 'orrt-form' },
          h('p', { className: 'orrt-hint orrt-warn', role: 'alert' }, t('loadFailed', { message: loadError })),
          h('button', { type: 'button', className: 'orrt-retry', onClick: () => { void load() } }, t('retry')))
      }

      const statusText = () => {
        if (hasEmptyModel) return { text: t('modelRequired'), className: 'error' }
        if (status.kind === 'ok' || status.kind === 'error' || status.kind === 'info') {
          return { text: t(status.key, status.params), className: status.kind === 'ok' ? 'ok' : status.kind === 'error' ? 'error' : '' }
        }
        if (dirty) return { text: t('unsaved'), className: '' }
        return null
      }
      const statusInfo = statusText()

      const renderObservation = (observation, index) => {
        const provider = typeof observation.provider === 'string' && observation.provider.length > 0
          ? observation.provider
          : null
        const preference = observation.preference !== null && typeof observation.preference === 'object'
          ? observation.preference
          : null
        const preferenceSlugs = preference === null
          ? []
          : (Array.isArray(preference.only) ? preference.only : Array.isArray(preference.order) ? preference.order : [])
        const time = Number.isFinite(observation.observedAt)
          ? new Date(observation.observedAt).toLocaleTimeString()
          : ''
        return h('div', { key: `${observation.route}\u0000${observation.model}\u0000${index}`, className: 'orrt-obsItem' },
          h('div', { className: 'orrt-obsHead' },
            h('span', { className: 'orrt-obsProvider' },
              provider !== null ? `${t('observedServedBy')}: ${provider}` : t('observedUnknown')),
            Number.isFinite(observation.attempt) && observation.attempt > 1
              ? h('span', { className: 'orrt-badge' }, t('observedAttempt', { n: observation.attempt }))
              : null,
            time.length > 0
              ? h('span', { className: 'orrt-hint' }, t('observedAt', { time }))
              : null),
          h('div', { className: 'orrt-obsMeta' },
            h('span', null, `${t('observedRoute')}: `, h('code', null, String(observation.route ?? ''))),
            h('span', null, `${t('observedModel')}: `, h('code', null, String(observation.model ?? ''))),
            typeof observation.providerModel === 'string' && observation.providerModel.length > 0
              ? h('span', null, `${t('observedProviderModel')}: `, h('code', null, observation.providerModel))
              : null),
          preferenceSlugs.length > 0 || preference !== null
            ? h('div', { className: 'orrt-obsMeta' },
              h('span', null, `${t('observedPreference')}: `,
                h('code', null, preferenceSlugs.join(', ') || 'default')),
              preference !== null && typeof preference.allow_fallbacks === 'boolean'
                ? h('span', null, preference.allow_fallbacks ? t('observedFallbacksAllowed') : t('observedNoFallbacks'))
                : null)
            : null,
          Number.isFinite(observation.attemptCount) && observation.attemptCount > 1
            ? h('div', { className: 'orrt-obsMeta' },
              h('span', null, t('observedFallbacks', { n: observation.attemptCount })))
            : null,
          typeof observation.summary === 'string' && observation.summary.length > 0
            ? h('div', { className: 'orrt-obsMeta' },
              h('code', null, observation.summary))
            : null)
      }

      const renderRule = (rule, index) => {
        const ruleModels = defaultSelection !== null && typeof defaultSelection.model === 'string'
          && defaultSelection.model === rule.model.trim()
        const isDefault = ruleModels
        const modelOptions = []
        const seenModels = new Set()
        for (const route of routes) {
          if (!route || !Array.isArray(route.models)) continue
          if (rule.route.length > 0 && route.provider !== rule.route) continue
          for (const model of route.models) {
            if (!model || typeof model.id !== 'string' || seenModels.has(model.id)) continue
            seenModels.add(model.id)
            modelOptions.push(model)
          }
        }
        const routeOptions = routes.filter((route) => route && typeof route.provider === 'string')
        if (rule.route.length > 0 && !routeOptions.some((route) => route.provider === rule.route)) {
          routeOptions.push({ provider: rule.route, displayName: rule.route, models: [] })
        }
        const modelId = rule.model.trim()
        const known = knownModels.has(modelId)
        const catalog = known ? catalogs[modelId] : undefined
        const catalogProviders = catalog !== undefined && Array.isArray(catalog.providers) ? catalog.providers : null
        const providerName = (slug) => {
          if (catalogProviders === null) return null
          const hit = catalogProviders.find((provider) => provider.slug === slug)
          if (hit === undefined) return null
          return hit.name !== hit.slug ? hit.name : null
        }
        const listId = `orrt-models-${rule._key}`
        const selectedProviders = rule.providers
        const customSlug = customSlugs[rule._key] ?? ''
        const isOrder = rule.mode === 'order'
        const noMatch = typeof ruleMatches[index] === 'number' && ruleMatches[index] === 0

        const chips = selectedProviders.map((slug, providerIndex) => {
          const name = providerName(slug)
          return h('span', { key: slug, className: 'orrt-chip' },
            name !== null ? h('span', { className: 'orrt-chipName' }, name) : null,
            h('code', { className: 'orrt-chipSlug' }, slug),
            isOrder ? h('button', {
              type: 'button', className: 'orrt-chipBtn', 'aria-label': `${t('moveUp')}: ${name ?? slug}`,
              disabled: providerIndex === 0, onClick: () => moveProvider(index, providerIndex, -1),
            }, '↑') : null,
            isOrder ? h('button', {
              type: 'button', className: 'orrt-chipBtn', 'aria-label': `${t('moveDown')}: ${name ?? slug}`,
              disabled: providerIndex === selectedProviders.length - 1, onClick: () => moveProvider(index, providerIndex, 1),
            }, '↓') : null,
            h('button', {
              type: 'button', className: 'orrt-chipBtn orrt-chipRemove',
              'aria-label': `${t('remove')}: ${name ?? slug}`,
              onClick: () => removeProvider(index, slug),
            }, '×'))
        })

        return h('div', { key: rule._key, className: 'orrt-rule' },
          h('div', { className: 'orrt-ruleHead' },
            h('span', { className: 'orrt-ruleTitle' }, t('ruleN', { n: index + 1 })),
            isDefault ? h('span', { className: 'orrt-badge' }, t('defaultBadge')) : null,
            h('button', {
              type: 'button', className: 'orrt-ruleRemove',
              'aria-label': `${t('removeRule')} ${index + 1}`,
              onClick: () => removeRule(index),
            }, t('removeRule'))),
          h('div', { className: 'orrt-grid' },
            h('label', { className: 'orrt-subfield' },
              h('span', null, t('route')),
              h('select', {
                className: 'orrt-select',
                value: rule.route,
                'aria-label': `${t('route')} — ${t('ruleN', { n: index + 1 })}`,
                onChange: (event) => updateRule(index, { route: event.target.value }),
              },
              h('option', { value: '' }, t('routeAny')),
              routeOptions.map((route) => h('option', { key: route.provider, value: route.provider },
                route.displayName !== undefined && route.displayName !== route.provider
                  ? `${route.displayName} (${route.provider})`
                  : route.provider)))),
            h('label', { className: 'orrt-subfield' },
              h('span', null, t('model')),
              h('input', {
                className: 'orrt-input', type: 'text', list: listId, value: rule.model,
                placeholder: t('modelPlaceholder'), spellCheck: false, autoComplete: 'off',
                'aria-invalid': rule.model.trim().length === 0 ? 'true' : undefined,
                'aria-label': `${t('model')} — ${t('ruleN', { n: index + 1 })}`,
                onChange: (event) => updateRule(index, { model: event.target.value }),
              }),
              h('datalist', { id: listId }, modelOptions.map((model) =>
                h('option', { key: model.id, value: model.id }, model.name)))),
            h('label', { className: 'orrt-subfield' },
              h('span', null, t('mode')),
              h('select', {
                className: 'orrt-select',
                value: rule.mode,
                'aria-label': `${t('mode')} — ${t('ruleN', { n: index + 1 })}`,
                onChange: (event) => {
                  const mode = event.target.value === 'order' ? 'order' : 'only'
                  updateRule(index, { mode, allowFallbacks: mode === 'order' })
                },
              },
              h('option', { value: 'only' }, t('modeOnly')),
              h('option', { value: 'order' }, t('modeOrder'))))),
          noMatch
            ? h('span', { className: 'orrt-hint orrt-warn', role: 'status' }, t('ruleNoMatch'))
            : null,
          h('p', { className: 'orrt-hint' }, isOrder ? t('modeOrderHint') : t('modeOnlyHint')),
          h('label', { className: 'orrt-checkRow' },
            h('input', {
              type: 'checkbox', checked: rule.allowFallbacks === true,
              onChange: (event) => updateRule(index, { allowFallbacks: event.target.checked }),
            }),
            h('span', null, isOrder ? t('fallbackOrder') : t('fallbackOnly'))),
          rule.allowFallbacks === true
            ? h('span', { className: 'orrt-hint' }, t('fallbackNotice'))
            : null,
          h('div', { className: 'orrt-providersBox' },
            h('div', { className: 'orrt-providersHead' },
              h('span', { className: 'orrt-label' }, t('providers')),
              known ? h('button', {
                type: 'button', className: 'orrt-linkBtn',
                disabled: catalog !== undefined && catalog.loading === true,
                onClick: () => { void ensureProviders(modelId, true) },
              }, catalog !== undefined && Array.isArray(catalog.providers) && catalog.providers.length > 0
                ? t('refreshProviders')
                : t('loadProviders')) : null),
            selectedProviders.length > 0
              ? h('div', { className: 'orrt-chips' }, chips)
              : h('span', { className: 'orrt-hint' }, t('providersNone')),
            catalog !== undefined && catalog.loading === true
              ? h('span', { className: 'orrt-hint' }, t('providersLoading'))
              : null,
            catalog !== undefined && catalog.loading !== true && catalog.error
              ? h('span', { className: 'orrt-hint orrt-warn', role: 'alert' }, t('providersError', { message: catalog.error }))
              : null,
            catalog !== undefined && catalog.loading !== true && !catalog.error && Array.isArray(catalog.providers)
              ? h('span', { className: 'orrt-hint' },
                catalog.providers.length > 0
                  ? t('providersLoaded', { n: catalog.providers.length })
                  : t('providersEmpty'))
              : null,
            !known ? h('span', { className: 'orrt-hint' }, t('notKnownModel')) : null,
            h('span', { className: 'orrt-hint' }, t('providersHint')),
            h('span', { className: 'orrt-hint' }, t('addProviderHint')),
            h('div', { className: 'orrt-providerActions' },
              catalogProviders !== null && catalogProviders.length > 0
                ? h('select', {
                  className: 'orrt-select', value: '',
                  'aria-label': `${t('chooseProvider')} — ${t('ruleN', { n: index + 1 })}`,
                  onChange: (event) => {
                    if (event.target.value.length > 0) addProvider(index, event.target.value)
                  },
                },
                h('option', { value: '' }, t('chooseProvider')),
                catalogProviders.map((provider) => h('option', { key: provider.slug, value: provider.slug },
                  provider.name !== provider.slug ? `${provider.name} (${provider.slug})` : provider.slug)))
                : null,
              h('div', { className: 'orrt-customRow' },
                h('input', {
                  className: 'orrt-input', type: 'text', value: customSlug,
                  placeholder: t('customSlugPlaceholder'), spellCheck: false, autoComplete: 'off',
                  'aria-label': `${t('customSlug')} — ${t('ruleN', { n: index + 1 })}`,
                  onChange: (event) => setCustomSlugs((prev) => ({ ...prev, [rule._key]: event.target.value })),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      addProvider(index, customSlug)
                      setCustomSlugs((prev) => ({ ...prev, [rule._key]: '' }))
                    }
                  },
                }),
                h('button', {
                  type: 'button', className: 'orrt-addBtn',
                  'aria-label': `${t('addProvider')} — ${t('ruleN', { n: index + 1 })}`,
                  disabled: customSlug.trim().length === 0,
                  onClick: () => {
                    addProvider(index, customSlug)
                    setCustomSlugs((prev) => ({ ...prev, [rule._key]: '' }))
                  },
                }, t('add'))))),
        )
      }

      return h('div', { className: 'orrt-form' },
        h('div', { className: 'orrt-field' },
          h('div', { className: 'orrt-switchRow' },
            h('button', {
              type: 'button', role: 'switch', className: enabled ? 'orrt-switch orrt-switchOn' : 'orrt-switch',
              'aria-checked': enabled, 'aria-label': t('enable'), disabled: !canSave,
              onClick: () => { setEnabled((value) => !value); touch() },
            }, h('span', { className: 'orrt-switchKnob' })),
            h('span', { className: 'orrt-label' }, t('enable'))),
          h('span', { className: 'orrt-hint' }, t('enableHint'))),
        routes.length === 0
          ? h('div', { className: 'orrt-field' },
            h('p', { className: 'orrt-hint orrt-warn', role: 'status' }, t('routesEmpty')))
          : null,
        h('div', { className: 'orrt-field' },
          h('span', { className: 'orrt-label' }, t('observed')),
          h('span', { className: 'orrt-hint' }, t('observedHint')),
          observations.length > 0
            ? h('div', { className: 'orrt-obsList' }, observations.map(renderObservation))
            : h('span', { className: 'orrt-hint' }, t('observedEmpty'))),
        !canSave
          ? h('div', { className: 'orrt-field' },
            h('p', { className: 'orrt-hint orrt-warn', role: 'status' }, t('canSaveFalse')))
          : null,
        h('div', { className: 'orrt-field' },
          h('span', { className: 'orrt-label' }, t('rules')),
          h('span', { className: 'orrt-hint' }, t('rulesHint')),
          activeRoutes.length > 0
            ? h('span', { className: 'orrt-hint orrt-ok', role: 'status' }, t('activeInfo', { routes: activeRoutes.join(', ') }))
            : null,
          rules.length === 0
            ? h('span', { className: 'orrt-hint' }, t('noRulesHint'))
            : h('div', { className: 'orrt-ruleList' }, rules.map(renderRule)),
          h('div', { className: 'orrt-ruleAdd' },
            h('button', {
              type: 'button', className: 'orrt-addRule', onClick: addRule,
              disabled: routes.length === 0 || !canSave,
            }, `+ ${t('addRule')}`))),
        h('div', { className: 'orrt-footer' },
          h('div', { className: 'orrt-statusWrap' },
            statusInfo !== null
              ? h('span', { className: `orrt-status ${statusInfo.className}`, role: 'status' }, statusInfo.text)
              : null),
          h('div', { className: 'orrt-actions' },
            h('button', {
              type: 'button', className: 'orrt-discard', onClick: discard,
              disabled: !dirty || saving,
            }, t('discard')),
            h('button', {
              type: 'button', className: 'orrt-save', onClick: () => { void save() },
              disabled: savingBlocked, title: hasEmptyModel ? t('modelRequired') : undefined,
            }, saving ? t('saving') : t('save')))))
    }

    function useTelemetry(sessionId) {
      const [data, setData] = useState({ phase: 'loading', value: null, error: '' })
      useEffect(() => {
        let cancelled = false
        const load = async () => {
          try {
            const query = typeof sessionId === 'string' && sessionId.length > 0
              ? `?session=${encodeURIComponent(sessionId)}` : ''
            const value = await requestJson(`${API_STATE}${query}`)
            if (!cancelled) setData({ phase: 'ready', value, error: '' })
          } catch (error) {
            if (!cancelled) {
              setData((prev) => ({
                phase: prev.value !== null ? 'ready' : 'error',
                value: prev.value,
                error: error instanceof Error ? error.message : String(error),
              }))
            }
          }
        }
        void load()
        const timer = setInterval(() => { void load() }, 2500)
        return () => {
          cancelled = true
          clearInterval(timer)
        }
      }, [sessionId])
      return data
    }

    function fmtUsd(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return null
      if (value === 0) return '$0'
      if (Math.abs(value) < 0.0001) return `$${value.toExponential(3)}`
      return `$${value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`
    }

    function fmtMs(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return null
      if (value < 1000) return `${Math.round(value)} ms`
      return `${(value / 1000).toFixed(2)} s`
    }

    function pct(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return null
      return `${(value * 100).toFixed(1)}%`
    }

    function fmtInt(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      return Math.round(value).toLocaleString()
    }

    function Row(key, value, extra) {
      return h('div', { className: 'orrt-panelRow' },
        h('span', { className: 'orrt-panelKey' }, key),
        h('span', { className: 'orrt-panelVal' }, value, extra ?? null))
    }

    function TotalsCard(label, totals, t) {
      const safe = totals !== null && typeof totals === 'object' ? totals : null
      const ratio = safe !== null && safe.cacheReadTokens + safe.inputTokens + safe.cacheWriteTokens > 0
        ? safe.cacheReadTokens / (safe.cacheReadTokens + safe.inputTokens + safe.cacheWriteTokens) : null
      return h('div', { className: 'orrt-panelCard', key: label },
        h('span', { className: 'orrt-panelSection' }, `${label} — ${t('panelTokensSpent')}`),
        Row(t('panelTokens'), `${fmtInt(safe?.inputTokens)} in + ${fmtInt(safe?.outputTokens)} out`),
        Row(t('panelCacheRead'), fmtInt(safe?.cacheReadTokens)),
        Row(t('panelCacheWrite'), fmtInt(safe?.cacheWriteTokens)),
        Row(t('panelCache'), pct(ratio) ?? '—'),
        Row(t('panelCost'), safe === null ? '—'
          : `${t('panelActual')}: ${fmtUsd(safe.actualUsd) ?? '—'}${safe.actualMissing > 0 ? ` (${safe.actualMissing} ${t('panelActualMissing')})` : ''} · ${t('panelEstimated')}: ${fmtUsd(safe.estimatedUsd) ?? '—'}${safe.estimatedMissing > 0 ? ` (${safe.estimatedMissing} ${t('panelEstimatedMissing')})` : ''}`),
        Row('Requests', fmtInt(safe?.attempts)))
    }

    function RoutingPanel(props) {
      const t = useCallback((key, params) => {
        if (typeof props.t === 'function') return props.t(key, params)
        return fmt(PT[key] !== undefined ? PT[key] : key, params)
      }, [props.t])
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const { phase, value, error } = useTelemetry(sessionId)
      const [dismissedAt, setDismissedAt] = useState(null)
      if (value === null) {
        return h('div', { className: 'orrt-panel' },
          h('p', { className: 'orrt-panelHint' }, phase === 'error' ? t('panelError', { message: error }) : t('panelLoading')))
      }
      const telemetry = value.telemetry ?? null
      const last = telemetry?.last ?? null
      const breakers = Array.isArray(value.breakers) ? value.breakers : []
      const warnings = Array.isArray(telemetry?.warnings) ? telemetry.warnings : []
      const enabled = value.enabled !== false
      const safeMode = value.safeMode ?? null
      if (value.sidebar === false) return null
      const visibleWarnings = warnings.filter((entry) => entry?.at !== dismissedAt)
      return h('div', { className: 'orrt-panel' },
        h('div', { className: 'orrt-panelHead' },
          h('div', null,
            h('h2', { className: 'orrt-panelTitle' }, t('panelTitle')),
            h('p', { className: 'orrt-panelHint' }, t('panelSubtitle')))),
        !enabled ? h('p', { className: 'orrt-panelHint orrt-warn' }, t('panelDisabled')) : null,
        safeMode !== null && safeMode.active === true
          ? h('p', { className: 'orrt-panelHint orrt-warn' }, t('panelSafeMode', {
            n: Math.max(1, Math.ceil((safeMode.retryAfterMs ?? 0) / 60000)),
            message: String(safeMode.reason ?? ''),
          }))
          : null,
        last === null
          ? h('p', { className: 'orrt-panelHint' }, t('panelNoData'))
          : h('div', { className: 'orrt-panelCard' },
            h('div', { className: 'orrt-panelHead' },
              h('span', { className: 'orrt-panelSection' }, t('panelEffective')),
              last.fallback ? h('span', { className: 'orrt-panelTag' }, t('panelFallback')) : null,
              last.cacheWarm ? h('span', { className: 'orrt-panelTag' }, t('panelWarm')) : h('span', { className: 'orrt-panelTag' }, t('panelCold'))),
            h('div', { className: 'orrt-panelVal' },
              last.effectiveProvider !== null && last.effectiveProvider !== undefined
                ? h('code', null, String(last.effectiveProvider))
                : t('panelProviderMissing')),
            typeof last.effectiveProvider === 'string'
              ? h('span', { className: 'orrt-panelHint' }, t('panelProviderSource', { source: last.effectiveProviderSource }))
              : null,
            Row(t('panelRequested'), h('code', null, String(last.requestedProvider ?? '—'))),
            Row(t('panelFallback'), last.fallback ? `${t('panelYes')}${last.fallbackReason ? ` — ${last.fallbackReason}` : ''}` : t('panelNo')),
            Row('Model', h('code', null, String(last.model ?? '—'))),
            Row(t('panelStatus'), String(last.status ?? '—')),
            Row(t('panelTokens'), `${fmtInt(last.tokens?.inputTokens)} + ${fmtInt(last.tokens?.outputTokens)}`),
            Row(t('panelCacheRead'), fmtInt(last.tokens?.cacheReadTokens)),
            Row(t('panelCacheWrite'), fmtInt(last.tokens?.cacheWriteTokens)),
            Row(t('panelCache'), pct(last.cacheHitRatio) ?? '—'),
            Row(t('panelTtft'), fmtMs(last.ttftMs) ?? '—'),
            Row(t('panelTokSec'), typeof last.tokPerSec === 'number' ? `${last.tokPerSec.toFixed(1)} tok/s` : '—'),
            Row(t('panelLatency'), fmtMs(last.latencyMs) ?? '—'),
            Row(t('panelActual'), fmtUsd(last.costActualUsd) ?? t('panelActualMissing')),
            Row(t('panelEstimated'), fmtUsd(last.costEstimateUsd) ?? t('panelEstimatedMissing')),
            Number.isFinite(last.attemptIndex) && last.attemptIndex > 0
              ? h('span', { className: 'orrt-panelHint' }, t('panelAttempts', { n: last.attemptIndex + 1 })) : null,
            h('p', { className: 'orrt-panelHint' }, t('panelLocalNote'))),
        telemetry !== null ? TotalsCard(t('panelTurn'), telemetry.turn, t) : null,
        telemetry !== null ? TotalsCard(t('panelSession'), telemetry.session, t) : null,
        h('p', { className: 'orrt-panelHint' }, t('panelCostNote')),
        h('div', { className: 'orrt-panelCard' },
          h('span', { className: 'orrt-panelSection' }, t('panelBreakers')),
          breakers.length === 0
            ? h('span', { className: 'orrt-panelHint' }, t('panelBreakersEmpty'))
            : breakers.map((entry) => h('div', { key: String(entry.key), className: 'orrt-panelRow' },
              h('span', { className: 'orrt-panelKey' }, String(entry.key).split('\u0000').slice(-1)[0]),
              h('span', { className: 'orrt-panelVal' }, t('panelBreakerRemaining', { n: Math.ceil((entry.remainingMs ?? 0) / 1000), reason: String(entry.lastReason ?? '') }))))),
        h('div', { className: 'orrt-panelCard' },
          h('span', { className: 'orrt-panelSection' }, t('panelWarnings')),
          visibleWarnings.length === 0
            ? h('span', { className: 'orrt-panelHint' }, t('panelWarningsEmpty'))
            : visibleWarnings.slice(0, 6).map((entry, i) => h('div', { key: `${entry.at}-${i}`, className: 'orrt-panelWarnHead' },
              h('span', { className: 'orrt-panelWarnText' }, String(entry.message ?? entry.kind ?? '')),
              h('button', {
                type: 'button', className: 'orrt-panelDismiss', 'aria-label': t('panelDismiss'),
                onClick: () => setDismissedAt(entry.at),
              }, '×')))),
        h('p', { className: 'orrt-panelHint' }, t('panelLogInfo', { state: value.log?.enabled ? t('panelLogOn') : t('panelLogOff') })),
        h('p', { className: 'orrt-panelHint' }, t('panelUpdated', { time: new Date().toLocaleTimeString() })))
    }

    function SidebarOpenButton(props) {
      const t = useCallback((key, params) => {
        if (typeof props.t === 'function') return props.t(key, params)
        return fmt(PT[key] !== undefined ? PT[key] : key, params)
      }, [props.t])
      const wide = props.wide !== false
      const { value } = useTelemetry(props.sessionId ?? '')
      const open = useCallback(() => {
        if (typeof props.openPanel === 'function') props.openPanel()
      }, [props.openPanel])
      return h('button', {
        ...(value !== null && value.sidebar === false ? { hidden: true } : {}),
        type: 'button', className: 'orrt-sideBtn', onClick: open,
        'aria-label': t('sidebarTooltip'), title: t('sidebarTooltip'),
      },
      h('span', { className: 'orrt-sideBtnGlyph', 'aria-hidden': 'true' }, '⇄'),
      wide ? h('span', { className: 'orrt-sideBtnLabel' }, t('sidebarOpen')) : null)
    }

    function ComposerNotice(props) {
      const t = useCallback((key, params) => {
        if (typeof props.t === 'function') return props.t(key, params)
        return fmt(PT[key] !== undefined ? PT[key] : key, params)
      }, [props.t])
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const { value } = useTelemetry(sessionId)
      const [dismissed, setDismissed] = useState(null)
      if (value !== null && value.sidebar === false) return null
      const warnings = Array.isArray(value?.telemetry?.warnings) ? value.telemetry.warnings : []
      const latest = warnings[0]
      if (latest === undefined || dismissed === latest.at) return null
      return h('div', { className: 'orrt-noticeWrap' },
        h('div', { className: 'orrt-notice', role: 'status' },
          h('div', { className: 'orrt-noticeText' },
            h('strong', null, `${t('noticeTitle')}: `), String(latest.message ?? latest.kind ?? '')),
          h('button', {
            type: 'button', className: 'orrt-panelDismiss', 'aria-label': t('noticeDismiss'),
            onClick: () => setDismissed(latest.at),
          }, '×')))
    }

    return {
      name: 'openrouter-routing',
      apply(ctx) {
        ctx.inject(['slots'], () => {
          const slots = ctx.get('slots')
          if (slots === undefined) return
          if (typeof document !== 'undefined' && document.head !== null) {
            const style = document.createElement('style')
            style.id = 'orrt-style'
            style.textContent = css
            document.head.appendChild(style)
            ctx.effect(() => () => { style.remove() }, 'openrouter-routing: styles')
          }
          let dictionaries = false
          const register = () => {
            const locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined
            if (!dictionaries && locale !== undefined && typeof locale.register === 'function') {
              dictionaries = true
              ctx.effect(() => locale.register(NS, { zh: ZH, en: EN, pt: PT }), 'openrouter-routing: dictionaries')
            }
            const meta = { name: 'plugins.bundle.config', key: PACKAGE_NAME }
            if (locale !== undefined) meta.locale = NS
            return meta
          }
          slots.inject('plugins.bundle.config', () => slots.register(
            register(),
            (props) => h(BundleConfigView, props ?? {}),
          ))

          // Right-sidebar telemetry panel. The `sidebar` config toggle hides
          // these entries at render time; the configuration page and host
          // routes stay usable either way.
          ctx.effect(() => slots.inject('sidebar.right.pane.tab', () => slots.register(
            { name: 'sidebar.right.pane.tab', key: PACKAGE_NAME, locale: NS },
            (props) => h(RoutingPanel, props ?? {}),
          )), 'openrouter-routing: sidebar panel')

          const openPanel = () => {
            try {
              const sidebarRight = typeof ctx.get === 'function' ? ctx.get('sidebarRight') : undefined
              if (sidebarRight !== undefined && typeof sidebarRight.openTab === 'function') {
                sidebarRight.openTab('openrouter-routing')
              }
            } catch { /* ignore */ }
          }
          ctx.effect(() => slots.inject('sidebar.footer.action', () => slots.register({
            name: 'sidebar.footer.action', id: 'openrouter-routing', order: 90, locale: NS,
            inject: () => ({ openPanel }),
          }, (props) => h(SidebarOpenButton, props ?? {}))), 'openrouter-routing: sidebar footer button')

          ctx.effect(() => slots.inject('conversation.composer.dock', () => slots.register({
            name: 'conversation.composer.dock', id: 'openrouter-routing-notice', order: 50, locale: NS,
          }, (props) => h(ComposerNotice, props ?? {}))), 'openrouter-routing: composer notice')
        })
        // Tab type must be registered against the sidebar service when present.
        ctx.inject(['sidebarRightTabs'], (tabCtx) => {
          const tabs = tabCtx.get('sidebarRightTabs')
          if (tabs === undefined || typeof tabs.register !== 'function') return
          tabCtx.effect(() => tabs.register({
            id: PACKAGE_NAME,
            kind: 'openrouter-routing',
            title: () => 'OpenRouter',
          }), 'openrouter-routing: sidebar tab type')
        })
      },
    }
  },
})
