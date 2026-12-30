# Roteamento OpenRouter

Escolhe, por modelo, que provedor upstream ou endpoint específico o OpenRouter usa. O plugin aplica-se aos modelos já configurados numa rota OpenRouter do DeepSeek Harness e deixa a rota, o modelo e a credencial visíveis no DSH sem alterações.

A interface está disponível em **inglês**, **francês** e **português de Portugal**. Em **Plugins → Roteamento OpenRouter**, o campo **Idioma da interface** permite escolher um destes três idiomas ou **Automático**, que segue o idioma do DeepSeek Harness. A escolha aplica-se a todo o plugin (página de configuração, painel lateral, botão e avisos) e fica guardada no perfil.

## Utilização

1. Abre **Plugins → Roteamento OpenRouter**.
2. Clica em **Adicionar regra**.
3. Confirma a rota e o modelo (preenchidos com o modelo padrão atual quando possível). Podes escrever um id exato, um prefixo como `deepseek` ou um wildcard como `deepseek/*`.
4. Escolhe o modo:
   - **Apenas os provedores escolhidos** — envia `provider.only`; não são permitidas alternativas a menos que assinales a caixa de provedores alternativos.
   - **Preferir por esta ordem** — envia `provider.order`; as alternativas são permitidas por omissão. Desassinala a caixa para tentar apenas os provedores da lista ordenada.
5. Escolhe provedores ou endpoints da lista carregada para o modelo (ou escreve um slug de roteamento à mão). A lista inclui provedores inteiros como `fireworks` e endpoints específicos como `fireworks/spot/flex` ou `deepinfra/fp8`. Usa as setas para reordenar no modo de preferência ordenada.
6. Clica em **Guardar**.

As regras são avaliadas de cima para baixo e a primeira correspondência decide. Uma regra sem provedores exclui esse modelo do roteamento. Se nenhum modelo OpenRouter configurado corresponder a uma regra, a página avisa que a regra não tem efeito.

## O que esperar

Depois de guardar, **Preferência de provedor ativa para: …** confirma que a regra está aplicada. Os pedidos para esse modelo passam pelo adaptador nativo pi-ai com o campo `provider` do OpenRouter preenchido. O seletor de modelos não mostra provedores internos duplicados.

A secção **Últimos provedores upstream observados** mostra o provedor upstream que o OpenRouter indicou para cada pedido encaminhado (rota, modelo, provedor que serviu, preferência enviada e resumo do encaminhamento). É preenchida a partir de `openrouter_metadata` do OpenRouter, que o plugin pede nos pedidos encaminhados, e atualiza-se automaticamente. As observações ficam apenas em memória: começam vazias depois de um reinício e cobrem os pedidos feitos desde que o plugin arrancou.

