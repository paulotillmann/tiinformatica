# Prompt mestre — Cloud Code

Implemente a SPEC Parte 2 da integração NF-e/Notaas, limitada a HOMOLOGAÇÃO.

Leia `00` a `05` antes de começar.

A Parte 1 está concluída: emitente salvo, CRT 1, API Key de homologação, certificado A1 ativo, webhook assinado testado HTTP 200, pré-validação bem-sucedida e produção bloqueada.

## Primeiro: descubra o modelo real
Inspecione Drizzle, migrations, server actions, componentes e banco. Identifique vendas/pedidos, itens, clientes, produtos, pagamentos e endereços. Não invente tabelas/campos.

Produza matriz:
`Campo NF-e | origem | transformação | obrigatório | situação`.

Verifique especialmente NCM, CFOP, CSOSN, PIS/COFINS, unidade, EAN, IBGE, IE, endereço, pagamento, descontos e frete.

## Implementação
Preserve Next.js + Better-Auth + Drizzle + Cloudflare + Supabase Edge Functions.
Browser nunca chama Notaas.
Complete `nfe-emitir`, `nfe-status`, `nfe-danfe`, `nfe-xml` e integração do webhook.
Implemente idempotência forte, snapshot, UI de preparação/listagem/detalhe e persistência de invoiceId/status.

Contrato:
- `POST /nfe/emitir`
- `GET /nfe/invoices/{id}/status`
- `GET /nfe/invoices/{id}/danfe`
- `GET /nfe/invoices/{id}/xml`
- base `https://platform.notaas.com.br/api/v1`
- auth `x-api-key`

CRT 1 usa CSOSN conforme regra fiscal real. Não invente classificação tributária.

## Proibido
Não habilite produção.
Não remova travas de homologação.
Não faça chamada real a `POST /nfe/emitir`.
Não cancele, corrija, inutilize ou implemente NFC-e.
Não trate o drift `contas_pagar.categoria`.
Não exponha secrets.

Se uma decisão fiscal não puder ser determinada com segurança, marque BLOQUEADOR.

## Checks
Typecheck, build, Vitest, ESLint fiscal, deno check, mocks, webhook, idempotência e varredura de secrets.

## Gate
Implemente e teste com mocks, mas NÃO emita NF-e.
Ao final apresente relatório, payload sanitizado da primeira candidata, campos fiscais, idempotência, checks, confirmação de homologação e de zero emissões.
PARE e aguarde autorização explícita para a primeira NF-e em homologação.
