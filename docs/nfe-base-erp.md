# Runbook — Integração de NF-e (Base ERP by Asaas)

Este documento é operacional: assume que o código já está em produção e ajuda
quem está de plantão a diagnosticar e destravar problemas. Ele não substitui:

- a spec da integração: `public/nfe/nfe_asaas.md`;
- o plano de implementação: `docs/superpowers/plans/2026-09-16-nfe-base-erp.md`
  (seção "Global Constraints" tem as decisões de arquitetura; a Task 9 lista
  os 12 cenários de validação em sandbox).

Toda referência de código abaixo foi conferida no branch `feat/nfe-base-erp`
(HEAD `7ad0404`, depois da onda de correção `fc6780d`/`fa4a557`/`7ad0404` —
ver `.superpowers/sdd/2026-09-16-nfe-base-erp/final-fix-report.md`). Onde o
comportamento real do Base ERP não está confirmado, isto é dito
explicitamente — ver a seção 10.

## 0. Os estados da nota (para orientação rápida)

`status_nfe` (`db/schema/notas-fiscais.ts`), na ordem do fluxo:

```
DRAFT → ORDER_CREATED → NFE_REQUESTED → NFE_PROCESSING → NFE_AUTHORIZED → NFE_CANCEL_REQUESTED → NFE_CANCELLED
                                              ↘ NFE_ERROR → NFE_REQUESTED (reemissão)
```

As transições permitidas estão em `TRANSICOES_VALIDAS`
(`lib/integrations/base-erp/invoices.ts:14-52`). Qualquer mudança de status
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
**Seção 5 abaixo descreve um jeito concreto de essa verdade se perder mesmo
sem ninguém forjar nada — leia-a antes de assumir que "nunca autorizou".**

**Sessão de verdade exigida.** As quatro Server Actions deste arquivo
(`emitirNfeAction`, `listarNotasAction`, `cancelarNfeAction`,
`reemitirNfeAction`) passam por `exigirSessao()`
(`app/actions/notas-fiscais.ts:133-165`) antes de qualquer leitura ou
chamada remota. Se a sessão não existir ou não puder ser validada, a action
devolve `{ success: false, error: 'Sua sessão não é válida ou expirou.
Entre de novo para executar operações fiscais.' }` — sem tocar no banco nem
no Base ERP. Se você (ou um script) chamar uma dessas actions fora de uma
sessão Better-Auth válida, é essa mensagem que vai aparecer; não é um
problema do Base ERP nem deste runbook, é a sessão mesmo.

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

### 2.0. Dois "ambientes" diferentes — não confunda os dois

Esta é a armadilha que custou um diagnóstico inteiro na primeira tentativa de
conectar. Existem **dois eixos independentes**, e ambos precisam estar certos:

| | O que decide | Onde se configura |
|---|---|---|
| **Sandbox × Produção da *API*** | Em qual instalação do Base ERP você está falando | **Conta separada**, com URL e API Key próprias |
| **Homologação × Produção da *NF-e*** | Se a nota vai para a SEFAZ de teste ou para a valendo | Botão dentro da Unidade de Negócio, no painel daquela conta |

**O sandbox é uma conta separada, não um botão.** A documentação oficial
(`docs.baseerp.com.br/docs/sandbox`) diz que é "um ambiente separado do
ambiente de produção", com registros próprios: você cria a conta em
<https://sandbox.asaas.com/>, ativa o Base nela, e gera "uma API Key única
para sua conta de Sandbox".

Consequências práticas, todas já observadas na prática:

- **Uma API Key de produção apontada para `api-sandbox.baseerp.com.br`
  devolve `403` com `"User is not authorized to access this resource with an
  explicit deny in an identity-based policy"`** — e não o `401` que a spec
  (§7) documenta para credencial inválida. Se você vir esse 403, quase
  sempre é chave do ambiente errado, não chave inválida.
- Selecionar "Homologação" no assistente de NF-e **não** faz a API virar
  sandbox. São coisas separadas: dá para estar na API de produção com a NF-e
  em homologação.
- A configuração fiscal (Inscrição Estadual, regime tributário, numeração,
  certificado A1, impostos) é **por conta**. Fazer no sandbox não propaga
  para produção: o assistente precisa ser preenchido de novo, do zero, na
  conta de produção.
- O CNPJ da Unidade de Negócio tem que ser **o mesmo do certificado A1**. O
  certificado assina o XML e a SEFAZ compara os dois; divergência é rejeição
  na hora, em homologação e em produção.

