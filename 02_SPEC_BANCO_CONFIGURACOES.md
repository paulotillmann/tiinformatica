# SPEC --- Banco e Configurações Fiscais

## Antes de qualquer alteração

Inspecionar schema existente e reutilizar IDs/relacionamentos quando
fizer sentido. Não apagar nem renomear tabelas/colunas existentes.

## Tabela: fiscal_configuracoes

Criar somente se não existir equivalente.

Campos sugeridos: - id uuid PK - empresa_id uuid nullable/relacionamento
conforme arquitetura existente - ativo boolean default true - ambiente
text check (`homologacao`, `producao`) default `homologacao` - cnpj
text - razao_social text - nome_fantasia text nullable -
inscricao_estadual text - inscricao_municipal text nullable - crt
integer - serie_nfe integer default 1 - natureza_operacao_padrao text -
cep text - logradouro text - numero text - complemento text nullable -
bairro text - cidade text - codigo_municipio_ibge text - uf char(2) -
email_fiscal text nullable - telefone text nullable - certificado_status
text nullable - certificado_validade timestamptz nullable -
configuracao_validada boolean default false - validada_em timestamptz
nullable - created_at timestamptz default now() - updated_at timestamptz
default now()

## Tabela: nfe_documentos

Campos sugeridos: - id uuid PK - empresa_id uuid nullable - origem_id
uuid/text nullable - invoice_id text unique nullable - modelo integer
default 55 - ambiente text - status text - numero integer nullable -
serie integer nullable - chave_acesso text nullable - protocolo text
nullable - codigo_status integer nullable - motivo text nullable -
valor_produtos numeric nullable - valor_total numeric nullable -
valor_tributos numeric nullable - destinatario_documento text nullable -
destinatario_nome text nullable - destinatario_uf text nullable -
payload_envio jsonb nullable - retorno_api jsonb nullable -
erro_detalhes jsonb nullable - emitida_em timestamptz nullable -
cancelada_em timestamptz nullable - created_at timestamptz default
now() - updated_at timestamptz default now()

## Tabela: nfe_eventos

-   id uuid PK
-   nfe_documento_id uuid nullable
-   invoice_id text
-   evento text
-   delivery_id text nullable
-   payload jsonb
-   recebido_em timestamptz default now()

Criar índice para `invoice_id` e, quando aplicável, unicidade de
`delivery_id` para idempotência.

## Secrets / credenciais

NÃO salvar API key, senha do A1 ou segredo de webhook em tabelas
acessíveis ao frontend.

Usar Supabase Secrets / variáveis de ambiente para: - `NOTAAS_API_KEY` -
`NOTAAS_BASE_URL=https://platform.notaas.com.br/api/v1` -
`NOTAAS_WEBHOOK_SECRET`

Se o certificado A1 precisar ser armazenado pela aplicação, não
persistir o binário ou senha em coluna pública. Implementar
armazenamento privado/criptografado e acesso exclusivamente server-side,
respeitando o fluxo real exigido pela Notaas. Não inventar envio do
certificado pela API sem confirmar o endpoint/documentação
correspondente.

## RLS

-   Usuário comum não pode ler secrets.
-   Configuração fiscal deve ser limitada aos perfis administrativos
    autorizados.
-   `nfe_documentos` deve seguir o modelo de acesso/empresa já
    existente.
-   Edge Functions com privilégios elevados devem validar autenticação e
    autorização antes de executar ações fiscais.
