// Edge Function: resumo-financeiro-diario
//
// Disparada diariamente às 07:00 (America/Sao_Paulo, 10:00 UTC) pelo job
// `resumo-financeiro-diario` do pg_cron (via `public.fn_resumo_financeiro_diario_tick`),
// ou manualmente pelas telas de Contas a Pagar e Contas a Receber.
//
// Envia duas mensagens independentes via Evolution API (instância `TI Informatica`):
// 1. Contas a Pagar (vencendo no dia + em atraso) para usuários com `recebe_whatsapp_contas_pagar = true`
// 2. Contas a Receber (vencendo no dia + em atraso) para usuários com `recebe_whatsapp_contas_receber = true`
// Quando não há títulos pendentes de determinado tipo no dia, nenhuma mensagem daquele tipo é enviada.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { normalizaTelefone } from '../_shared/telefone.ts';
import { enviaWhatsapp, evolutionConfigurado } from '../_shared/evolution.ts';
import { REGUA, VAZIO, texto } from '../_shared/formato.ts';

type TipoResumo = 'CONTAS_PAGAR' | 'CONTAS_RECEBER';
type EscopoDisparo = TipoResumo | 'AMBOS';
type OrigemDisparo = 'CRON' | 'MANUAL';

interface DisparoPayload {
  tipo?: EscopoDisparo;
  origem?: OrigemDisparo;
}

interface ContaPagarItem {
  id: string;
  numero: number | null;
  documento: string;
  parcela: number;
  total_parcelas: number;
  fornecedor_nome: string | null;
  categoria: string | null;
  data_vencimento: string;
  valor_original: string | number;
  saldo_devedor: string | number;
}

interface ContaReceberItem {
  id: string;
  numero: number | null;
  documento: string;
  parcela: number;
  total_parcelas: number;
  cliente_nome: string | null;
  categoria: string | null;
  data_vencimento: string;
  valor_original: string | number;
  saldo_devedor: string | number;
}

interface UsuarioDestinatario {
  id: string;
  name: string;
  whatsapp: string | null;
}

interface ResultadoTipo {
  tipo: TipoResumo;
  vencendoHoje: number;
  emAtraso: number;
  totalTitulos: number;
  valorVencendoHoje: number;
  valorEmAtraso: number;
  valorTotal: number;
  destinatarios: number;
  enviados: number;
  semTitulos: boolean;
}