### 2.1. As variáveis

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
   nenhum evento de cancelamento, ver seção 7). **Confirme também que
   `/api/webhooks` continua público no `middleware.ts` do ambiente que você
   está publicando** — é uma configuração de código, não de painel, mas uma
   reversão acidental dela derruba o webhook inteiro sem gerar nenhum erro
   visível do lado do Base ERP (ver seção 6, item 1).
3. **No painel da conta de produção** (que é outra conta, não a de sandbox —
   ver 2.0), rodar o assistente "Configuração para a emissão de NF-e" do
   zero: Inscrição Estadual, regime tributário, numeração (número e série),
   certificado A1 e impostos. Nada disso vem junto do sandbox. Ao final,
   mudar o ambiente da NF-e de Homologação para **Produção**. Isso é fora do
   alcance deste repositório — é configuração na conta Asaas/Base ERP.

   Atenção à numeração: o assistente pergunta o **próximo** número a ser
   usado. Se o CNPJ já emitiu NF-e por outro sistema, informar `1` aqui gera
   conflito de numeração com a SEFAZ. Se nunca emitiu, `1` é o valor certo.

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
`lib/integrations/base-erp/webhook-handler.ts:25-86`). Por isso as buscas
abaixo filtram pelo conteúdo do payload, não por uma FK.

**Formato de `event_id`.** A chave de deduplicação sempre carrega o tipo do
evento: `${eventType}:${id}` quando o payload traz um id
(`webhook-handler.ts:72-74`). Sem id nenhum, a chave cai num formato
derivado que inclui um hash do payload inteiro:
`derivado:${eventType}:${externalReference ?? 'sem-ref'}:${hashPayload(payload)}`
(`hashPayload`, FNV-1a de 32 bits, `webhook-handler.ts:96-104`). Isso importa
para quem está lendo a coluna `event_id` direto no banco: dois eventos do
mesmo tipo para a mesma venda (ex.: uma rejeição, uma reemissão, e uma nova
rejeição) geram chaves diferentes de propósito, porque o hash muda com o
payload.

**Risco corrigido:** `hashPayload` canonicaliza o payload antes de serializar
(`canonicalizarParaHash`, `webhook-handler.ts`) — ordena recursivamente as
chaves de todo objeto aninhado antes do `JSON.stringify`. Antes desta
correção, se o Base ERP reentregasse o MESMO evento (at-least-once, §15) mas
serializasse o JSON com a ordem das chaves diferente entre as duas entregas,
o hash mudava, a chave de dedup mudava, e o evento era processado duas vezes
em vez de deduplicado. A canonicalização não reordena elementos de ARRAY —
só chaves de objeto — porque ordem de array é conteúdo (ex.: itens de uma
nota), não um acidente de serialização. Isso só afetava o ramo derivado
(payloads sem id); a chave com id não depende de hash. A canonicalização é
usada só para calcular o hash — o payload gravado em `webhook_eventos`
continua exatamente como chegou.

**Sinal para a validação em sandbox (pendência T06):** toda vez que o ramo
derivado é usado (payload sem id), `extrairIdentificadores` emite
`console.warn('[nfe] webhook sem id no payload — usando chave derivada por
hash', ...)` com o tipo do evento, a `externalReference` e um prefixo da
chave — nunca o payload inteiro nem qualquer credencial. Este é o sinal a
procurar no log da primeira entrega em homologação: se ele nunca disparar, o
payload real do Base ERP sempre traz id e o ramo derivado é código morto; se
disparar, o payload real não traz id e o ramo é o caminho normal.

Há **duas formas diferentes** de um evento ficar "problemático" — importante
não confundir as duas:

### 3.1. `processed_at IS NULL` — falha real de processamento

Acontece quando `processarEventoFiscal` lança uma exceção dentro do bloco
`try` (erro de banco, bug, etc.) — o `catch`
(`lib/integrations/base-erp/webhook-handler.ts:363-373`) grava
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
  `webhook-handler.ts:159-163`). **É aqui que aparece o evento de
  confirmação de cancelamento, quando ele chegar** — ver seção 7.
- `Evento sem externalReference nem salesOrderId — impossível reconciliar.`
- `Nota não encontrada para <referência>.`
- `Transição <de> → <para> não é permitida.` — o evento é conhecido, mas o
  status atual da nota não aceita esse próximo passo (ex.: evento
  duplicado/fora de ordem, ou — **só em notas criadas antes da correção
  descrita na seção 5** — a nota ainda estava em `ORDER_CREATED` quando o
  evento real chegou; depois da correção, `ORDER_CREATED` aceita os três
  eventos fiscais diretamente e este descarte específico não acontece mais).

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
(`lib/integrations/base-erp/webhook-handler.ts:235`), e o único chamador
dela no código é a própria rota do webhook, uma vez, na primeira entrega
(`app/api/webhooks/base-erp/route.ts:80`).

