// Formas de pagamento do ERP → meio de pagamento da NF-e (tPag), usado em
// `pagamentos[].tipoPagamento` do POST /nfe/emitir da Notaas.
//
// Fonte: tabela de meios de pagamento do Informe Técnico 2024.002 v1.11
// (NF-e/NFC-e), a mesma cujos códigos a Notaas lista na documentação.
// Só entram correspondências literais entre `formas_pagamento.tipo` (texto
// livre do cadastro) e a descrição oficial. O resto é bloqueio, nunca palpite.
//
// PIX fica de fora de propósito: a tabela separa 17 (PIX dinâmico, QR gerado
// com o valor da venda) de 20 (PIX estático, chave ou QR fixo), e o cadastro
// só diz "PIX". Qual dos dois a empresa usa é decisão da operação, passada em
// RegrasOperacaoNfe.tipoPix.

export const TPAG = {
  DINHEIRO: '01',
  CHEQUE: '02',
  CARTAO_CREDITO: '03',
  CARTAO_DEBITO: '04',
  CREDIARIO: '05', // "Cartão da Loja (Private Label), Crediário Digital, Outros Crediários"
  BOLETO: '15', // "Boleto Bancário"
  PIX_DINAMICO: '17',
  TRANSFERENCIA: '18', // "Transferência bancária, Carteira Digital"
  PIX_ESTATICO: '20',
} as const;

export type TipoPix = typeof TPAG.PIX_DINAMICO | typeof TPAG.PIX_ESTATICO;

// Chave: formas_pagamento.tipo normalizado (maiúsculas, sem acento, espaços simples).
const POR_TIPO_CADASTRO: Record<string, string> = {
  DINHEIRO: TPAG.DINHEIRO,
  CHEQUE: TPAG.CHEQUE,
  'CARTAO CREDITO': TPAG.CARTAO_CREDITO,
  'CARTAO DEBITO': TPAG.CARTAO_DEBITO,
  CREDIARIO: TPAG.CREDIARIO,
  BOLETO: TPAG.BOLETO,
  TRANSFERENCIA: TPAG.TRANSFERENCIA,
};

export function normalizaTipoPagamento(tipo: string | null | undefined): string {
  return (tipo ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export type ResultadoTPag =
  | { ok: true; tPag: string }
  | { ok: false; motivo: 'pix_indefinido' | 'desconhecido' | 'ausente' };

export function tPagDaForma(tipo: string | null | undefined, tipoPix?: TipoPix): ResultadoTPag {
  const t = normalizaTipoPagamento(tipo);
  if (!t) return { ok: false, motivo: 'ausente' };
  if (t === 'PIX') {
    return tipoPix === TPAG.PIX_DINAMICO || tipoPix === TPAG.PIX_ESTATICO
      ? { ok: true, tPag: tipoPix }
      : { ok: false, motivo: 'pix_indefinido' };
  }
  const tPag = POR_TIPO_CADASTRO[t];
  return tPag ? { ok: true, tPag } : { ok: false, motivo: 'desconhecido' };
}
