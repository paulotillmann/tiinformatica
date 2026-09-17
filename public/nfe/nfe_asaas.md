# Integração NF-e de Produto com Asaas + Base ERP via API

> Documento técnico para implementação em Cloud Code / Antigravity  
> Escopo: emissão de NF-e de produto (modelo 55) integrada ao ecossistema Asaas  
> Atualizado em: 16/09/2026

---

## 1. Objetivo

Implementar uma integração completa para emissão de **NF-e de produto (modelo 55)** a partir de uma aplicação própria, utilizando:

- **Asaas** para clientes, cobranças e meios de pagamento;
- **Base ERP by Asaas** para cadastro fiscal, pedidos de venda e emissão da NF-e;
- **SEFAZ** como autorizadora fiscal;
- **Webhook** para acompanhar a emissão assíncrona da NF-e;
- opcionalmente **n8n** como camada de orquestração.

A aplicação principal deve ser a fonte de verdade do fluxo comercial, mantendo os IDs externos e os IDs retornados pelo Asaas/Base ERP para rastreabilidade.

---

## 2. Arquitetura recomendada

```mermaid
flowchart LR
    A[Aplicação / Cloud Code] --> B[API Asaas]
    A --> C[API Base ERP]
    B --> D[Cobrança PIX/Boleto/Cartão]
    C --> E[Pedido de Venda]
    E --> F[Emissão NF-e Modelo 55]
    F --> G[SEFAZ]
    G --> C
    C --> H[Webhook Base ERP]
    H --> A
```

Fluxo conceitual:

```text
VENDA
  ↓
CLIENTE
  ↓
PRODUTO(S)
  ↓
COBRANÇA ASAAS (opcional)
  ↓
PEDIDO DE VENDA BASE ERP
  ↓
SOLICITAÇÃO DE NF-e MODELO 55
  ↓
PROCESSAMENTO ASSÍNCRONO
  ↓
SEFAZ
  ↓
WEBHOOK
  ↓
NF-e AUTORIZADA OU ERRO
```

---

## 3. Responsabilidade de cada plataforma

### Asaas

Utilizar para:

- cadastro/gestão de clientes;
- cobranças;
- PIX;
- boleto;
- cartão;
- acompanhamento de pagamento;
- webhooks financeiros.

### Base ERP

Utilizar para:

- cadastro fiscal dos clientes;
- cadastro de produtos;
- NCM;
- informações tributárias;
- pedidos de venda;
- transportadora;
- vínculo opcional com cobranças Asaas;
- emissão da NF-e;
- cancelamento/reemissão;
- webhooks fiscais.

### SEFAZ

Responsável pela autorização fiscal da NF-e.

A aplicação **não deve tentar assinar ou transmitir diretamente para a SEFAZ** se o fluxo escolhido for Base ERP. O Base ERP executa essa camada.

---

## 4. Pré-requisitos

Antes de programar a emissão:

1. Conta Asaas de Pessoa Jurídica.
2. Base ERP ativado na conta.
3. Inscrição Estadual válida, quando exigida para a operação.
4. Regime tributário configurado.
5. Numeração e série da NF-e configuradas.
6. Certificado digital **A1** instalado/configurado no Base ERP.
7. Configuração tributária dos produtos.
8. Ambiente da NF-e definido:
   - Homologação para testes;
   - Produção para notas reais.
9. API Key do Base ERP.
10. API Key do Asaas, caso a aplicação também crie cobranças.

### Importante sobre certificado digital

Para emissão de NF-e pela API do Base ERP, usar **certificado A1**.

O certificado A3 não é suportado para emissão via API; ele é destinado à emissão manual pelo painel do ERP.

---

## 5. Ambientes

### Base ERP — Produção

```text
https://api.baseerp.com.br
```

### Base ERP — Sandbox

```text
https://api-sandbox.baseerp.com.br
```

As credenciais de Sandbox e Produção são diferentes.

Nunca utilizar a chave de produção no Sandbox ou vice-versa.

---

## 6. Variáveis de ambiente

Nunca colocar chaves diretamente no código-fonte.

Exemplo:

