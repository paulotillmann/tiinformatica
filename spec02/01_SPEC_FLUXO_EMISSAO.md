# Fluxo de emissão

## Notaas
Base: `https://platform.notaas.com.br/api/v1`
Auth: `x-api-key` somente server-side.

- Emissão: `POST /nfe/emitir`
- Status: `GET /nfe/invoices/{invoiceId}/status`
- DANFE: `GET /nfe/invoices/{invoiceId}/danfe`
- XML: `GET /nfe/invoices/{invoiceId}/xml`

A emissão é assíncrona e retorna `invoiceId`.

## Estados internos
Adapte ao schema real, mantendo estados inequívocos como:
`draft`, `ready`, `submitting`, `queued`, `processing`, `issued`, `error`, `cancelled`.

## Sequência
1. Carregar venda/origem do banco.
2. Validar emitente, destinatário, itens, tributação, pagamento e totais.
3. Criar snapshot imutável e sanitizado.
4. Criar idempotência antes da chamada externa.
5. Persistir documento.
6. Marcar `submitting`.
7. Chamar `/nfe/emitir`.
8. Em 202, persistir `invoiceId` e status.
9. Acompanhar por webhook; polling é fallback.
10. Nunca repetir emissão se já houver submissão ativa ou nota autorizada.

## Webhook
Para `nfe.issued`, localizar somente por `data.invoiceId`, registrar `deliveryId` idempotentemente e persistir chave, protocolo, número, série, cStat/xMotivo e timestamps disponíveis.

`nfe.error`: persistir rejeição sanitizada e permitir correção/retry apenas de forma explícita.

`nfe.cancelled`: suportar recebimento do evento, mas não autorizar cancelamento real nesta etapa.

A configuração fiscal só poderá ser marcada como completamente validada após uma NF-e de homologação ser efetivamente autorizada.
