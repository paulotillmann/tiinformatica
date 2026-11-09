// Edge Function: nfe-testar-configuracao
//
// Chamada pela server action `testarConfiguracaoFiscalAction` quando o usuário
// clica em "Testar configuração". NÃO emite nota e não altera nada na Notaas.
//
// Verifica, nesta ordem:
//   1. existe configuração fiscal ativa e os campos obrigatórios estão ok;
//   2. o ambiente: homologação, ou produção com a trava NFE_PRODUCAO_AUTORIZADA;
//   3. o secret NOTAAS_API_KEY existe;
//   4. a Notaas responde e aceita a chave;
//   5. (opcional, com NOTAAS_ORG_TOKEN + NOTAAS_PROJECT_ID) o ambiente do
//      projeto na Notaas é o mesmo da configuração fiscal.
//
// Para o item 4 a Notaas não documenta um endpoint de "whoami" com chave de
// projeto. A sonda consulta o status de uma nota com UUID nulo, que não existe:
// 404 indica só que a chave passou pela autenticação; 401/403, que foi
// recusada. É leitura pura, sem efeito colateral.
//
// Isto é uma PRÉ-VALIDAÇÃO. Um 404 não prova que emitente, certificado A1
// (gerenciado no painel da Notaas) ou regras fiscais estejam corretos — isso só
// se confirma com uma emissão controlada em homologação (Parte 2).
//
// A função só lê o banco; quem grava o resultado é a server action.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import {
  exigeChamadaInterna,
  json,
  mascaraChave,
  sanitiza,
  NOTAAS_API_KEY,
  NOTAAS_BASE_URL,
  NOTAAS_ORG_TOKEN,
  NOTAAS_PROJECT_ID,
  NOTAAS_WEBHOOK_SECRET,
} from '../_shared/fiscal.ts';
import { producaoAutorizada, recusaAmbiente, rotuloAmbiente, tpAmbEsperado } from '../_shared/ambiente-nfe.ts';
import { consultarAmbienteNotaas, TIMEOUT_ORG_MS } from '../_shared/notaas-org.ts';

interface Verificacao {
  id: string;
  ok: boolean;
  mensagem: string;
}

const UUID_INEXISTENTE = '00000000-0000-0000-0000-000000000000';

const CAMPOS_OBRIGATORIOS: [string, string][] = [
  ['cnpj', 'CNPJ'],
  ['razao_social', 'Razão Social'],
  ['inscricao_estadual', 'Inscrição Estadual'],
  ['crt', 'CRT'],
  ['natureza_operacao_padrao', 'Natureza da operação'],
  ['cep', 'CEP'],
  ['logradouro', 'Logradouro'],
  ['numero', 'Número'],
  ['bairro', 'Bairro'],
  ['cidade', 'Município'],
  ['codigo_municipio_ibge', 'Código IBGE'],
  ['uf', 'UF'],
];

