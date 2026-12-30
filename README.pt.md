# Roteamento OpenRouter para DeepSeek Harness

Plugin de bundle para escolher **qual provedor upstream do OpenRouter** serve cada modelo já configurado numa rota OpenRouter do DeepSeek Harness (DSH). Funciona com o adapter nativo `@deepseek-ai/dsh-llm-pi-ai`, incluindo mensagens, ferramentas, imagens e raciocínio.

**Português** | [English](README.md)

A interface do plugin está disponível em **inglês**, **francês** e **português de Portugal**. Em **Plug-ins → Roteamento OpenRouter**, o campo **Idioma da interface** permite escolher um destes idiomas ou **Automático** (segue o idioma do DeepSeek Harness). A escolha aplica-se a todo o plugin — página de configuração, painel da barra lateral direita, botão da barra lateral, avisos e título do separador — e fica guardada na configuração do perfil (`language: auto | en | fr | pt`, por omissão `auto`). Não é preciso reiniciar.

## O que faz

- Adiciona uma página de configuração em **Plug-ins → Roteamento OpenRouter**.
- Para cada regra escolhes:
  - a **rota OpenRouter** (ou qualquer rota OpenRouter);
  - o **modelo** (id exato, prefixo como `deepseek`, ou wildcard `deepseek/*`);
  - o **modo**: `Só os provedores escolhidos` (`provider.only`, sem fallback por omissão) ou `Preferir por esta ordem` (`provider.order`, com fallback por omissão);
  - se outros provedores podem ser usados quando os escolhidos não estão disponíveis;
  - os **provedores ou endpoints** (slugs do OpenRouter), escolhidos da lista real de endpoints que servem esse modelo ou escritos à mão. A lista inclui o slug base (ex.: `fireworks`, que abrange todos os endpoints da Fireworks) e variantes específicas (ex.: `fireworks/spot/flex`, `deepinfra/fp8`, `together/spot`).
