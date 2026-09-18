# Runbook — Integração de NF-e (Base ERP by Asaas)

Este documento é operacional: assume que o código já está em produção e ajuda
quem está de plantão a diagnosticar e destravar problemas. Ele não substitui:

- a spec da integração: `public/nfe/nfe_asaas.md`;
- o plano de implementação: `docs/superpowers/plans/2026-09-16-nfe-base-erp.md`
  (seção "Global Constraints" tem as decisões de arquitetura; a Task 9 lista
  os 12 cenários de validação em sandbox).

Toda referência de código abaixo foi conferida no branch `feat/nfe-base-erp`
(HEAD `ec27904`). Onde o comportamento real do Base ERP não está confirmado,
isto é dito explicitamente — ver a seção 10.

## 0. Os estados da nota (para orientação rápida)

`status_nfe` (`db/schema/notas-fiscais.ts`), na ordem do fluxo:

```
DRAFT → ORDER_CREATED → NFE_REQUESTED → NFE_PROCESSING → NFE_AUTHORIZED → NFE_CANCEL_REQUESTED → NFE_CANCELLED
                                              ↘ NFE_ERROR → NFE_REQUESTED (reemissão)
```

As transições permitidas estão em `TRANSICOES_VALIDAS`
(`lib/integrations/base-erp/invoices.ts:14-23`). Qualquer mudança de status
fora desse mapa é rejeitada por `podeTransicionar` — inclusive por dentro do
processamento de webhook. **Nenhum caminho de código escreve
`NFE_AUTHORIZED` ou `NFE_CANCELLED` fora do processamento de webhook**
(`lib/integrations/base-erp/webhook-handler.ts`) — isso é deliberado (§12,
§36.10 da spec): a aplicação nunca declara uma nota autorizada ou cancelada
por conta própria, só a SEFAZ (via Base ERP) faz isso.

**Por isso: nunca "destrave" um estado preso escrevendo `NFE_AUTHORIZED` ou
`NFE_CANCELLED` manualmente no banco sem ter, em mãos, a confirmação real do
Base ERP/SEFAZ (painel ou suporte).** Emissão de NF-e é irreversível — uma
nota autorizada só sai por cancelamento formal perante a SEFAZ. Forjar esse
estado no banco não desfaz o que aconteceu (ou não aconteceu) do lado fiscal.

---

## 1. Variáveis de ambiente

Lidas por `lib/integrations/env.ts`. Duas funções:

- `getIntegrationEnv()` — usada por tudo que fala com o Base ERP
  (`lib/integrations/base-erp/client.ts`). Exige `BASE_ERP_BASE_URL`,
  `BASE_ERP_API_KEY` e `BASE_WEBHOOK_TOKEN`; `ASAAS_BASE_URL` e
  `ASAAS_API_KEY` são opcionais (cobrança Asaas está fora de escopo — ver
  plano, "Fora de escopo").
- `getWebhookToken()` — usada só pela rota `app/api/webhooks/base-erp/route.ts`.
  Exige apenas `BASE_WEBHOOK_TOKEN`. Isto é proposital
  (`lib/integrations/env.ts:54-64`): a rota de webhook nunca fala com a API
  do Base ERP, só valida o header e grava o evento. Se ela exigisse também
  `BASE_ERP_API_KEY`, uma configuração incompleta viraria 500 e o Base ERP
  reentregaria o evento para sempre.

Se qualquer variável obrigatória faltar, `requireEnv` lança:

```
Variável de ambiente <NOME> não configurada. Local: defina no .env. Produção: wrangler secret put <NOME>.
```

(`lib/integrations/env.ts:23-32`, mensagem literal).

### Local

Copie `.env.example` para `.env` e preencha o bloco "Base ERP by Asaas":

```env
BASE_ERP_BASE_URL="https://api-sandbox.baseerp.com.br"
BASE_ERP_API_KEY=""
BASE_WEBHOOK_TOKEN=""
BASE_WEBHOOK_URL="http://localhost:3000/api/webhooks/base-erp"

ASAAS_BASE_URL="https://api-sandbox.asaas.com"
ASAAS_API_KEY=""
```

