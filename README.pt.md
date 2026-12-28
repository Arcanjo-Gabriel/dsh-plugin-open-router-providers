# Roteamento OpenRouter para DeepSeek Harness

Plugin de bundle para escolher **qual provedor upstream do OpenRouter** serve cada modelo já configurado numa rota OpenRouter do DeepSeek Harness (DSH). Funciona com o adapter nativo `@deepseek-ai/dsh-llm-pi-ai`, incluindo mensagens, ferramentas, imagens e raciocínio.

**Português** | [English](README.md)

A interface do plugin está em inglês.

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

## Como usar

1. Confirma que tens uma rota OpenRouter configurada em **Definições → Modelos**: uma rota com `baseURL` em `https://openrouter.ai/api/v1` (por exemplo `openrouter` ou uma rota personalizada como `openrouter-primalabs`) e pelo menos um modelo. A chave pode ter o nome que tiver; o plugin reutiliza a referência de credencial da própria rota.
2. Abre **Plug-ins → Roteamento OpenRouter**.
3. Clica **+ Adicionar regra**. A rota e o modelo padrão são pré-preenchidos quando possível.
4. Escolhe o modo e os provedores. A lista "Provedores upstream" é carregada automaticamente para modelos configurados; o botão **Atualizar provedores** volta a consultar o OpenRouter.
5. Clica **Guardar**. O estado "Preferência de provedor ativa para: …" confirma que a regra está a ser aplicada. Se uma regra não corresponder a nenhum modelo OpenRouter configurado, a página avisa que ela não tem efeito.
6. Envia uma mensagem com o modelo roteado. A secção **Last upstream providers observed** atualiza-se sozinha a cada poucos segundos e mostra o provedor que o OpenRouter reportou para esse pedido (e a lista de tentativas quando houve fallback).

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

   O DSH instala o bundle a partir do GitHub (também aceita a forma curta
   `github:Arcanjo-Gabriel/dsh-plugin-open-router-providers` ou um clone local com
   **caminho local**).
2. Reinicia o DSH se o plugin não aparecer de imediato; a página fica em **Plug-ins → OpenRouter routing**.

Para desativar sem remover: **Plug-ins → OpenRouter routing → Desativar componente**. Para remover: menu `…` → desinstalar. As regras guardadas no perfil podem ser apagadas depois de remover o plugin.

## Testes

```powershell
node --test test\smoke.mjs
```

Os testes usam um `llm` falso e não fazem chamadas de rede nem alteram o perfil.

## Segurança e privacidade

- A chave da API nunca é copiada para a configuração do plugin; é resolvida pelo adapter pi-ai a partir da referência original.
- A configuração do plugin guarda apenas rota/modelo/modo/provedores.
- A única chamada de rede do próprio plugin é a consulta à API pública do OpenRouter (`/api/v1/models/{modelo}/endpoints` e `/api/v1/providers`) para listar provedores. Os metadados de encaminhamento chegam na resposta dos pedidos que o DSH já faz.
- A interface usa apenas tokens de tema do DSH e não carrega pacotes de UI do Harness.