- A primeira regra que corresponder decide. Uma regra sem provedores desliga o roteamento para esse modelo (útil para excluir um modelo de uma regra mais geral).
- O plugin obtém a lista de provedores disponíveis por modelo diretamente da API pública do OpenRouter; sem rede, podes sempre escrever o slug à mão.
- A configuração é guardada no perfil através do editor de configuração do DSH (`cordis.patch.yml`), não num ficheiro próprio.
- Mostra o **último provedor upstream observado** por cada rota/modelo roteado (secção "Last upstream providers observed" na página), obtido dos metadados de encaminhamento do próprio OpenRouter, juntamente com a preferência enviada.
- **Roteamento adaptativo opt-in** (`adaptive.enabled`, ligado por omissão no perfil): percorre a lista `providers` da regra pela ordem configurada, tentando o provedor seguinte apenas quando o anterior falha, fica em cooldown ou é lento **antes do primeiro token**. O catálogo nunca reordena a lista.
- **Provedor fixo (sticky)** (`adaptive.sticky`, ligado por omissão): quando um provedor serve um pedido saudável passa a ser o primeiro candidato para essa rota/modelo (`stickyMs: 30 min`). Os pedidos seguintes já não voltam ao topo da lista para repetir provedores que falham. Se o provedor memorizado deixar de funcionar, retoma a ordem configurada a partir dele. Editar as regras ou a política adaptativa limpa esta memória.
- **Circuit breaker** por rota/modelo/endpoint: cooldown limitado após o pedido exceder o orçamento de primeiro token (2,5 s de base + 40 ms por cada 1k tokens estimados de prompt; ~200k tokens permite ~10,5 s), taxa de saída anormalmente baixa, falhas repetidas de formato/tool calls, erros HTTP 400/413/422 (`request`), 429 (`rate-limit`) ou 5xx (`server`). Os cooldowns **crescem exponencialmente** com falhas repetidas (`cooldownMs: 180000` de base, `rateLimitCooldownMs: 180000`, `requestCooldownMs: 900000`, ×2 por sequência, teto `maxCooldownMs: 6 h`) e reiniciam com um sucesso ou edição da configuração.
- **Recuperação manual em vez de mudança automática**: quando todos os provedores configurados falham ou estão em pausa, o plugin mantém a regra e mostra no compositor e no painel uma oferta acionável, limitada a essa rota/modelo. As três escolhas são **Tentar novamente desde o primeiro provedor** (limpa o provedor memorizado e os cooldowns desse modelo e recomeça no topo da lista), **Usar o OpenRouter diretamente** durante 10/30/60 min, ou **Manter a minha ordem, permitir fallback** durante 10/30/60 min (`order` + `allow_fallbacks: true`). Um aviso persistente mostra o modo ativo e os minutos restantes, com **Voltar aos meus provedores**. Os modos direto e fallback podem usar provedores fora da lista, com custo/quantização diferentes; nunca alteram a regra guardada.
- **Verificação automática e gratuita do estado dos provedores**: a cada 15 minutos (e no arranque, e quando os modelos ou regras configurados mudam) o plugin lê o catálogo **público** de endpoints do OpenRouter para cada rota/modelo concreto configurado — um GET de metadados por modelo. Não envia prompts, não cria geração e não gasta tokens. O estado e o uptime (5 min / 30 min / 24 h) dos provedores configurados na regra aparecem no painel lateral, agrupados por rota/modelo, com a hora da última/próxima consulta e um botão **Verificar agora**. Uptime nulo aparece como `—` («dados insuficientes»), não como 100%. A verificação manual tem um cooldown de 15 s imposto pelo servidor (`429` com `retryAfterMs`/`errorHealthCooldown`) e o botão mostra os segundos restantes. Um slug inteiro (`fireworks`) com vários endpoints correspondentes aparece com o **pior caso** (uptime mais baixo; indisponível se algum endpoint estiver indisponível; `—` numa série em que algum endpoint não tenha uptime reportado) e pode ser expandido para cada endpoint. O mesmo payload público já inclui os preços por endpoint (entrada, saída, cache lida, cache escrita, USD por token): o health check guarda uma linha de base por rota/modelo/endpoint e levanta um aviso no cartão de saúde e no compositor quando um preço reportado muda entre verificações, mostrando antes → depois por 1M tokens e os últimos valores conhecidos. Um preço em falta nunca cria nem apaga um aviso. A monitorização de preços é apenas deteção e nunca altera o roteamento. Os últimos 8 snapshots por rota/modelo em memória produzem uma tendência simples de 30 min (a cair/estável/a recuperar) apenas com dois valores reportados; são limpos ao desligar/reiniciar o plugin ou ao mudar a política e nunca alimentam roteamento, breakers ou recuperação. A verificação é só de metadados: nunca altera roteamento, breakers, ofertas de recuperação nem as regras guardadas. Opção `healthCheck: true|false` (por omissão `true`). Com `sidebar: false` o cartão fica escondido, o polling em segundo plano para e a rota manual devolve o estado atual sem ir à rede.
- **Painel na sidebar direita** (botão no rodapé da sidebar esquerda → **OpenRouter**): provedor efetivo, flag de fallback, tokens gastos, cache hit/rácio, TTFT, tok/s e custo do turno/sessão, com valores da API e estimativas locais **separados e rotulados**. A vista principal tem scroll vertical próprio, por isso o painel inteiro pode ser percorrido dentro da sidebar do host. Pausas do disjuntor, avisos, provedores fixos e estado do registo passam para um separador próprio **Diagnóstico** na sidebar (com botão/kind próprio ou ligação dentro do painel), mantendo a vista diária curta.
- **Aviso de contenção de escrita**: antes de reenviar contexto grande (≥64k tokens estimados) para um candidato sem cache quente conhecida, avisa no painel/compositor para compactar, limpar ou usar rota leve em turnos curtos.
- **Log JSONL temporário opt-in** (`log: true`): uma linha por tentativa com modelo, provedor pedido/efetivo, motivo de fallback, tokens, cache, latência, custo e generation ID; ficheiros diários em `$DSH_HOME/logs/openrouter-routing/` removidos ao fim de 10 dias. Desligado por omissão.

