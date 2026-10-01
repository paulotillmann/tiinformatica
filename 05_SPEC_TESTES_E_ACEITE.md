# Testes e aceite

Cobrir no mínimo:
- destinatário incompleto;
- NCM/CFOP inválidos;
- regra CSOSN ausente/inválida;
- quantidade/valor inválidos;
- divergência de totais;
- ambiente diferente de homologação;
- duplo clique;
- concorrência;
- documento com invoiceId não reemitível;
- `issued` nunca reemitível;
- retry explícito após `error`.

Mockar Notaas: 202+invoiceId, 400, 401/403, 429, 5xx e timeout.

Webhook: `nfe.issued`, `nfe.error`, `nfe.cancelled`, deliveryId duplicado, assinatura inválida, ausência de data.invoiceId e evento irrelevante.

Antes da emissão real executar:
typecheck, build, Vitest, ESLint fiscal, deno check, testes de idempotência, revisão de diff e varredura de secrets.

## Gate obrigatório
Entregar:
1. tabelas/origens identificadas;
2. matriz de mapeamento;
3. campos fiscais adicionados;
4. migrations necessárias;
5. payload sanitizado da candidata;
6. testes;
7. idempotência;
8. confirmação de homologação;
9. confirmação de que nenhuma NF-e foi emitida.

Depois PARAR.