```env
APP_ENV=sandbox

BASE_ERP_BASE_URL=https://api-sandbox.baseerp.com.br
BASE_ERP_API_KEY=xxxxxxxxxxxxxxxx

ASAAS_BASE_URL=https://api-sandbox.asaas.com
ASAAS_API_KEY=xxxxxxxxxxxxxxxx

BASE_WEBHOOK_TOKEN=xxxxxxxxxxxxxxxx
BASE_WEBHOOK_URL=https://seu-dominio.com/api/webhooks/base-erp
```

Em produção:

```env
APP_ENV=production
BASE_ERP_BASE_URL=https://api.baseerp.com.br
```

---

## 7. Autenticação Base ERP

A API do Base ERP utiliza API Key.

Conforme a referência atual do Base ERP, a credencial é enviada no header:

```http
access_token: SUA_API_KEY
```

Exemplo:

```bash
curl --request GET \
  --url "$BASE_ERP_BASE_URL/api/v1/salesOrders" \
  --header "access_token: $BASE_ERP_API_KEY"
```

Resposta esperada em caso de credencial inválida:

```text
401 Unauthorized
```

---

## 8. Estratégia de IDs

A aplicação deve manter separadamente:

```text
internal_customer_id
asaas_customer_id
base_customer_id

internal_product_id
base_product_id

internal_sale_id
asaas_payment_id
base_sales_order_id

base_invoice_id
nfe_number
nfe_key
```

Sempre que possível, usar o campo:

```text
externalReference
```

para gravar o ID da entidade correspondente no sistema próprio.

Exemplo:

```json
{
  "externalReference": "VENDA-000001"
}
```

Isso permite reconciliar dados mesmo que haja falha no meio do processo.

---

## 9. Fluxo completo recomendado

### Etapa 1 — Criar ou localizar cliente

Antes de criar um pedido, obter o `customerId` do Base.

Endpoint de criação:

```http
POST /api/v1/customers
```

Exemplo conceitual:

```json
{
  "name": "Cliente Exemplo",
  "cpfCnpj": "12345678901",
  "email": "cliente@exemplo.com",
  "mobilePhone": "34999999999",
  "externalReference": "CLIENTE-123"
}
```

Guardar:

```text
base_customer_id
```

### Etapa 2 — Criar ou localizar produto

Endpoint:

```http
POST /api/v1/products
```

Campos fiscais importantes:

```json
{
  "name": "Produto Exemplo",
  "code": "PROD-001",
  "ncm": "00000000",
  "unit": "UN",
  "salePrice": 100.00,
  "externalReference": "PRODUTO-001"
}
```

Não usar NCM fictício em produção.

O NCM, tributação e demais informações fiscais devem vir do cadastro tributário correto da empresa.

Para empresas enquadradas em regras aplicáveis da Reforma Tributária, observar também o campo:

```text
cClassTrib
```

quando exigido.

Guardar:

```text
base_product_id
```

### Etapa 3 — Criar cobrança Asaas (opcional)

Se a aplicação também gerenciar recebimento:

```text
Aplicação
   ↓
API Asaas
   ↓
Cobrança
   ↓
paymentId
```

Guardar:

```text
asaas_payment_id
```

A documentação do Base informa que cobranças Asaas podem ser vinculadas ao pedido de venda.

A implementação do vínculo deve seguir o schema atualizado de `orderPayments` da referência da API no momento da codificação.

### Etapa 4 — Criar pedido de venda

Endpoint:

```http
POST /api/v1/salesOrders
```

Exemplo:

```json
{
  "number": 123456,
  "issueDate": "2026-09-16",
  "customerId": 109988777,
  "externalReference": "VENDA-000001",
  "typeOfShipping": "SEM_FRETE",
  "orderItems": [
    {
      "productId": 1234567890,
      "unitPrice": 100.00,
      "quantity": 1
    }
  ]
}
```

Modalidades de frete conhecidas na referência:

```text
EMITENTE
DESTINATARIO
TERCEIROS
SEM_FRETE
```

A NF-e precisa possuir ao menos um produto válido no pedido.

Guardar o ID retornado:

```text
base_sales_order_id
```

---

## 10. Idempotência