## Política adaptativa

Configuração no perfil (todos os campos têm defaults sensatos):

```yaml
- id: openrouter-routing
  name: dsh-openrouter-routing
  config:
    enabled: true
    rules: [...]          # formato legado, sem migração
    adaptive:
      enabled: true
      cache: true         # heurística local de cache quente por prefixo
      grace: true         # lentidão antes do 1.º token: tenta o próximo da lista em vez de esperar
      breaker: true       # cooldown por TTFT, tok/s ou falhas
      writeGuard: true    # aviso antes de reenviar contexto grande sem cache
      paidFallback: false # false = para e avisa no fim da lista
      sticky: true        # manter primeiro o último provedor que funcionou (TTL 30 min)
    sidebar: true         # painel e botão na sidebar
    log: false            # JSONL opt-in, retenção 10 dias
    healthCheck: true     # metadados públicos gratuitos a cada 15 min
    language: auto        # interface do plugin: auto (seguir DSH), en, fr ou pt
```

- **Ordem**: `rules[].providers` é a fonte principal e é percorrida exactamente como está. O plugin não consulta o catálogo para reordenar; `orderCandidates` devolve a lista sem alterações. Só afecta `only/order` da regra: `mode: only` e `mode: order` com provedores explícitos tentam cada slug com `provider.only: [slug]` e `allow_fallbacks: false`; o `mode: order` com `allowFallbacks: true` continua a permitir fallback do OpenRouter dentro de cada tentativa.
- **Fallback**: quando o primeiro candidato falha/timeout/cooldown e nada foi emitido ao utilizador, tenta o próximo da lista. Depois de emitido texto, raciocínio ou argumentos de tool não há repetição automática; o pedido termina com erro e o breaker é marcado.
- **Fim da lista**: com todos os candidatos esgotados e `paidFallback: false`, para e avisa ("Paid fallback disabled"). Com `paidFallback: true`, faz uma tentativa final com `order: [...]` + `allow_fallbacks: true` (pode usar pago) e avisa. Quando todos os candidatos estão em cooldown, sonda o primeiro candidato da ordem preferida em vez de recusar o pedido.
- **Último candidato e TTFT**: o corte de primeiro token só se aplica quando há outro candidato configurado disponível para tentar; o último candidato disponível nunca é cortado. O orçamento é `2500 ms + 40 ms por 1k tokens estimados de prompt` (`ttftBudgetMs` em `lib/adaptive.js`), pelo que ~200k tokens dá ~10,5 s; caso contrário pedidos saudáveis com contexto grande seriam abortados.
- **Breaker**: `ttftMs: 2500` base (mais o suplemento por contexto acima), `minTokPerSec: 15` (saída ≥32 tokens), `cooldownMs: 180000`, `rateLimitCooldownMs: 180000`, `requestCooldownMs: 900000`, `cooldownBackoffFactor: 2`, `maxCooldownMs: 21600000` (6 h), 2 falhas consecutivas de erro/formato (pedidos `request`/`rate-limit`/`server` arrefecem de imediato). `stickyMs: 1800000` (30 min); `writeGuardDedupeMs: 300000` (um aviso write-guard por sessão/slug a cada 5 min). Valores em `lib/adaptive.js`; desliga-se com `adaptive.breaker: false` (o sticky continua a funcionar: é independente do breaker).
- **Escolhas de recuperação**: uma regra esgotada regista uma oferta em memória por rota/modelo em `/state` (`recovery.offers`); os modos temporários aparecem em `recovery.overrides`. `POST /api/openrouter-routing/recovery` com `{route, model, action}` aceita `retry-first`, `direct`, `allow-fallback` (mais `durationMs`: 600000, 1800000 ou 3600000) e `clear`. `retry-first` limpa apenas a memória sticky e as entradas do breaker desse modelo; `clear` termina um modo temporário. Editar as regras/configuração adaptativa ou desligar o roteamento limpa ofertas/overrides, breakers e memória sticky. As ofertas e os overrides ficam apenas em memória e não são restaurados depois de reiniciar o plugin ou o DSH. `paidFallback: true` continua a ser um opt-in explícito para um fallback final automático; com o default `false`, o utilizador escolhe no cartão de recuperação.
- **Semântica da recuperação**: `tried` lista os provedores realmente tentados no último pedido; `order` é a lista ordenada de candidatos (incluindo provedores saltados por estarem em pausa no breaker). O cartão de oferta mostra o modelo e a rota e os minutos restantes; o botão da barra lateral leva o marcador `recoveryPending` enquanto houver uma oferta sem resposta. `allow-fallback` começa no topo configurado da lista mesmo que outro provedor esteja sticky e só depois pode usar o fallback do OpenRouter. Em modo `direct` o plugin não interceta os pedidos, por isso o painel de telemetria pode mostrar valores anteriores até o override expirar.
- **Saúde pública**: `HEALTH_INTERVAL_MS = 900000` (15 min) em `lib/health.js`. O agendador corre logo no arranque e depois no intervalo; o temporizador é `unref` e é limpo ao desligar o plugin. Só são consultados alvos rota/modelo concretos (modelos com `/`, sem `*`); regras wildcard/prefixo são resolvidas contra os modelos OpenRouter configurados. Um slug inteiro (`fireworks`) corresponde aos endpoints desse provedor (`fireworks/*`); um slug exato (`fireworks/spot/flex`) corresponde apenas a ele. `/state` inclui `health`; `GET /api/openrouter-routing/health` corre ou devolve a verificação atual (cooldown manual: 15 s). As entradas de saúde são indexadas por rota+modelo, por isso o mesmo modelo em duas rotas nunca mistura provedores. O cartão de recuperação mostra o uptime 5/30 min de cada provedor configurado a partir da correspondência da sua rota+modelo, com `—` quando falta, e nunca altera o modo de recuperação. **São metadados públicos, não uma sonda de disponibilidade:** o uptime exclui pedidos limitados (429) e é nulo sem tráfego suficiente, por isso 100% de uptime não garante que o próximo pedido não receba 429.
- **`grace: false`**: não corta por TTFT antes do 1.º token (espera pelo candidato); falhas e cooldown continuam a seguir a ordem da lista.
- **Testes**: `node --test test/smoke.mjs test/adaptive.mjs test/i18n.mjs test/i18n.functional.mjs test/recovery-ui.mjs test/health.mjs test/health-ui.mjs` (falso `llm`/fetch, sem rede nem escrita no perfil). A suite de recuperação cobre o reset «desde o primeiro» por modelo, modo direto, ordem com fallback do OpenRouter, expiração, validação/reinício e os botões do compositor com 10/30/60 minutos. As suites de saúde cobrem o parsing do catálogo público, correspondência de provedores, o agendador de 15 minutos, nenhum pedido de geração, `/state`/`/health`, desligar a opção, erros de metadados, descarte de resultados antigos e o cartão de saúde no painel lateral.