A política **adaptativa** opcional percorre a lista de provedores da regra pela ordem configurada, tenta o candidato seguinte numa falha antes de qualquer conteúdo ou em pausa, e marca endpoints lentos ou com falhas para uma pausa que começa em 3 minutos e cresce exponencialmente com falhas repetidas (`180000 ms` de base, ×2 por sequência, até 6 h; erros HTTP 400/413/422, 429 e 5xx arrefecem de imediato e também fazem backoff). Um **provedor fixo (sticky)** (`adaptive.sticky`, ligado por omissão) memoriza o último provedor que serviu um pedido saudável e tenta-o primeiro durante 30 minutos (`stickyMs`), pelo que os pedidos seguintes já não voltam ao topo da lista para repetir provedores que falham; editar as regras/configuração adaptativa limpa essa memória. Os avisos write-guard são deduplicados por sessão/slug durante 5 minutos. O corte do primeiro token usa um orçamento que cresce com o prompt estimado (`2500 ms + 40 ms por 1k tokens`, ~10,5 s em 200k tokens), só se aplica quando resta outro candidato disponível e nunca corta o último candidato disponível; quando todos os candidatos estão em pausa, o primeiro candidato da ordem preferida é sondado em vez de recusar o pedido. `paidFallback: false` (por omissão) para e avisa quando a lista configurada se esgota, em vez de enviar um pedido fora da lista. Também regista, por rota/modelo, uma oferta de recuperação acionável em vez de mudar o roteamento em silêncio. A oferta no compositor/painel propõe **Tentar novamente desde o primeiro provedor** (limpa a memória sticky e os cooldowns desse modelo e recomeça no topo da lista), **Usar o OpenRouter diretamente** durante 10/30/60 min, ou **Manter a minha ordem, permitir fallback** durante o mesmo período (`order` com `allow_fallbacks: true`). Os modos temporários mostram um aviso persistente com os minutos restantes e **Voltar aos meus provedores**; aplicam-se apenas a essa rota/modelo, vivem em memória e são limpos ao editar as regras/configuração adaptativa ou desligar o roteamento.  O painel da barra lateral direita mostra também um cartão **Estado dos provedores (catálogo público)**: a cada 15 minutos (e no arranque ou quando os modelos configurados mudam) o plugin faz um GET de metadados públicos por cada modelo concreto configurado, registra estado e uptime (5 min / 30 min / 24 h) dos slugs de provedor da regra, e mostra quando foi a última consulta e quando é a próxima. O botão **Verificar agora** desencadeia a mesma verificação gratuita. Uptime nulo aparece como —; um estado diferente de 0 aparece como indisponível. Não é uma sonda de disponibilidade e não gasta tokens. O painel da barra lateral direita mostra o provedor efetivo, a alternativa, os tokens, a cache, a TTFT, tok/s e o custo do turno/sessão; os valores de `usage.cost` da API ficam separados das estimativas locais do catálogo. Um reenvio de contexto grande para um candidato sem cache quente conhecida gera um aviso no painel/compositor.

Um registo JSONL opt-in (`log: true`) é escrito em `$DSH_HOME/logs/openrouter-routing/`, um ficheiro por dia, apagado após 10 dias.

O nome da rota (`openrouter-primalabs` neste perfil) é apenas uma etiqueta; não força tráfego para a PrimaLabs. Selecionar `fireworks/spot/flex` envia esse slug exato em `provider.only` ou `provider.order`.

Um slug de provedor inteiro como `fireworks` abrange todos os endpoints elegíveis da Fireworks. Um slug de endpoint completo como `fireworks/spot/flex` aponta para esse endpoint específico. Se quiseres a Fireworks Spot/Flex primeiro mas sem falhar quando o pool partilhado está limitado, usa **Preferir por esta ordem**, coloca `fireworks/spot/flex` primeiro, acrescenta um ou dois endpoints fiáveis depois (por exemplo `deepinfra/fp8` e `together/spot`) e deixa a caixa de provedores alternativos desassinalada para usar apenas os endpoints listados.

## Limitações

- Apenas modelos `openai-completions` em rotas cujo URL base é `openrouter.ai` (ou um subdomínio) ou cujo id de rota é `openrouter`.
- Apenas modelos já configurados em **Definições → Modelos**.
- Sem opções de quantização, `service_tier` ou proxy de compressão. Um endpoint de nível pode ainda ser escolhido pelo slug completo, por exemplo `fireworks/spot/flex`.
- A política adaptativa não consegue mudar de provedor depois de texto ou argumentos de ferramentas terem sido emitidos, não garante acertos de cache nem cache quente noutro endpoint, e não conhece TTFT/throughput do lado do provedor a partir do catálogo; essas métricas são medições locais de relógio.
- O custo indicado pela API só está disponível quando o OpenRouter inclui `usage.cost`; caso contrário aparece como em falta. As estimativas do catálogo usam os preços em cache dos endpoints e podem assumir o preço de entrada para escritas de cache quando o endpoint não anuncia um.
- Construído para DSH `0.4.0-rc.1`; testar depois de atualizar o DSH.
- A lista de endpoints vem da API pública do OpenRouter e pode estar desatualizada. O OpenRouter continua a validar cada pedido; um endpoint listado pode estar temporariamente limitado (429) ou rejeitar um pedido (400). Usa alternativas ordenadas ou a caixa de provedores alternativos quando isso acontecer.