Este ponto é obrigatório para uma integração segura.

Nas operações que suportam:

```http
Idempotency-Key: UUID_UNICO
```

Exemplo:

```http
Idempotency-Key: 550e8400-e29b-41d4-a716-446655440000
```

Regra recomendada:

```text
1 venda interna
    =
1 chave de idempotência estável para criação do pedido
```

Nunca gerar uma nova chave automaticamente em cada retry do mesmo pedido, senão a aplicação pode criar duplicidades.

Persistir no banco:

```text
idempotency_key
operation
entity_id
status
created_at
```

Possíveis respostas relevantes do pedido:

```text
400 Bad Request
401 Unauthorized
404 Not Found
409 Conflict
422 Unprocessable Entity
500 Internal Server Error
```

`409` pode indicar que uma chave de idempotência já está sendo processada.

---

## 11. Emitir a NF-e

Após obter o ID do pedido:

```http
POST /api/v1/salesOrders/{id}/invoice
```

Para NF-e de produto:

```json
{
  "type": "55"
}
```

Exemplo:

```bash
curl --request POST \
  --url "$BASE_ERP_BASE_URL/api/v1/salesOrders/10040055/invoice" \
  --header "access_token: $BASE_ERP_API_KEY" \
  --header "Content-Type: application/json" \
  --data '{
    "type": "55"
  }'
```

### Modelos

```text
55 = NF-e
65 = NFC-e
```

Neste projeto utilizar:

```text
55
```

---

## 12. A emissão é assíncrona

Um HTTP `200` no endpoint de emissão **não significa que a SEFAZ já autorizou a NF-e**.

O comportamento correto da aplicação é:

```text
POST /invoice
   ↓
requisição aceita
   ↓
status interno = PROCESSANDO
   ↓
aguardar webhook
   ↓
AUTORIZADA ou ERRO
```

Não marcar a nota como autorizada imediatamente após o `POST`.

---

## 13. Webhooks

Configurar webhook no Base ERP apontando para:

```text
POST https://seu-dominio.com/api/webhooks/base-erp
```

Eventos fiscais recomendados:

```text
INVOICE_NFE_CREATED
INVOICE_NFE_AUTHORIZED
INVOICE_NFE_ERROR
```

Exemplo de criação:

```http
POST /api/v1/webhooks
```

Payload conceitual:

```json
{
  "name": "Webhook NF-e",
  "url": "https://seu-dominio.com/api/webhooks/base-erp",
  "email": "suporte@seu-dominio.com",
  "enabled": true,
  "interrupted": false,
  "authToken": "TOKEN_FORTE",
  "sendType": "NON_SEQUENTIALLY",
  "events": [
    "INVOICE_NFE_CREATED",
    "INVOICE_NFE_AUTHORIZED",
    "INVOICE_NFE_ERROR"
  ]
}
```

---

## 14. Segurança do webhook

Ao configurar `authToken`, o Base envia o token no header:

```http
asaas-access-token
```

O endpoint deve validar:

```pseudo
if request.headers["asaas-access-token"] != BASE_WEBHOOK_TOKEN:
    return HTTP 401
```

Nunca confiar apenas no conteúdo do JSON.

---

## 15. Webhooks são "at least once"

O Base pode entregar o mesmo evento mais de uma vez.

Logo, o webhook deve ser idempotente.

Criar tabela:

```sql
webhook_events
--------------
id
provider
event_id
event_type
payload
processed_at
created_at
```

E impor unicidade em:

```text
provider + event_id
```

Algoritmo:

```pseudo
receber evento

se event_id já existir:
    retornar 200

salvar evento

processar atualização

marcar processed_at

retornar 200
```

---

## 16. Responder rápido ao webhook

O endpoint deve responder um status `2xx` rapidamente.

Recomendação:

```text
Webhook Base
   ↓
validar token
   ↓
verificar duplicidade
   ↓
salvar evento
   ↓
responder 200
   ↓
processar em worker/fila
```

Evitar:

```text
Webhook
  ↓
executar 15 consultas
  ↓
gerar PDF
  ↓
enviar WhatsApp
  ↓
enviar e-mail
  ↓
só depois responder
```

