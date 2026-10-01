# SPEC --- Arquitetura Fiscal

## Stack existente

-   Frontend: React
-   Backend/Banco/Auth: Supabase
-   Funções server-side: Supabase Edge Functions
-   Provedor fiscal: Notaas
-   Documento: NF-e modelo 55
-   Certificado: A1
-   Ambiente inicial: Homologação

## Princípios

1.  Preservar a aplicação existente.
2.  Isolar o módulo fiscal.
3.  Nenhum segredo no React.
4.  Toda comunicação com Notaas ocorre via Edge Functions.
5.  Preparar configuração dinâmica do emitente.
6.  Permitir alteração futura de empresa/configuração sem modificar
    código.
7.  Trabalhar inicialmente somente em homologação.

## Fluxo futuro

1.  Usuário gera uma venda/pedido no sistema.
2.  React solicita emissão à Edge Function.
3.  Edge Function carrega configuração fiscal ativa.
4.  Edge Function monta payload NF-e modelo 55.
5.  Edge Function envia `POST /api/v1/nfe/emitir`.
6.  Notaas retorna HTTP 202 + `invoiceId`.
7.  Sistema persiste o `invoiceId`.
8.  Status é acompanhado por polling e/ou webhook.
9.  Quando `issued`, sistema registra chave, protocolo, número, série,
    DANFE e XML.

## Estados previstos

-   queued
-   processing
-   issued
-   error
-   cancelled
-   inutilized

## Edge Functions previstas

Criar estrutura para: - `nfe-emitir` - `nfe-status` - `nfe-cancelar` -
`nfe-danfe` - `nfe-xml` - `nfe-webhook` - `nfe-testar-configuracao`

Nesta Parte 1, as funções podem ser criadas como estrutura/base, sem
disparar emissão fiscal.

## Webhook

Preparar endpoint público controlado para eventos: - `nfe.issued` -
`nfe.error` - `nfe.cancelled`

A validação HMAC-SHA256 deve ser suportada quando houver webhook secret
configurado.