function autorizado(req: Request): boolean {
  const headerSecret = (req.headers.get('x-webhook-secret') ?? '').trim();
  const secretProprio = (Deno.env.get('RESUMO_FINANCEIRO_SECRET') ?? '').trim();
  const secretLembrete = (Deno.env.get('LEMBRETE_AGENDA_SECRET') ?? '').trim();
  const secretWebhook = (Deno.env.get('WEBHOOK_SECRET') ?? '').trim();

  if (headerSecret) {
    if (secretProprio && headerSecret === secretProprio) return true;
    if (secretLembrete && headerSecret === secretLembrete) return true;
    if (secretWebhook && headerSecret === secretWebhook) return true;
  }

  const serviceRole = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '').replace(/^["']|["']$/g, '').trim();
  const authHeader = (req.headers.get('authorization') ?? '').trim();
  const token = authHeader.replace(/^Bearer\s+/i, '').replace(/^["']|["']$/g, '').trim();

  if (serviceRole && token && (token === serviceRole || authHeader === `Bearer ${serviceRole}`)) {
    return true;
  }

  // Verifica se o token JWT possui role de service_role
  if (token && token.includes('.')) {
    try {
      const parts = token.split('.');
      if (parts.length === 3) {
        const payloadBase64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const payloadJson = JSON.parse(atob(payloadBase64));
        if (payloadJson?.role === 'service_role') {
          return true;
        }
      }
    } catch (_e) {
      // ignora erro de parse
    }
  }

  return false;
}

/** Data atual no fuso `America/Sao_Paulo` em formato `YYYY-MM-DD`. */
function hojeBrasiliaISO(d = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Converte `YYYY-MM-DD` em `dd/mm/aaaa`. */
function formataDataISO(isoDate: string | null): string {
  if (!isoDate) return VAZIO;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate.trim());
  if (!m) return isoDate;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function formataMoeda(valor: number): string {
  return valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function extraiSaldo(saldoDevedor: string | number, valorOriginal: string | number): number {
  const s = Number(saldoDevedor ?? 0);
  if (Number.isFinite(s) && s > 0) return s;
  const o = Number(valorOriginal ?? 0);
  return Number.isFinite(o) ? o : 0;
}

function formataDocParcela(documento: string, parcela: number, totalParcelas: number): string {
  const doc = texto(documento);
  if (totalParcelas && totalParcelas > 1) {
    return `${doc} (${parcela}/${totalParcelas})`;
  }
  return doc;
}

function montaMensagemContasPagar(
  hojeISO: string,
  vencemHoje: ContaPagarItem[],
  emAtraso: ContaPagarItem[],
  somaHoje: number,
  somaAtraso: number,
): string {
  const totalQtd = vencemHoje.length + emAtraso.length;
  const totalValor = somaHoje + somaAtraso;
  const l: string[] = [];

  l.push(`💸 *CONTAS A PAGAR — ${formataDataISO(hojeISO)}*`);
  l.push(REGUA);
  l.push('📊 *RESUMO DO DIA*');
  l.push(`• Vencem hoje (${vencemHoje.length}): *${formataMoeda(somaHoje)}*`);
  l.push(`• Em atraso (${emAtraso.length}): *${formataMoeda(somaAtraso)}*`);
  l.push(`💰 *Total a pagar (${totalQtd}): ${formataMoeda(totalValor)}*`);

  if (vencemHoje.length > 0) {
    l.push('');
    l.push(`📅 *VENCEM HOJE (${vencemHoje.length})*`);
    for (const c of vencemHoje) {
      const favorecido = c.fornecedor_nome?.trim() || c.categoria?.trim() || 'Sem fornecedor';
      const doc = formataDocParcela(c.documento, c.parcela, c.total_parcelas);
      const val = formataMoeda(extraiSaldo(c.saldo_devedor, c.valor_original));
      l.push(`• ${favorecido} — ${doc} — Venc: ${formataDataISO(c.data_vencimento)} — *${val}*`);
    }
  }

  if (emAtraso.length > 0) {
    l.push('');
    l.push(`🚨 *EM ATRASO (${emAtraso.length})*`);
    for (const c of emAtraso) {
      const favorecido = c.fornecedor_nome?.trim() || c.categoria?.trim() || 'Sem fornecedor';
      const doc = formataDocParcela(c.documento, c.parcela, c.total_parcelas);
      const val = formataMoeda(extraiSaldo(c.saldo_devedor, c.valor_original));
      l.push(`• ${favorecido} — ${doc} — Venc: ${formataDataISO(c.data_vencimento)} — *${val}*`);
    }
  }

  l.push('');
  l.push(REGUA);
  l.push('🤖 _TIinformatica — resumo diário automático_');

  return l.join('\n');
}

function montaMensagemContasReceber(
  hojeISO: string,
  vencemHoje: ContaReceberItem[],
  emAtraso: ContaReceberItem[],
  somaHoje: number,
  somaAtraso: number,
): string {
  const totalQtd = vencemHoje.length + emAtraso.length;
  const totalValor = somaHoje + somaAtraso;
  const l: string[] = [];

  l.push(`💵 *CONTAS A RECEBER — ${formataDataISO(hojeISO)}*`);
  l.push(REGUA);
  l.push('📊 *RESUMO DO DIA*');
  l.push(`• Vencem hoje (${vencemHoje.length}): *${formataMoeda(somaHoje)}*`);
  l.push(`• Em atraso (${emAtraso.length}): *${formataMoeda(somaAtraso)}*`);
  l.push(`💰 *Total a receber (${totalQtd}): ${formataMoeda(totalValor)}*`);

  if (vencemHoje.length > 0) {
    l.push('');
    l.push(`📅 *VENCEM HOJE (${vencemHoje.length})*`);
    for (const c of vencemHoje) {
      const cliente = c.cliente_nome?.trim() || c.categoria?.trim() || 'Sem cliente';
      const doc = formataDocParcela(c.documento, c.parcela, c.total_parcelas);
      const val = formataMoeda(extraiSaldo(c.saldo_devedor, c.valor_original));
      l.push(`• ${cliente} — ${doc} — Venc: ${formataDataISO(c.data_vencimento)} — *${val}*`);
    }
  }

  if (emAtraso.length > 0) {
    l.push('');
    l.push(`🚨 *EM ATRASO (${emAtraso.length})*`);
    for (const c of emAtraso) {
      const cliente = c.cliente_nome?.trim() || c.categoria?.trim() || 'Sem cliente';
      const doc = formataDocParcela(c.documento, c.parcela, c.total_parcelas);
      const val = formataMoeda(extraiSaldo(c.saldo_devedor, c.valor_original));
      l.push(`• ${cliente} — ${doc} — Venc: ${formataDataISO(c.data_vencimento)} — *${val}*`);
    }
  }

  l.push('');
  l.push(REGUA);
  l.push('🤖 _TIinformatica — resumo diário automático_');

  return l.join('\n');
}

async function disparaParaDestinatarios(
  supabase: ReturnType<typeof createClient>,
  tipo: TipoResumo,
  origem: OrigemDisparo,
  hojeISO: string,
  mensagem: string,
  qtdVencendoHoje: number,
  qtdEmAtraso: number,
  valorTotal: number,
  destinatarios: UsuarioDestinatario[],
): Promise<number> {
  const registros: Record<string, unknown>[] = [];
  let enviados = 0;

  for (const u of destinatarios) {
    const base = {
      tipo,
      origem,
      data_referencia: hojeISO,
      qtd_vencendo_hoje: qtdVencendoHoje,
      qtd_em_atraso: qtdEmAtraso,
      valor_total: valorTotal.toFixed(2),
      usuario_id: u.id,
      usuario_nome: u.name,
      telefone: u.whatsapp,
    };

    const numero = normalizaTelefone(u.whatsapp);
    if (!numero) {
      registros.push({
        ...base,
        status: 'SEM_TELEFONE',
        erro: u.whatsapp ? 'Numero em formato invalido' : 'Usuario sem WhatsApp cadastrado',
      });
      continue;
    }

    try {
      const providerId = await enviaWhatsapp(numero, mensagem);
      registros.push({ ...base, status: 'ENVIADO', provider_id: providerId });
      enviados++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Falha ao enviar ${tipo} para ${u.name}:`, msg);
      registros.push({ ...base, status: 'ERRO', erro: msg.slice(0, 1000) });
    }
  }

  if (registros.length > 0) {
    const { error: erroLog } = await supabase.from('financeiro_notificacoes').insert(registros);
    if (erroLog) console.error('Falha ao gravar financeiro_notificacoes:', erroLog.message);
  }

  return enviados;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  if (!autorizado(req)) {
    return new Response('Unauthorized', { status: 401 });
  }

  if (!evolutionConfigurado()) {
    console.error('EVOLUTION_API_URL ou EVOLUTION_APIKEY nao configurados');
    return new Response(
      JSON.stringify({ error: 'Evolution nao configurado nesta funcao' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    );
  }

  let body: DisparoPayload = {};
  try {
    body = await req.json();
  } catch {
    // segue com defaults
  }

  const escopo: EscopoDisparo =
    body.tipo === 'CONTAS_PAGAR' || body.tipo === 'CONTAS_RECEBER' ? body.tipo : 'AMBOS';
  const origem: OrigemDisparo = body.origem === 'MANUAL' ? 'MANUAL' : 'CRON';

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  const hojeISO = hojeBrasiliaISO();
  const resultados: ResultadoTipo[] = [];

  // ── 1. Contas a Pagar ────────────────────────────────────────────────────
  if (escopo === 'AMBOS' || escopo === 'CONTAS_PAGAR') {
    const { data: titulosPagar, error: erroPagar } = await supabase
      .from('contas_pagar')
      .select(
        'id, numero, documento, parcela, total_parcelas, fornecedor_nome, categoria, data_vencimento, valor_original, saldo_devedor',
      )
      .eq('ativo', true)
      .in('status', ['ABERTO', 'LIQUIDADO_PARCIAL'])
      .lte('data_vencimento', hojeISO)
      .order('data_vencimento', { ascending: true })
      .order('numero', { ascending: true });

    if (erroPagar) {
      console.error('Erro ao consultar contas_pagar:', erroPagar.message);
      return new Response(
        JSON.stringify({ error: `Erro ao consultar contas a pagar: ${erroPagar.message}` }),
        { status: 500, headers: { 'Content-Type': 'application/json' } },
      );
    }

    const listaPagar = (titulosPagar ?? []) as ContaPagarItem[];
    const vencemHoje = listaPagar.filter((c) => c.data_vencimento === hojeISO);
    const emAtraso = listaPagar.filter((c) => c.data_vencimento < hojeISO);

    const valorVencendoHoje = vencemHoje.reduce(
      (acc, c) => acc + extraiSaldo(c.saldo_devedor, c.valor_original),
      0,
    );
    const valorEmAtraso = emAtraso.reduce(
      (acc, c) => acc + extraiSaldo(c.saldo_devedor, c.valor_original),
      0,
    );
    const valorTotal = valorVencendoHoje + valorEmAtraso;

    if (listaPagar.length === 0) {
      resultados.push({
        tipo: 'CONTAS_PAGAR',
        vencendoHoje: 0,
        emAtraso: 0,
        totalTitulos: 0,
        valorVencendoHoje: 0,
        valorEmAtraso: 0,
        valorTotal: 0,
        destinatarios: 0,
        enviados: 0,
        semTitulos: true,
      });
    } else {
      const { data: usersPagar, error: erroUsersPagar } = await supabase
        .from('users')
        .select('id, name, whatsapp')
        .eq('recebe_whatsapp_contas_pagar', true);

      if (erroUsersPagar) {
        console.error('Erro ao buscar destinatarios de contas a pagar:', erroUsersPagar.message);
        return new Response(
          JSON.stringify({ error: erroUsersPagar.message }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        );
      }

      const destinatarios = (usersPagar ?? []) as UsuarioDestinatario[];
      const mensagem = montaMensagemContasPagar(
        hojeISO,
        vencemHoje,
        emAtraso,
        valorVencendoHoje,
        valorEmAtraso,
      );

      const enviados = await disparaParaDestinatarios(
        supabase,
        'CONTAS_PAGAR',
        origem,
        hojeISO,
        mensagem,
        vencemHoje.length,
        emAtraso.length,
        valorTotal,
        destinatarios,
      );

      resultados.push({
        tipo: 'CONTAS_PAGAR',
        vencendoHoje: vencemHoje.length,
        emAtraso: emAtraso.length,
        totalTitulos: listaPagar.length,
        valorVencendoHoje,
        valorEmAtraso,
        valorTotal,
        destinatarios: destinatarios.length,
        enviados,
        semTitulos: false,
      });
    }
  }

  // ── 2. Contas a Receber ──────────────────────────────────────────────────
  if (escopo === 'AMBOS' || escopo === 'CONTAS_RECEBER') {
    const { data: titulosReceber, error: erroReceber } = await supabase
      .from('contas_receber')
      .select(
        'id, numero, documento, parcela, total_parcelas, cliente_nome, categoria, data_vencimento, valor_original, saldo_devedor',
      )
      .eq('ativo', true)
      .in('status', ['ABERTO', 'LIQUIDADO_PARCIAL'])
      .lte('data_vencimento', hojeISO)
      .order('data_vencimento', { ascending: true })
      .order('numero', { ascending: true });

    if (erroReceber) {
      console.error('Erro ao consultar contas_receber:', erroReceber.message);
      return new Response(
        JSON.stringify({ error: `Erro ao consultar contas a receber: ${erroReceber.message}` }),
        { status: 500, headers: { 'Content-Type': 'application/json' } },
      );
    }

    const listaReceber = (titulosReceber ?? []) as ContaReceberItem[];
    const vencemHoje = listaReceber.filter((c) => c.data_vencimento === hojeISO);
    const emAtraso = listaReceber.filter((c) => c.data_vencimento < hojeISO);

    const valorVencendoHoje = vencemHoje.reduce(
      (acc, c) => acc + extraiSaldo(c.saldo_devedor, c.valor_original),
      0,
    );
    const valorEmAtraso = emAtraso.reduce(
      (acc, c) => acc + extraiSaldo(c.saldo_devedor, c.valor_original),
      0,
    );
    const valorTotal = valorVencendoHoje + valorEmAtraso;

    if (listaReceber.length === 0) {
      resultados.push({
        tipo: 'CONTAS_RECEBER',
        vencendoHoje: 0,
        emAtraso: 0,
        totalTitulos: 0,
        valorVencendoHoje: 0,
        valorEmAtraso: 0,
        valorTotal: 0,
        destinatarios: 0,
        enviados: 0,
        semTitulos: true,
      });
    } else {
      const { data: usersReceber, error: erroUsersReceber } = await supabase
        .from('users')
        .select('id, name, whatsapp')
        .eq('recebe_whatsapp_contas_receber', true);

      if (erroUsersReceber) {
        console.error('Erro ao buscar destinatarios de contas a receber:', erroUsersReceber.message);
        return new Response(
          JSON.stringify({ error: erroUsersReceber.message }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        );
      }

      const destinatarios = (usersReceber ?? []) as UsuarioDestinatario[];
      const mensagem = montaMensagemContasReceber(
        hojeISO,
        vencemHoje,
        emAtraso,
        valorVencendoHoje,
        valorEmAtraso,
      );

      const enviados = await disparaParaDestinatarios(
        supabase,
        'CONTAS_RECEBER',
        origem,
        hojeISO,
        mensagem,
        vencemHoje.length,
        emAtraso.length,
        valorTotal,
        destinatarios,
      );

      resultados.push({
        tipo: 'CONTAS_RECEBER',
        vencendoHoje: vencemHoje.length,
        emAtraso: emAtraso.length,
        totalTitulos: listaReceber.length,
        valorVencendoHoje,
        valorEmAtraso,
        valorTotal,
        destinatarios: destinatarios.length,
        enviados,
        semTitulos: false,
      });
    }
  }

  return new Response(
    JSON.stringify({
      dataReferencia: hojeISO,
      escopo,
      origem,
      resultados,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
});