`BASE_WEBHOOK_TOKEN` não vem do Base ERP — você gera (`openssl rand -hex 32`,
comentário já presente no `.env.example`) e cadastra esse mesmo valor como
`authToken` do webhook no painel/API do Base ERP (§13/§14 da spec). Nunca
coloque uma credencial real neste repositório, nem em exemplo — os valores
acima em `.env.example` já são vazios de propósito.

### Produção (`wrangler secret put`)

`wrangler.jsonc` não tem `vars` para nada fiscal — só `APP_NAME`. Segredos
vão exclusivamente por secret:

```bash
wrangler secret put BASE_ERP_BASE_URL
wrangler secret put BASE_ERP_API_KEY
wrangler secret put BASE_WEBHOOK_TOKEN
```

Se a cobrança Asaas for ativada no futuro, o mesmo vale para
`ASAAS_BASE_URL`/`ASAAS_API_KEY`. Hoje eles são opcionais e a emissão de NF-e
não depende deles.

---

## 2. Trocar sandbox → produção

| | Sandbox | Produção |
|---|---|---|
| `BASE_ERP_BASE_URL` | `https://api-sandbox.baseerp.com.br` | `https://api.baseerp.com.br` |
| `BASE_ERP_API_KEY` | chave de sandbox | chave de produção |

(valores conferidos em `public/nfe/nfe_asaas.md:128-142` e repetidos em
`.env.example`).

**Sandbox e produção usam credenciais diferentes — nunca reutilize uma API
Key entre os dois ambientes** (a spec é explícita sobre isso, §5). Trocar de
ambiente é, na prática:

1. Rodar `wrangler secret put BASE_ERP_BASE_URL` e
   `wrangler secret put BASE_ERP_API_KEY` de novo, com os valores de
   produção.
2. Cadastrar (ou confirmar) o webhook de produção no Base ERP apontando para
   a URL pública real do Worker, com `authToken` igual ao
   `BASE_WEBHOOK_TOKEN` de produção e os três eventos
   `INVOICE_NFE_CREATED`, `INVOICE_NFE_AUTHORIZED`, `INVOICE_NFE_ERROR`
   (§13 da spec — é literalmente a lista que ela recomenda; ela não lista
   nenhum evento de cancelamento, ver seção 7).
3. No painel do Base ERP, mudar o ambiente da conta para produção e garantir
   que o certificado A1 e os dados fiscais da empresa (IE, regime
   tributário) estejam carregados — isso é fora do alcance deste
   repositório, é configuração na conta Asaas/Base ERP.

Isto não foi testado por este runbook (é trabalho da Task 9, dependente de
credenciais reais que este documento não tem acesso) — o que está acima é o
que o código e a spec exigem, não uma confirmação de que já foi feito.

---

## 3. `webhook_eventos` — como ler o que travou

Toda entrega do webhook grava uma linha em `webhook_eventos`
(`db/schema/notas-fiscais.ts`, tabela com `provider`, `event_id`,
`event_type`, `payload`, `processed_at`, `erro_processamento`). Não existe
coluna que ligue `webhook_eventos` a `notas_fiscais` diretamente — a
reconciliação é feita em código, lendo `externalReference`/`salesOrderId` de
dentro do `payload` JSON (`extrairIdentificadores`,
`lib/integrations/base-erp/webhook-handler.ts:24-66`). Por isso as buscas
abaixo filtram pelo conteúdo do payload, não por uma FK.

Há **duas formas diferentes** de um evento ficar "problemático" — importante
não confundir as duas:

### 3.1. `processed_at IS NULL` — falha real de processamento