### Limitações honestas

- O OpenRouter não expõe um campo "cache grátis garantida", "TTFT actual" nem "cache quente". O catálogo `/models/{model}/endpoints` tem preço, cache read, quantização, status/uptime, mas `latency_last_30m` e `throughput_last_30m` estiveram `null` nos 71 endpoints do modelo em 29-12-2026; não há `input_cache_write` no catálogo. TTFT/tok/s são medições locais de relógio; cache-warm e "contexto grande" são heurísticas locais.
- `cache: true` liga a heurística local de cache quente (regista quando houve `cacheReadTokens > 0` para a mesma identidade de sessão/conversa) e o aviso de write guard. O fixar de cada candidato com `only: [slug]` + `allow_fallbacks: false` faz parte da política adaptativa (é isso que garante que a ordem da lista não é contornada pelo roteador). Não garante cache hit nem aquece caches de outro endpoint. O segundo "grátis" é simplesmente o próximo slug da tua lista.
- `usage.cost`/`cost_details` vêm do OpenRouter no chunk final quando presentes; sem eles o custo real fica "não informado pela API" (nunca zero inventado). A estimativa usa os tokens reportados × preço do catálogo em cache; quando falta `input_cache_write`, estima escrita ao preço de input e marca `cacheWriteUnknown`.
- `sidebar: false` esconde o botão/painel/aviso no render e também pára o polling de saúde em segundo plano e as verificações manuais (a rota `/api/openrouter-routing/state` continua disponível).
- A deteção de alterações de preço usa apenas o catálogo público de endpoints já consultado pelo health check, por isso não envia prompts nem gasta tokens. Compara as duas últimas verificações por rota/modelo/endpoint (só sinaliza com dois números finitos), não persiste entre reinícios do plugin e é reiniciada quando as regras/política mudam. Um preço em falta nunca é tratado como alteração, e o catálogo público pode ter atraso face à faturação do OpenRouter.
- O log JSONL é opt-in, nunca guarda prompts nem chaves e falhas de escrita não afectam pedidos.

