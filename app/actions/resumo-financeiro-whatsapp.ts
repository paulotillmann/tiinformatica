'use server';

import { headers } from 'next/headers';
import { auth } from '@/lib/auth/server';

export type TipoResumoFinanceiro = 'CONTAS_PAGAR' | 'CONTAS_RECEBER';

export interface DisparoResumoWhatsappResponse {
  success: boolean;
  semTitulos?: boolean;
  semDestinatarios?: boolean;
  message: string;
  detalhes?: {
    vencendoHoje: number;
    emAtraso: number;
    totalTitulos: number;
    destinatarios: number;
    enviados: number;
  };
}

export async function enviarResumoFinanceiroWhatsappAction(
  tipo: TipoResumoFinanceiro,
): Promise<DisparoResumoWhatsappResponse> {
  try {
    const reqHeaders = await headers();
    const session = await auth.api.getSession({ headers: reqHeaders });
    if (!session?.user) {
      return {
        success: false,
        message: 'Sessão inválida ou expirada. Faça login novamente.',
      };
    }

    const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').replace(/\/+$/, '');
    const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '')
      .replace(/^["']|["']$/g, '')
      .trim();
    const webhookSecret = (
      process.env.RESUMO_FINANCEIRO_SECRET ||
      process.env.LEMBRETE_AGENDA_SECRET ||
      ''
    ).trim();

    if (!supabaseUrl || (!serviceRoleKey && !webhookSecret)) {
      return {
        success: false,
        message: 'Configuração do Supabase ausente no servidor.',
      };
    }

    const headersToSend: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (serviceRoleKey) {
      headersToSend.Authorization = `Bearer ${serviceRoleKey}`;
      headersToSend.apikey = serviceRoleKey;
    }
    if (webhookSecret) {
      headersToSend['x-webhook-secret'] = webhookSecret;
    }

    const resp = await fetch(`${supabaseUrl}/functions/v1/resumo-financeiro-diario`, {
      method: 'POST',
      headers: headersToSend,
      body: JSON.stringify({
        tipo,
        origem: 'MANUAL',
      }),
      cache: 'no-store',
    });

    const texto = await resp.text();
    let dados: any = null;
    try {
      dados = JSON.parse(texto);
    } catch {
      // ignora erro de parse
    }

    if (!resp.ok) {
      return {
        success: false,
        message: dados?.error || `Falha na Edge Function (${resp.status}): ${texto.slice(0, 200)}`,
      };
    }

    const item = Array.isArray(dados?.resultados)
      ? dados.resultados.find((r: any) => r.tipo === tipo)
      : null;

    const rotulo = tipo === 'CONTAS_PAGAR' ? 'Contas a Pagar' : 'Contas a Receber';
    const campoFlag =
      tipo === 'CONTAS_PAGAR'
        ? 'Receber Contas a Pagar Diariamente às 07:00'
        : 'Receber Contas a Receber Diariamente às 07:00';

    if (!item || item.semTitulos) {
      return {
        success: true,
        semTitulos: true,
        message: `Não há ${rotulo.toLowerCase()} vencendo hoje nem em atraso para enviar.`,
      };
    }

    if (item.destinatarios === 0) {
      return {
        success: false,
        semDestinatarios: true,
        message: `Nenhum usuário está marcado com "${campoFlag}" em Configurações > Usuários.`,
      };
    }

    if (item.enviados === 0) {
      return {
        success: false,
        message: `Foram encontrados ${item.totalTitulos} título(s), mas nenhum envio pôde ser concluído. Verifique o WhatsApp cadastrado nos usuários em Configurações > Usuários.`,
      };
    }

    return {
      success: true,
      message: `Resumo de ${rotulo} (${item.vencendoHoje} vencendo hoje, ${item.emAtraso} em atraso) enviado no WhatsApp para ${item.enviados} destinatário(s)!`,
      detalhes: {
        vencendoHoje: item.vencendoHoje,
        emAtraso: item.emAtraso,
        totalTitulos: item.totalTitulos,
        destinatarios: item.destinatarios,
        enviados: item.enviados,
      },
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Erro inesperado ao disparar resumo no WhatsApp.';
    return {
      success: false,
      message: msg,
    };
  }
}