Acontece quando `processarEventoFiscal` lança uma exceção dentro do bloco
`try` (erro de banco, bug, etc.) — o `catch`
(`lib/integrations/base-erp/webhook-handler.ts:322-332`) grava
`erro_processamento` com a mensagem do erro mas **deixa `processed_at`
nulo de propósito** ("Deixa processedAt nulo de propósito: o evento fica
pendente e pode ser reprocessado à mão. Perder um evento fiscal em silêncio
é inaceitável", comentário literal no código).

```sql
select id, provider, event_type, erro_processamento, created_at, payload
from webhook_eventos
where processed_at is null
order by created_at asc;
```

Esses são os eventos genuinamente travados — ver seção 4 para reprocessar.

### 3.2. `processed_at` preenchido com `erro_processamento` também preenchido — evento processado, mas sinalizado

Vários caminhos dentro de `processarEventoFiscal` marcam o evento como
**processado** (`processed_at = now()`) mesmo quando não conseguem aplicar a
mudança de status, porque a situação não é um erro técnico — é uma
informação que vale a pena guardar. As mensagens literais que aparecem em
`erro_processamento` nesses casos:

- `Evento <tipo> não é tratado por este fluxo.` — tipo de evento fora do
  mapa `EVENTO_PARA_STATUS` (só `INVOICE_NFE_CREATED`,
  `INVOICE_NFE_AUTHORIZED`, `INVOICE_NFE_ERROR` estão mapeados hoje,
  `webhook-handler.ts:118-122`). **É aqui que aparece o evento de
  confirmação de cancelamento, quando ele chegar** — ver seção 7.
- `Evento sem externalReference nem salesOrderId — impossível reconciliar.`
- `Nota não encontrada para <referência>.`
- `Transição <de> → <para> não é permitida.` — o evento é conhecido, mas o
  status atual da nota não aceita esse próximo passo (ex.: evento
  duplicado/fora de ordem).

```sql
select id, event_type, erro_processamento, created_at, payload
from webhook_eventos
where erro_processamento is not null
order by created_at desc;
```

Para achar só os eventos de tipo desconhecido (não mapeado):

```sql
select id, event_type, payload, created_at
from webhook_eventos
where erro_processamento ilike '%não é tratado por este fluxo%'
order by created_at desc;
```

Para achar eventos referentes a uma nota específica (troque o valor pela
`external_reference` da nota, formato `VENDA-000123`, ou pelo
`base_sales_order_id`):

```sql
select id, event_type, processed_at, erro_processamento, created_at, payload
from webhook_eventos
where provider = 'BASE_ERP'
  and payload::text ilike '%VENDA-000123%'
order by created_at desc;
```

---

## 4. Reprocessar um evento manualmente

**Não existe hoje uma tela, Server Action ou rota dedicada para isso.** A
única função capaz de processar um evento é
`processarEventoFiscal(eventoId: string)`
(`lib/integrations/base-erp/webhook-handler.ts:194`), e o único chamador
dela no código é a própria rota do webhook, uma vez, na primeira entrega
(`app/api/webhooks/base-erp/route.ts:80`).

Ponto importante: **um reenvio do Base ERP não conserta um evento travado.**
A rota deduplica por `(provider, event_id)` com `onConflictDoNothing`
(`route.ts:61-72`) — se o Base ERP reentregar o mesmo evento (comportamento
"at-least-once" que a spec §15 documenta), o `insert` não afeta nenhuma
linha, a rota responde "OK (duplicado)" e **`processarEventoFiscal` nem é
chamada de novo**. Reprocessar exige intervenção manual.

Antes de chamar a função, note esta guarda no topo dela
(`webhook-handler.ts:201`):

```ts
if (!evento || evento.processedAt) return;
```

Ou seja: se `processed_at` já tem valor, a função não faz nada — é preciso
zerar `processed_at` (e, se quiser, `erro_processamento`) antes de chamar de
novo. Se `processed_at` já está `NULL` (caso da seção 3.1), pode chamar
direto.

```sql
-- Só necessário se processed_at NÃO for nulo (ex.: você corrigiu o parser
-- e quer reaplicar um evento antigo com o payload real).
update webhook_eventos
set processed_at = null, erro_processamento = null
where id = '<uuid do evento>';
```

**Procedimento (não há ferramenta de produção para isso — é execução manual
de código, feita por alguém com acesso ao repositório e à `DATABASE_URL`
certa):**

Reaproveite o padrão que os próprios testes do projeto já usam para rodar
este código em ambiente Node com os aliases do projeto (`@/...`) resolvidos
— `tests/integrations/base-erp/webhook-handler.test.ts` importa e chama
exatamente `processarEventoFiscal`. Crie um arquivo de teste temporário (não
faz parte da suíte, não deve ser commitado):

```ts
// tests/manual/reprocessar-evento.node.test.ts
// @vitest-environment node
import { it } from 'vitest';
import { processarEventoFiscal } from '@/lib/integrations/base-erp/webhook-handler';

it('reprocessa evento manualmente', async () => {
  await processarEventoFiscal('<uuid do evento em webhook_eventos.id>');
}, 30_000);
```

Rode uma única vez (nunca em modo watch — `pnpm test` sem `run` fica
observando arquivos):

```bash
# Ajuste DATABASE_URL para o ambiente CERTO (sandbox ou produção) antes de rodar.
# Este comando não foi testado neste projeto especificamente; confirme que o
# alias @ resolve (vitest.config.ts já mapeia @ para a raiz do projeto).
DATABASE_URL="postgresql://..." npx vitest run tests/manual/reprocessar-evento.node.test.ts
```

Depois: **apague o arquivo** e confira `git status` para garantir que nada
temporário foi commitado.

Por que isto é seguro de repetir (dentro do razoável): `processarEventoFiscal`
nunca chama o Base ERP — ela só lê o `payload` já salvo e escreve no banco
local. Reprocessar um evento cujo efeito já foi aplicado é um no-op seguro
(`nota.status === novoStatus` retorna cedo, `webhook-handler.ts:264-270`);
reprocessar fora de ordem é bloqueado por `podeTransicionar`. O que **não**
é automaticamente seguro: se a causa raiz for um bug real (exceção genuína),
reprocessar sem corrigir o código só reproduz o mesmo erro.

---

## 5. Nota presa em `NFE_PROCESSING`

`NFE_PROCESSING` significa que o Base ERP já confirmou ter recebido o pedido
de emissão (evento `INVOICE_NFE_CREATED` processado) e a nota está com a
SEFAZ. Só dois eventos tiram a nota desse estado:
`INVOICE_NFE_AUTHORIZED` → `NFE_AUTHORIZED`, ou `INVOICE_NFE_ERROR` →
`NFE_ERROR` (`TRANSICOES_VALIDAS`, `invoices.ts:18`).

A spec não documenta um SLA de quanto tempo a SEFAZ leva para autorizar ou
rejeitar — não invente um número aqui. O que dá para fazer é diagnosticar se
o evento final:

1. **Nunca chegou** — verifique se há qualquer linha em `webhook_eventos`
   referenciando esta nota depois do `INVOICE_NFE_CREATED` (query da seção
   3, filtrando por `external_reference`/`base_sales_order_id` da nota).
   Se não há nada, o problema é de entrega: confira se o webhook ainda está
   cadastrado e apontando para a URL certa no painel do Base ERP, e (em
   sandbox) se o túnel público (`cloudflared tunnel` ou equivalente) segue
   de pé — um túnel caído não gera nenhum registro de erro no seu lado,
   porque a entrega nem chega.
2. **Chegou mas falhou ao processar** — apareceria em `processed_at IS NULL`
   (seção 3.1) ou com `erro_processamento` de "Transição ... não é
   permitida" / "Nota não encontrada" (seção 3.2). Resolva a causa e
   reprocesse (seção 4).
3. **Chegou e foi processado, mas o status não mudou como esperado** —
   confira o valor atual com:

```sql
select id, codigo, venda_numero, status, base_sales_order_id,
       external_reference, requested_at, updated_at,
       erro_codigo, erro_mensagem
from notas_fiscais
where codigo = <número exibido na tela /nfe>  -- ou venda_numero = <número da venda>
order by created_at desc;
```

Se nenhuma das três bater — ou seja, não há qualquer evento e passou tempo
suficiente para desconfiar que algo não vai chegar — a única fonte de
verdade real é o painel/suporte do Base ERP. **Não escreva
`NFE_AUTHORIZED` (nem os campos fiscais — `numero`, `serie`, `chave_acesso`,
`protocolo`) manualmente sem ter esses dados reais confirmados pelo Base
ERP/SEFAZ.** Se você obtiver essa confirmação e os dados reais junto do
suporte do Base ERP, o caminho mais seguro ainda é capturar o webhook real
(reenviado pelo Base ERP ou reproduzido manualmente com o payload real) e
processá-lo pela seção 4 — isso passa pelas mesmas validações de transição
que o fluxo normal, em vez de um `UPDATE` cego que pode divergir do que
`extrairDadosFiscais` teria gravado.

---

## 6. Nota presa em `NFE_CANCEL_REQUESTED`

**Isto é esperado hoje, não é um bug a caçar.** `EVENTO_PARA_STATUS`
(`webhook-handler.ts:118-122`) só mapeia três eventos —
`INVOICE_NFE_CREATED`, `INVOICE_NFE_AUTHORIZED`, `INVOICE_NFE_ERROR` — e a
spec (`public/nfe/nfe_asaas.md:504-510`) recomenda cadastrar exatamente
esses três eventos no webhook, sem citar em nenhum lugar o nome do evento
que confirmaria um cancelamento. Por decisão registrada no plano (Task 7,
C25/C27), não inventamos esse nome. Resultado: hoje **não existe nenhum
código que leve uma nota de `NFE_CANCEL_REQUESTED` para `NFE_CANCELLED`** —
`cancelarNfeAction` (`app/actions/notas-fiscais.ts:491-587`) sempre para em
`NFE_CANCEL_REQUESTED`, nunca escreve `NFE_CANCELLED` (só o webhook faria
isso, e ele não sabe qual evento observar).

Uma nota fica em `NFE_CANCEL_REQUESTED` até alguém identificar o evento real
em sandbox. É por isso que o handler grava eventos não mapeados em
`webhook_eventos` com o `payload` inteiro e uma mensagem de erro de
processamento (`Evento <tipo> não é tratado por este fluxo.`,
`webhook-handler.ts:209-218`) em vez de descartá-los — **é lendo essa
tabela que o nome real do evento vai aparecer**, assim que o Base ERP
disparar a confirmação de um cancelamento de teste no sandbox:

```sql
select id, event_type, payload, created_at
from webhook_eventos
where erro_processamento ilike '%não é tratado por este fluxo%'
order by created_at desc;
```

Quando o evento real for identificado, a correção é de código: adicionar a
entrada em `EVENTO_PARA_STATUS` mapeando o `eventType` real para
`NFE_CANCELLED` (e, se a spec/Base ERP também confirmar/rejeitar
cancelamento com outro evento, mapear para `NFE_AUTHORIZED` — o mapa de
transições já permite `NFE_CANCEL_REQUESTED → NFE_AUTHORIZED` para esse
caso, `invoices.ts:21`). Isso está fora do escopo deste runbook (é mudança
de código, não operação), mas é o próximo passo natural depois de achar o
evento.

**Enquanto isso não acontecer:** trate `NFE_CANCEL_REQUESTED` como "aguardando
confirmação", não como erro. Não force `NFE_CANCELLED` manualmente sem
confirmar no painel/suporte do Base ERP que a SEFAZ de fato autorizou o
cancelamento — do contrário o sistema local passa a dizer algo que a SEFAZ
não confirmou.

---

## 7. Trava de emissão presa em `integracao_requisicoes`

Toda emissão passa por uma trava de uso único em `integracao_requisicoes`,
chave `(provider, operation, entity_id)` com `entity_id = vendas.id`. Há
duas operações distintas, cada uma com sua própria linha por venda:

- `operation = 'createSalesOrder'` — criada em `criarPedidoVenda`
  (`lib/integrations/base-erp/sales-orders.ts:56-136`), protege o `POST
  /api/v1/salesOrders`.
- `operation = 'EMIT_INVOICE'` — criada em `emitirNfeAction`
  (`app/actions/notas-fiscais.ts:33`, `obterOuCriarIdempotencyKey` chamada
  na linha 285), protege o `POST /invoice`. **É esta a trava relevante para
  "o operador não consegue emitir e não entende por quê"** — é a que
  bloqueia a tela.

### Como diagnosticar

```sql
select id, operation, entity_id, status, http_status,
       created_at, updated_at, response_payload
from integracao_requisicoes
where provider = 'BASE_ERP'
  and operation = 'EMIT_INVOICE'
  and entity_id = '<vendas.id>'
order by updated_at desc;
```

`status` pode ser `PENDING`, `SUCCESS`, `ERROR` ou `INDETERMINADO` (`status`
é `text` livre no schema, não um enum — comentário em
`sales-orders.ts:174-178`).

### Os dois jeitos de travar

**`PENDING` órfã** (`app/actions/notas-fiscais.ts:287-305`): a linha foi
criada mas nunca recebeu um resultado. Enquanto tiver menos de 15 minutos
(`LIMITE_PENDING_MS`, `notas-fiscais.ts:42`), `emitirNfeAction` trata como
"em andamento" e recusa nova tentativa com uma mensagem de "aguarde". Depois
de 15 minutos, passa a ser tratada como órfã e a recusa muda para a mensagem
de reconciliação via webhook (`MSG_RECONCILIAR_VIA_WEBHOOK`,
`notas-fiscais.ts:52-56`) — mas **a linha em si não muda**, ela continua
`PENDING` no banco até algo mais a resolver.

**`INDETERMINADO`** (`classificarFalhaEmissao`, `notas-fiscais.ts:88-95`):
`emitirNfe` falhou de um jeito que não permite saber se o Base ERP recebeu o
pedido — timeout, erro de rede, `409`, ou `502/503/504` depois de esgotar as
3 tentativas do cliente HTTP. Como `POST /invoice` não aceita
`Idempotency-Key` (spec §36.1) e não existe endpoint de consulta (§40),
repetir a chamada arrisca duplicar a emissão na SEFAZ — por isso
`emitirNfeAction` recusa qualquer nova tentativa enquanto a trava estiver
`INDETERMINADO`.

### Como ela se destrava sozinha

A chegada de **qualquer** um dos três eventos mapeados
(`INVOICE_NFE_CREATED`/`AUTHORIZED`/`ERROR`) referenciando a venda já prova
que o Base ERP recebeu o `POST /invoice` original — o webhook então libera a
trava automaticamente via `liberarTravaEmissaoSeIndeterminada`
(`webhook-handler.ts:153-188`), que atualiza a linha para `SUCCESS` **tanto
em `INDETERMINADO` quanto em `PENDING`** (`webhook-handler.ts:169-171`,
confirme: o nome da função cita só "indeterminada" mas o código também
trata `PENDING`). Ou seja: **antes de mexer manualmente, verifique se o
evento simplesmente ainda não chegou** — a query da seção 3, filtrando pela
`external_reference` (`VENDA-<número com 6 dígitos>`) ou pelo
`base_sales_order_id` da venda, é o primeiro passo, sempre.

### O que um humano faz quando ela realmente não destrava sozinha

1. **Confirme no painel/suporte do Base ERP** se a emissão foi de fato
   aceita para aquele pedido. Não há endpoint de consulta documentado no
   projeto (§40) — esta confirmação é externa ao sistema.
2. **Se o Base ERP confirmar que NÃO foi aceita** (ou nunca chegou a
   processar), destrave manualmente marcando a linha como `ERROR` — nunca
   `SUCCESS` sem um `response_payload` real com um `id` utilizável, porque
   `criarPedidoVenda` usa esse id diretamente no futuro
   (`sales-orders.ts:259-289`) e um valor forjado quebra a idempotência para
   sempre:

   ```sql
   update integracao_requisicoes
   set status = 'ERROR',
       response_payload = jsonb_build_object(
         'reconciliadoManualmente', true,
         'motivo', '<explique a confirmação obtida com o Base ERP e quando>'
       ),
       updated_at = now()
   where provider = 'BASE_ERP'
     and operation = 'EMIT_INVOICE'
     and entity_id = '<vendas.id>';
   ```

   Isso permite ao operador tentar emitir de novo pela tela normalmente.
   **Esta é a intervenção mais perigosa deste runbook: se a confirmação
   estiver errada e o Base ERP tiver de fato aceitado a emissão original, a
   próxima tentativa cria uma segunda NF-e na SEFAZ para a mesma venda —
   duplicidade que só se desfaz com cancelamento formal.** Só faça isso com
   a confirmação do Base ERP em mãos, não por suposição ou por impaciência.
3. **Se o Base ERP confirmar que FOI aceita**, o caminho mais seguro
   continua sendo obter o payload do evento correspondente e processá-lo
   pela seção 4 (mesmo que seja preciso reproduzir manualmente o payload
   real fornecido pelo suporte do Base ERP) — isso aciona
   `liberarTravaEmissaoSeIndeterminada` pelo caminho normal, em vez de você
   fabricar o `response_payload` à mão.

---

## 8. Risco residual aceito: cancelamento/reemissão podem duplicar em uma janela estreita

`cancelarNfeAction` e `reemitirNfeAction`
(`app/actions/notas-fiscais.ts:491-714`) **não** usam a trava de
`integracao_requisicoes` — decisão deliberada (C25/C27 no relatório da
Task 7): são `PUT` sobre um pedido que já existe, e transições legítimas
como "cancelamento rejeitado → volta para `NFE_AUTHORIZED`" ou "segunda
reemissão após nova correção" precisam poder se repetir, o que uma trava de
sucesso único bloquearia.

A consequência aceita: se a chamada ao Base ERP (`cancelarNfe`/`reemitirNfe`)
tiver sucesso e a gravação local **logo em seguida** falhar (o `UPDATE` de
`status` em `notasFiscais`), o status local não muda — e uma segunda
tentativa do operador passa pela mesma checagem de novo e **reenvia** o
`PUT` ao Base ERP pela segunda vez, sem proteção.

**O que fazer antes de repetir uma dessas ações depois de um erro:** leia a
mensagem de erro com atenção — ela foi escrita para dizer exatamente qual
caso é:

- Se disser algo como *"foi aceito pelo Base ERP, mas não foi possível
  gravar o novo status no banco local. Verifique manualmente o registro
  antes de tentar de novo"* — **não clique de novo direto.** Primeiro
  confira o status real da nota:

  ```sql
  select status, motivo_cancelamento, updated_at
  from notas_fiscais
  where id = '<nota id, mencionado na própria mensagem de erro>';
  ```

  Se o status **já** mudou para o esperado (`NFE_CANCEL_REQUESTED` ou
  `NFE_REQUESTED`), a escrita na verdade funcionou (ou funcionou numa
  tentativa anterior) — não repita. Se o status **ainda** é o antigo
  (`NFE_AUTHORIZED` ou `NFE_ERROR`), a escrita local de fato falhou; antes
  de tentar de novo pela tela, confira no painel/suporte do Base ERP se o
  pedido de cancelamento/reemissão já aparece do lado deles para aquele
  `base_sales_order_id` (citado na mensagem de erro). Só repita se tiver
  razão para achar que não foi recebido.

- Se disser *"o status já foi gravado ... — NÃO repita ... Só o registro de
  auditoria não pôde ser gravado"* — o status está correto, **não repita a
  ação**. Registre o evento manualmente na auditoria (quem, quando, por
  quê) e siga em frente.

---

## 9. O que ainda não sabemos

Estas quatro perguntas só serão respondidas rodando os cenários do §34 da
spec contra o sandbox real (Task 9, Steps 1–4). Este runbook não afirma
resposta para nenhuma delas — trate qualquer suposição contrária com
desconfiança até serem verificadas:

1. **O Base ERP deduplica `POST /salesOrders` por `externalReference`?** O
   projeto não depende disso — a proteção real é a trava local em
   `integracao_requisicoes` — mas não sabemos se o Base ERP também protege
   do lado dele.
2. **O Base ERP aceita `Idempotency-Key` nos endpoints onde optamos por não
   enviá-la** (`invoiceCancel`, `invoiceReissue`, e o próprio `POST
   /invoice`)? A spec não documenta suporte a isso nesses endpoints; se
   aceitasse, a seção 8 poderia ser fechada com uma chave estável em vez de
   um risco aceito.
3. **Qual é o `eventType` real da confirmação de cancelamento?** Ver seção
   6 — é a pergunta que mais diretamente trava operação hoje.
4. **O Base ERP trata um `PUT` duplicado de cancelamento/reemissão como
   inofensivo (idempotente ou rejeitado sem efeito) ou ele repete a
   operação do lado dele?** Determina o quão sério é, na prática, o risco
   descrito na seção 8.

---

## Referências

- Spec: `public/nfe/nfe_asaas.md`
- Plano: `docs/superpowers/plans/2026-09-16-nfe-base-erp.md`
- Schema: `db/schema/notas-fiscais.ts`
- Cliente HTTP: `lib/integrations/base-erp/client.ts`
- Emissão/cancelamento/reemissão: `lib/integrations/base-erp/invoices.ts`,
  `app/actions/notas-fiscais.ts`
- Sincronização e pedido de venda: `lib/integrations/base-erp/sales-orders.ts`
- Webhook: `app/api/webhooks/base-erp/route.ts`,
  `lib/integrations/base-erp/webhook-handler.ts`