Isso aumenta o risco de timeout e reentrega.

---

## 17. Estado interno da NF-e

Utilizar uma máquina de estados:

```text
DRAFT
  ↓
ORDER_CREATED
  ↓
NFE_REQUESTED
  ↓
NFE_PROCESSING
  ├──→ NFE_AUTHORIZED
  └──→ NFE_ERROR
```

Opcionalmente:

```text
NFE_AUTHORIZED
   ↓
NFE_CANCEL_REQUESTED
   ↓
NFE_CANCELLED
```

Nunca permitir transições inválidas sem intervenção explícita.

---

## 18. Evento de autorização

Ao receber:

```text
INVOICE_NFE_AUTHORIZED
```

a aplicação deve:

1. localizar o pedido/venda;
2. confirmar que o evento ainda não foi processado;
3. atualizar o status da NF-e;
4. salvar os identificadores fiscais retornados;
5. salvar URLs/XML/PDF/DANFE se disponibilizados no payload ou por endpoint de consulta;
6. registrar data/hora de autorização;
7. liberar ações posteriores.

Exemplos de ações posteriores:

```text
enviar DANFE
enviar XML
enviar e-mail
notificar cliente
baixar estoque
marcar venda como faturada
```

A lógica de estoque deve ser definida de forma consistente para não baixar duas vezes.

---

## 19. Evento de erro

Ao receber:

```text
INVOICE_NFE_ERROR
```

registrar:

```text
status = NFE_ERROR
mensagem
código
payload original
data/hora
```

Exibir ao usuário uma mensagem operacional clara.

Exemplo:

```text
NF-e não autorizada.

Motivo:
[retorno da API/SEFAZ]

Ação:
Corrija os dados fiscais e tente novamente.
```

Não ocultar o erro original no log técnico.

---

## 20. Reemissão

Endpoint atual de referência:

```http
PUT /api/v1/salesOrders/{id}/invoiceReissue
```

Usar apenas quando fizer sentido fiscalmente e conforme o estado retornado pela plataforma.

Não implementar retry cego de emissão.

---

## 21. Cancelamento

Endpoint atual de referência:

```http
PUT /api/v1/salesOrders/{id}/invoiceCancel
```

Exemplo:

```json
{
  "reason": "Motivo de cancelamento com pelo menos 15 caracteres"
}
```

O cancelamento também deve ser tratado como operação de domínio e registrado em auditoria.

---

## 22. Modelo de banco de dados sugerido

### customers

```text
id
name
cpf_cnpj
email
phone
asaas_customer_id
base_customer_id
created_at
updated_at
```

### products

```text
id
sku
name
ncm
unit
sale_price
base_product_id
external_reference
created_at
updated_at
```

### sales

```text
id
customer_id
number
external_reference
total
status
asaas_payment_id
base_sales_order_id
created_at
updated_at
```

### sale_items

```text
id
sale_id
product_id
quantity
unit_price
total
created_at
```

### invoices

```text
id
sale_id
provider
model
status
base_invoice_id
number
series
access_key
xml_url
danfe_url
error_code
error_message
requested_at
authorized_at
cancelled_at
created_at
updated_at
```

### integration_requests

```text
id
provider
operation
idempotency_key
request_payload
response_payload
http_status
status
created_at
```

### webhook_events

```text
id
provider
event_id
event_type
payload
processed_at
created_at
```

---

## 23. Serviço de integração

Criar um módulo isolado:

```text
src/
  integrations/
    asaas/
      asaas.client.ts
      asaas.service.ts

    base-erp/
      base.client.ts
      customers.service.ts
      products.service.ts
      sales-orders.service.ts
      invoices.service.ts
      webhooks.service.ts
```

Não espalhar chamadas HTTP diretamente em controllers ou componentes de interface.

---

## 24. Cliente Base ERP — exemplo TypeScript

```ts
const BASE_URL = process.env.BASE_ERP_BASE_URL!;
const API_KEY = process.env.BASE_ERP_API_KEY!;

export async function baseRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const response = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "access_token": API_KEY,
      ...(options.headers || {}),
    },
  });

  const body = await response.text();

  let data: unknown = null;

  try {
    data = body ? JSON.parse(body) : null;
  } catch {
    data = body;
  }

  if (!response.ok) {
    throw new BaseErpError(
      response.status,
      data,
      `Base ERP error: ${response.status}`
    );
  }

  return data as T;
}
```

