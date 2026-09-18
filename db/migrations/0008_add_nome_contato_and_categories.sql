ALTER TABLE "clientes" ADD COLUMN IF NOT EXISTS "nome_contato" text;

INSERT INTO "categorias_produto" ("nome", "descricao", "ativo")
SELECT 'CONTRATO DE LOCAÇÃO', 'SERVIÇOS E CONTRATOS DE LOCAÇÃO DE EQUIPAMENTOS', true
WHERE NOT EXISTS (SELECT 1 FROM "categorias_produto" WHERE UPPER("nome") = 'CONTRATO DE LOCAÇÃO');

INSERT INTO "categorias_produto" ("nome", "descricao", "ativo")
SELECT 'MANUTENÇÃO DE COMPUTADORES', 'SERVIÇOS DE MANUTENÇÃO PREVENTIVA E CORRETIVA EM COMPUTADORES', true
WHERE NOT EXISTS (SELECT 1 FROM "categorias_produto" WHERE UPPER("nome") = 'MANUTENÇÃO DE COMPUTADORES');

INSERT INTO "categorias_produto" ("nome", "descricao", "ativo")
SELECT 'CONTRATO DE SUPORTE EM TI', 'SERVIÇOS E CONTRATOS RECORRENTES DE SUPORTE EM TI', true
WHERE NOT EXISTS (SELECT 1 FROM "categorias_produto" WHERE UPPER("nome") = 'CONTRATO DE SUPORTE EM TI');