## Como usar

1. Confirma que tens uma rota OpenRouter configurada em **Definições → Modelos**: uma rota com `baseURL` em `https://openrouter.ai/api/v1` (por exemplo `openrouter` ou uma rota personalizada como `openrouter-primalabs`) e pelo menos um modelo. A chave pode ter o nome que tiver; o plugin reutiliza a referência de credencial da própria rota.
2. Abre **Plug-ins → Roteamento OpenRouter**.
3. Clica **+ Adicionar regra**. A rota e o modelo padrão são pré-preenchidos quando possível.
4. Escolhe o modo e os provedores. A lista "Provedores upstream" é carregada automaticamente para modelos configurados; o botão **Atualizar provedores** volta a consultar o OpenRouter.
5. Clica **Guardar**. O estado "Preferência de provedor ativa para: …" confirma que a regra está a ser aplicada. Se uma regra não corresponder a nenhum modelo OpenRouter configurado, a página avisa que ela não tem efeito.
6. Envia uma mensagem com o modelo roteado. A secção **Last upstream providers observed** atualiza-se sozinha a cada poucos segundos e mostra o provedor que o OpenRouter reportou para esse pedido (e a lista de tentativas quando houve fallback).
7. Se todos os provedores configurados falharem ou estiverem em pausa, o pedido para sem mudar de rota em silêncio. Usa o cartão de recuperação no compositor ou no painel para tentar novamente desde o primeiro provedor, usar o OpenRouter diretamente durante 10/30/60 min, ou manter a ordem com fallback permitido durante esse período. Uma escolha temporária mostra um aviso persistente com os minutos restantes e **Voltar aos meus provedores**. Estas escolhas existem só em runtime e afetam apenas a rota/modelo selecionado.

Exemplo de configuração no perfil:

```yaml
- id: openrouter-routing
  name: dsh-openrouter-routing
  config:
    enabled: true
    rules:
      - model: deepseek/deepseek-v4.1-flash-1214
        mode: only
        providers:
          - deepinfra
        allowFallbacks: false
```

Para usar exatamente o endpoint Fireworks Spot + Flex no modelo atual:

```yaml
rules:
  - model: deepseek/deepseek-v4.1-flash-1214
    mode: only
    providers:
      - fireworks/spot/flex
    allowFallbacks: false
```

O nome da rota (`openrouter-primalabs`, no teu caso) é apenas o nome que o DSH lhe deu; não obriga o pedido a ir para a PrimaLabs. O plugin envia o slug escolhido em `provider.only`/`provider.order`.

## Como funciona

