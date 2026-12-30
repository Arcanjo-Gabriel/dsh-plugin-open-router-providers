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
    const API_RECOVERY = '/api/openrouter-routing/recovery'
    const API_HEALTH = '/api/openrouter-routing/health'
    const RECOVERY_DURATIONS_MS = [600000, 1800000, 3600000]
    const DEFAULT_RECOVERY_MS = 600000
    const NS = 'openrouter-routing'
    const PACKAGE_NAME = 'dsh-openrouter-routing'
    const DIAGNOSTICS_ID = PACKAGE_NAME + '-diagnostics'
    const DIAGNOSTICS_KIND = 'openrouter-routing-diagnostics'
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

    // Complete dictionaries for the three interface languages supported by the
    // plugin. Every key exists in all three so switching language never falls
    // back to another language (en is the baseline, pt is European Portuguese).
    const DICTIONARIES = {
      en: {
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
      panelNoData: 'No routed request yet. Send a message with a routed model.',
      panelEffective: 'Effective provider',
      panelRequested: 'Requested provider',
      panelFallback: 'Fallback',
      panelYes: 'yes',
      panelNo: 'no',
      panelNotReported: 'OpenRouter did not report it',
      panelProviderSource: 'Source: OpenRouter API ({source})',
      sourceApi: 'OpenRouter API',
      sourceChunk: 'OpenRouter response',
      sourceMissing: 'not reported',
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
      panelSticky: 'Sticky provider (kept first for 30 min)',
      panelBreakerStreak: '({n} consecutive failures)',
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
      panelStatus: 'Status',
      panelRequests: 'Requests',
      panelModel: 'Model',
      panelInputTokens: 'input',
      panelOutputTokens: 'output',
      defaultPreference: 'default',
      language: 'Interface language',
      languageAuto: 'Automatic (follow DeepSeek Harness)',
      languageHint: 'Applies to the whole plugin: configuration page, sidebar panel, button and notices.',
      languageSaving: 'Saving language…',
      languageSaveFailed: 'Could not save the language: {message}',
      languageNameEn: 'English',
      languageNameFr: 'Français',
      languageNamePt: 'Português (Portugal)',
      warnWriteGuard: 'Large context (~{tokens} est. tokens) has no confirmed warm cache on {slug}; the resend may pay full write cost. Consider compacting/clearing history or using a lighter route for short turns.',
      warnNoOptionNoAvailable: 'No configured provider is available for {model} (all cooling down or unavailable: {providers}).',
      warnNoOptionTried: 'No available provider for {model} after trying the configured list ({providers}). Last error: {error}.',
      warnNoOptionPaidSuffix: 'Trying OpenRouter fallback because paidFallback is enabled.',
      warnNoOptionDisabledSuffix: 'Paid fallback is disabled; no further request was sent.',
      warnPaidFallback: 'All configured providers failed or are cooling down; trying OpenRouter fallback (may use a paid provider).',
      reasonSlowTtft: 'slow first token',
      reasonSlowTokps: 'slow output speed',
      reasonFormat: 'format/tool-call failures',
      reasonError: 'errors',
      reasonRequest: 'request rejected',
      reasonRateLimit: 'rate limited (429)',
      reasonServer: 'server error (5xx)',
      reasonOk: 'OK',
      statusOk: 'OK',
      statusError: 'error',
      statusAborted: 'aborted',
      statusSlowTtft: 'slow first token',
      statusEmpty: 'empty response',
      fallbackReasonRuleAllows: 'rule allows OpenRouter fallbacks',
      fallbackReasonPreviousFailed: 'previous provider failed',
      fallbackReasonCooldownProbe: 'paused provider probe',
      fallbackReasonPaidFallback: 'paid OpenRouter fallback',
      errorInvalidPayload: 'Invalid configuration payload.',
      errorInvalidLanguage: 'Invalid interface language.',
      errorNoEditor: 'The configuration editor is not available in this profile.',
      errorTooLarge: 'The request body is too large.',
      errorRulesNotArray: 'The rules must be a list.',
      errorRuleNotObject: 'Rule {n} must be an object.',
      errorModelRequiredRule: 'Rule {n}: a model is required.',
      errorInvalidProviderSlug: 'Rule {n}: "{slug}" is not a valid OpenRouter provider identifier.',
      errorInvalidModelParam: 'Missing or invalid model parameter.',
      errorCatalogUnavailable: 'The provider catalog is unavailable.',
      errorProvidersLoadFailed: 'Could not load providers from OpenRouter: {detail}',
      errorOpenRouterHttp: 'OpenRouter answered HTTP {status}.',
      errorModelShape: 'The model must look like author/model.',
      errorNoEndpoints: 'OpenRouter did not return endpoints for this model.',
      errorNoProviderCatalog: 'OpenRouter did not return a provider catalog.',
      unknownError: 'unknown',
      recoveryOfferTitle: "None of your configured providers could serve {model}.",
      recoveryOfferCooling: "All configured providers are cooling down or unavailable: {providers}.",
      recoveryOfferFailed: "Provider order for this request: {providers}. Last error: {error}.",
      recoveryChoiceHint: "Choose how the next request should proceed.",
      recoveryScope: "Applies only to {model} on route {route}.",
      recoveryReplacesActive: "Applying a choice below replaces the active temporary mode and restarts its timer.",
      recoveryApplying: "Applying…",
      recoveryDirectUnobserved: "In direct mode the plugin does not intercept these requests, so the telemetry panel can show older values until the period ends.",
      recoveryRetryFirst: "Try again from the first provider",
      recoveryDirect: "Use OpenRouter directly",
      recoveryAllowFallback: "Keep my order, allow fallback",
      recoveryDuration: "Duration for direct/fallback",
      recoveryDirectHint: "OpenRouter may pick any provider; cost and quantization may differ.",
      recoveryFallbackHint: "Tries your list first, then lets OpenRouter pick another provider.",
      recoveryCostWarning: "Direct and fallback modes use providers outside your list during the chosen period; this can change cost and quantization.",
      recoveryActiveDirect: "OpenRouter direct for {model} — {n} min left",
      recoveryActiveFallback: "Your provider order + OpenRouter fallback for {model} — {n} min left",
      recoveryBack: "Back to my providers",
      recoveryRetryDone: "Done. The next request starts from the first configured provider.",
      recoveryChoiceDone: "Done. The temporary routing choice is active.",
      recoveryBackDone: "Done. Your configured provider list is active again.",
      recoveryFailed: "Could not apply this choice: {message}",
      recoveryRetryHint: "Resets the saved provider and cooldowns for this model only.",
      panelRecovery: "Needs your choice",
      panelRecoveryActive: "Temporary routing",
      warnRecovery: "No configured provider for {model} succeeded. Choose how to continue in the recovery options.",
      errorRecoveryInvalid: "Invalid recovery choice.",
      errorRecoveryUnknown: "This recovery choice is no longer available.",
      errorRecoveryDuration: "Invalid recovery duration.",
      fallbackReasonTemporary: "temporary fallback",
      healthTitle: "Provider health (public catalog)",
      healthHint: "Free check: reads OpenRouter's public metadata every 15 minutes. It sends no prompt and uses no tokens. Uptime does not guarantee that the next request will not be rate-limited (429).",
      healthNoData: "No health check yet for the configured models.",
      healthChecking: "Checking…",
      healthCheckNow: "Check now",
      healthCooldown: "Check again in {seconds} s",
      errorHealthCooldown: "Please wait {seconds} s before checking health again.",
      healthUpdated: "Updated at {time}",
      healthNext: "Next automatic check at {time}",
      healthOperational: "Operational",
      healthUnavailable: "Unavailable",
      healthStatusLabel: "Status",
      healthStatusUnknown: "status {status}",
      healthNotListed: "Not listed for this model",
      healthInsufficient: "Insufficient data",
      healthError: "Health check failed: {message}",
      healthModelError: "Could not load health for {model}: {message}",
      health5m: "5 min",
      health30m: "30 min",
      health1d: "24 h",
      healthQuant: "Quantization",
      healthNoProviders: "No configured providers in the rule.",
      healthEndpointsCount: "{n} endpoints",
      healthShowEndpoints: "Show endpoints",
      healthHideEndpoints: "Hide endpoints",
      healthWorstHint: "Worst value across these endpoints",
      healthTrendLabel: "30 min trend",
      healthTrendUp: "recovering",
      healthTrendDown: "falling",
      healthTrendStable: "stable",
      priceChangesTitle: "Catalog price changes",
      priceChangesHint: "Compared with the previous public health check. Prices are USD per 1M tokens. Detection only: routing is not changed.",
      priceNoChanges: "No price change detected since the previous check.",
      priceFieldPrompt: "input",
      priceFieldCompletion: "output",
      priceFieldCacheRead: "cache read",
      priceFieldCacheWrite: "cache write",
      priceChangedNotice: "{n} catalog price change(s) detected since the previous health check. Open the OpenRouter panel for details.",
      diagnosticsTitle: "Routing diagnostics",
      diagnosticsHint: "Breaker cooldowns, warnings, sticky providers and log state. Less frequently needed than usage and recovery.",
      openDiagnosticsTab: "Open diagnostics tab",
      recoveryHealthTitle: "Recent public uptime (last health check)",
      recoveryHealthNoData: "No health data yet for this route and model",
      recoveryHealthLastCheck: "Last check at {time}",
      errorAllProvidersFailed: 'all configured providers failed',
      },
      fr: {
      summary: 'Choisit les fournisseurs en amont d’OpenRouter qui servent chaque modèle.',
      loading: 'Chargement de la configuration…',
      retry: 'Réessayer',
      loadFailed: 'Impossible de charger la configuration : {message}',
      enable: 'Activer le routage',
      enableHint: 'Une fois désactivé, les requêtes conservent le routage OpenRouter par défaut.',
      routesEmpty: 'Aucun modèle OpenRouter chat-completions n’a été trouvé. Configurez-en d’abord un dans Paramètres → Modèles : une route dont l’URL de base pointe vers openrouter.ai, avec au moins un modèle.',
      canSaveFalse: 'Ce profil n’expose pas l’éditeur de configuration ; les modifications ne peuvent donc pas être enregistrées depuis cette page.',
      rules: 'Routage par modèle',
      rulesHint: 'La première règle correspondante décide. Un modèle exact est utilisé directement ; * est un joker. Un préfixe comme « deepseek » couvre cet espace de noms. Les règles ne concernent que les modèles déjà configurés sur une route OpenRouter.',
      model: 'Modèle',
      modelPlaceholder: 'p. ex. deepseek/deepseek-v4.1-flash-1214 ou deepseek/*',
      route: 'Route OpenRouter',
      routeAny: 'N’importe quelle route OpenRouter',
      mode: 'Mode de routage',
      modeOnly: 'Uniquement les fournisseurs choisis',
      modeOrder: 'Préférer dans cet ordre',
      modeOnlyHint: 'Les requêtes ne partent que vers des fournisseurs qui servent le modèle ; si aucun n’est disponible, la requête échoue. D’autres fournisseurs ne peuvent être utilisés que si la case « fournisseurs alternatifs » est cochée.',
      modeOrderHint: 'Essaie les fournisseurs choisis dans l’ordre, puis utilise l’option fournisseurs alternatifs ci-dessous.',
      fallbackOnly: 'Autoriser d’autres fournisseurs si aucun des fournisseurs choisis n’est disponible',
      fallbackOrder: 'Autoriser d’autres fournisseurs après la liste ordonnée',
      fallbackNotice: 'Lorsque les alternatives sont autorisées, OpenRouter peut utiliser un autre fournisseur ; cela ne confirme pas quel fournisseur a servi la requête.',
      providers: 'Fournisseurs en amont',
      providersNone: 'Aucun fournisseur choisi. Ce modèle reste sur le routage OpenRouter par défaut.',
      providersHint: 'Envoyé comme préférences de fournisseur OpenRouter. Choisissez un fournisseur entier (par exemple fireworks) ou un point de terminaison précis (par exemple fireworks/spot/flex) ; le point de terminaison choisi doit servir ce modèle.',
      chooseProvider: 'Choisir un fournisseur…',
      loadProviders: 'Charger les fournisseurs',
      refreshProviders: 'Actualiser les fournisseurs',
      providersLoading: 'Chargement des fournisseurs pour ce modèle…',
      providersLoaded: '{n} point(s) de terminaison de fournisseur disponible(s) pour ce modèle.',
      providersEmpty: 'OpenRouter n’a signalé aucun point de terminaison pour ce modèle.',
      providersError: 'Impossible de charger les fournisseurs : {message}',
      customSlug: 'Identifiant du fournisseur',
      customSlugPlaceholder: 'p. ex. deepinfra',
      add: 'Ajouter',
      addProvider: 'Ajouter un fournisseur',
      addProviderHint: 'Choisissez parmi les points de terminaison qui servent ce modèle ou saisissez un identifiant de routage (par exemple deepinfra ou fireworks/spot/flex).',
      remove: 'Retirer',
      moveUp: 'Monter',
      moveDown: 'Descendre',
      addRule: 'Ajouter une règle',
      removeRule: 'Supprimer la règle',
      save: 'Enregistrer',
      saving: 'Enregistrement…',
      discard: 'Abandonner les modifications',
      saved: 'Enregistré.',
      unsaved: 'Modifications non enregistrées.',
      saveFailed: 'Échec de l’enregistrement : {message}',
      ruleN: 'Règle {n}',
      activeInfo: 'Préférence de fournisseur active pour : {routes}',
      observed: 'Derniers fournisseurs en amont observés',
      observedHint: 'Tirés des métadonnées de routage d’OpenRouter sur les requêtes redirigées par ce greffon. Seules les requêtes depuis le démarrage du greffon sont listées.',
      observedEmpty: 'Aucune requête redirigée observée pour l’instant. Envoyez un message avec un modèle correspondant et cette liste se met à jour automatiquement.',
      observedServedBy: 'Servi par',
      observedUnknown: 'OpenRouter n’a pas signalé le fournisseur ayant servi cette requête.',
      observedPreference: 'Préférence envoyée',
      observedAttempt: 'Tentative {n}',
      observedFallbacks: '{n} tentative(s) de routage',
      observedAt: 'à {time}',
      observedRoute: 'Route',
      observedModel: 'Modèle',
      observedProviderModel: 'Modèle en amont',
      observedFallbacksAllowed: 'Alternatives autorisées',
      observedNoFallbacks: 'Sans alternatives',
      ruleNoMatch: 'Aucun modèle OpenRouter configuré ne correspond à cette règle ; la règle n’a aucun effet.',
      defaultBadge: 'par défaut actuel',
      noRulesHint: 'Aucune règle pour l’instant. Ajoutez-en une pour choisir un fournisseur pour un modèle.',
      notKnownModel: 'Ce modèle ne fait pas partie des modèles configurés listés ici ; les suggestions de fournisseurs ne sont donc pas disponibles. Vous pouvez tout de même saisir un identifiant à la main.',
      invalidSlug: 'Identifiant de fournisseur invalide : {slug}',
      providerAlready: 'Fournisseur déjà sélectionné.',
      modelRequired: 'Chaque règle a besoin d’un modèle avant de pouvoir être enregistrée.',
      sidebarTitle: 'Routage OpenRouter',
      sidebarOpen: 'OpenRouter',
      sidebarTooltip: 'Panneau de routage OpenRouter',
      panelTitle: 'Routage OpenRouter',
      panelSubtitle: 'Fournisseur effectif, utilisation, latence et coût. Les valeurs de l’API et les estimations locales sont étiquetées séparément.',
      panelLoading: 'Chargement de la télémétrie…',
      panelError: 'Impossible de charger la télémétrie : {message}',
      panelDisabled: 'Le routage est désactivé dans la configuration du greffon.',
      panelNoData: 'Aucune requête routée pour l’instant. Envoyez un message avec un modèle routé.',
      panelEffective: 'Fournisseur effectif',
      panelRequested: 'Fournisseur demandé',
      panelFallback: 'Bascule',
      panelYes: 'oui',
      panelNo: 'non',
      panelNotReported: 'OpenRouter ne l’a pas signalé',
      panelProviderSource: 'Source : API OpenRouter ({source})',
      sourceApi: 'API OpenRouter',
      sourceChunk: 'réponse OpenRouter',
      sourceMissing: 'non signalée',
      panelProviderMissing: 'L’API n’a pas signalé le fournisseur ; valeur inconnue (jamais devinée).',
      panelTokens: 'Jetons',
      panelTurn: 'Tour',
      panelSession: 'Session',
      panelTokensSpent: 'Jetons dépensés',
      panelCache: 'Cache touché',
      panelCacheRatio: 'Cache lu / invite',
      panelInput: 'entrée non en cache',
      panelOutput: 'sortie',
      panelCacheRead: 'cache lu',
      panelCacheWrite: 'cache écrit',
      panelTtft: 'TTFT',
      panelTokSec: 'Vitesse de sortie',
      panelLatency: 'Latence totale',
      panelCost: 'Coût (USD)',
      panelActual: 'Réel (API)',
      panelEstimated: 'Est. catalogue',
      panelActualMissing: 'non signalé par l’API',
      panelEstimatedMissing: 'pas de prix au catalogue',
      panelLocalNote: 'La TTFT et les tok/s sont des mesures locales d’horloge. Le cache chaud et le « grand contexte » sont des heuristiques locales, pas des garanties d’OpenRouter.',
      panelCostNote: 'Le coût réel provient de usage.cost d’OpenRouter lorsqu’il est présent. Le coût estimé multiplie les jetons par le prix du catalogue en cache (le prix d’écriture en cache peut manquer et est estimé au prix d’entrée).',
      panelBreakers: 'En pause (disjoncteur)',
      panelBreakersEmpty: 'Aucun fournisseur en pause.',
      panelSticky: 'Fournisseur fixe (gardé en premier 30 min)',
      panelBreakerStreak: '({n} échecs consécutifs)',
      panelWarnings: 'Avertissements',
      panelWarningsEmpty: 'Aucun avertissement.',
      panelDismiss: 'Masquer',
      panelBreakerRemaining: '{n} s restantes : {reason}',
      panelAttempts: '{n} tentative(s)',
      panelWarm: 'cache chaud (indice local)',
      panelCold: 'cache froid (indice local)',
      panelUpdated: 'mis à jour à {time}',
      panelLogInfo: 'Journal JSONL : {state} (conservé 10 jours)',
      panelLogOn: 'opt-in activé',
      panelLogOff: 'désactivé (opt-in)',
      noticeDismiss: 'Masquer l’avertissement',
      noticeTitle: 'Routage OpenRouter',
      panelHidden: 'Avertissements masqués jusqu’à la réouverture du panneau.',
      panelStatus: 'État',
      panelRequests: 'Requêtes',
      panelModel: 'Modèle',
      panelInputTokens: 'entrée',
      panelOutputTokens: 'sortie',
      defaultPreference: 'par défaut',
      language: 'Langue de l’interface',
      languageAuto: 'Automatique (suivre DeepSeek Harness)',
      languageHint: 'S’applique à tout le greffon : page de configuration, panneau latéral, bouton et avertissements.',
      languageSaving: 'Enregistrement de la langue…',
      languageSaveFailed: 'Impossible d’enregistrer la langue : {message}',
      languageNameEn: 'English',
      languageNameFr: 'Français',
      languageNamePt: 'Português (Portugal)',
      warnWriteGuard: 'Le grand contexte (~{tokens} jetons estimés) n’a pas de cache chaud confirmé sur {slug} ; le renvoi peut coûter le prix complet d’écriture. Pensez à compacter/vider l’historique ou à utiliser une route plus légère pour les tours courts.',
      warnNoOptionNoAvailable: 'Aucun fournisseur configuré n’est disponible pour {model} (tous en pause ou indisponibles : {providers}).',
      warnNoOptionTried: 'Aucun fournisseur disponible pour {model} après avoir essayé la liste configurée ({providers}). Dernière erreur : {error}.',
      warnNoOptionPaidSuffix: 'Tentative de bascule OpenRouter car paidFallback est activé.',
      warnNoOptionDisabledSuffix: 'La bascule payante est désactivée ; aucune autre requête n’a été envoyée.',
      warnPaidFallback: 'Tous les fournisseurs configurés ont échoué ou sont en pause ; tentative de bascule OpenRouter (peut utiliser un fournisseur payant).',
      reasonSlowTtft: 'premier jeton lent',
      reasonSlowTokps: 'vitesse de sortie lente',
      reasonFormat: 'échecs de format/appels d’outils',
      reasonError: 'erreurs',
      reasonRequest: 'requête rejetée',
      reasonRateLimit: 'limite de débit (429)',
      reasonServer: 'erreur serveur (5xx)',
      reasonOk: 'OK',
      statusOk: 'OK',
      statusError: 'erreur',
      statusAborted: 'annulé',
      statusSlowTtft: 'premier jeton lent',
      statusEmpty: 'réponse vide',
      fallbackReasonRuleAllows: 'la règle autorise les bascules OpenRouter',
      fallbackReasonPreviousFailed: 'le fournisseur précédent a échoué',
      fallbackReasonCooldownProbe: 'essai d’un fournisseur en pause',
      fallbackReasonPaidFallback: 'bascule payante OpenRouter',
      errorInvalidPayload: 'Données de configuration invalides.',
      errorInvalidLanguage: 'Langue d’interface invalide.',
      errorNoEditor: 'L’éditeur de configuration n’est pas disponible dans ce profil.',
      errorTooLarge: 'Le corps de la requête est trop volumineux.',
      errorRulesNotArray: 'Les règles doivent être une liste.',
      errorRuleNotObject: 'La règle {n} doit être un objet.',
      errorModelRequiredRule: 'Règle {n} : un modèle est obligatoire.',
      errorInvalidProviderSlug: 'Règle {n} : « {slug} » n’est pas un identifiant de fournisseur OpenRouter valide.',
      errorInvalidModelParam: 'Paramètre de modèle manquant ou invalide.',
      errorCatalogUnavailable: 'Le catalogue des fournisseurs est indisponible.',
      errorProvidersLoadFailed: 'Impossible de charger les fournisseurs depuis OpenRouter : {detail}',
      errorOpenRouterHttp: 'OpenRouter a répondu HTTP {status}.',
      errorModelShape: 'Le modèle doit avoir la forme auteur/modèle.',
      errorNoEndpoints: 'OpenRouter n’a pas renvoyé de points de terminaison pour ce modèle.',
      errorNoProviderCatalog: 'OpenRouter n’a pas renvoyé de catalogue de fournisseurs.',
      unknownError: 'inconnu',
      recoveryOfferTitle: "Aucun de tes fournisseurs configurés n’a pu servir {model}.",
      recoveryOfferCooling: "Tous les fournisseurs configurés sont en pause ou indisponibles : {providers}.",
      recoveryOfferFailed: "Ordre des fournisseurs pour cette requête : {providers}. Dernière erreur : {error}.",
      recoveryChoiceHint: "Choisis comment la prochaine requête doit continuer.",
      recoveryScope: "S’applique uniquement à {model} sur la route {route}.",
      recoveryReplacesActive: "Appliquer un choix ci-dessous remplace le mode temporaire actif et redémarre son minuteur.",
      recoveryApplying: "Application…",
      recoveryDirectUnobserved: "En mode direct, le greffon n’intercepte pas ces requêtes ; le panneau de télémétrie peut donc afficher des valeurs plus anciennes jusqu’à la fin de la période.",
      recoveryRetryFirst: "Réessayer à partir du premier fournisseur",
      recoveryDirect: "Utiliser OpenRouter directement",
      recoveryAllowFallback: "Garder mon ordre, autoriser le fallback",
      recoveryDuration: "Durée pour direct/fallback",
      recoveryDirectHint: "OpenRouter peut choisir n’importe quel fournisseur ; le coût et la quantification peuvent varier.",
      recoveryFallbackHint: "Essaie d’abord ta liste, puis laisse OpenRouter choisir un autre fournisseur.",
      recoveryCostWarning: "Les modes direct et fallback utilisent des fournisseurs hors de ta liste pendant la période choisie ; cela peut changer le coût et la quantification.",
      recoveryActiveDirect: "OpenRouter direct pour {model} — encore {n} min",
      recoveryActiveFallback: "Ton ordre de fournisseurs + fallback OpenRouter pour {model} — encore {n} min",
      recoveryBack: "Revenir à mes fournisseurs",
      recoveryRetryDone: "C’est fait. La prochaine requête commence par le premier fournisseur configuré.",
      recoveryChoiceDone: "C’est fait. Le choix temporaire de routage est actif.",
      recoveryBackDone: "C’est fait. Ta liste de fournisseurs configurée est de nouveau active.",
      recoveryFailed: "Impossible d’appliquer ce choix : {message}",
      recoveryRetryHint: "Réinitialise le fournisseur mémorisé et les cooldowns pour ce modèle uniquement.",
      panelRecovery: "Ton choix est requis",
      panelRecoveryActive: "Routage temporaire",
      warnRecovery: "Aucun fournisseur configuré n’a pu servir {model}. Choisis comment continuer dans les options de récupération.",
      errorRecoveryInvalid: "Choix de récupération invalide.",
      errorRecoveryUnknown: "Ce choix de récupération n’est plus disponible.",
      errorRecoveryDuration: "Durée de récupération invalide.",
      fallbackReasonTemporary: "fallback temporaire",
      healthTitle: "Santé des fournisseurs (catalogue public)",
      healthHint: "Vérification gratuite : lit les métadonnées publiques d’OpenRouter toutes les 15 minutes. N’envoie aucune invite et ne consomme aucun jeton. La disponibilité ne garantit pas que la prochaine requête ne sera pas limitée (429).",
      healthNoData: "Aucune vérification de santé pour les modèles configurés pour le moment.",
      healthChecking: "Vérification…",
      healthCheckNow: "Vérifier maintenant",
      healthCooldown: "Nouvelle vérification dans {seconds} s",
      errorHealthCooldown: "Attends {seconds} s avant de relancer la vérification.",
      healthUpdated: "Mis à jour à {time}",
      healthNext: "Prochaine vérification automatique à {time}",
      healthOperational: "Opérationnel",
      healthUnavailable: "Indisponible",
      healthStatusLabel: "Statut",
      healthStatusUnknown: "statut {status}",
      healthNotListed: "Non répertorié pour ce modèle",
      healthInsufficient: "Données insuffisantes",
      healthError: "Échec de la vérification : {message}",
      healthModelError: "Impossible de charger la santé pour {model} : {message}",
      health5m: "5 min",
      health30m: "30 min",
      health1d: "24 h",
      healthQuant: "Quantification",
      healthNoProviders: "Aucun fournisseur configuré dans la règle.",
      healthEndpointsCount: "{n} points de terminaison",
      healthShowEndpoints: "Afficher les points de terminaison",
      healthHideEndpoints: "Masquer les points de terminaison",
      healthWorstHint: "Pire valeur parmi ces points de terminaison",
      healthTrendLabel: "Tendance sur 30 min",
      healthTrendUp: "en reprise",
      healthTrendDown: "en baisse",
      healthTrendStable: "stable",
      priceChangesTitle: "Changements de prix du catalogue",
      priceChangesHint: "Comparés à la vérification publique précédente. Prix en USD par million de jetons. Détection seulement : le routage n’est pas modifié.",
      priceNoChanges: "Aucun changement de prix depuis la vérification précédente.",
      priceFieldPrompt: "entrée",
      priceFieldCompletion: "sortie",
      priceFieldCacheRead: "cache lu",
      priceFieldCacheWrite: "cache écrit",
      priceChangedNotice: "{n} changement(s) de prix du catalogue depuis la vérification précédente. Ouvre le panneau OpenRouter pour les détails.",
      diagnosticsTitle: "Diagnostics de routage",
      diagnosticsHint: "Cooldowns du disjoncteur, avertissements, fournisseurs fixes et état du journal. Moins souvent nécessaire que l’usage et la récupération.",
      openDiagnosticsTab: "Ouvrir l’onglet Diagnostics",
      recoveryHealthTitle: "Disponibilité publique récente (dernière vérification)",
      recoveryHealthNoData: "Aucune donnée de santé pour cette route et ce modèle",
      recoveryHealthLastCheck: "Dernière vérification à {time}",
      errorAllProvidersFailed: 'tous les fournisseurs configurés ont échoué',
      },
      pt: {
      summary: 'Escolhe os provedores upstream do OpenRouter que servem cada modelo.',
      loading: 'A carregar a configuração…',
      retry: 'Tentar novamente',
      loadFailed: 'Não foi possível carregar a configuração: {message}',
      enable: 'Ativar roteamento',
      enableHint: 'Quando desativado, os pedidos mantêm o roteamento padrão do OpenRouter.',
      routesEmpty: 'Não foi encontrado nenhum modelo OpenRouter de chat-completions. Configura primeiro um em Definições → Modelos: uma rota cujo URL base aponte para openrouter.ai, com pelo menos um modelo.',
      canSaveFalse: 'Este perfil não expõe o editor de configuração, pelo que as alterações não podem ser guardadas a partir desta página.',
      rules: 'Roteamento por modelo',
      rulesHint: 'A primeira regra que corresponder decide. Um modelo exato usa-se diretamente; * é um wildcard. Um prefixo como "deepseek" abrange esse espaço de nomes. As regras só afetam modelos já configurados numa rota OpenRouter.',
      model: 'Modelo',
      modelPlaceholder: 'ex.: deepseek/deepseek-v4.1-flash-1214 ou deepseek/*',
      route: 'Rota OpenRouter',
      routeAny: 'Qualquer rota OpenRouter',
      mode: 'Modo de roteamento',
      modeOnly: 'Apenas os provedores escolhidos',
      modeOrder: 'Preferir por esta ordem',
      modeOnlyHint: 'Os pedidos seguem apenas para provedores que servem o modelo; se nenhum puder, o pedido falha. Outros provedores só podem ser usados quando a caixa de provedores alternativos está assinalada.',
      modeOrderHint: 'Tenta os provedores escolhidos por ordem e depois usa a opção de provedores alternativos abaixo.',
      fallbackOnly: 'Permitir outros provedores se nenhum dos escolhidos estiver disponível',
      fallbackOrder: 'Permitir outros provedores depois da lista ordenada',
      fallbackNotice: 'Ao permitir alternativas, o OpenRouter pode usar outro provedor; isto não confirma qual provedor serviu o pedido.',
      providers: 'Provedores upstream',
      providersNone: 'Nenhum escolhido. Este modelo fica no roteamento padrão do OpenRouter.',
      providersHint: 'Enviado como preferências de provedor do OpenRouter. Escolhe um provedor inteiro (por exemplo fireworks) ou um endpoint específico (por exemplo fireworks/spot/flex); o endpoint escolhido tem de servir este modelo.',
      chooseProvider: 'Escolher um provedor…',
      loadProviders: 'Carregar provedores',
      refreshProviders: 'Atualizar provedores',
      providersLoading: 'A carregar provedores para este modelo…',
      providersLoaded: '{n} endpoint(s) de provedor disponíveis para este modelo.',
      providersEmpty: 'O OpenRouter não indicou endpoints para este modelo.',
      providersError: 'Não foi possível carregar os provedores: {message}',
      customSlug: 'Identificador do provedor',
      customSlugPlaceholder: 'ex.: deepinfra',
      add: 'Adicionar',
      addProvider: 'Adicionar provedor',
      addProviderHint: 'Escolhe um dos endpoints que servem este modelo ou escreve um slug de roteamento (por exemplo deepinfra ou fireworks/spot/flex).',
      remove: 'Remover',
      moveUp: 'Mover para cima',
      moveDown: 'Mover para baixo',
      addRule: 'Adicionar regra',
      removeRule: 'Remover regra',
      save: 'Guardar',
      saving: 'A guardar…',
      discard: 'Descartar alterações',
      saved: 'Guardado.',
      unsaved: 'Alterações não guardadas.',
      saveFailed: 'Falha ao guardar: {message}',
      ruleN: 'Regra {n}',
      activeInfo: 'Preferência de provedor ativa para: {routes}',
      observed: 'Últimos provedores upstream observados',
      observedHint: 'Obtidos dos metadados de encaminhamento do OpenRouter nos pedidos encaminhados por este plugin. Só são listados pedidos desde que o plugin arrancou.',
      observedEmpty: 'Ainda não foi observado nenhum pedido encaminhado. Envia uma mensagem com um modelo correspondente e esta lista atualiza-se automaticamente.',
      observedServedBy: 'Servido por',
      observedUnknown: 'O OpenRouter não indicou o provedor que serviu este pedido.',
      observedPreference: 'Preferência enviada',
      observedAttempt: 'Tentativa {n}',
      observedFallbacks: '{n} tentativa(s) de encaminhamento',
      observedAt: 'às {time}',
      observedRoute: 'Rota',
      observedModel: 'Modelo',
      observedProviderModel: 'Modelo upstream',
      observedFallbacksAllowed: 'Alternativas permitidas',
      observedNoFallbacks: 'Sem alternativas',
      ruleNoMatch: 'Nenhum modelo OpenRouter configurado corresponde a esta regra; a regra não tem efeito.',
      defaultBadge: 'padrão atual',
      noRulesHint: 'Ainda não há regras. Adiciona uma para escolher um provedor para um modelo.',
      notKnownModel: 'Este modelo não é um dos modelos configurados listados aqui, pelo que as sugestões de provedores não estão disponíveis. Ainda podes escrever um slug à mão.',
      invalidSlug: 'Identificador de provedor inválido: {slug}',
      providerAlready: 'Provedor já selecionado.',
      modelRequired: 'Todas as regras precisam de um modelo antes de serem guardadas.',
      sidebarTitle: 'Roteamento OpenRouter',
      sidebarOpen: 'OpenRouter',
      sidebarTooltip: 'Painel de roteamento OpenRouter',
      panelTitle: 'Roteamento OpenRouter',
      panelSubtitle: 'Provedor efetivo, utilização, latência e custo. Os valores da API e as estimativas locais são identificados separadamente.',
      panelLoading: 'A carregar telemetria…',
      panelError: 'Não foi possível carregar a telemetria: {message}',
      panelDisabled: 'O roteamento está desativado na configuração do plugin.',
      panelNoData: 'Ainda não há nenhum pedido roteado. Envia uma mensagem com um modelo roteado.',
      panelEffective: 'Provedor efetivo',
      panelRequested: 'Provedor pedido',
      panelFallback: 'Alternativa',
      panelYes: 'sim',
      panelNo: 'não',
      panelNotReported: 'O OpenRouter não indicou',
      panelProviderSource: 'Fonte: API do OpenRouter ({source})',
      sourceApi: 'API do OpenRouter',
      sourceChunk: 'resposta do OpenRouter',
      sourceMissing: 'não indicada',
      panelProviderMissing: 'A API não indicou o provedor; valor desconhecido (nunca inferido).',
      panelTokens: 'Tokens',
      panelTurn: 'Turno',
      panelSession: 'Sessão',
      panelTokensSpent: 'Tokens gastos',
      panelCache: 'Acertos na cache',
      panelCacheRatio: 'Cache lida / prompt',
      panelInput: 'entrada sem cache',
      panelOutput: 'saída',
      panelCacheRead: 'cache lida',
      panelCacheWrite: 'cache escrita',
      panelTtft: 'TTFT',
      panelTokSec: 'Velocidade de saída',
      panelLatency: 'Latência total',
      panelCost: 'Custo (USD)',
      panelActual: 'Real (API)',
      panelEstimated: 'Est. catálogo',
      panelActualMissing: 'não indicado pela API',
      panelEstimatedMissing: 'sem preço no catálogo',
      panelLocalNote: 'TTFT e tok/s são medições locais de relógio. Cache quente e "contexto grande" são heurísticas locais, não garantias do OpenRouter.',
      panelCostNote: 'O custo real vem de usage.cost do OpenRouter quando presente. O custo estimado multiplica os tokens pelo preço do catálogo em cache (se faltar o preço de escrita de cache, é estimado ao preço de entrada).',
      panelBreakers: 'Em pausa (disjuntor)',
      panelBreakersEmpty: 'Nenhum provedor em pausa.',
      panelSticky: 'Provedor fixo (mantido primeiro 30 min)',
      panelBreakerStreak: '({n} falhas seguidas)',
      panelWarnings: 'Avisos',
      panelWarningsEmpty: 'Sem avisos.',
      panelDismiss: 'Dispensar',
      panelBreakerRemaining: 'faltam {n}s: {reason}',
      panelAttempts: '{n} tentativa(s)',
      panelWarm: 'cache quente (indício local)',
      panelCold: 'cache fria (indício local)',
      panelUpdated: 'atualizado às {time}',
      panelLogInfo: 'Registo JSONL: {state} (retenção 10 dias)',
      panelLogOn: 'opt-in ativo',
      panelLogOff: 'desligado (opt-in)',
      noticeDismiss: 'Dispensar aviso',
      noticeTitle: 'Roteamento OpenRouter',
      panelHidden: 'Avisos ocultos até o painel ser reaberto.',
      panelStatus: 'Estado',
      panelRequests: 'Pedidos',
      panelModel: 'Modelo',
      panelInputTokens: 'entrada',
      panelOutputTokens: 'saída',
      defaultPreference: 'padrão',
      language: 'Idioma da interface',
      languageAuto: 'Automático (seguir o DeepSeek Harness)',
      languageHint: 'Aplica-se a todo o plugin: página de configuração, painel lateral, botão e avisos.',
      languageSaving: 'A guardar o idioma…',
      languageSaveFailed: 'Não foi possível guardar o idioma: {message}',
      languageNameEn: 'English',
      languageNameFr: 'Français',
      languageNamePt: 'Português (Portugal)',
      warnWriteGuard: 'O contexto grande (~{tokens} tokens estimados) não tem cache quente confirmada em {slug}; o reenvio pode custar o preço total de escrita. Considera compactar/limpar o histórico ou usar uma rota mais leve para turnos curtos.',
      warnNoOptionNoAvailable: 'Nenhum provedor configurado está disponível para {model} (todos em pausa ou indisponíveis: {providers}).',
      warnNoOptionTried: 'Nenhum provedor disponível para {model} depois de tentar a lista configurada ({providers}). Último erro: {error}.',
      warnNoOptionPaidSuffix: 'A tentar a alternativa do OpenRouter porque paidFallback está ativado.',
      warnNoOptionDisabledSuffix: 'A alternativa paga está desativada; não foi enviado mais nenhum pedido.',
      warnPaidFallback: 'Todos os provedores configurados falharam ou estão em pausa; a tentar a alternativa do OpenRouter (pode usar um provedor pago).',
      reasonSlowTtft: 'primeiro token lento',
      reasonSlowTokps: 'velocidade de saída lenta',
      reasonFormat: 'falhas de formato/chamadas de ferramentas',
      reasonError: 'erros',
      reasonRequest: 'pedido rejeitado',
      reasonRateLimit: 'limite de taxa (429)',
      reasonServer: 'erro do servidor (5xx)',
      reasonOk: 'OK',
      statusOk: 'OK',
      statusError: 'erro',
      statusAborted: 'cancelado',
      statusSlowTtft: 'primeiro token lento',
      statusEmpty: 'resposta vazia',
      fallbackReasonRuleAllows: 'a regra permite alternativas do OpenRouter',
      fallbackReasonPreviousFailed: 'o provedor anterior falhou',
      fallbackReasonCooldownProbe: 'sondagem a provedor em pausa',
      fallbackReasonPaidFallback: 'alternativa paga do OpenRouter',
      errorInvalidPayload: 'Carga de configuração inválida.',
      errorInvalidLanguage: 'Idioma de interface inválido.',
      errorNoEditor: 'O editor de configuração não está disponível neste perfil.',
      errorTooLarge: 'O corpo do pedido é demasiado grande.',
      errorRulesNotArray: 'As regras têm de ser uma lista.',
      errorRuleNotObject: 'A regra {n} tem de ser um objeto.',
      errorModelRequiredRule: 'Regra {n}: é obrigatório indicar um modelo.',
      errorInvalidProviderSlug: 'Regra {n}: "{slug}" não é um identificador de provedor OpenRouter válido.',
      errorInvalidModelParam: 'Parâmetro de modelo em falta ou inválido.',
      errorCatalogUnavailable: 'O catálogo de provedores não está disponível.',
      errorProvidersLoadFailed: 'Não foi possível carregar os provedores do OpenRouter: {detail}',
      errorOpenRouterHttp: 'O OpenRouter respondeu HTTP {status}.',
      errorModelShape: 'O modelo tem de ter o formato autor/modelo.',
      errorNoEndpoints: 'O OpenRouter não devolveu endpoints para este modelo.',
      errorNoProviderCatalog: 'O OpenRouter não devolveu um catálogo de provedores.',
      unknownError: 'desconhecido',
      recoveryOfferTitle: "Nenhum dos provedores configurados conseguiu servir {model}.",
      recoveryOfferCooling: "Todos os provedores configurados estão em pausa ou indisponíveis: {providers}.",
      recoveryOfferFailed: "Ordem de provedores deste pedido: {providers}. Último erro: {error}.",
      recoveryChoiceHint: "Escolhe como deve seguir o próximo pedido.",
      recoveryScope: "Aplica-se apenas a {model} na rota {route}.",
      recoveryReplacesActive: "Aplicar uma escolha abaixo substitui o modo temporário ativo e reinicia o temporizador.",
      recoveryApplying: "A aplicar…",
      recoveryDirectUnobserved: "No modo direto o plugin não interceta estes pedidos, por isso o painel de telemetria pode mostrar valores anteriores até o período terminar.",
      recoveryRetryFirst: "Tentar novamente desde o primeiro provedor",
      recoveryDirect: "Usar o OpenRouter diretamente",
      recoveryAllowFallback: "Manter a minha ordem, permitir fallback",
      recoveryDuration: "Duração para direto/fallback",
      recoveryDirectHint: "O OpenRouter pode escolher qualquer provedor; o custo e a quantização podem variar.",
      recoveryFallbackHint: "Tenta primeiro a tua lista e só depois deixa o OpenRouter escolher outro provedor.",
      recoveryCostWarning: "Os modos direto e fallback usam provedores fora da tua lista durante o período escolhido; isso pode alterar o custo e a quantização.",
      recoveryActiveDirect: "OpenRouter direto para {model} — faltam {n} min",
      recoveryActiveFallback: "A tua ordem de provedores + fallback do OpenRouter para {model} — faltam {n} min",
      recoveryBack: "Voltar aos meus provedores",
      recoveryRetryDone: "Feito. O próximo pedido começa no primeiro provedor configurado.",
      recoveryChoiceDone: "Feito. A escolha temporária de roteamento está ativa.",
      recoveryBackDone: "Feito. A tua lista de provedores configurada está ativa novamente.",
      recoveryFailed: "Não foi possível aplicar esta escolha: {message}",
      recoveryRetryHint: "Repõe as pausas e o provedor memorizado apenas para este modelo.",
      panelRecovery: "Precisa da tua escolha",
      panelRecoveryActive: "Roteamento temporário",
      warnRecovery: "Nenhum provedor configurado conseguiu servir {model}. Escolhe como continuar nas opções de recuperação.",
      errorRecoveryInvalid: "Escolha de recuperação inválida.",
      errorRecoveryUnknown: "Esta escolha de recuperação já não está disponível.",
      errorRecoveryDuration: "Duração de recuperação inválida.",
      fallbackReasonTemporary: "fallback temporário",
      healthTitle: "Estado dos provedores (catálogo público)",
      healthHint: "Verificação gratuita: lê os metadados públicos do OpenRouter a cada 15 minutos. Não envia prompts nem gasta tokens. O uptime não garante que o próximo pedido não seja limitado (429).",
      healthNoData: "Ainda sem verificação de estado para os modelos configurados.",
      healthChecking: "A verificar…",
      healthCheckNow: "Verificar agora",
      healthCooldown: "Verificar novamente dentro de {seconds} s",
      errorHealthCooldown: "Aguarda {seconds} s antes de voltar a verificar o estado.",
      healthUpdated: "Atualizado às {time}",
      healthNext: "Próxima verificação automática às {time}",
      healthOperational: "Operacional",
      healthUnavailable: "Indisponível",
      healthStatusLabel: "Estado",
      healthStatusUnknown: "estado {status}",
      healthNotListed: "Não listado para este modelo",
      healthInsufficient: "Dados insuficientes",
      healthError: "A verificação falhou: {message}",
      healthModelError: "Não foi possível carregar o estado de {model}: {message}",
      health5m: "5 min",
      health30m: "30 min",
      health1d: "24 h",
      healthQuant: "Quantização",
      healthNoProviders: "Sem provedores configurados na regra.",
      healthEndpointsCount: "{n} endpoints",
      healthShowEndpoints: "Mostrar endpoints",
      healthHideEndpoints: "Ocultar endpoints",
      healthWorstHint: "Pior valor entre estes endpoints",
      healthTrendLabel: "Tendência de 30 min",
      healthTrendUp: "a recuperar",
      healthTrendDown: "a cair",
      healthTrendStable: "estável",
      priceChangesTitle: "Alterações de preço do catálogo",
      priceChangesHint: "Comparadas com a verificação pública anterior. Preços em USD por 1M de tokens. Apenas deteção: o roteamento não é alterado.",
      priceNoChanges: "Sem alteração de preço desde a verificação anterior.",
      priceFieldPrompt: "entrada",
      priceFieldCompletion: "saída",
      priceFieldCacheRead: "cache lida",
      priceFieldCacheWrite: "cache escrita",
      priceChangedNotice: "{n} alteração(ões) de preço do catálogo desde a verificação anterior. Abre o painel OpenRouter para os detalhes.",
      diagnosticsTitle: "Diagnóstico de roteamento",
      diagnosticsHint: "Pausas do disjuntor, avisos, provedores fixos e estado do registo. Menos vezes necessários do que o gasto e a recuperação.",
      openDiagnosticsTab: "Abrir separador de diagnóstico",
      recoveryHealthTitle: "Uptime público recente (última verificação)",
      recoveryHealthNoData: "Ainda sem dados de saúde para esta rota e modelo",
      recoveryHealthLastCheck: "Última verificação às {time}",
      errorAllProvidersFailed: 'todos os provedores configurados falharam',
      },
    }
    const LANG_STORAGE_KEY = 'dsh-openrouter-routing:language'
    const LANG_PREFERENCE = { auto: '', en: 'en', fr: 'fr', pt: 'pt' }
    const LANGUAGE_PATH = '/api/openrouter-routing/language'

    function normalizeLanguage(value) {
      return Object.prototype.hasOwnProperty.call(LANG_PREFERENCE, value) ? value : 'auto'
    }

    // The plugin's own language choice. It is stored in the plugin
    // configuration (config.language) and mirrored to localStorage so a reload
    // keeps the selection visible before the host state arrives and so the
    // sidebar footer button and right panel render in the chosen language too.
    let currentLanguage = 'auto'
    let currentHostLocale = ''
    let pendingLanguageRequest = 0
    const languageListeners = new Set()

    function effectiveLocale() {
      if (currentLanguage === 'en' || currentLanguage === 'fr' || currentLanguage === 'pt') return currentLanguage
      const host = String(currentHostLocale || '').toLowerCase()
      if (host.startsWith('fr')) return 'fr'
      if (host === 'pt' || host.startsWith('pt-')) return 'pt'
      return 'en'
    }

    function notifyLanguage() {
      for (const listener of [...languageListeners]) {
        try { listener() } catch { /* ignore */ }
      }
    }

    function setLanguagePreference(value) {
      const next = normalizeLanguage(value)
      currentLanguage = next
      try {
        if (typeof localStorage !== 'undefined') {
          if (next === 'auto') localStorage.removeItem(LANG_STORAGE_KEY)
          else localStorage.setItem(LANG_STORAGE_KEY, next)
        }
      } catch { /* ignore */ }
      notifyLanguage()
    }

    function setHostLocale(value) {
      const next = typeof value === 'string' ? value : ''
      if (next === currentHostLocale) return
      currentHostLocale = next
      notifyLanguage()
    }

    // Adopt the language stored in the plugin config unless a newer choice
    // from the user is still being saved.
    function adoptServerLanguage(value) {
      if (pendingLanguageRequest !== 0) return
      if (typeof value !== 'string') return
      const next = normalizeLanguage(value)
      if (next !== currentLanguage) setLanguagePreference(next)
    }

    function translate(locale, key, params) {
      const dict = DICTIONARIES[locale] || DICTIONARIES.en
      const template = Object.prototype.hasOwnProperty.call(dict, key)
        ? dict[key]
        : (Object.prototype.hasOwnProperty.call(DICTIONARIES.en, key) ? DICTIONARIES.en[key] : key)
      return fmt(template, params)
    }

    function usePluginT() {
      const [, setRevision] = useState(0)
      useEffect(() => {
        const listener = () => setRevision((value) => value + 1)
        languageListeners.add(listener)
        return () => { languageListeners.delete(listener) }
      }, [])
      return useCallback((key, params) => translate(effectiveLocale(), key, params), [])
    }

    // Map a diagnostic key or raw message coming from the Host to the active language.
    function translateDiagnostic(t, code, fallbackMessage, params) {
      const key = typeof code === 'string' ? code : ''
      const message = typeof fallbackMessage === 'string' ? fallbackMessage : ''
      let values = params
      if (key === 'errorProvidersLoadFailed' && (values === undefined || values === null || values.detail === undefined)) {
        values = { detail: message.replace(/^could not load providers from OpenRouter:\s*/i, '') }
      }
      if (key.length > 0 && key !== 'error') {
        const shown = t(key, values !== undefined && values !== null ? values : {})
        if (shown !== key) return shown
      }
      return message
    }

    function warningText(t, warning) {
      if (warning === null || typeof warning !== 'object') return ''
      if (warning.kind === 'write-guard') {
        return t('warnWriteGuard', { tokens: warning.estimatedPromptTokens ?? '', slug: warning.provider ?? '' })
      }
      if (warning.kind === 'no-option') {
        const triedText = Array.isArray(warning.tried) ? warning.tried.join(', ') : String(warning.tried ?? '')
        const base = warning.attempted === 0
          ? t('warnNoOptionNoAvailable', { model: warning.model ?? '', providers: triedText })
          : t('warnNoOptionTried', { model: warning.model ?? '', providers: triedText, error: warning.lastError ?? t('unknownError') })
        return `${base} ${warning.paidFallback ? t('warnNoOptionPaidSuffix') : t('warnNoOptionDisabledSuffix')}`
      }
      if (warning.kind === 'paid-fallback') {
        return t('warnPaidFallback')
      }
      if (warning.kind === 'recovery-offer') {
        return t('warnRecovery', { model: warning.model ?? '' })
      }
      return String(warning.message ?? warning.kind ?? '')
    }

    function statusTextFor(t, status) {
      if (typeof status !== 'string' || status.length === 0) return '—'
      const key = {
        ok: 'statusOk', error: 'statusError', aborted: 'statusAborted',
        'slow-ttft': 'statusSlowTtft', empty: 'statusEmpty',
      }[status]
      return key !== undefined ? t(key) : status
    }

    function providerSourceText(t, source) {
      if (source === 'api') return t('sourceApi')
      if (source === 'chunk') return t('sourceChunk')
      if (source === 'missing') return t('sourceMissing')
      return String(source ?? '')
    }

    function breakerReasonText(t, reason) {
      const key = {
        'slow-ttft': 'reasonSlowTtft', 'slow-tokps': 'reasonSlowTokps',
        format: 'reasonFormat', error: 'reasonError', request: 'reasonRequest', ok: 'reasonOk',
        'rate-limit': 'reasonRateLimit', server: 'reasonServer',
      }[reason]
      return key !== undefined ? t(key) : String(reason ?? '')
    }

    function fallbackReasonText(t, reason) {
      if (typeof reason !== 'string' || reason.length === 0) return ''
      if (reason === 'rule-allows-openrouter-fallbacks') return t('fallbackReasonRuleAllows')
      if (reason === 'cooldown-probe') return t('fallbackReasonCooldownProbe')
      if (reason.startsWith('previous-provider-failed:')) {
        return `${t('fallbackReasonPreviousFailed')}: ${reason.slice('previous-provider-failed:'.length)}`
      }
      if (reason.startsWith('paid-fallback:')) return `${t('fallbackReasonPaidFallback')}: ${reason.slice('paid-fallback:'.length)}`
      if (reason.startsWith('temporary-fallback:')) return `${t('fallbackReasonTemporary')}: ${reason.slice('temporary-fallback:'.length)}`
      return reason
    }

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
      '.orrt-panel{display:flex;flex:1 1 auto;flex-direction:column;gap:10px;padding:12px;min-width:0;min-height:0;height:100%;box-sizing:border-box;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;scrollbar-gutter:stable;color:var(--dsw-alias-label-primary,#1f2328);font-size:13px;line-height:1.45}',
      '.orrt-panel>*{flex:0 0 auto}',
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
      '.orrt-healthRow{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px;padding:4px 0;border-top:1px solid var(--dsw-alias-border-l2,#e5e7eb);min-width:0}',
      '.orrt-healthRow:first-of-type{border-top:0}',
      '.orrt-healthSlug{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;font-weight:600;overflow-wrap:anywhere}',
      '.orrt-healthMeta{font-size:11px;color:var(--dsw-alias-label-tertiary,#8b93a1);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}',
      '.orrt-healthOk{color:var(--dsw-alias-state-success-primary,#16a34a)}',
      '.orrt-healthWarn{color:var(--dsw-alias-state-warn-primary,#b45309)}',
      '.orrt-healthErr{color:var(--dsw-alias-state-error-primary,#dc2626)}',
      '.orrt-healthBtn{appearance:none;border:1px solid var(--dsw-alias-border-l1,#d0d5dd);border-radius:6px;background:none;color:var(--dsw-alias-label-primary,#1f2328);font:inherit;font-size:11px;line-height:1.4;padding:3px 8px;cursor:pointer}',
      '.orrt-healthBtn:disabled{opacity:.45;cursor:default}',
      '.orrt-healthBtn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4f6ef7);outline-offset:1px}',
      '.orrt-priceChange{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px;font-size:11px;color:var(--dsw-alias-label-tertiary,#8b93a1);min-width:0}',
      '.orrt-priceChange code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;color:var(--dsw-alias-label-primary,#1f2328);overflow-wrap:anywhere}',
      '.orrt-noticeWrap{display:flex;flex-direction:column;gap:6px;padding:0 12px 8px;min-width:0}',
      '.orrt-notice{border:1px solid var(--dsw-alias-state-warn-primary,#b45309);border-radius:8px;padding:7px 10px;display:flex;gap:8px;align-items:flex-start;justify-content:space-between;background:var(--dsw-alias-bg-layer-2,#f7f8fa);font-size:12px;line-height:1.5;color:var(--dsw-alias-label-primary,#1f2328);min-width:0}',
      '.orrt-noticeText{min-width:0;overflow-wrap:anywhere}',
      '.orrt-recoveryCard{border:1px solid var(--dsw-alias-state-warn-primary,#b45309);border-radius:8px;padding:9px 10px;display:flex;flex-direction:column;gap:6px;background:var(--dsw-alias-bg-layer-2,#f7f8fa);font-size:12px;line-height:1.5;color:var(--dsw-alias-label-primary,#1f2328);min-width:0}',
      '.orrt-recoveryCard.orrt-recoveryActive{border-color:var(--dsw-alias-brand-primary,#4f6ef7)}',
      '.orrt-recoveryHealth{display:flex;flex-direction:column;gap:3px;min-width:0}',
      '.orrt-recoveryHealthRow{display:flex;flex-direction:column;gap:2px;min-width:0}',
      '.orrt-recoveryTitle{font-size:12px;font-weight:600;overflow-wrap:anywhere}',
      '.orrt-recoveryText,.orrt-recoveryHint{overflow-wrap:anywhere}',
      '.orrt-recoveryHint{color:var(--dsw-alias-label-tertiary,#8b93a1);font-size:11px}',
      '.orrt-recoveryRow{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0}',
      '.orrt-recoveryLabel{display:inline-flex;align-items:center;gap:5px;color:var(--dsw-alias-label-secondary,#6b7280);font-size:11px}',
      '.orrt-recoverySelect{border:1px solid var(--dsw-alias-border-l1,#d0d5dd);border-radius:6px;background:var(--dsw-alias-bg-layer-3,#fff);color:var(--dsw-alias-label-primary,#1f2328);font:inherit;font-size:12px;padding:3px 5px}',
      '.orrt-recoveryBtn{appearance:none;border:1px solid var(--dsw-alias-border-l1,#d0d5dd);border-radius:6px;background:var(--dsw-alias-bg-layer-3,#fff);color:var(--dsw-alias-label-primary,#1f2328);padding:4px 9px;font:inherit;font-size:12px;line-height:1.35;cursor:pointer;text-align:left}',
      '.orrt-recoveryBtn:hover{border-color:var(--dsw-alias-brand-primary,#4f6ef7);color:var(--dsw-alias-brand-primary,#4f6ef7)}',
      '.orrt-recoveryBtn:disabled,.orrt-recoverySelect:disabled{opacity:.45;cursor:default}',
      '.orrt-recoveryBtn:focus-visible,.orrt-recoverySelect:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4f6ef7);outline-offset:1px}',
      '.orrt-recoveryBtnPrimary{background:var(--dsw-alias-brand-primary,#4f6ef7);border-color:var(--dsw-alias-brand-primary,#4f6ef7);color:var(--dsw-alias-label-primary-inverted,#fff)}',
      '.orrt-recoveryBtnPrimary:hover{color:var(--dsw-alias-label-primary-inverted,#fff);filter:brightness(1.05)}',
      '.orrt-recoveryError{color:var(--dsw-alias-state-error-primary,#dc2626);font-size:12px;line-height:1.5;margin:0;overflow-wrap:anywhere}',
      '.orrt-recoveryOk{color:var(--dsw-alias-state-success-primary,#16a34a);font-size:12px;line-height:1.5;margin:0;overflow-wrap:anywhere}',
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
        const error = new Error(data !== null && typeof data === 'object' && typeof data.error === 'string'
          ? data.error
          : `HTTP ${response.status}${text.length > 0 ? `: ${text.slice(0, 160)}` : ''}`)
        if (data !== null && typeof data === 'object' && typeof data.errorCode === 'string') error.code = data.errorCode
        if (data !== null && typeof data === 'object' && data.errorParams !== null && typeof data.errorParams === 'object') error.params = data.errorParams
        throw error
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
      const t = usePluginT()
      const [language, setLanguage] = useState(() => normalizeLanguage(currentLanguage))
      const [languageSaving, setLanguageSaving] = useState(false)
      const [languageError, setLanguageError] = useState('')
      useEffect(() => {
        const listener = () => setLanguage(normalizeLanguage(currentLanguage))
        languageListeners.add(listener)
        return () => { languageListeners.delete(listener) }
      }, [])

      const [phase, setPhase] = useState('loading')
      const [loadError, setLoadError] = useState('')
      const [loadErrorCode, setLoadErrorCode] = useState('')
      const [loadErrorParams, setLoadErrorParams] = useState(undefined)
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
        if (data !== null && typeof data === 'object' && typeof data.language === 'string') {
          adoptServerLanguage(data.language)
          setLanguage(normalizeLanguage(currentLanguage))
        }
      }, [])

      const load = useCallback(async () => {
        setPhase('loading')
        setLoadError('')
        setLoadErrorCode('')
        setLoadErrorParams(undefined)
        try {
          const data = await requestJson(API_STATE)
          applyServerState(data)
          setPhase('ready')
        } catch (error) {
          setLoadError(error instanceof Error ? error.message : String(error))
          setLoadErrorCode(error instanceof Error && typeof error.code === 'string' ? error.code : '')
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
          setCatalogs((prev) => ({ ...prev, [model]: { loading: false, error: '', errorCode: '', errorParams: undefined, providers } }))
        } catch (error) {
          setCatalogs((prev) => ({
            ...prev,
            [model]: {
              loading: false,
              error: error instanceof Error ? error.message : String(error),
              errorCode: error instanceof Error && typeof error.code === 'string' ? error.code : '',
              errorParams: error instanceof Error ? error.params : undefined,
              providers: prev[model]?.providers,
            },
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
          const detail = translateDiagnostic(t, error instanceof Error ? error.code : '', error instanceof Error ? error.message : String(error), error instanceof Error ? error.params : undefined)
          setStatus({ kind: 'error', key: 'saveFailed', params: { message: detail } })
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

      const changeLanguage = async (value) => {
        const next = normalizeLanguage(value)
        const previous = normalizeLanguage(currentLanguage)
        pendingLanguageRequest += 1
        setLanguage(next)
        setLanguagePreference(next)
        setLanguageError('')
        setLanguageSaving(true)
        try {
          const data = await requestJson(LANGUAGE_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ language: next }),
          })
          const saved = data !== null && typeof data === 'object' && typeof data.language === 'string'
            ? normalizeLanguage(data.language)
            : next
          setLanguage(saved)
          setLanguagePreference(saved)
        } catch (error) {
          setLanguage(previous)
          setLanguagePreference(previous)
          setLanguageError(translateDiagnostic(t, error instanceof Error ? error.code : '', error instanceof Error ? error.message : String(error), error instanceof Error ? error.params : undefined))
        } finally {
          pendingLanguageRequest = Math.max(0, pendingLanguageRequest - 1)
          setLanguageSaving(false)
        }
      }

      if (props.view === 'summary') return t('summary')

      if (phase === 'loading') {
        return h('div', { className: 'orrt-form' },
          h('p', { className: 'orrt-hint' }, t('loading')))
      }

      if (phase === 'error') {
        return h('div', { className: 'orrt-form' },
          h('p', { className: 'orrt-hint orrt-warn', role: 'alert' }, t('loadFailed', { message: translateDiagnostic(t, loadErrorCode, loadError, loadErrorParams) })),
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
          ? new Date(observation.observedAt).toLocaleTimeString(effectiveLocale() === 'pt' ? 'pt-PT' : effectiveLocale())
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
                h('code', null, preferenceSlugs.join(', ') || t('defaultPreference'))),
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
              ? h('span', { className: 'orrt-hint orrt-warn', role: 'alert' }, t('providersError', { message: translateDiagnostic(t, catalog.errorCode, catalog.error, catalog.errorParams) }))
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
          h('label', { className: 'orrt-subfield' },
            h('span', null, t('language')),
            h('select', {
              className: 'orrt-select', value: language, disabled: !canSave || saving || languageSaving,
              'aria-label': t('language'),
              onChange: (event) => { void changeLanguage(event.target.value) },
            },
            h('option', { value: 'auto' }, t('languageAuto')),
            h('option', { value: 'en' }, t('languageNameEn')),
            h('option', { value: 'fr' }, t('languageNameFr')),
            h('option', { value: 'pt' }, t('languageNamePt')))),
          h('span', { className: 'orrt-hint' }, languageError.length > 0 ? t('languageSaveFailed', { message: languageError }) : t('languageHint'))),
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
      const [data, setData] = useState({ phase: 'loading', value: null, error: '', errorCode: '', errorParams: undefined })
      const [refreshNonce, setRefreshNonce] = useState(0)
      const refresh = useCallback(() => setRefreshNonce((value) => value + 1), [])
      useEffect(() => {
        let cancelled = false
        const load = async () => {
          try {
            const query = typeof sessionId === 'string' && sessionId.length > 0
              ? `?session=${encodeURIComponent(sessionId)}` : ''
            const value = await requestJson(`${API_STATE}${query}`)
            if (!cancelled) {
              setData({ phase: 'ready', value, error: '', errorCode: '', errorParams: undefined })
              if (value !== null && typeof value === 'object' && typeof value.language === 'string') {
                adoptServerLanguage(value.language)
              }
            }
          } catch (error) {
            if (!cancelled) {
              setData((prev) => ({
                phase: prev.value !== null ? 'ready' : 'error',
                value: prev.value,
                error: error instanceof Error ? error.message : String(error),
                errorCode: error instanceof Error && typeof error.code === 'string' ? error.code : '',
                errorParams: error instanceof Error ? error.params : undefined,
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
      }, [sessionId, refreshNonce])
      return { ...data, refresh }
    }

    function useRecoveryAction(t, onDone, refresh) {
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const run = useCallback(async (action, target, durationMs) => {
        if (busy !== '') return
        setBusy(action)
        setError('')
        try {
          const payload = { route: target.route, model: target.model, action }
          if (action === 'direct' || action === 'allow-fallback') {
            payload.durationMs = Number.isFinite(durationMs) ? durationMs : DEFAULT_RECOVERY_MS
          }
          await requestJson(API_RECOVERY, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
          if (typeof onDone === 'function') onDone(action)
          if (typeof refresh === 'function') void refresh()
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          const code = err instanceof Error && typeof err.code === 'string' ? err.code : ''
          const translated = translateDiagnostic(t, code, message)
          setError(t('recoveryFailed', { message: translated }))
        } finally {
          setBusy('')
        }
      }, [busy, onDone, refresh, t])
      return { busy, error, run }
    }

    function useHealthCheck(t, refresh) {
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const check = useCallback(async () => {
        if (busy) return
        setBusy(true)
        setError('')
        try {
          await requestJson(API_HEALTH)
          if (typeof refresh === 'function') void refresh()
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          const code = err instanceof Error && typeof err.code === 'string' ? err.code : ''
          if (code === 'errorHealthCooldown') {
            const seconds = err instanceof Error && err.params && Number.isFinite(err.params.seconds)
              ? err.params.seconds : '?'
            setError(t('errorHealthCooldown', { seconds }))
          } else {
            setError(t('healthError', { message: translateDiagnostic(t, code, message) }))
          }
        } finally {
          setBusy(false)
        }
      }, [busy, refresh, t])
      return { busy, error, check }
    }

    function healthTime(value) {
      const date = new Date(value)
      if (!Number.isFinite(date.getTime())) return '—'
      return date.toLocaleTimeString(effectiveLocale() === 'pt' ? 'pt-PT' : effectiveLocale())
    }

    function healthStateText(t, health, endpoint) {
      if (health === 'not_listed') return t('healthNotListed')
      if (health === 'insufficient_data') return t('healthInsufficient')
      if (endpoint === null || typeof endpoint.status !== 'number') return t('healthStatusUnknown', { status: '—' })
      if (endpoint.status === 0) return t('healthOperational')
      return `${t('healthUnavailable')} (${t('healthStatusUnknown', { status: endpoint.status })})`
    }

    function healthUptime(value) {
      return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(1)}%` : '—'
    }

    function pricePerMillion(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      const perMillion = value * 1000000
      if (perMillion === 0) return '$0'
      const digits = perMillion >= 1 ? 2 : (perMillion >= 0.01 ? 4 : 6)
      return `$${perMillion.toFixed(digits).replace(/0+$/, '').replace(/\.$/, '')}`
    }

    function priceFieldLabel(t, field) {
      if (field === 'prompt') return t('priceFieldPrompt')
      if (field === 'completion') return t('priceFieldCompletion')
      if (field === 'cacheRead') return t('priceFieldCacheRead')
      if (field === 'cacheWrite') return t('priceFieldCacheWrite')
      return String(field)
    }

    function healthPriceLine(t, pricing) {
      if (pricing === null || typeof pricing !== 'object') return null
      const parts = []
      if (typeof pricing.prompt === 'number' && Number.isFinite(pricing.prompt)) {
        parts.push(`${t('priceFieldPrompt')} ${pricePerMillion(pricing.prompt)}`)
      }
      if (typeof pricing.completion === 'number' && Number.isFinite(pricing.completion)) {
        parts.push(`${t('priceFieldCompletion')} ${pricePerMillion(pricing.completion)}`)
      }
      if (typeof pricing.cacheRead === 'number' && Number.isFinite(pricing.cacheRead)) {
        parts.push(`${t('priceFieldCacheRead')} ${pricePerMillion(pricing.cacheRead)}`)
      }
      return parts.length > 0 ? parts.join(' · ') : null
    }

    function healthTrendText(t, trend) {
      if (trend === 'up') return t('healthTrendUp')
      if (trend === 'down') return t('healthTrendDown')
      if (trend === 'stable') return t('healthTrendStable')
      return null
    }

    function healthProviderSummary(provider) {
      const summary = provider?.summary
      if (summary !== null && typeof summary === 'object') return summary
      const endpoints = Array.isArray(provider?.endpoints) ? provider.endpoints : []
      const worst = (field) => {
        const values = endpoints.map((endpoint) => endpoint?.[field])
        if (values.length === 0 || values.some((value) => typeof value !== 'number' || !Number.isFinite(value))) return null
        return Math.min(...values)
      }
      const statuses = endpoints.map((endpoint) => endpoint?.status)
        .filter((value) => typeof value === 'number' && Number.isFinite(value))
      const failing = statuses.find((value) => value !== 0)
      return {
        status: failing !== undefined
          ? failing
          : (endpoints.length > 0 && statuses.length === endpoints.length ? 0 : null),
        uptime5m: worst('uptime5m'),
        uptime30m: worst('uptime30m'),
        uptime1d: worst('uptime1d'),
        endpointCount: endpoints.length,
      }
    }

    function healthMenuText(t, provider, summary) {
      const status = { status: summary.status }
      return healthStateText(t, provider.health, status)
    }

    function HealthEndpoints(props) {
      const t = props.t
      const provider = props.provider
      const [expanded, setExpanded] = useState(false)
      const endpoints = Array.isArray(provider.endpoints) ? provider.endpoints : []
      const summary = healthProviderSummary(provider)
      const aggregate = endpoints.length > 1
      return h('div', { key: provider.slug, className: 'orrt-healthRow' },
        h('div', { className: 'orrt-healthRow' },
          h('code', { className: 'orrt-healthSlug' }, String(provider.slug)),
          aggregate
            ? h('span', { className: 'orrt-healthMeta', title: t('healthWorstHint') }, t('healthEndpointsCount', { n: endpoints.length }))
            : null,
          aggregate
            ? h('button', {
              type: 'button', className: 'orrt-healthBtn', 'aria-expanded': expanded,
              onClick: () => setExpanded((value) => !value),
            }, expanded ? t('healthHideEndpoints') : t('healthShowEndpoints'))
            : null),
        endpoints.length === 0
          ? h('span', { className: 'orrt-healthMeta orrt-healthWarn' }, t('healthNotListed'))
          : aggregate && !expanded
            ? h('div', { className: 'orrt-healthRow' },
              h('span', {
                className: `orrt-healthMeta ${summary.status === 0 ? 'orrt-healthOk' : 'orrt-healthErr'}`,
              }, healthMenuText(t, provider, summary)),
              h('span', { className: 'orrt-healthMeta' }, `${t('health5m')} ${healthUptime(summary.uptime5m)}`),
              h('span', { className: 'orrt-healthMeta' }, `${t('health30m')} ${healthUptime(summary.uptime30m)}`),
              h('span', { className: 'orrt-healthMeta' }, `${t('health1d')} ${healthUptime(summary.uptime1d)}`),
              healthTrendText(t, summary.trend)
                ? h('span', { className: 'orrt-healthMeta' }, `${t('healthTrendLabel')}: ${healthTrendText(t, summary.trend)}`)
                : null)
            : endpoints.map((endpoint) => h('div', { key: endpoint.slug, className: 'orrt-healthRow' },
              h('code', { className: 'orrt-healthSlug' }, String(endpoint.slug)),
              h('span', {
                className: `orrt-healthMeta ${endpoint.status === 0 ? 'orrt-healthOk' : 'orrt-healthErr'}`,
              }, healthStateText(t, provider.health, endpoint)),
              h('span', { className: 'orrt-healthMeta' }, `${t('health5m')} ${healthUptime(endpoint.uptime5m)}`),
              h('span', { className: 'orrt-healthMeta' }, `${t('health30m')} ${healthUptime(endpoint.uptime30m)}`),
              h('span', { className: 'orrt-healthMeta' }, `${t('health1d')} ${healthUptime(endpoint.uptime1d)}`),
              healthTrendText(t, endpoint.trend)
                ? h('span', { className: 'orrt-healthMeta' }, `${t('healthTrendLabel')}: ${healthTrendText(t, endpoint.trend)}`)
                : null,
              endpoint.quantization
                ? h('span', { className: 'orrt-healthMeta' }, `${t('healthQuant')}: ${endpoint.quantization}`)
                : null,
              healthPriceLine(t, endpoint.pricing)
                ? h('span', { className: 'orrt-healthMeta' }, healthPriceLine(t, endpoint.pricing))
                : null)))
    }

    function HealthCard(props) {
      const t = props.t
      const health = props.health ?? null
      if (health === null || health.enabled === false) return null
      const models = Array.isArray(health.models) ? health.models : []
      const busy = props.busy || health.checking === true
      const cooldownSeconds = typeof health.cooldownRemainingMs === 'number' && health.cooldownRemainingMs > 0
        ? Math.max(1, Math.ceil(health.cooldownRemainingMs / 1000)) : 0
      const cooling = cooldownSeconds > 0
      return h('div', { className: 'orrt-panelCard', role: 'region', 'aria-label': t('healthTitle') },
        h('div', { className: 'orrt-panelHead' },
          h('span', { className: 'orrt-panelSection' }, t('healthTitle')),
          h('button', {
            type: 'button', className: 'orrt-healthBtn', disabled: busy || cooling,
            onClick: () => { void props.check() },
          }, busy ? t('healthChecking') : (cooling ? t('healthCooldown', { seconds: cooldownSeconds }) : t('healthCheckNow')))),
        h('p', { className: 'orrt-panelHint' }, t('healthHint')),
        health.error ? h('p', { className: 'orrt-recoveryError', role: 'alert' }, t('healthError', { message: health.error })) : null,
        props.error ? h('p', { className: 'orrt-recoveryError', role: 'alert' }, props.error) : null,
        health.checkedAt
          ? h('span', { className: 'orrt-panelHint' }, t('healthUpdated', { time: healthTime(health.checkedAt) }))
          : null,
        health.nextCheckAt
          ? h('span', { className: 'orrt-panelHint' }, t('healthNext', { time: healthTime(health.nextCheckAt) }))
          : null,
        Array.isArray(health.priceChanges) && health.priceChanges.length > 0
          ? h('div', { className: 'orrt-panelCard orrt-panelWarn', role: 'alert' },
            h('span', { className: 'orrt-panelSection' }, t('priceChangesTitle')),
            h('span', { className: 'orrt-panelHint' }, t('priceChangesHint')),
            health.priceChanges.map((change, index) => h('div', {
              key: `${change.route}\u0000${change.model}\u0000${change.slug}\u0000${change.at}:${index}`,
              className: 'orrt-priceChange',
            },
            h('code', null, `${change.route && change.route !== '*' ? `${change.route} → ` : ''}${change.model} / ${change.slug}`),
            Array.isArray(change.changes)
              ? change.changes.map((entry) => h('span', { key: entry.field },
                `${priceFieldLabel(t, entry.field)} ${pricePerMillion(entry.before)} → ${pricePerMillion(entry.after)}`))
              : null,
            h('span', null, healthTime(change.at)))))
          : null,
        models.length === 0
          ? h('span', { className: 'orrt-panelHint' }, t('healthNoData'))
          : models.map((entry) => h('div', { key: `${entry.route ?? '*'}::${entry.model}`, className: 'orrt-panelCard' },
            h('code', { className: 'orrt-healthSlug' }, entry.route && entry.route !== '*'
              ? `${entry.route} → ${entry.model}` : String(entry.model)),
            entry.error
              ? h('p', { className: 'orrt-recoveryError', role: 'alert' }, t('healthModelError', { model: entry.model, message: entry.error }))
              : null,
            Array.isArray(entry.providers) && entry.providers.length > 0
              ? entry.providers.map((provider) => h(HealthEndpoints, {
                key: provider.slug, t, provider,
              }))
              : h('span', { className: 'orrt-panelHint' }, t('healthNoProviders')))))
    }

    function recoveryDoneKey(action) {
      if (action === 'retry-first') return 'recoveryRetryDone'
      if (action === 'clear') return 'recoveryBackDone'
      return 'recoveryChoiceDone'
    }

    function RecoveryOfferCard(props) {
      const t = props.t
      const offer = props.offer ?? {}
      const health = props.health ?? null
      const durations = Array.isArray(props.durations) && props.durations.length > 0
        ? props.durations : RECOVERY_DURATIONS_MS
      const defaultDuration = durations.includes(props.defaultDurationMs)
        ? props.defaultDurationMs : durations[0]
      const [durationMs, setDurationMs] = useState(defaultDuration)
      const [expandedProvider, setExpandedProvider] = useState('')
      const model = String(offer.model ?? '')
      const providers = Array.isArray(offer.tried) && offer.tried.length > 0
        ? offer.tried.join(', ')
        : (Array.isArray(offer.order) ? offer.order.join(', ') : '')
      const detail = offer.attempted === 0
        ? t('recoveryOfferCooling', { providers })
        : t('recoveryOfferFailed', { providers, error: offer.lastError || t('unknownError') })
      const routeMatched = health !== null && Array.isArray(health.models)
        ? health.models.find((entry) => entry.model === String(offer.model ?? '')
          && entry.route === offer.route)
        : undefined
      const healthModel = health !== null && Array.isArray(health.models)
        ? (routeMatched ?? health.models.find((entry) => entry.model === String(offer.model ?? '') && entry.route === '*'))
        : undefined
      const healthProviders = healthModel !== undefined && Array.isArray(healthModel.providers)
        ? healthModel.providers : null
      const busy = props.busy !== ''
      return h('div', {
        className: 'orrt-recoveryCard', role: 'group', 'aria-label': t('panelRecovery'),
        'aria-live': 'polite',
      },
        h('span', { className: 'orrt-recoveryTitle' }, t('recoveryOfferTitle', { model })),
        h('span', { className: 'orrt-recoveryHint' }, t('recoveryScope', { model, route: String(offer.route ?? '') })),
        h('span', { className: 'orrt-recoveryText' }, detail),
        health !== null && health.enabled !== false
          ? h('div', { className: 'orrt-recoveryHealth' },
            h('span', { className: 'orrt-recoveryHint' }, t('recoveryHealthTitle')),
            healthProviders === null || !Array.isArray(offer.order) || offer.order.length === 0
              ? h('span', { className: 'orrt-recoveryHint' }, t('recoveryHealthNoData'))
              : offer.order.map((slug) => {
                const provider = healthProviders.find((entry) => entry.slug === slug)
                const summary = healthProviderSummary(provider)
                const endpoints = Array.isArray(provider?.endpoints) ? provider.endpoints : []
                const expandable = endpoints.length > 1
                const expanded = expandable && expandedProvider === slug
                return h('div', { key: slug, className: 'orrt-recoveryHealthRow' },
                  h('div', { className: 'orrt-recoveryRow' },
                    h('span', { className: 'orrt-recoveryHint' },
                      h('code', null, String(slug)),
                      ` — ${t('health5m')} ${healthUptime(summary.uptime5m)} · ${t('health30m')} ${healthUptime(summary.uptime30m)}`),
                    expandable
                      ? h('button', {
                        type: 'button', className: 'orrt-healthBtn', 'aria-expanded': expanded,
                        onClick: () => setExpandedProvider((current) => current === slug ? '' : slug),
                      }, expanded ? t('healthHideEndpoints') : t('healthShowEndpoints'))
                      : null),
                  expanded
                    ? endpoints.map((endpoint) => h('span', { key: endpoint.slug, className: 'orrt-recoveryHint' },
                      h('code', null, String(endpoint.slug)),
                      ` — ${t('health5m')} ${healthUptime(endpoint.uptime5m)} · ${t('health30m')} ${healthUptime(endpoint.uptime30m)}`))
                    : null)
              }),
            healthProviders === null && Array.isArray(offer.order) && offer.order.length > 0
              ? offer.order.map((slug) => h('span', { key: `missing:${slug}`, className: 'orrt-recoveryHint' },
                h('code', null, String(slug)),
                ` — ${t('health5m')} — · ${t('health30m')} —`))
              : null,
            health.checkedAt
              ? h('span', { className: 'orrt-recoveryHint' }, t('recoveryHealthLastCheck', { time: healthTime(health.checkedAt) }))
              : null)
          : null,
        h('span', { className: 'orrt-recoveryHint' }, t('recoveryChoiceHint')),
        props.hasActiveOverride
          ? h('span', { className: 'orrt-recoveryHint' }, t('recoveryReplacesActive'))
          : null,
        h('div', { className: 'orrt-recoveryRow' },
          h('button', {
            type: 'button', className: 'orrt-recoveryBtn orrt-recoveryBtnPrimary', disabled: busy,
            onClick: () => { void props.run('retry-first', offer) },
          }, t('recoveryRetryFirst')),
          h('span', { className: 'orrt-recoveryHint' }, t('recoveryRetryHint'))),
        h('div', { className: 'orrt-recoveryRow' },
          h('span', { className: 'orrt-recoveryHint' }, t('recoveryDirectHint')),
          h('span', { className: 'orrt-recoveryHint' }, t('recoveryFallbackHint'))),
        h('div', { className: 'orrt-recoveryRow' },
          h('label', { className: 'orrt-recoveryLabel' }, t('recoveryDuration'),
            h('select', {
              className: 'orrt-recoverySelect', value: String(durationMs), disabled: busy,
              'aria-label': t('recoveryDuration'),
              onChange: (event) => setDurationMs(Number(event.target.value)),
            }, durations.map((ms) => h('option', { key: String(ms), value: String(ms) }, `${Math.round(ms / 60000)} min`)))),
          h('button', {
            type: 'button', className: 'orrt-recoveryBtn', disabled: busy,
            title: t('recoveryDirectHint'),
            onClick: () => { void props.run('direct', offer, durationMs) },
          }, t('recoveryDirect')),
          h('button', {
            type: 'button', className: 'orrt-recoveryBtn', disabled: busy,
            title: t('recoveryFallbackHint'),
            onClick: () => { void props.run('allow-fallback', offer, durationMs) },
          }, t('recoveryAllowFallback'))),
        busy ? h('span', { className: 'orrt-recoveryHint', role: 'status' }, t('recoveryApplying')) : null,
        h('span', { className: 'orrt-recoveryHint' }, t('recoveryCostWarning')))
    }

    function RecoveryActiveCard(props) {
      const t = props.t
      const override = props.override ?? {}
      const minutes = Math.max(1, Math.ceil((override.remainingMs ?? 0) / 60000))
      const titleKey = override.mode === 'direct' ? 'recoveryActiveDirect' : 'recoveryActiveFallback'
      return h('div', { className: 'orrt-recoveryCard orrt-recoveryActive', role: 'status' },
        h('span', { className: 'orrt-recoveryTitle' }, t(titleKey, {
          model: String(override.model ?? ''), n: minutes,
        })),
        h('span', { className: 'orrt-recoveryHint' }, t('recoveryScope', {
          model: String(override.model ?? ''), route: String(override.route ?? ''),
        })),
        override.mode === 'direct'
          ? h('span', { className: 'orrt-recoveryHint' }, t('recoveryDirectUnobserved'))
          : null,
        props.busy !== '' ? h('span', { className: 'orrt-recoveryHint', role: 'status' }, t('recoveryApplying')) : null,
        h('div', { className: 'orrt-recoveryRow' },
          h('button', {
            type: 'button', className: 'orrt-recoveryBtn', disabled: props.busy !== '',
            onClick: () => { void props.run('clear', override) },
          }, t('recoveryBack'))))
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
        Row(t('panelTokens'), `${fmtInt(safe?.inputTokens)} ${t('panelInputTokens')} + ${fmtInt(safe?.outputTokens)} ${t('panelOutputTokens')}`),
        Row(t('panelCacheRead'), fmtInt(safe?.cacheReadTokens)),
        Row(t('panelCacheWrite'), fmtInt(safe?.cacheWriteTokens)),
        Row(t('panelCache'), pct(ratio) ?? '—'),
        Row(t('panelCost'), safe === null ? '—'
          : `${t('panelActual')}: ${fmtUsd(safe.actualUsd) ?? '—'}${safe.actualMissing > 0 ? ` (${safe.actualMissing} ${t('panelActualMissing')})` : ''} · ${t('panelEstimated')}: ${fmtUsd(safe.estimatedUsd) ?? '—'}${safe.estimatedMissing > 0 ? ` (${safe.estimatedMissing} ${t('panelEstimatedMissing')})` : ''}`),
        Row(t('panelRequests'), fmtInt(safe?.attempts)))
    }

    function RoutingPanel(props) {
      const t = usePluginT()
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const { phase, value, error, errorCode, errorParams, refresh } = useTelemetry(sessionId)
      const [feedback, setFeedback] = useState('')
      useEffect(() => {
        if (feedback === '') return undefined
        const timer = setTimeout(() => setFeedback(''), 8000)
        return () => clearTimeout(timer)
      }, [feedback])
      const onRecoveryDone = useCallback((action) => {
        setFeedback(t(recoveryDoneKey(action)))
      }, [t])
      const recovery = useRecoveryAction(t, onRecoveryDone, refresh)
      const healthCheck = useHealthCheck(t, refresh)
      if (value === null) {
        return h('div', { className: 'orrt-panel' },
          h('p', { className: 'orrt-panelHint' }, phase === 'error' ? t('panelError', { message: translateDiagnostic(t, errorCode, error, errorParams) }) : t('panelLoading')))
      }
      const telemetry = value.telemetry ?? null
      const last = telemetry?.last ?? null
      const enabled = value.enabled !== false
      const recoveryState = value.recovery ?? {}
      const offers = Array.isArray(recoveryState.offers) ? recoveryState.offers : []
      const overrides = Array.isArray(recoveryState.overrides) ? recoveryState.overrides : []
      const durations = Array.isArray(value.recoveryDurationsMs) ? value.recoveryDurationsMs : RECOVERY_DURATIONS_MS
      const defaultDurationMs = Number.isFinite(value.defaultRecoveryMs) ? value.defaultRecoveryMs : DEFAULT_RECOVERY_MS
      if (value.sidebar === false) return null
      const priceChanges = Array.isArray(value.health?.priceChanges)
        ? value.health.priceChanges.filter((change) => change.at === value.health.checkedAt)
        : []
      const overview = [
        !enabled ? h('p', { className: 'orrt-panelHint orrt-warn' }, t('panelDisabled')) : null,
        feedback !== '' ? h('p', { className: 'orrt-recoveryOk', role: 'status' }, feedback) : null,
        recovery.error !== '' ? h('p', { className: 'orrt-recoveryError', role: 'alert' }, recovery.error) : null,
        offers.length > 0
          ? h('div', { className: 'orrt-panelCard' },
            h('span', { className: 'orrt-panelSection' }, t('panelRecovery')),
            offers.map((offer, index) => h(RecoveryOfferCard, {
              key: `offer:${offer.route}\u0000${offer.model}:${index}`,
              t, offer, busy: recovery.busy, run: recovery.run,
              durations, defaultDurationMs,
              health: value.health ?? null,
            })))
          : null,
        overrides.length > 0
          ? h('div', { className: 'orrt-panelCard' },
            h('span', { className: 'orrt-panelSection' }, t('panelRecoveryActive')),
            overrides.map((override, index) => h(RecoveryActiveCard, {
              key: `override:${override.route}\u0000${override.model}:${index}`,
              t, override, busy: recovery.busy, run: recovery.run,
            })))
          : null,
        h(HealthCard, { t, health: value.health ?? null, busy: healthCheck.busy, error: healthCheck.error, check: healthCheck.check }),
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
              ? h('span', { className: 'orrt-panelHint' }, t('panelProviderSource', { source: providerSourceText(t, last.effectiveProviderSource) }))
              : null,
            Row(t('panelRequested'), h('code', null, String(last.requestedProvider ?? '—'))),
            Row(t('panelFallback'), last.fallback ? `${t('panelYes')}${last.fallbackReason ? ` — ${fallbackReasonText(t, last.fallbackReason)}` : ''}` : t('panelNo')),
            Row(t('panelModel'), h('code', null, String(last.model ?? '—'))),
            Row(t('panelStatus'), statusTextFor(t, last.status)),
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
      ]
      return h('div', { className: 'orrt-panel' },
        h('div', { className: 'orrt-panelHead' },
          h('div', null,
            h('h2', { className: 'orrt-panelTitle' }, t('panelTitle')),
            h('p', { className: 'orrt-panelHint' }, t('panelSubtitle'))),
          typeof props.openDiagnostics === 'function'
            ? h('button', {
              type: 'button', className: 'orrt-healthBtn',
              onClick: () => { props.openDiagnostics() },
            }, t('openDiagnosticsTab'))
            : null),
        overview,
        priceChanges.length > 0
          ? h('div', { className: 'orrt-notice', role: 'status' },
            h('div', { className: 'orrt-noticeText' },
              h('strong', null, `${t('noticeTitle')}: `),
              t('priceChangedNotice', { n: priceChanges.length })))
          : null,
        h('p', { className: 'orrt-panelHint' }, t('panelUpdated', { time: new Date().toLocaleTimeString(effectiveLocale() === 'pt' ? 'pt-PT' : effectiveLocale()) })))
    }

    function DiagnosticsPanel(props) {
      const t = usePluginT()
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const { phase, value, error, errorCode, errorParams } = useTelemetry(sessionId)
      const [dismissedAt, setDismissedAt] = useState(null)
      if (value === null) {
        return h('div', { className: 'orrt-panel' },
          h('p', { className: 'orrt-panelHint' }, phase === 'error' ? t('panelError', { message: translateDiagnostic(t, errorCode, error, errorParams) }) : t('panelLoading')))
      }
      if (value.sidebar === false) return null
      const telemetry = value.telemetry ?? null
      const breakers = Array.isArray(value.breakers) ? value.breakers : []
      const stickyProviders = Array.isArray(value.stickyProviders) ? value.stickyProviders : []
      const warnings = Array.isArray(telemetry?.warnings) ? telemetry.warnings : []
      const visibleWarnings = warnings.filter((entry) => entry?.at !== dismissedAt)
      return h('div', { className: 'orrt-panel' },
        h('div', { className: 'orrt-panelHead' },
          h('div', null,
            h('h2', { className: 'orrt-panelTitle' }, t('diagnosticsTitle')),
            h('p', { className: 'orrt-panelHint' }, t('diagnosticsHint')))),
        stickyProviders.length > 0
          ? h('div', { className: 'orrt-panelCard' },
            h('span', { className: 'orrt-panelSection' }, t('panelSticky')),
            stickyProviders.slice(0, 4).map((entry) => h('div', { key: `${entry.route}\u0000${entry.model}`, className: 'orrt-panelRow' },
              h('span', { className: 'orrt-panelKey' }, `${entry.route}/${entry.model}`),
              h('span', { className: 'orrt-panelVal' }, h('code', null, String(entry.provider ?? '—'))))))
          : null,
        h('div', { className: 'orrt-panelCard' },
          h('span', { className: 'orrt-panelSection' }, t('panelBreakers')),
          breakers.length === 0
            ? h('span', { className: 'orrt-panelHint' }, t('panelBreakersEmpty'))
            : breakers.map((entry) => h('div', { key: String(entry.key), className: 'orrt-panelRow' },
              h('span', { className: 'orrt-panelKey' }, String(entry.key).split('\u0000').slice(-1)[0]),
              h('span', { className: 'orrt-panelVal' },
                t('panelBreakerRemaining', {
                  n: Math.ceil((entry.remainingMs ?? 0) / 1000),
                  reason: breakerReasonText(t, entry.lastReason),
                }) + (entry.streak > 1 ? ` ${t('panelBreakerStreak', { n: entry.streak })}` : ''))))),
        h('div', { className: 'orrt-panelCard' },
          h('span', { className: 'orrt-panelSection' }, t('panelWarnings')),
          visibleWarnings.length === 0
            ? h('span', { className: 'orrt-panelHint' }, t('panelWarningsEmpty'))
            : visibleWarnings.slice(0, 6).map((entry, i) => h('div', { key: `${entry.at}-${i}`, className: 'orrt-panelWarnHead' },
              h('span', { className: 'orrt-panelWarnText' }, warningText(t, entry)),
              h('button', {
                type: 'button', className: 'orrt-panelDismiss', 'aria-label': t('panelDismiss'),
                onClick: () => setDismissedAt(entry.at),
              }, '×')))),
        h('p', { className: 'orrt-panelHint' }, t('panelLogInfo', { state: value.log?.enabled ? t('panelLogOn') : t('panelLogOff') })),
        h('p', { className: 'orrt-panelHint' }, t('panelUpdated', { time: new Date().toLocaleTimeString(effectiveLocale() === 'pt' ? 'pt-PT' : effectiveLocale()) })))
    }

    function SidebarOpenButton(props) {
      const t = usePluginT()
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
      wide ? h('span', { className: 'orrt-sideBtnLabel' }, t('sidebarOpen')) : null,
      value !== null && value.recoveryPending === true
        ? h('span', { className: 'orrt-panelTag', role: 'status' }, '!')
        : null)
    }

    function ComposerNotice(props) {
      const t = usePluginT()
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const { value, refresh } = useTelemetry(sessionId)
      const [dismissed, setDismissed] = useState(null)
      const [feedback, setFeedback] = useState('')
      useEffect(() => {
        if (feedback === '') return undefined
        const timer = setTimeout(() => setFeedback(''), 8000)
        return () => clearTimeout(timer)
      }, [feedback])
      const onRecoveryDone = useCallback((action) => {
        setFeedback(t(recoveryDoneKey(action)))
      }, [t])
      const recovery = useRecoveryAction(t, onRecoveryDone, refresh)
      if (value !== null && value.sidebar === false) return null
      const warnings = Array.isArray(value?.telemetry?.warnings) ? value.telemetry.warnings : []
      const latest = warnings[0]
      const recoveryState = value?.recovery ?? {}
      const offers = Array.isArray(recoveryState.offers) ? recoveryState.offers : []
      const overrides = Array.isArray(recoveryState.overrides) ? recoveryState.overrides : []
      const durations = Array.isArray(value?.recoveryDurationsMs) ? value.recoveryDurationsMs : RECOVERY_DURATIONS_MS
      const defaultDurationMs = Number.isFinite(value?.defaultRecoveryMs) ? value.defaultRecoveryMs : DEFAULT_RECOVERY_MS
      const priceChanges = Array.isArray(value?.health?.priceChanges)
        ? value.health.priceChanges.filter((change) => change.at === value.health.checkedAt)
        : []
      const genericWarning = latest !== undefined
        && latest.kind !== 'no-option' && latest.kind !== 'recovery-offer'
        && dismissed !== latest.at ? latest : undefined
      const nodes = []
      overrides.forEach((override, index) => {
        nodes.push(h(RecoveryActiveCard, {
          key: `override:${override.route}\u0000${override.model}:${index}`,
          t, override, busy: recovery.busy, run: recovery.run,
        }))
      })
      offers.forEach((offer, index) => {
        nodes.push(h(RecoveryOfferCard, {
          key: `offer:${offer.route}\u0000${offer.model}:${index}`,
          t, offer, busy: recovery.busy, run: recovery.run,
          durations, defaultDurationMs, hasActiveOverride: overrides.length > 0,
          health: value?.health ?? null,
        }))
      })
      if (feedback !== '') {
        nodes.push(h('div', { key: 'feedback', className: 'orrt-notice', role: 'status' },
          h('span', { className: 'orrt-noticeText orrt-recoveryOk' }, feedback)))
      }
      if (recovery.error !== '') {
        nodes.push(h('div', { key: 'error', className: 'orrt-notice', role: 'alert' },
          h('span', { className: 'orrt-noticeText orrt-recoveryError' }, recovery.error)))
      }
      if (genericWarning !== undefined) {
        nodes.push(h('div', { key: `warning:${genericWarning.at}`, className: 'orrt-notice', role: 'status' },
          h('div', { className: 'orrt-noticeText' },
            h('strong', null, `${t('noticeTitle')}: `), warningText(t, genericWarning)),
          h('button', {
            type: 'button', className: 'orrt-panelDismiss', 'aria-label': t('noticeDismiss'),
            onClick: () => setDismissed(genericWarning.at),
          }, '×')))
      }
      if (priceChanges.length > 0) {
        nodes.push(h('div', { key: `price:${priceChanges[0].at}:${priceChanges.length}`, className: 'orrt-notice', role: 'status' },
          h('div', { className: 'orrt-noticeText' },
            h('strong', null, `${t('noticeTitle')}: `),
            t('priceChangedNotice', { n: priceChanges.length }))))
      }
      if (nodes.length === 0) return null
      return h('div', { className: 'orrt-noticeWrap' }, nodes)
    }

    function SidebarTabTitle() {
      const t = usePluginT()
      return h(React.Fragment, null, t('sidebarTitle'))
    }

    function DiagnosticsTabTitle() {
      const t = usePluginT()
      return h(React.Fragment, null, t('diagnosticsTitle'))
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
          const locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined
          if (locale !== undefined) {
            if (typeof locale.register === 'function') {
              ctx.effect(() => locale.register(NS, { en: DICTIONARIES.en, fr: DICTIONARIES.fr, pt: DICTIONARIES.pt }), 'openrouter-routing: dictionaries')
            }
            try {
              const snapshot = typeof locale.getLocale === 'function' ? locale.getLocale() : locale.getSnapshot?.()
              if (snapshot !== null && typeof snapshot === 'object' && typeof snapshot.active === 'string') setHostLocale(snapshot.active)
            } catch { /* ignore */ }
            if (typeof locale.subscribe === 'function') {
              ctx.effect(() => {
                const unsubscribe = locale.subscribe(() => {
                  try {
                    const next = typeof locale.getLocale === 'function' ? locale.getLocale() : locale.getSnapshot?.()
                    setHostLocale(next?.active ?? '')
                  } catch { /* ignore */ }
                })
                return unsubscribe
              }, 'openrouter-routing: locale subscription')
            }
          }
          try {
            if (typeof localStorage !== 'undefined') {
              const stored = localStorage.getItem(LANG_STORAGE_KEY)
              if (stored !== null) setLanguagePreference(stored)
            }
          } catch { /* ignore */ }
          // One-time startup read: the sidebar button/panel can be opened
          // without ever visiting the configuration page, and a fresh browser
          // has no localStorage mirror yet.
          ctx.effect(() => {
            let cancelled = false
            const fetchLanguage = async () => {
              try {
                const response = await fetch(LANGUAGE_PATH)
                if (!response.ok) return
                const data = await response.json()
                if (!cancelled && data !== null && typeof data === 'object' && typeof data.language === 'string') {
                  adoptServerLanguage(data.language)
                }
              } catch { /* ignore */ }
            }
            void fetchLanguage()
            return () => { cancelled = true }
          }, 'openrouter-routing: initial language')
          const meta = { name: 'plugins.bundle.config', key: PACKAGE_NAME }
          if (locale !== undefined) meta.locale = NS
          slots.inject('plugins.bundle.config', () => slots.register(
            meta,
            (props) => h(BundleConfigView, props ?? {}),
          ))

          const openDiagnostics = () => {
            try {
              const sidebarRight = typeof ctx.get === 'function' ? ctx.get('sidebarRight') : undefined
              if (sidebarRight !== undefined && typeof sidebarRight.openTab === 'function') {
                sidebarRight.openTab(DIAGNOSTICS_KIND)
              }
            } catch { /* ignore */ }
          }
          // Right-sidebar telemetry panel. The `sidebar` config toggle hides
          // these entries at render time; the configuration page and host
          // routes stay usable either way.
          ctx.effect(() => slots.inject('sidebar.right.pane.tab', () => slots.register(
            { name: 'sidebar.right.pane.tab', key: PACKAGE_NAME, locale: NS },
            (props) => h(RoutingPanel, { ...(props ?? {}), openDiagnostics }),
          )), 'openrouter-routing: sidebar panel')
          // Live chip title: re-renders with the plugin's interface language
          // instead of keeping the text captured when the tab was opened.
          ctx.effect(() => slots.inject('sidebar.right.pane.tab.title', () => slots.register(
            { name: 'sidebar.right.pane.tab.title', key: PACKAGE_NAME, locale: NS },
            SidebarTabTitle,
          )), 'openrouter-routing: sidebar tab title')
          // The secondary diagnostics tab keeps breakers, warnings, sticky
          // providers and log status out of the primary usage view.
          ctx.effect(() => slots.inject('sidebar.right.pane.tab', () => slots.register(
            { name: 'sidebar.right.pane.tab', key: DIAGNOSTICS_ID, locale: NS },
            (props) => h(DiagnosticsPanel, props ?? {}),
          )), 'openrouter-routing: diagnostics tab')
          ctx.effect(() => slots.inject('sidebar.right.pane.tab.title', () => slots.register(
            { name: 'sidebar.right.pane.tab.title', key: DIAGNOSTICS_ID, locale: NS },
            DiagnosticsTabTitle,
          )), 'openrouter-routing: diagnostics tab title')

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
            title: () => translate(effectiveLocale(), 'sidebarTitle'),
          }), 'openrouter-routing: sidebar tab type')
          tabCtx.effect(() => tabs.register({
            id: DIAGNOSTICS_ID,
            kind: DIAGNOSTICS_KIND,
            title: () => translate(effectiveLocale(), 'diagnosticsTitle'),
          }), 'openrouter-routing: diagnostics tab type')
        })
      },
    }
  },
})
