// Base compartilhada pelas Edge Functions do módulo fiscal (NF-e via Notaas).
//
// Quem chama estas funções é o servidor Next (server actions), nunca o
// navegador: o app autentica com Better-Auth, não com Supabase Auth, então não
// existe JWT do Supabase para validar. A autorização por perfil acontece na
// server action; aqui a função só confere que a chamada veio do servidor, pelo
// header `x-fiscal-secret` (mesmo modelo do `x-webhook-secret` das outras
// funções). Exceção: `nfe-webhook`, que é público e autentica por HMAC.
//
// Secrets lidos (Supabase → Edge Functions → Secrets):
//   NOTAAS_API_KEY          chave do projeto na Notaas (o ambiente é do projeto)
//   NOTAAS_BASE_URL         opcional; padrão https://platform.notaas.com.br/api/v1
//   NOTAAS_WEBHOOK_SECRET   segredo configurado no webhook da Notaas
//   NOTAAS_ORG_TOKEN        opcional; token de organização (conferência de ambiente)
//   NOTAAS_PROJECT_ID       opcional; id do projeto na Notaas (idem)
//   SMTP_SENHA              senha da caixa de saída da entrega por e-mail (Etapa 8)
//   FISCAL_EDGE_SECRET      segredo compartilhado com o servidor Next
// Nenhum deles pode ir para log, resposta HTTP ou mensagem de erro.

import { comparaSegura } from './assinatura.ts';

export const NOTAAS_BASE_URL = (
  Deno.env.get('NOTAAS_BASE_URL') ?? 'https://platform.notaas.com.br/api/v1'
).replace(/\/+$/, '');
export const NOTAAS_API_KEY = Deno.env.get('NOTAAS_API_KEY') ?? '';
export const NOTAAS_WEBHOOK_SECRET = Deno.env.get('NOTAAS_WEBHOOK_SECRET') ?? '';
export const NOTAAS_ORG_TOKEN = Deno.env.get('NOTAAS_ORG_TOKEN') ?? '';
export const NOTAAS_PROJECT_ID = Deno.env.get('NOTAAS_PROJECT_ID') ?? '';
export const SMTP_SENHA = Deno.env.get('SMTP_SENHA') ?? '';
const FISCAL_EDGE_SECRET = Deno.env.get('FISCAL_EDGE_SECRET') ?? '';

/** Segredo interno, para uma Edge chamar outra (envio automático do e-mail). Nunca em log/resposta. */
export const segredoInterno = (): string => FISCAL_EDGE_SECRET;

export function json(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Barra a requisição quando ela não veio do servidor Next. Devolve a Response
 * de erro para a função retornar direto, ou null quando pode seguir.
 */
export function exigeChamadaInterna(req: Request): Response | null {
  if (req.method !== 'POST') {
    return json({ error: 'Método não permitido.' }, 405);
  }
  if (!FISCAL_EDGE_SECRET) {
    console.error('FISCAL_EDGE_SECRET não configurado');
    return json({ error: 'Função fiscal não configurada.' }, 503);
  }
  const recebido = req.headers.get('x-fiscal-secret') ?? '';
  if (!comparaSegura(recebido, FISCAL_EDGE_SECRET)) {
    return json({ error: 'Não autorizado.' }, 401);
  }
  return null;
}

/** "ntaas_abc…wxyz" → "ntaas_••••wxyz". Nunca devolve a chave inteira. */
export function mascaraChave(chave: string): string | null {
  if (!chave) return null;
  const prefixo = chave.startsWith('ntaas_') ? 'ntaas_' : '';
  return `${prefixo}••••${chave.slice(-4)}`;
}

/**
 * Tira do texto qualquer coisa que pareça segredo antes de logar ou devolver.
 * A Notaas pode ecoar a chave em mensagens de erro; o valor exato também é
 * removido, caso venha num formato que a regex não pegue.
 */
export function sanitiza(texto: string): string {
  let limpo = texto;
  for (const segredo of [NOTAAS_API_KEY, NOTAAS_WEBHOOK_SECRET, NOTAAS_ORG_TOKEN, SMTP_SENHA, FISCAL_EDGE_SECRET]) {
    if (segredo) limpo = limpo.split(segredo).join('[redacted]');
  }
  return limpo.replace(/ntaas_[A-Za-z0-9_-]+/g, 'ntaas_[redacted]').slice(0, 500);
}

/** Resposta padrão das funções cuja implementação chega nas próximas partes. */
export function naoImplementado(funcao: string): Response {
  return json(
    {
      error: 'Não implementado nesta etapa.',
      funcao,
      detalhe: 'Estrutura criada na Parte 1 da integração NF-e; a operação será liberada em uma parte posterior.',
    },
    501,
  );
}