O `pi-ai` já aceita `compat.openRouterRouting`, que envia o campo `provider` no corpo dos pedidos OpenRouter. O DSH 0.4.0 não expõe esse campo na configuração de provedores. Este plugin:

1. lê os perfis pi-ai ativos e os modelos neles configurados;
2. para os modelos que correspondem a uma regra, cria uma rota interna cujos descritores de modelo levam `compat.openRouterRouting` com `only`/`order` e `allow_fallbacks`;
3. interceta o waterfall `llm/stream` e reencaminha o pedido para essa rota interna;
4. o adapter nativo `PiAiAdapter` faz o resto (serialização, ferramentas, imagens, raciocínio, contabilidade, erros e repetições), usando a mesma referência de credencial da rota original;
5. as rotas internas devolvem uma lista de modelos vazia em `listModels()`, por isso não aparecem como provedores duplicados no seletor de modelos.

A rota, o modelo e a chave originais continuam a ser os que o DSH mostra e regista; a substituição só acontece na camada de transporte.

Quando o provedor alternativo está permitido (`allowFallbacks: true`), o OpenRouter pode escolher outro provedor se os escolhidos não estiverem disponíveis; a secção de observações mostra o provedor que o OpenRouter afirma ter servido cada pedido, em vez de o inferir da regra.

## Provedor observado

Os pedidos roteados enviam o cabeçalho `X-OpenRouter-Metadata: enabled`; no chunk final do streaming, o OpenRouter devolve `openrouter_metadata` com o endpoint selecionado (`endpoints.available[].selected`), o resumo do encaminhamento e as tentativas. O plugin lê esse campo sem alterar o conteúdo encaminhado para o adapter, guarda em memória o último resultado por rota/modelo e a página volta a consultá-lo a cada 4 segundos. Se os metadados não vierem (por exemplo, uma cache hit ou um erro anterior ao router), usa o campo `provider` do chunk quando existir; caso contrário mostra "OpenRouter did not report the serving provider for this request."

As observações vivem apenas na memória do processo desde que o plugin arrancou: reiniciar o DSH limpa a lista, e pedidos anteriores ao arranque não aparecem. São mostradas no máximo as 50 mais recentes.

## Se der erro 429 ou 400

- **429 / RATE_LIMIT** (por exemplo `Fireworks` com `limit_source: upstream_provider_shared_pool`): o pool partilhado daquele endpoint está temporariamente limitado. O plugin não contorna o limite por si; usa **Preferir por esta ordem** com `fireworks/spot/flex` primeiro e alternativas fiáveis a seguir (por exemplo `deepinfra/fp8`, `together/spot`), com a caixa de provedor alternativo **desmarcada** para só tentar os endpoints listados. Sem alternativas, desmarca ou usa outro endpoint.
- **400 / invalid_request_error** (por exemplo `Sail Research`): aquele endpoint rejeitou os parâmetros do pedido. Não é um problema do plugin; remove esse endpoint da regra ou põe-no mais abaixo numa lista ordenada. A lista de endpoints do plugin mostra o que existe, mas a compatibilidade real de cada endpoint é validada pelo OpenRouter.

## Limitações

As limitações de formato e de arquitectura são as da secção anterior:
`openai-completions` em rotas OpenRouter configuradas; DSH
0.4.0-rc.1; catálogo público do OpenRouter. A política adaptativa não
altera essas restrições.

- Só se aplica a modelos com protocolo `openai-completions` em rotas cujo `baseURL` seja `openrouter.ai` (ou subdomínios) ou cuja rota se chame `openrouter`.
- Só afeta modelos **já configurados** numa rota OpenRouter do DSH. Adicionar modelos novos continua a ser feito em **Definições → Modelos**.
- Não expõe quantizações, `service_tier` nem proxy de compressão. Para o objetivo pedido — escolher o provedor upstream por modelo — usa apenas `only`/`order` e `allow_fallbacks`.
- Depende de APIs internas do DSH 0.4.0 (`ctx.llm.adapters` e o export `PiAiAdapter`); o `engines.dsh` está fixado a `^0.4.0-rc.1`. Volta a testar depois de atualizar o DSH.
- A lista de provedores por modelo vem da API do OpenRouter e pode estar desatualizada; o pedido real é sempre validado pelo OpenRouter.