Ponto importante: **um reenvio do Base ERP não conserta um evento travado.**
A rota deduplica por `(provider, event_id)` com `onConflictDoNothing`
(`route.ts:61-72`) — se o Base ERP reentregar o mesmo evento (comportamento
"at-least-once" que a spec §15 documenta), o `insert` não afeta nenhuma
linha, a rota responde "OK (duplicado)" e **`processarEventoFiscal` nem é
chamada de novo**. Reprocessar exige intervenção manual.

Antes de chamar a função, note esta guarda no topo dela
(`webhook-handler.ts:242`):

```ts
if (!evento || evento.processedAt) return;
```

Ou seja: se `processed_at` já tem valor, a função não faz nada — é preciso
zerar `processed_at` (e, se quiser, `erro_processamento`) antes de chamar de
novo. Se `processed_at` já está `NULL` (caso da seção 3.1), pode chamar
direto.

```sql
-- Só necessário se processed_at NÃO for nulo (ex.: você corrigiu o parser,
-- ou está recuperando o evento perdido da seção 5, e quer reaplicá-lo).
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
(`nota.status === novoStatus` retorna cedo, `webhook-handler.ts:305-311`);
reprocessar fora de ordem é bloqueado por `podeTransicionar`. O que **não**
é automaticamente seguro: se a causa raiz for um bug real (exceção genuína),
reprocessar sem corrigir o código só reproduz o mesmo erro. **E, no caso da
seção 5, reprocessar só funciona depois que a nota já não está mais em
`ORDER_CREATED`** — leia a seção 5 antes de tentar.

---

## 5. Nota parada em `ORDER_CREATED`/`NFE_REQUESTED` com NF-e possivelmente já autorizada na SEFAZ (causa corrigida — restam notas presas de antes)

**A causa raiz descrita nesta seção foi corrigida.** `TRANSICOES_VALIDAS`
(`lib/integrations/base-erp/invoices.ts`) hoje permite `ORDER_CREATED →
NFE_PROCESSING | NFE_AUTHORIZED | NFE_ERROR`, além de `NFE_REQUESTED`. Um
evento fiscal que chegue enquanto a nota ainda está em `ORDER_CREATED` agora
é **processado normalmente** — não é mais descartado. O raciocínio da
correção: aquele mapa existe para impedir que uma mensagem atrasada reabra
uma nota já resolvida fiscalmente; `ORDER_CREATED` nunca foi uma nota
resolvida, é uma nota que ainda nem terminou de ser pedida, e se o Base ERP
afirma "autorizada" ela está autorizada — independente de termos terminado a
escrita local de `NFE_REQUESTED`.

Isso também torna alcançável a corrida inversa: o webhook pode agora
gravar `NFE_AUTHORIZED` **enquanto `emitirNfeAction` ainda está em voo**
(entre a chamada a `emitirNfe` e a escrita de `NFE_REQUESTED`). A guarda de
`finalizarComoRequested` (`STATUS_QUE_PODEM_VIRAR_REQUESTED`,
`app/actions/notas-fiscais.ts`) já existia para cobrir exatamente esse tipo
de corrida e continua a proteger este caminho: a escrita condicional de
`NFE_REQUESTED` não encontra mais `ORDER_CREATED`/`DRAFT` (a nota já avançou
para `NFE_AUTHORIZED`), não casa nenhuma linha, e a action devolve o status
real em vez de regredir a nota. Coberto por teste em
`tests/integrations/base-erp/order-created-webhook-race.test.ts`.

**Isto NÃO resolve sozinho notas que já ficaram presas antes desta correção
entrar em produção.** O resto desta seção descreve o mecanismo histórico do
defeito e o procedimento de diagnóstico/recuperação — continue usando-o para
destravar essas notas antigas.

### O mecanismo (histórico — como o defeito se comportava antes da correção)

`emitirNfeAction` grava a nota em `ORDER_CREATED`
(`garantirNotaEmOrderCreated`, `app/actions/notas-fiscais.ts:338-384`) **antes**
de chamar `emitirNfe` (`invoices.ts`), e só grava `NFE_REQUESTED`
depois que essa chamada retorna (`finalizarComoRequested`,
`app/actions/notas-fiscais.ts:250-324`, chamada no passo 7 de
`emitirNfeAction`). Antes da correção, só existia uma transição válida a
partir de `ORDER_CREATED`:

```ts
ORDER_CREATED: ['NFE_REQUESTED'],   // invoices.ts, antes da correção
```

Se um evento fiscal do webhook chegasse **entre** essas duas escritas —
enquanto a nota ainda estava em `ORDER_CREATED` — a checagem de transição em
`processarEventoFiscal` (`webhook-handler.ts:313-322`) rejeitava:
`podeTransicionar('ORDER_CREATED', 'NFE_PROCESSING' | 'NFE_AUTHORIZED' |
'NFE_ERROR')` era sempre falso. O evento era marcado como **processado**
(`processed_at = now()`) com `erro_processamento = 'Transição ORDER_CREATED
→ <status> não é permitida.'`, e a função retornava — **os dados fiscais reais
do payload (chave de acesso, protocolo, XML, DANFE, ou o motivo de erro da
SEFAZ) nunca eram gravados em `notas_fiscais`, e o evento não era reentregue
pelo Base ERP** (não há razão para ele reentregar algo que já respondeu
200).