---

## 25. Criar pedido — exemplo TypeScript

```ts
import crypto from "node:crypto";

export async function createSalesOrder(input: {
  number: number;
  issueDate: string;
  customerId: number;
  externalReference: string;
  items: Array<{
    productId: number;
    unitPrice: number;
    quantity: number;
  }>;
}) {
  const idempotencyKey = crypto.randomUUID();

  return baseRequest("/api/v1/salesOrders", {
    method: "POST",
    headers: {
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify({
      number: input.number,
      issueDate: input.issueDate,
      customerId: input.customerId,
      externalReference: input.externalReference,
      typeOfShipping: "SEM_FRETE",
      orderItems: input.items,
    }),
  });
}
```

### Atenção

Em produção, **não gere uma nova chave de idempotência em um retry do mesmo comando**.

O exemplo acima é apenas para demonstrar o header.

A chave deve ser criada uma vez e persistida antes da primeira tentativa.

---

## 26. Emitir NF-e — exemplo TypeScript

```ts
export async function issueNfe(baseSalesOrderId: number) {
  return baseRequest(
    `/api/v1/salesOrders/${baseSalesOrderId}/invoice`,
    {
      method: "POST",
      body: JSON.stringify({
        type: "55",
      }),
    }
  );
}
```

Após essa chamada:

```text
NÃO definir status como AUTHORIZED.
```

Definir:

```text
NFE_PROCESSING
```

e aguardar webhook.

---

## 27. Webhook — exemplo TypeScript

```ts
export async function handleBaseWebhook(req: Request) {
  const token = req.headers.get("asaas-access-token");

  if (!token || token !== process.env.BASE_WEBHOOK_TOKEN) {
    return new Response("Unauthorized", { status: 401 });
  }

  const payload = await req.json();

  // 1. obter eventId do schema real recebido
  // 2. verificar duplicidade no banco
  // 3. persistir payload
  // 4. disparar processamento assíncrono

  return new Response("OK", { status: 200 });
}
```

O nome exato dos campos do payload deve ser implementado a partir do payload real/documentação atual, sem assumir nomes não documentados.

---

## 28. Integração opcional com n8n

Arquitetura possível:

```mermaid
flowchart LR
    A[Aplicação] --> B[Webhook/API n8n]
    B --> C[Asaas]
    B --> D[Base ERP]
    D --> E[SEFAZ]
    D --> F[Webhook n8n]
    F --> G[Atualiza aplicação]
```

### Usar n8n quando

- houver várias integrações;
- houver WhatsApp;
- houver e-mail;
- houver processos de retentativa;
- houver sincronização com outros sistemas;
- quiser desacoplar automações do backend principal.

### Não deixar somente no n8n

Dados críticos devem continuar persistidos na aplicação/banco principal:

```text
base_sales_order_id
status da NF-e
chave de acesso
eventos recebidos
erros
idempotency keys
```

---

## 29. Política de retry

Retry automático apenas para falhas técnicas transitórias.

Exemplos:

```text
timeout
connection reset
HTTP 502
HTTP 503
HTTP 504
```

Não fazer retry automático indiscriminado em:

```text
400
401
404
422
```

Esses normalmente indicam:

```text
payload inválido
credencial
recurso inexistente
erro de validação
```

Em `409`, verificar idempotência/estado da requisição antes de qualquer nova criação.

---

## 30. Timeout

Configurar timeout de API.

Sugestão inicial:

```text
10 a 30 segundos
```

Ajustar conforme monitoramento.

A emissão fiscal final não deve depender de manter a conexão HTTP aberta, pois o processamento é assíncrono.

---

## 31. Logs

Registrar:

```text
correlation_id
internal_sale_id
external_reference
base_sales_order_id
event_id
event_type
endpoint
http_method
http_status
request_timestamp
response_timestamp
duration_ms
```

Não registrar:

