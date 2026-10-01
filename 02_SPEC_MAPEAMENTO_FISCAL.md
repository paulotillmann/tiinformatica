# Mapeamento fiscal

## Descoberta obrigatória
Antes de alterar schema, inspecione o projeto e identifique as tabelas/campos reais de:
- vendas/pedidos;
- itens;
- clientes/pessoas;
- produtos;
- pagamentos;
- endereços.

Não invente nomes.

Produza a matriz:
`Campo NF-e | origem atual | transformação | obrigatório | situação`.

## Emitente
Usar `fiscal_configuracoes`. CRT confirmado: `1 — Simples Nacional`.

## Destinatário
Mapear CPF/CNPJ, nome/razão social, IE quando aplicável, e-mail/telefone e endereço completo, inclusive código IBGE, UF e CEP.

## Item
Mapear:
- código;
- descrição;
- NCM (8 dígitos);
- CFOP (4 dígitos);
- unidade;
- quantidade;
- valor unitário;
- valor total;
- EAN/GTIN quando houver;
- CSOSN para CRT 1;
- PIS/COFINS conforme regra real;
- desconto/frete/seguro/despesas quando existirem.

## Regras
CRT 1 usa CSOSN. Não usar CST de ICMS como substituto.
Não inventar NCM, CFOP, CSOSN, CST PIS/COFINS ou alíquotas.
Não escolher um CSOSN único para todos os produtos sem regra fiscal aprovada.
A classificação deve vir de cadastro/regra fiscal definida para a operação.

Se faltarem campos fiscais, propor a menor extensão possível e parar para aprovação quando houver decisão fiscal relevante.