Note que `liberarTravaEmissaoSeIndeterminada` roda **antes** dessa checagem
de transição (`webhook-handler.ts:302`) e não é afetada por ela — a trava de
emissão em `integracao_requisicoes` é liberada para `SUCCESS` normalmente
mesmo quando o evento é descartado (isto continua valendo hoje, não é
específico do defeito histórico). Isso significa que, do ponto de vista da
trava, tudo parece ter dado certo — só a nota é que ficava com a informação
errada.

### O caso concreto que um operador pode ter vivido (antes da correção)

1. `emitirNfe` demora — timeout de 30s × 3 tentativas do cliente HTTP
   (`client.ts`), quase 90 segundos — mas o Base ERP **processou** a
   solicitação original mesmo assim (a resposta que a aplicação recebeu foi
   só um timeout/erro de rede do lado dela).
2. Nessa janela de ~90s (mais o tempo de resposta da SEFAZ), o Base ERP
   dispara `INVOICE_NFE_AUTHORIZED` (ou `INVOICE_NFE_ERROR`) pelo webhook.
   A nota, criada no início de `emitirNfeAction`, ainda está em
   `ORDER_CREATED`. O evento era descartado como descrito acima.
3. `emitirNfe` finalmente lança (timeout/erro de rede vira
   `BaseErpError(0, ...)`, classificado `INDETERMINADO` por
   `classificarFalhaEmissao`). A tentativa de gravar esse resultado
   (`registrarResultado`) é **recusada** pela guarda `status <> 'SUCCESS'`
   (`sales-orders.ts:242-256`), porque o webhook já colocou a trava em
   `SUCCESS` no passo 2 — o que está correto (não rebaixa a verdade), mas o
   erro original ainda sobe para o operador via `mensagemDeErro`, que vê a
   emissão como "falhou".
4. O operador, vendo erro e a nota em `ORDER_CREATED`, clica em "Emitir" de
   novo. `criarPedidoVenda` é no-op (pedido já existe). A trava
   `EMIT_INVOICE` já está `SUCCESS`, então este segundo clique cai no ramo
   de cura (`emissao.status === 'SUCCESS'` em `emitirNfeAction`) — **não
   chama `emitirNfe` de novo**, só grava `NFE_REQUESTED` via
   `finalizarComoRequested`. Isso é seguro do ponto de vista de "não
   duplicar a emissão na SEFAZ".
5. Resultado final (histórico): a nota ficava em `NFE_REQUESTED` (ou em
   `ORDER_CREATED`, se o operador ainda não tivesse clicado de novo), a UI
   dizia "aguardando SEFAZ", e **o Base ERP já não mandava outro
   `INVOICE_NFE_AUTHORIZED` para este pedido** — a confirmação real já tinha
   sido entregue uma vez e descartada. A nota ficava presa nesse status
   **para sempre**, mesmo tendo uma NF-e válida (ou uma rejeição real) na
   SEFAZ.

**Se você encontrar uma nota que ficou muito tempo em `ORDER_CREATED` ou
`NFE_REQUESTED` sem avançar E foi criada antes desta correção entrar em
produção, trate isto como possível causa. Não presuma que "o webhook ainda
não chegou" — confirme.** Para notas criadas depois da correção, esse
descarte específico não acontece mais — se a nota estiver presa, procure a
causa nas seções 6/8/9, não aqui.