```text
API Key
senha do certificado
segredos
token completo
dados de cartão
```

CPF/CNPJ e dados pessoais devem ser tratados conforme necessidade, política de segurança e LGPD.

---

## 32. Auditoria

Para operações fiscais, criar trilha de auditoria.

Exemplo:

```text
2026-09-16 18:00 VENDA_CRIADA
2026-09-16 18:01 BASE_ORDER_CREATED
2026-09-16 18:01 NFE_REQUESTED
2026-09-16 18:01 INVOICE_NFE_CREATED
2026-09-16 18:02 INVOICE_NFE_AUTHORIZED
```

Guardar também:

```text
usuário
origem
IP quando aplicável
payload técnico
```

---

## 33. Sandbox primeiro

Toda implementação deve começar no Sandbox.

URL:

```text
https://api-sandbox.baseerp.com.br
```

Configurar no Base ERP:

```text
NF-e → Ambiente → Homologação
```

Nunca testar emissão real sem validação prévia.

A documentação informa que Sandbox e Produção são ambientes separados e utilizam chaves distintas.

---

## 34. Cenários mínimos de teste

### T01 — Cliente válido

```text
Criar cliente
Esperado: ID retornado e salvo
```

### T02 — Produto válido

```text
Criar produto com NCM válido
Esperado: ID retornado e salvo
```

### T03 — Pedido válido

```text
Criar pedido com 1 produto
Esperado: salesOrderId
```

### T04 — Idempotência do pedido

```text
Repetir mesma requisição com mesma Idempotency-Key
Esperado: não criar dois pedidos
```

### T05 — Emitir NF-e

```text
POST /salesOrders/{id}/invoice
type=55
Esperado: solicitação aceita
```

### T06 — Webhook autorizado

```text
Receber INVOICE_NFE_AUTHORIZED
Esperado: invoice.status = NFE_AUTHORIZED
```

### T07 — Webhook duplicado

```text
Enviar mesmo evento duas vezes
Esperado: processar somente uma vez
```

### T08 — Erro fiscal

```text
Simular rejeição/erro
Esperado: NFE_ERROR + mensagem persistida
```

### T09 — Token inválido no webhook

```text
asaas-access-token incorreto
Esperado: HTTP 401
```

### T10 — Credencial Base inválida

```text
API Key inválida
Esperado: HTTP 401
```

### T11 — Pedido sem item

```text
Tentar emissão sem produto válido
Esperado: impedir emissão / tratar rejeição
```

### T12 — Timeout transitório

```text
Simular timeout
Esperado: retry controlado sem duplicidade
```

---

## 35. Critérios de aceite

A integração só será considerada pronta quando:

- [ ] cliente for criado/localizado;
- [ ] produto for criado/localizado;
- [ ] NCM estiver corretamente configurado;
- [ ] pedido de venda for criado;
- [ ] `externalReference` estiver sendo utilizado;
- [ ] `Idempotency-Key` estiver implementada;
- [ ] IDs Base/Asaas estiverem persistidos;
- [ ] emissão NF-e modelo 55 funcionar em Sandbox;
- [ ] aplicação tratar o processamento como assíncrono;
- [ ] webhook estiver validando `asaas-access-token`;
- [ ] webhook estiver idempotente;
- [ ] evento `INVOICE_NFE_AUTHORIZED` atualizar corretamente a venda;
- [ ] evento `INVOICE_NFE_ERROR` registrar e exibir o erro;
- [ ] logs não contiverem segredos;
- [ ] retries não criarem pedidos/notas duplicados;
- [ ] fluxo tiver sido testado antes da migração para Produção.

---

## 36. Instruções para o agente de código no Antigravity

Use este documento como especificação funcional e técnica.

### Regras obrigatórias

