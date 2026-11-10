// Dados de TELA para os testes da E5 (formato exato que as actions devolvem).
// Artificiais; nenhum vem de banco real.

import type {
  AcoesDocumentoNfe,
  DetalheNfeVenda,
  LinhaPainelNfe,
  PainelNfe,
  PreparacaoNfeVisao,
  TentativaNfeVisao,
  VendaElegivelNfe,
} from '@/lib/fiscal/nfe-painel';

export const VENDA_ID = '00000000-0000-4000-8000-00000000a001';
export const DOC_ID = '00000000-0000-4000-8000-00000000d001';
export const CHAVE = '31260911444777000161550010000000421000000420';

const nao = (motivo: string) => ({ permitido: false, motivo });
const sim = { permitido: true, motivo: null };

export const acoes = (extra: Partial<AcoesDocumentoNfe> = {}): AcoesDocumentoNfe => ({
  consultarStatus: sim,
  conciliar: nao('Só uma tentativa enviada e ainda sem invoiceId pode ser conciliada.'),
  reenviar: nao('NF-e autorizada não pode ser reenviada.'),
  arquivos: nao('DANFE e XML só existem para NF-e autorizada ou cancelada.'),
  cancelar: nao('Só NF-e autorizada pode ser cancelada.'),
  xmlCancelamento: nao('O XML do cancelamento só existe para NF-e cancelada.'),
  enviarEmail: nao('Só NF-e autorizada ou cancelada é enviada ao cliente.'),
  ...extra,
});

export const tentativa = (extra: Partial<TentativaNfeVisao> = {}): TentativaNfeVisao => ({
  id: DOC_ID,
  tentativa: 1,
  status: 'queued',
  ambiente: 'homologacao',
  situacao: 'NA_FILA_NOTAAS',
  envioProcessando: false,
  envioIncerto: false,
  invoiceIdMascarado: '00000000…0001',
  numero: null,
  serie: null,
  chaveAcesso: null,
  protocolo: null,
  codigoStatus: null,
  motivo: null,
  tpAmb: null,
  valorTotal: '1480.00',
  emitidaEm: null,
  criadoEm: '2026-09-20T13:00:00.000Z',
  atualizadoEm: '2026-09-20T13:05:00.000Z',
  statusConsultadoEm: null,
  prazoCancelamentoAte: null,
  cancelamentoSolicitadoEm: null,
  canceladaEm: null,
  acoes: acoes(),
  ...extra,
});

export const autorizada = (extra: Partial<TentativaNfeVisao> = {}) => tentativa({
  status: 'issued', situacao: 'AUTORIZADA', numero: 42, serie: 1, chaveAcesso: CHAVE, protocolo: '131260000000042',
  codigoStatus: 100, motivo: 'Autorizado o uso da NF-e', emitidaEm: '2026-09-20T15:01:02.000Z', ...extra,
});

export const linha = (extra: Partial<LinhaPainelNfe> = {}, atual: Partial<TentativaNfeVisao> = {}): LinhaPainelNfe => ({
  vendaId: VENDA_ID,
  vendaNumero: 7,
  clienteNome: 'CLIENTE TESTE LTDA',
  clienteDocumento: '11.***.***/0001-81',
  quantidadeTentativas: 1,
  atual: tentativa(atual),
  ...extra,
});

export const painel = (linhas: LinhaPainelNfe[] = [], extra: Partial<PainelNfe> = {}): PainelNfe => ({
  linhas,
  indicadores: {
    total: linhas.length,
    autorizadas: linhas.filter((l) => l.atual.situacao === 'AUTORIZADA').length,
    emProcessamento: linhas.filter((l) => ['NA_FILA_NOTAAS', 'PROCESSANDO_SEFAZ', 'EM_PROCESSAMENTO_OU_CONCILIACAO', 'AGUARDANDO_ENVIO'].includes(l.atual.situacao)).length,
    comErro: linhas.filter((l) => l.atual.situacao === 'ERRO_CONFIRMADO').length,
    conciliacaoNecessaria: linhas.filter((l) => l.atual.situacao === 'CONCILIACAO_NECESSARIA').length,
    canceladas: 0,
  },
  configuracao: { ambiente: 'homologacao', validada: false, validadaEm: null },
  emissaoHabilitada: false,
  podeConciliar: true,
  truncado: false,
  ...extra,
});

export const detalhe = (tentativas: TentativaNfeVisao[], extra: Partial<DetalheNfeVenda> = {}): DetalheNfeVenda => ({
  venda: { id: VENDA_ID, numero: 7, clienteNome: 'CLIENTE TESTE LTDA', clienteDocumento: '11.***.***/0001-81', status: 'APROVADA', valorTotal: '1480.00' },
  tentativas,
  eventos: [],
  podeConciliar: true,
  emailCliente: 'cliente@exemplo.com.br',
  envios: [],
  ...extra,
});

export const vendaElegivel = (extra: Partial<VendaElegivelNfe> = {}): VendaElegivelNfe => ({
  id: VENDA_ID, numero: 7, clienteNome: 'CLIENTE TESTE LTDA', valorTotal: '1480.00', status: 'APROVADA', data: '2026-09-20T12:00:00.000Z', nfe: null, ...extra,
});

export const previa = (extra: Partial<PreparacaoNfeVisao> = {}): PreparacaoNfeVisao => ({
  venda: { id: VENDA_ID, numero: 7, status: 'APROVADA', clienteNome: 'CLIENTE TESTE LTDA', clienteDocumento: '11.***.***/0001-81', valorTotal: '1480.00', quantidadeItens: 2 },
  formaPagamento: 'BOLETO',
  ambiente: 'homologacao',
  naturezaOperacao: 'VENDA DE MERCADORIA',
  bloqueios: [],
  avisos: [],
  payloadHash: 'a'.repeat(64),
  emissao: { permitido: true, motivo: null },
  tentativas: [],
  ...extra,
});

export const BLOQUEIOS_REAIS: PreparacaoNfeVisao['bloqueios'] = [
  { codigo: 'ITEM_CFOP_AUSENTE', mensagem: 'Item 1: produto sem CFOP.', categoria: 'PRODUTO', item: 1 },
  { codigo: 'ITEM_CSOSN_AUSENTE', mensagem: 'Item 1: produto sem CSOSN (obrigatório para CRT 1).', categoria: 'PRODUTO', item: 1 },
  { codigo: 'DEST_IE_INCONSISTENTE', mensagem: 'Cliente marcado como contribuinte, mas sem Inscrição Estadual.', categoria: 'CLIENTE', item: null },
  { codigo: 'PAGAMENTO_PIX_INDEFINIDO', mensagem: 'Tipo de PIX precisa ser definido para emissão da NF-e.', categoria: 'PAGAMENTO', item: null },
  { codigo: 'CONSUMIDOR_FINAL_INDEFINIDO', mensagem: 'Consumidor final (indFinal) não está definido para a operação; é decisão fiscal pendente.', categoria: 'OPERACAO_FISCAL', item: null },
  { codigo: 'OPERACAO_INTERESTADUAL', mensagem: 'Emissão interestadual ainda não configurada (cliente em SP, emitente em MG).', categoria: 'OPERACAO_FISCAL', item: null },
];

export const AVISOS_REAIS: PreparacaoNfeVisao['avisos'] = [
  { codigo: 'DEST_CEP_AUSENTE', mensagem: 'Cliente sem CEP (opcional na NF-e).', categoria: 'CLIENTE', item: null },
];
