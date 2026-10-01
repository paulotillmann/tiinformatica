# Idempotência e segurança

## Idempotência forte
Antes de chamar Notaas:
- criar identificador único baseado na origem/intenção;
- persistir o documento;
- usar constraint/lock/transação quando necessário;
- bloquear duplo clique e concorrência.

Não chamar `/nfe/emitir` se já existir `invoiceId` ou status `submitting`, `queued`, `processing` ou `issued`.

Retry após `error` deve ser explícito e auditável.

## Snapshot
Guardar snapshot sanitizado dos dados usados na emissão. Alterações posteriores em cliente/produto não podem reescrever a história da NF-e.

## Secrets
Nunca expor `NOTAAS_API_KEY`, `NOTAAS_WEBHOOK_SECRET`, `FISCAL_EDGE_SECRET`, certificado ou senha.

## Produção
Manter bloqueio em UI, server action, Edge Function e banco. Não remover constraints de homologação.

## Fora do escopo sem nova autorização
Produção, cancelamento real, Carta de Correção, inutilização, lote e NFC-e.
