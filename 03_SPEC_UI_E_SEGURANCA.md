# SPEC --- UI, Segurança e Critérios de Aceite

## Tela: Configurações Fiscais

Adicionar ao sistema existente sem alterar a navegação principal além do
necessário.

### Seção Empresa Emitente

Campos: - CNPJ - Razão Social - Nome Fantasia - Inscrição Estadual -
Inscrição Municipal - CRT / Regime Tributário - Endereço completo -
Município / código IBGE - UF - E-mail fiscal - Telefone

### Seção NF-e

-   Modelo: 55 (fixo nesta fase)
-   Série
-   Natureza da operação padrão
-   Ambiente: Homologação / Produção

Produção deve exigir confirmação explícita e só poderá ser habilitada
após configuração validada.

### Seção Certificado A1

Interface preparada para: - upload de `.pfx`/`.p12`; - senha do
certificado; - status; - validade.

A senha nunca deve ser exibida novamente após salvamento. Não armazenar
segredo no estado persistente do frontend.

### Seção Integração Notaas

Exibir apenas: - status da integração; - ambiente; - configuração
validada ou pendente; - última validação.

Não exibir a API Key completa.

### Botão

`Testar configuração`

Na Parte 1, o botão deve validar campos locais e
conectividade/configuração de forma segura. Não emitir NF-e real. O
teste fiscal completo em homologação será feito na Parte 2.

## Segurança

-   Nunca usar `VITE_NOTAAS_API_KEY`.
-   Nunca colocar API Key em bundle React.
-   Nunca registrar API Key, senha A1 ou certificado em logs.
-   Sanitizar mensagens de erro antes de retornar ao frontend.
-   Aplicar autorização por perfil.
-   Registrar auditoria das alterações fiscais relevantes.
-   Webhook deve validar assinatura quando secret estiver configurado.
-   Implementar idempotência no processamento de eventos.

## Critérios de aceite da Parte 1

-   Projeto existente continua funcionando.
-   Migrações são aditivas e não destrutivas.
-   Tela Configurações Fiscais disponível apenas para perfil autorizado.
-   Ambiente inicial = homologação.
-   Nenhum segredo exposto no frontend.
-   Estrutura de tabelas criada/adaptada.
-   Estrutura das Edge Functions criada.
-   Módulo preparado para receber a emissão na Parte 2.
-   Antigravity apresenta relatório final das alterações realizadas e
    arquivos modificados.