## Instalação / remoção

Requer **DeepSeek Harness 0.4.0-rc.1** (o `engines.dsh` está fixado a `^0.4.0-rc.1`).

1. Abre **Plug-ins → Adicionar plug-in** e cola o endereço do repositório:

   ```text
   https://github.com/Arcanjo-Gabriel/dsh-plugin-open-router-providers
   ```

   O DSH instala o bundle a partir do GitHub (também aceita a forma curta `github:Arcanjo-Gabriel/dsh-plugin-open-router-providers` ou um clone local com **caminho local**).
2. Reinicia o DSH se o plugin não aparecer de imediato; a página fica em **Plug-ins → OpenRouter routing**.

Para desativar sem remover: **Plug-ins → OpenRouter routing → Desativar componente**. Para remover: menu `…` → desinstalar. As regras guardadas no perfil podem ser apagadas depois de remover o plugin.

## Testes

```sh
node --test test/smoke.mjs test/adaptive.mjs test/i18n.mjs test/i18n.functional.mjs test/recovery-ui.mjs test/health.mjs test/health-ui.mjs
```

Os testes usam `llm`/`fetch` falsos e não fazem chamadas de rede nem alteram o
perfil. `test/smoke.mjs` verifica o roteamento, os adapters internos e a
observação do provedor. `test/adaptive.mjs` cobre ordem configurada, fallback
pré-conteúdo, breaker, `paidFallback`, telemetria API vs estimativa, write
guard, rotação/limpeza do log JSONL, parser defensivo, recuperação manual
(tentar de novo desde o primeiro por modelo, modo direto, fallback ordenado,
expiração, validação) e `tried` vs `order`. `test/recovery-ui.mjs` exercita os
três botões de recuperação e os payloads de 10/30/60 min. `test/health.mjs`
cobre o parsing do catálogo público, correspondência de provedores, o
agendador de 15 min, verificações manuais, estados desligado/erro e limpeza no
unload. `test/health-ui.mjs` exercita o cartão de saúde no painel e o botão
«Verificar agora», o scroll vertical do painel, o separador Diagnóstico e os avisos de alteração de preço. `test/i18n.mjs` e `test/i18n.functional.mjs` verificam que
os dicionários em inglês, francês e português de Portugal têm exatamente as
mesmas chaves e marcadores, que o endpoint de idioma valida e guarda a
escolha, e que o cliente regista os três dicionários e todas as superfícies da
interface.

## Segurança e privacidade

- A chave da API nunca é copiada para a configuração do plugin; é resolvida pelo adapter pi-ai a partir da referência original.
- A configuração do plugin guarda apenas rota/modelo/modo/provedores, `adaptive`,
  `sidebar`, `log`, `healthCheck` e o `language` da interface.
- As chamadas de rede do plugin são GET de leitura à API pública do OpenRouter: listar os provedores de um modelo quando a página de configuração ou as sugestões de provedor são abertas, e ler o catálogo público de endpoints (estado/uptime/preço) dos modelos concretos configurados a cada 15 minutos para o cartão de saúde. A verificação de saúde não envia prompts nem gerações. Os metadados de encaminhamento chegam na resposta dos pedidos que o DSH já faz. A autenticação e a chave da API ficam no DSH/pi-ai; a configuração do plugin nunca guarda a chave.
- Ofertas/overrides de recuperação, pausas do breaker e saúde dos provedores vivem só em memória e não são escritos no perfil; `healthCheck: false` desliga a verificação pública periódica. A rota de saúde exige a mesma sessão DSH autenticada que as outras rotas do plugin.
- A interface usa apenas tokens de tema do DSH e não carrega pacotes de UI do Harness.