### Como diagnosticar

Procure, entre os eventos processados-mas-sinalizados (seção 3.2), uma
transição recusada a partir de `ORDER_CREATED` (ou até `DRAFT`, mesma
lógica) para a venda em questão:

```sql
select id, event_type, payload, created_at, erro_processamento
from webhook_eventos
where erro_processamento like 'Transição ORDER_CREATED →%não é permitida.'
order by created_at desc;
```

Cruze o `payload` de cada linha com a nota suspeita (mesma
`external_reference`/`base_sales_order_id` — a query de busca por venda da
seção 3 serve aqui). Se achar uma linha com `event_type =
'INVOICE_NFE_AUTHORIZED'` (ou `'INVOICE_NFE_ERROR'`) para essa venda: **é
isto.** O `payload` dessa linha tem os dados fiscais reais (ou o motivo real
da rejeição) — é a única cópia que existe deles hoje.

### Como sair — sem arriscar uma segunda NF-e

**Pare antes de clicar em "Reemitir".** Reemitir manda um documento NOVO
(`/invoiceReissue`) para uma nota que pode já estar autorizada de verdade.
Se a linha achada acima for `INVOICE_NFE_AUTHORIZED`, confirme no portal da
SEFAZ (pela chave de acesso, se ela estiver legível no `payload`) ou no
painel/suporte do Base ERP, usando o `base_sales_order_id` da venda, se a
nota já está autorizada de fato. **Uma NF-e autorizada não tem retorno sem
cancelamento formal — reemitir por cima dela cria uma segunda nota na
mesma venda.**

Depois de confirmar (autorizada, ou rejeitada de verdade), o caminho correto
é levar o evento real ao mesmo processamento que teria rodado na hora, não
um `UPDATE` manual dos campos fiscais:

1. **Garanta que a nota já saiu de `ORDER_CREATED`.** Se ela ainda estiver
   lá, confira a trava (`integracao_requisicoes`, `operation =
   'EMIT_INVOICE'`, seção 8) — se estiver `SUCCESS`, um clique em "Emitir"
   pela tela cai no ramo de cura e **não** chama `emitirNfe` de novo (passo
   4 do mecanismo acima) — só avança a nota para `NFE_REQUESTED`. Confirme
   isso na trava antes de clicar, para ter certeza de que não vai gerar uma
   segunda chamada ao Base ERP.
2. **Com a nota em `NFE_REQUESTED`**, zere `processed_at` do evento
   encontrado acima (seção 4) e reprocesse-o
   (`processarEventoFiscal(eventoId)`). Agora
   `podeTransicionar('NFE_REQUESTED', 'NFE_AUTHORIZED')` (ou `'NFE_ERROR'`)
   é verdadeiro, e o processamento grava os dados fiscais reais exatamente
   como gravaria no caminho normal — `numero`, `serie`, `chave_acesso`,
   `protocolo`, `xml_url`, `danfe_url` (ou o erro real da SEFAZ).

Isto é mais lento que um `UPDATE` direto, mas passa pelas mesmas validações
de transição e usa `extrairDadosFiscais`/`extrairErro` reais em vez de uma
cópia manual sujeita a erro de digitação num campo fiscal.

---

## 6. Nota presa em `NFE_PROCESSING`

`NFE_PROCESSING` significa que o Base ERP já confirmou ter recebido o pedido
de emissão (evento `INVOICE_NFE_CREATED` processado) e a nota está com a
SEFAZ. Só dois eventos tiram a nota desse estado:
`INVOICE_NFE_AUTHORIZED` → `NFE_AUTHORIZED`, ou `INVOICE_NFE_ERROR` →
`NFE_ERROR` (`TRANSICOES_VALIDAS`, `invoices.ts:47`).

A spec não documenta um SLA de quanto tempo a SEFAZ leva para autorizar ou
rejeitar — não invente um número aqui. O que dá para fazer é diagnosticar se
o evento final:

