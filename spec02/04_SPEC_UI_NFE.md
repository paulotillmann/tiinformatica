# UI da NF-e

Inspecione a rota `/nfe` existente antes de criar qualquer nova rota.

## Listagem
Exibir origem/venda, cliente, data, valor, status, número, série e chave quando disponíveis.

## Preparação
Ação `Preparar NF-e` deve mostrar resumo do emitente, destinatário, itens, NCM, CFOP, CSOSN, valores, pagamentos e validações bloqueantes.

## Emissão
Implementar botão claramente identificado:
`Emitir NF-e em HOMOLOGAÇÃO`

Exigir confirmação, bloquear duplo clique e manter produção indisponível.

Nesta execução, o botão/fluxo pode ser implementado, mas NÃO deve efetuar a primeira emissão real.

## Detalhe
Exibir `invoiceId`, status, número, série, chave, protocolo, cStat/xMotivo, timeline, rejeições e DANFE/XML quando autorizada.