async function sondaNotaas(): Promise<Verificacao> {
  try {
    const resp = await fetch(`${NOTAAS_BASE_URL}/nfe/invoices/${UUID_INEXISTENTE}/status`, {
      method: 'GET',
      headers: { 'x-api-key': NOTAAS_API_KEY, Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    // o corpo não interessa; descartar libera a conexão
    await resp.body?.cancel();

    if (resp.status === 401 || resp.status === 403) {
      return { id: 'notaas_autenticacao', ok: false, mensagem: 'A Notaas recusou a API key configurada.' };
    }
    if (resp.status === 429) {
      return { id: 'notaas_autenticacao', ok: false, mensagem: 'Limite de requisições da Notaas atingido; tente novamente em instantes.' };
    }
    if (resp.status >= 500) {
      return { id: 'notaas_autenticacao', ok: false, mensagem: `A Notaas respondeu com erro ${resp.status}; serviço indisponível no momento.` };
    }
    if (resp.status !== 404) {
      // 400/422/2xx etc.: fora do esperado para um id inexistente — não dá para
      // afirmar nada sobre a chave a partir disso.
      return {
        id: 'notaas_autenticacao',
        ok: false,
        mensagem: `Resposta inesperada da Notaas (HTTP ${resp.status}); não foi possível confirmar a autenticação.`,
      };
    }
    return {
      id: 'notaas_autenticacao',
      ok: true,
      mensagem: 'Notaas acessível e autenticação básica aceita (verificação preliminar; não valida emitente, certificado nem regras fiscais).',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('Falha ao contatar a Notaas:', sanitiza(msg));
    return { id: 'notaas_autenticacao', ok: false, mensagem: 'Não foi possível contatar a Notaas (tempo esgotado ou falha de rede).' };
  }
}

/** Ambiente do projeto na Notaas × configuração fiscal (só com token de organização). */
async function sondaAmbienteNotaas(ambiente: string): Promise<Verificacao> {
  if (!NOTAAS_ORG_TOKEN || !NOTAAS_PROJECT_ID) {
    return {
      id: 'notaas_ambiente',
      ok: ambiente === 'homologacao',
      mensagem: ambiente === 'homologacao'
        ? 'Ambiente do projeto na Notaas não conferido (sem token de organização); confira no painel da Notaas.'
        : 'Ambiente do projeto na Notaas não conferido: para produção, configure NOTAAS_ORG_TOKEN e NOTAAS_PROJECT_ID ou confira no painel da Notaas antes de emitir.',
    };
  }
  const r = await consultarAmbienteNotaas({ baseUrl: NOTAAS_BASE_URL, token: NOTAAS_ORG_TOKEN, projetoId: NOTAAS_PROJECT_ID, timeoutMs: TIMEOUT_ORG_MS });
  if (r.tipo === 'falha') return { id: 'notaas_ambiente', ok: false, mensagem: `Não foi possível conferir o ambiente na Notaas: ${sanitiza(r.mensagem)}` };
  const naNotaas = r.tpAmb === 1 ? 'PRODUÇÃO' : 'homologação';
  return r.tpAmb === tpAmbEsperado(ambiente)
    ? { id: 'notaas_ambiente', ok: true, mensagem: `Projeto na Notaas em ${naNotaas}, igual à configuração fiscal.` }
    : { id: 'notaas_ambiente', ok: false, mensagem: `Projeto na Notaas em ${naNotaas}, mas a configuração fiscal é de ${rotuloAmbiente(ambiente)}. Nenhuma NF-e será enviada assim.` };
}

Deno.serve(async (req) => {
  const barrada = exigeChamadaInterna(req);
  if (barrada) return barrada;

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  const { data: cfg, error } = await supabase
    .from('fiscal_configuracoes')
    .select('*')
    .eq('ativo', true)
    .maybeSingle();

  if (error) {
    console.error('Falha ao ler fiscal_configuracoes:', sanitiza(error.message));
    return json({ error: 'Falha ao ler a configuração fiscal.' }, 500);
  }

  const verificacoes: Verificacao[] = [];

  if (!cfg) {
    verificacoes.push({ id: 'configuracao', ok: false, mensagem: 'Nenhuma configuração fiscal ativa foi salva.' });
  } else {
    const faltando = CAMPOS_OBRIGATORIOS
      .filter(([coluna]) => cfg[coluna] === null || cfg[coluna] === undefined || String(cfg[coluna]).trim() === '')
      .map(([, rotulo]) => rotulo);
    verificacoes.push(
      faltando.length === 0
        ? { id: 'configuracao', ok: true, mensagem: 'Dados do emitente completos.' }
        : { id: 'configuracao', ok: false, mensagem: `Campos obrigatórios ausentes: ${faltando.join(', ')}.` },
    );

    const recusaAmb = recusaAmbiente(cfg.ambiente, producaoAutorizada(Deno.env.get('NFE_PRODUCAO_AUTORIZADA')));
    verificacoes.push(
      recusaAmb
        ? { id: 'ambiente', ok: false, mensagem: recusaAmb }
        : { id: 'ambiente', ok: true, mensagem: cfg.ambiente === 'producao' ? 'Ambiente de PRODUÇÃO (notas com valor fiscal).' : 'Ambiente de homologação.' },
    );
  }

  if (!NOTAAS_API_KEY) {
    verificacoes.push({ id: 'notaas_api_key', ok: false, mensagem: 'Secret NOTAAS_API_KEY não configurado nas Edge Functions.' });
  } else {
    verificacoes.push({ id: 'notaas_api_key', ok: true, mensagem: 'API key configurada no servidor.' });
    verificacoes.push(await sondaNotaas());
    if (cfg) verificacoes.push(await sondaAmbienteNotaas(cfg.ambiente));
  }

  return json({
    ok: verificacoes.every((v) => v.ok),
    verificacoes,
    ambiente: cfg?.ambiente ?? null,
    apiKeyMascarada: mascaraChave(NOTAAS_API_KEY),
    // informativo: o webhook recusa entregas enquanto o segredo não existir
    webhookSecretConfigurado: Boolean(NOTAAS_WEBHOOK_SECRET),
    conferenciaAmbienteNotaas: Boolean(NOTAAS_ORG_TOKEN && NOTAAS_PROJECT_ID),
    testadoEm: new Date().toISOString(),
  });
});