1. **Nunca chegou** — verifique se há qualquer linha em `webhook_eventos`
   referenciando esta nota depois do `INVOICE_NFE_CREATED` (query da seção
   3, filtrando por `external_reference`/`base_sales_order_id` da nota).
   Se não há nada, o problema é de entrega. Duas causas possíveis, na ordem
   em que vale checar:
   - **O middleware está bloqueando a rota.** `/api/webhooks` precisa estar
     em `PUBLIC_PATHS` (`middleware.ts:14-20`) — sem isso, o Base ERP recebe
     um redirect para `/login` em vez de processar o POST, e
     `processarEventoFiscal` nunca roda. Isto já aconteceu neste projeto
     (corrigido no commit `fc6780d`) e volta a acontecer se alguém reverter
     essa entrada da lista; há um teste (`tests/middleware.test.ts`)
     travando essa regressão, mas confirme mesmo assim se está em dúvida.
   - Confira se o webhook ainda está cadastrado e apontando para a URL certa
     no painel do Base ERP, e (em sandbox) se o túnel público (`cloudflared
     tunnel` ou equivalente) segue de pé — um túnel caído não gera nenhum
     registro de erro no seu lado, porque a entrega nem chega.
2. **Chegou mas falhou ao processar** — apareceria em `processed_at IS NULL`
   (seção 3.1) ou com `erro_processamento` de "Transição ... não é
   permitida" / "Nota não encontrada" (seção 3.2). Se a transição recusada
   for a partir de `ORDER_CREATED`, é o caso da seção 5, não deste. Resolva
   a causa e reprocesse (seção 4).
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

## 7. Nota presa em `NFE_CANCEL_REQUESTED`

**Isto é esperado hoje, não é um bug a caçar.** `EVENTO_PARA_STATUS`
(`webhook-handler.ts:159-163`) só mapeia três eventos —
`INVOICE_NFE_CREATED`, `INVOICE_NFE_AUTHORIZED`, `INVOICE_NFE_ERROR` — e a
spec (`public/nfe/nfe_asaas.md:504-510`) recomenda cadastrar exatamente
esses três eventos no webhook, sem citar em nenhum lugar o nome do evento
que confirmaria um cancelamento. Por decisão registrada no plano (Task 7,
C25/C27), não inventamos esse nome. Resultado: hoje **não existe nenhum
código que leve uma nota de `NFE_CANCEL_REQUESTED` para `NFE_CANCELLED`** —
`cancelarNfeAction` (`app/actions/notas-fiscais.ts:729-831`) sempre para em
`NFE_CANCEL_REQUESTED`, nunca escreve `NFE_CANCELLED` (só o webhook faria
isso, e ele não sabe qual evento observar).

Uma nota fica em `NFE_CANCEL_REQUESTED` até alguém identificar o evento real
em sandbox. É por isso que o handler grava eventos não mapeados em
`webhook_eventos` com o `payload` inteiro e uma mensagem de erro de
processamento (`Evento <tipo> não é tratado por este fluxo.`,
`webhook-handler.ts:250-259`) em vez de descartá-los — **é lendo essa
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
caso, `invoices.ts:50`). Isso está fora do escopo deste runbook (é mudança
de código, não operação), mas é o próximo passo natural depois de achar o
evento.

**Enquanto isso não acontecer:** trate `NFE_CANCEL_REQUESTED` como "aguardando
confirmação", não como erro. Não force `NFE_CANCELLED` manualmente sem
confirmar no painel/suporte do Base ERP que a SEFAZ de fato autorizou o
cancelamento — do contrário o sistema local passa a dizer algo que a SEFAZ
não confirmou.

---

## 8. Trava de emissão presa em `integracao_requisicoes`

Toda emissão passa por uma trava de uso único em `integracao_requisicoes`,
chave `(provider, operation, entity_id)` com `entity_id = vendas.id`. Há
duas operações distintas, cada uma com sua própria linha por venda:

- `operation = 'createSalesOrder'` — criada em `criarPedidoVenda`
  (`lib/integrations/base-erp/sales-orders.ts:319-464`), protege o `POST
  /api/v1/salesOrders`.
- `operation = 'EMIT_INVOICE'` — criada em `emitirNfeAction`
  (`app/actions/notas-fiscais.ts:35`, `obterOuCriarIdempotencyKey` chamada
  no passo 2), protege o `POST /invoice`. **É esta a trava relevante para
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
`sales-orders.ts:202-206`).

### Os jeitos de travar