1. Não inventar endpoints.
2. Confirmar qualquer endpoint adicional na documentação oficial do Base ERP.
3. Não colocar API Keys no frontend.
4. Não colocar secrets em repositório Git.
5. Toda chamada Base ERP deve ocorrer no backend.
6. Persistir IDs retornados pelo Base/Asaas.
7. Usar `externalReference`.
8. Implementar idempotência.
9. Considerar emissão da NF-e assíncrona.
10. Não definir NF-e como autorizada até receber confirmação do webhook.
11. Validar token do webhook.
12. Tratar webhook duplicado.
13. Implementar logs estruturados.
14. Implementar Sandbox antes de Produção.
15. Não alterar dados fiscais automaticamente sem regra de negócio explícita.
16. Não utilizar valores fiscais fictícios em Produção.
17. Separar integração Asaas de integração Base ERP em serviços diferentes.
18. Utilizar tipos/interfaces para requests e responses.
19. Criar camada centralizada para tratamento de erros.
20. Criar testes automatizados para o fluxo crítico.

---

## 37. Ordem de implementação sugerida

### Fase 1 — Fundação

```text
env
HTTP client
tratamento de erros
logs
banco
```

### Fase 2 — Cadastros

```text
clientes
produtos
mapeamentos de IDs
```

### Fase 3 — Pedido

```text
salesOrders
idempotência
persistência
```

### Fase 4 — NF-e

```text
issueNfe()
status interno
```

### Fase 5 — Webhooks

```text
segurança
deduplicação
processamento
```

### Fase 6 — Cobrança Asaas

```text
customer
payment
paymentId
conciliação
```

### Fase 7 — Operações fiscais

```text
erro
reprocessamento
cancelamento
reimpressão/DANFE
XML
```

### Fase 8 — Produção

```text
homologação final
chaves de produção
monitoramento
alertas
auditoria
```

---

## 38. Sequência resumida para produção

```mermaid
sequenceDiagram
    participant APP as Aplicação
    participant ASAAS as Asaas
    participant BASE as Base ERP
    participant SEFAZ as SEFAZ

    APP->>ASAAS: Cria/consulta cliente
    APP->>BASE: Cria/consulta produto
    APP->>ASAAS: Cria cobrança (opcional)
    ASAAS-->>APP: paymentId
    APP->>BASE: POST /api/v1/salesOrders
    BASE-->>APP: salesOrderId
    APP->>BASE: POST /salesOrders/{id}/invoice {type:55}
    BASE-->>APP: Solicitação recebida
    BASE->>SEFAZ: Transmite NF-e
    SEFAZ-->>BASE: Autorização ou rejeição
    BASE-->>APP: Webhook NF-e
    APP->>APP: Atualiza status e persiste dados fiscais
```

---

## 39. Decisão arquitetural principal

**Asaas e Base ERP são integrações complementares, não a mesma API.**

Utilizar:

```text
Asaas API
    → financeiro / cobrança

Base ERP API
    → produto / pedido / NF-e
```

A aplicação própria faz a orquestração entre os dois.

---

## 40. Fontes oficiais

Documentação Base ERP:

- https://docs.baseerp.com.br/docs/introducao
- https://docs.baseerp.com.br/docs/autenticacao
- https://docs.baseerp.com.br/docs/sandbox
- https://docs.baseerp.com.br/docs/configuracao-da-nf-e
- https://docs.baseerp.com.br/docs/criando-um-pedido-de-venda
- https://docs.baseerp.com.br/docs/webhooks
- https://docs.baseerp.com.br/docs/criar-webhook-pela-api

Referência:

- https://docs.baseerp.com.br/reference/createsalesorder
- https://docs.baseerp.com.br/reference/createinvoice
- https://docs.baseerp.com.br/reference/createcustomer
- https://docs.baseerp.com.br/reference/createproduct
- https://docs.baseerp.com.br/reference/createwebhook
- https://docs.baseerp.com.br/reference/invoicereissue
- https://docs.baseerp.com.br/reference/invoicecancel

Documentação Asaas:

- https://docs.asaas.com/

---

## 41. Observação importante

APIs e regras fiscais podem mudar.

Antes de implantar em produção:

1. revisar a referência oficial atual;
2. validar payloads no Sandbox;
3. validar regras tributárias com o responsável fiscal/contábil;
4. confirmar a configuração da empresa no Base ERP;
5. testar todo o ciclo de autorização, rejeição e webhook.

Este documento define a arquitetura da integração, mas não substitui a validação fiscal/tributária da operação da empresa.
