// Gateway de MENTIRA para os testes da E3. Não acessa rede, não conhece API
// key nem certificado, não fala com a Notaas. Nunca é devolvido por
// obterGatewayNfe(); sai do código quando o gateway `edge` chegar (E4).

import type { GatewayNfe, ResultadoEmissaoGateway, ResultadoStatusGateway, StatusExterno } from './nfe-gateway';

// Uma resposta fixa (inclusive fora do contrato, para testar a leitura
// defensiva) ou uma função do número da chamada (1, 2, ...).
type Resposta = object | ((n: number) => unknown);

export interface RoteiroMock {
  /** Resposta de emitir; função recebe o número da chamada (1, 2, ...). */
  emitir?: Resposta;
  /** Resposta de consultarStatus. */
  status?: Resposta;
  /** Atraso artificial (ms) antes de responder a emitir. */
  atrasoEmitirMs?: number;
  /** Resposta da verificação de prontidão (padrão: emissão habilitada). */
  prontidao?: Resposta;
}

export interface GatewayMock extends GatewayNfe {
  chamadas: { emitir: string[]; status: string[] };
  roteiro: RoteiroMock;
}

let sequencia = 0;
/** invoiceId de mentira, único por chamada. */
export const invoiceIdFalso = () => `mock-invoice-${++sequencia}`;
/** Chave de acesso de mentira (44 dígitos), única por chamada — o banco exige unicidade. */
const chaveFalsa = () => `3126091144477700016155001${String(++sequencia).padStart(19, '0')}`;

export const respostas = {
  aceita: (status: StatusExterno = 'queued', tpAmb: 1 | 2 = 2): ResultadoEmissaoGateway => ({
    tipo: 'aceita', invoiceId: invoiceIdFalso(), status, tpAmb, criadaEm: '2026-09-27T12:00:00.000Z',
  }),
  rejeitada: (): ResultadoEmissaoGateway => ({
    tipo: 'rejeitada', httpStatus: 400, codigo: 'PAYLOAD_INVALID', mensagem: 'Payload inválido (mock).', campos: ['items[0].ncm'],
  }),
  recusada: (httpStatus = 429): ResultadoEmissaoGateway => ({ tipo: 'recusada', httpStatus, mensagem: 'Recusada (mock).' }),
  timeout: (): ResultadoEmissaoGateway => ({ tipo: 'incerta', motivo: 'timeout', httpStatus: null, mensagem: 'Tempo esgotado (mock).' }),
  status: (status: StatusExterno, extra: Partial<Extract<ResultadoStatusGateway, { tipo: 'ok' }>> = {}): ResultadoStatusGateway => ({
    tipo: 'ok',
    status,
    tpAmb: 2,
    ...(status === 'issued'
      ? {
          numero: 42, serie: 1, chaveAcesso: chaveFalsa(),
          protocolo: '131260000000001', codigoStatus: 100, motivo: 'Autorizado o uso da NF-e',
          dataAutorizacao: '2026-09-27T12:01:00.000Z', valorTotal: 1480, valorProdutos: 1480, valorTributos: 0,
        }
      : {}),
    ...(status === 'error' ? { codigoStatus: 225, motivo: 'Rejeição: Falha no Schema XML (mock)', mensagemErro: 'schema' } : {}),
    ...extra,
  }),
  statusFalha: (): ResultadoStatusGateway => ({ tipo: 'falha', motivo: 'timeout', mensagem: 'Tempo esgotado (mock).' }),
};

export function criarGatewayMock(roteiro: RoteiroMock = {}): GatewayMock {
  const chamadas = { emitir: [] as string[], status: [] as string[] };
  const resolve = async (r: Resposta | undefined, n: number, padrao: () => unknown) => {
    if (r === undefined) return padrao();
    return typeof r === 'function' ? r(n) : r;
  };
  return {
    modo: 'mock',
    chamadas,
    roteiro,
    async emitir({ documentoId }) {
      chamadas.emitir.push(documentoId);
      if (roteiro.atrasoEmitirMs) await new Promise((r) => setTimeout(r, roteiro.atrasoEmitirMs));
      return resolve(roteiro.emitir, chamadas.emitir.length, () => respostas.aceita());
    },
    async consultarStatus({ invoiceId }) {
      chamadas.status.push(invoiceId);
      return resolve(roteiro.status, chamadas.status.length, () => respostas.status('queued'));
    },
    async verificarEmissao() {
      return resolve(roteiro.prontidao, 1, () => ({ tipo: 'prontidao', emissaoHabilitada: true, producaoHabilitada: false, conferenciaAmbienteNotaas: false }));
    },
  };
}