**`PENDING` órfã** (`app/actions/notas-fiscais.ts:463-486`): a linha está
`PENDING` e nunca recebeu um resultado. A idade que conta **não é sempre
`created_at`**: para uma linha nova, é `created_at` mesmo, mas para uma
linha que foi **readquirida** para um retry (ver `adquirirTravaParaRetry`
abaixo), a idade conta a partir de `updated_at` — o instante em que o retry
começou, não da tentativa original (`ChaveIdempotencia.atualizadaEm`,
`sales-orders.ts:47-54`; uso em `notas-fiscais.ts:463-469`:
`emissao.atualizadaEm ?? emissao.criadaEm`). Enquanto a idade da tentativa
em curso tiver menos de 15 minutos (`LIMITE_PENDING_MS`,
`notas-fiscais.ts:44`), `emitirNfeAction` trata como "em andamento" e recusa
com uma mensagem de "aguarde". Depois disso, passa a ser tratada como órfã e
a recusa muda para a mensagem de reconciliação via webhook
(`MSG_RECONCILIAR_VIA_WEBHOOK`, `notas-fiscais.ts:54-58`) — mas **a linha em
si não muda**, ela continua `PENDING` no banco até algo mais a resolver. Ao
diagnosticar, use `updated_at`, não `created_at`, para julgar se uma
`PENDING` é recente ou órfã.

**`INDETERMINADO`** (`classificarFalhaEmissao`, `notas-fiscais.ts:90-97`):
`emitirNfe` falhou de um jeito que não permite saber se o Base ERP recebeu o
pedido — timeout, erro de rede, `409`, ou `502/503/504` depois de esgotar as
3 tentativas do cliente HTTP. Como `POST /invoice` não aceita
`Idempotency-Key` (spec §36.1) e não existe endpoint de consulta (§40),
repetir a chamada arrisca duplicar a emissão na SEFAZ — por isso
`emitirNfeAction` recusa qualquer nova tentativa enquanto a trava estiver
`INDETERMINADO`.

**`ERROR` "presa" num retry concorrente:** quando a trava está `ERROR` (uma
tentativa anterior falhou de forma definitiva), o retry precisa primeiro
**adquirir** a linha com `adquirirTravaParaRetry(operation, entityId)`
(`sales-orders.ts:289-311`) — um `UPDATE ... WHERE status = 'ERROR'
RETURNING id` que só é aceito se afetar exatamente uma linha. Se dois
cliques (ou um clique duplo) disputarem essa aquisição ao mesmo tempo, quem
perder recebe `'Outra tentativa de emissão desta venda começou agora mesmo.
Aguarde a conclusão antes de tentar de novo.'` — isto não precisa de
intervenção manual, é o comportamento esperado; só reforça que **não é
seguro reduplicar clique em cima de erro que acabou de aparecer**.

### Por que `SUCCESS` nunca deveria estar "errado"

`registrarResultado` (`sales-orders.ts:232-256`) tem uma guarda:
`WHERE ... status <> 'SUCCESS'`. Ou seja, **nenhuma gravação de resultado
sobrescreve uma trava que já está `SUCCESS`** — nem a da própria
`emitirNfeAction`, nem a de `criarPedidoVenda`. Isso existe porque, num
retry sobre uma linha `ERROR` (recém-adquirida para `PENDING`), o webhook
pode legitimamente reconciliar a trava para `SUCCESS`
(`liberarTravaEmissaoSeIndeterminada`) **enquanto a chamada do retry ainda
está em voo**. Quando essa chamada finalmente retorna (sucesso ou erro), a
gravação do resultado dela é recusada pela guarda — o `SUCCESS` do webhook
prevalece, porque ele é a prova real de que o Base ERP aceitou.

**Efeito colateral que vale saber ao investigar:** nesse cenário específico,
o `response_payload` de `SUCCESS` gravado pelo webhook
(`webhook-handler.ts:217-229`) é só o marcador de reconciliação —
`{ reconciliadoViaWebhook: true, webhookEventoId, eventType }` — **não** a
resposta real de `emitirNfe` (que teria o `id` da invoice do Base ERP). Como
a gravação do resultado real foi recusada pela guarda acima, esse `id` real
nunca chega a `integracao_requisicoes.response_payload`. Consequência prática:
se depois disso uma nota precisar passar pelo ramo de cura (`emitirNfeAction`
lendo `emissao.responseAnterior.id` para `base_invoice_id`,
`notas-fiscais.ts:543`), esse campo fica vazio (`idUtilizavel` devolve
`null` porque o objeto não tem `id`). Isto não é um problema fiscal — a nota
ainda recebe `numero`/`chave_acesso`/`protocolo` corretos pelo webhook — é só
um campo de rastreio (`base_invoice_id`) que fica em branco nesse caminho
específico. Se você notar `base_invoice_id` vazio numa nota que já está
`NFE_AUTHORIZED`, esta é a explicação mais provável, não um bug de gravação.

### Como ela se destrava sozinha

