# Integração NF-e Notaas --- Parte 1

## Objetivo

Preparar a aplicação React + Supabase já existente para receber a
integração de NF-e de produto (modelo 55) via Notaas, preservando as
funcionalidades atuais.

## Escopo desta parte

Esta etapa cria somente a fundação: - arquitetura da integração; - área
de Configurações Fiscais; - modelo de dados; - regras de segurança; -
estrutura das Edge Functions; - preparação para homologação.

A emissão real/teste da NF-e será implementada na Parte 2.

## Regra principal

Não refatorar, substituir ou remover funcionalidades existentes sem
necessidade. A integração fiscal deve ser adicionada como módulo
isolado.

## Arquitetura

React -\> Supabase Edge Functions -\> API Notaas -\> SEFAZ

O frontend nunca deve acessar diretamente a API Notaas.

## API oficial

Base URL: `https://platform.notaas.com.br/api/v1`

NF-e modelo 55: `POST /nfe/emitir`

Autenticação: Header `x-api-key`.

## Ordem de aplicação

1.  Ler todos os arquivos desta pasta.
2.  Fazer diagnóstico do projeto existente.
3.  Não executar migrações destrutivas.
4.  Implementar banco e segurança.
5.  Criar tela Configurações Fiscais.
6.  Preparar Edge Functions.
7.  Validar a Parte 1.
8.  Parar e aguardar a Parte 2 antes de implementar emissão.
