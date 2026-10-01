# SPEC Parte 2 — NF-e / Notaas
## Emissão controlada em homologação

A Parte 1 está concluída: infraestrutura, migration 0011, configurações fiscais, Secrets, Edge Functions, webhook HMAC, emitente, certificado A1 e pré-validação estão funcionando.

## Objetivo
Implementar o fluxo da primeira NF-e modelo 55 exclusivamente em HOMOLOGAÇÃO:
origem/venda → validação fiscal → payload → idempotência → Notaas → invoiceId → status/webhook → autorização/rejeição → DANFE/XML.

## Gate
O Cloud Code pode implementar e testar com mocks, mas NÃO pode fazer a primeira chamada real a `POST /nfe/emitir` nesta execução.

Antes da primeira emissão deverá apresentar relatório, payload sanitizado e parar para autorização humana.

Produção continua bloqueada.