A chegada de **qualquer** um dos três eventos mapeados
(`INVOICE_NFE_CREATED`/`AUTHORIZED`/`ERROR`) referenciando a venda já prova
que o Base ERP recebeu o `POST /invoice` original — o webhook então libera a
trava automaticamente via `liberarTravaEmissaoSeIndeterminada`
(`webhook-handler.ts:194-229`), que atualiza a linha para `SUCCESS` **tanto
em `INDETERMINADO` quanto em `PENDING`** (`webhook-handler.ts:210-212`,
confirme: o nome da função cita só "indeterminada" mas o código também
trata `PENDING`). Isso acontece **mesmo que o evento acabe sendo descartado
por transição inválida** (seção 5) — a liberação da trava roda antes dessa
checagem. Ou seja: **antes de mexer manualmente, verifique se o evento
simplesmente ainda não chegou (ou chegou e foi descartado pela seção 5)** —
a query da seção 3, filtrando pela `external_reference`
(`VENDA-<número com 6 dígitos>`) ou pelo `base_sales_order_id` da venda, é o
primeiro passo, sempre.

### O que um humano faz quando ela realmente não destrava sozinha

1. **Confirme no painel/suporte do Base ERP** se a emissão foi de fato
   aceita para aquele pedido. Não há endpoint de consulta documentado no
   projeto (§40) — esta confirmação é externa ao sistema.
2. **Se o Base ERP confirmar que NÃO foi aceita** (ou nunca chegou a
   processar), destrave manualmente marcando a linha como `ERROR` — nunca
   `SUCCESS` sem um `response_payload` real com um `id` utilizável, porque
   `criarPedidoVenda` usa esse id diretamente no futuro
   (`sales-orders.ts:370-395`) e um valor forjado quebra a idempotência para
   sempre. Este `UPDATE` é feito direto no banco, fora da aplicação — a
   guarda `status <> 'SUCCESS'` de `registrarResultado` só vale para as
   gravações feitas PELO código; SQL manual não passa por ela:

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

## 9. Risco residual aceito: cancelamento/reemissão podem duplicar em uma janela estreita

`cancelarNfeAction` e `reemitirNfeAction`
(`app/actions/notas-fiscais.ts:729-964`) **não** usam a trava de
`integracao_requisicoes` — decisão deliberada (C25/C27 no relatório da
Task 7): são `PUT` sobre um pedido que já existe, e transições legítimas
como "cancelamento rejeitado → volta para `NFE_AUTHORIZED`" ou "segunda
reemissão após nova correção" precisam poder se repetir, o que uma trava de
sucesso único bloquearia. Isso não mudou na onda de correção mais recente —
as duas actions só ganharam a checagem de sessão (`exigirSessao`) no topo,
mesma como as outras duas deste arquivo.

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

## 10. O que ainda não sabemos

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
   aceitasse, a seção 9 poderia ser fechada com uma chave estável em vez de
   um risco aceito.
3. **Qual é o `eventType` real da confirmação de cancelamento?** Ver seção
   7 — é a pergunta que mais diretamente trava operação hoje.
4. **O Base ERP trata um `PUT` duplicado de cancelamento/reemissão como
   inofensivo (idempotente ou rejeitado sem efeito) ou ele repete a
   operação do lado dele?** Determina o quão sério é, na prática, o risco
   descrito na seção 9.

Fora da spec: a fragilidade de o hash do `event_id` derivado (seção 3) mudar
quando o Base ERP redeliver um evento com o JSON em outra ordem de chaves já
foi corrigida (`canonicalizarParaHash`, `webhook-handler.ts`) — o hash agora
independe da ordem de serialização. O que falta verificar em sandbox é se o
ramo derivado sequer é usado: o WARN novo (seção 3) responde isso na
primeira entrega em homologação.

---

## Referências

- Spec: `public/nfe/nfe_asaas.md`
- Plano: `docs/superpowers/plans/2026-09-16-nfe-base-erp.md`
- Relatório da onda de correção final:
  `.superpowers/sdd/2026-09-16-nfe-base-erp/final-fix-report.md`
- Schema: `db/schema/notas-fiscais.ts`
- Middleware: `middleware.ts`
- Cliente HTTP: `lib/integrations/base-erp/client.ts`
- Emissão/cancelamento/reemissão: `lib/integrations/base-erp/invoices.ts`,
  `app/actions/notas-fiscais.ts`
- Sincronização e pedido de venda: `lib/integrations/base-erp/sales-orders.ts`
- Webhook: `app/api/webhooks/base-erp/route.ts`,
  `lib/integrations/base-erp/webhook-handler.ts`
- Validação de URL fiscal: `lib/utils/url-fiscal.ts`
