# Prompt de execução --- Antigravity

Leia integralmente todos os arquivos desta pasta antes de alterar o
projeto.

Você está trabalhando em uma aplicação React + Supabase JÁ EXISTENTE E
EM PRODUÇÃO. Sua prioridade é preservar o funcionamento atual.

Implemente somente a PARTE 1 da integração fiscal NF-e modelo 55 via
Notaas.

REGRAS OBRIGATÓRIAS: 1. Primeiro faça diagnóstico da arquitetura,
schema, autenticação, perfis, padrões de UI e convenções existentes. 2.
Reutilize componentes e padrões existentes sempre que possível. 3. Não
apague, renomeie ou altere de forma destrutiva tabelas, colunas, rotas
ou funcionalidades existentes. 4. Migrações devem ser aditivas e
reversíveis. 5. Não implemente emissão real de NF-e nesta etapa. 6.
Ambiente inicial obrigatório: HOMOLOGAÇÃO. 7. Nunca coloque API Key da
Notaas, senha do certificado A1 ou qualquer segredo no React. 8. Não use
variáveis `VITE_*` para segredos. 9. Comunicação futura com Notaas
deverá ocorrer exclusivamente por Supabase Edge Functions. 10. Base
oficial da API: `https://platform.notaas.com.br/api/v1`. 11. NF-e modelo
55 usa `POST /nfe/emitir` e autenticação `x-api-key`. 12. Ao terminar,
execute validações disponíveis (lint/typecheck/build/testes
pertinentes). 13. Entregue um relatório do que foi criado/modificado,
migrations aplicadas, riscos encontrados e pendências para a Parte 2.

Implemente: - estrutura de Configurações Fiscais; - schema/tabelas
descritas na SPEC, adaptando relacionamentos à arquitetura real; - RLS e
autorização; - estrutura base das Edge Functions; - UI administrativa; -
preparação segura para Secrets; - estrutura de auditoria/eventos; -
validações locais.

IMPORTANTE: Se houver conflito entre esta SPEC e a arquitetura real do
projeto, preserve a arquitetura existente e faça a adaptação mínima
necessária. Não invente campos fiscais provenientes de tabelas
existentes: primeiro inspecione e mapeie.

Ao concluir a Parte 1, PARE. Não avance para emissão de NF-e até receber
a Parte 2.
