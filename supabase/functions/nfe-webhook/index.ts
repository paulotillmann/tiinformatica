// Edge Function: nfe-webhook
//
// Endpoint público que recebe os eventos da Notaas (nfe.issued, nfe.error,
// nfe.cancelled). Nesta Parte 1 ele só autentica e registra a entrega em
// `nfe_eventos`; atualizar `nfe_documentos` a partir do evento é trabalho de
// uma parte posterior (a coluna `processado_em` fica nula até lá).
//
// Segurança:
//   - fail closed: sem NOTAAS_WEBHOOK_SECRET configurado, toda entrega é
//     recusada. Um endpoint público gravando no banco sem autenticação nenhuma
//     não é aceitável, mesmo que a Notaas trate a assinatura como opcional;
//   - assinatura: header X-Notaas-Signature = `sha256=` + HMAC-SHA256 hex do
//     corpo bruto (lido com req.text() antes de qualquer JSON.parse);
//   - idempotência: `delivery_id` é UNIQUE, e o insert ignora duplicatas — os
//     retries da Notaas (até 5) não geram linhas repetidas.
//
// Qualquer resposta >= 400 faz a Notaas tentar de novo, então erros que não
// vão se resolver sozinhos (JSON inválido) também respondem 400 e param no
// limite de tentativas dela.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { assinaturaNotaasValida, descreveAssinatura } from '../_shared/assinatura.ts';
import { json, sanitiza, NOTAAS_WEBHOOK_SECRET } from '../_shared/fiscal.ts';

const EVENTOS_NFE = new Set(['nfe.issued', 'nfe.error', 'nfe.cancelled']);

interface EntregaNotaas {
  event?: string;
  deliveryId?: string;
  timestamp?: string;
  data?: Record<string, unknown>;
}

// Os eventos nfe.* trazem o id da nota em `data.invoiceId` — o mesmo valor
// devolvido no 202 de POST /nfe/emitir e gravado em nfe_documentos.invoice_id.
function extraiInvoiceId(data: Record<string, unknown> | undefined): string | null {
  const id = data?.invoiceId;
  return typeof id === 'string' && id ? id : null;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return json({ error: 'Método não permitido.' }, 405);
  }

  if (!NOTAAS_WEBHOOK_SECRET) {
    console.error('NOTAAS_WEBHOOK_SECRET não configurado; entrega recusada');
    return json({ error: 'Webhook não configurado.' }, 503);
  }

  const corpo = await req.text();
  const assinatura = req.headers.get('x-notaas-signature');
  if (!(await assinaturaNotaasValida(NOTAAS_WEBHOOK_SECRET, corpo, assinatura))) {
    // só o formato (prefixo/tipo/tamanho), nunca o valor do header ou do segredo
    console.warn(`Assinatura recusada: ${descreveAssinatura(assinatura)} corpo=${corpo.length}B`);
    return json({ error: 'Assinatura inválida.' }, 401);
  }

  let entrega: EntregaNotaas;
  try {
    entrega = JSON.parse(corpo);
  } catch {
    return json({ error: 'Corpo inválido.' }, 400);
  }

  const evento = entrega.event ?? req.headers.get('x-notaas-event') ?? '';
  if (!evento) {
    return json({ error: 'Evento ausente.' }, 400);
  }
  if (!EVENTOS_NFE.has(evento)) {
    // nfce.* e eventos futuros: aceita (200) para a Notaas não insistir, sem gravar.
    return json({ recebido: true, ignorado: true, evento });
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  const invoiceId = extraiInvoiceId(entrega.data);

  let nfeDocumentoId: string | null = null;
  if (invoiceId) {
    const { data: doc } = await supabase
      .from('nfe_documentos')
      .select('id')
      .eq('invoice_id', invoiceId)
      .maybeSingle();
    nfeDocumentoId = doc?.id ?? null;
  }

  const { error } = await supabase.from('nfe_eventos').upsert(
    {
      nfe_documento_id: nfeDocumentoId,
      invoice_id: invoiceId,
      evento,
      delivery_id: entrega.deliveryId ?? null,
      payload: entrega,
      assinatura_verificada: true,
    },
    { onConflict: 'delivery_id', ignoreDuplicates: true },
  );

  if (error) {
    console.error('Falha ao gravar nfe_eventos:', sanitiza(error.message));
    // 500 de propósito: falha transitória de banco deve ser reentregue.
    return json({ error: 'Falha ao registrar o evento.' }, 500);
  }

  return json({ recebido: true, evento, deliveryId: entrega.deliveryId ?? null });
});
