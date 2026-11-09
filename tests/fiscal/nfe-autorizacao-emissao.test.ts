import { describe, it, expect, vi } from 'vitest';
import {
  emissaoAutorizada,
  EMISSAO_DESABILITADA,
  EMISSAO_NAO_CONFIRMADA,
  verificarEmissaoPeloGateway,
  type GatewayNfe,
} from '@/lib/fiscal/nfe-gateway';
import { criarGatewayEdge } from '@/lib/fiscal/nfe-gateway-edge';
import { criarGatewayMock } from '@/lib/fiscal/nfe-gateway-mock';
import { criaHandlerProntidao } from '@/supabase/functions/nfe-prontidao/handler';
import {
  emitirNfeHomologacaoServico,
  reenviarNfeAposErroServico,
  resumo,
  type ContextoNfe,
  type ResultadoPreparacaoNfe,
} from '@/lib/fiscal/nfe-servico';
import { acoesDoDocumento, visaoPreparacao, type OpcoesPainel } from '@/lib/fiscal/nfe-painel';
import { prepararNfeVenda, type OrigemVendaNfe } from '@/lib/fiscal/nfe-payload';
import type { NfeDocumento } from '@/db/schema/fiscal';

// Autorização de EMITIR (NFE_EMISSAO_AUTORIZADA), separada da integração
// (NFE_EMISSAO_HABILITADA). Reproduz o estado da 6D.9: integração ligada no
// Worker (gateway `edge`), emissão desligada na Edge — o servidor tem de
// barrar ANTES de criar documento.
//
// Sem banco e sem rede: o "banco" é um objeto que falha a qualquer acesso e o
// gateway falha se for chamado. Passar sem tocar nos dois prova que nada foi
// lido, gravado ou enviado.

const VENDA_ID = '00000000-0000-4000-8000-000000000007';
const DOC_ID = '00000000-0000-4000-8000-00000000d001';
const HASH = 'a'.repeat(64);
const ATOR = { userId: 'user-teste', userName: 'Teste', userEmail: 'teste@exemplo.com', ipAddress: '127.0.0.1', userAgent: 'vitest' };

function bancoIntocavel() {
  const acessos: string[] = [];
  const db = new Proxy({}, {
    get(_alvo, prop) {
      acessos.push(String(prop));
      throw new Error(`banco acessado: ${String(prop)}`);
    },
  });
  return { db: db as ContextoNfe['db'], acessos };
}

/** prontidao = resposta da Edge nfe-prontidao (padrão: Supabase habilitado). */
function gatewayEdgeFalso(prontidao: () => Promise<unknown> = async () => ({ tipo: 'prontidao', emissaoHabilitada: true, producaoHabilitada: false, conferenciaAmbienteNotaas: false })) {
  const emitir = vi.fn(async () => {
    throw new Error('a emissão não pode ser chamada');
  });
  const consultarStatus = vi.fn(async () => ({ tipo: 'falha', motivo: 'recusada', mensagem: 'não usado' }));
  const verificarEmissao = vi.fn(prontidao);
  const gateway: GatewayNfe = { modo: 'edge', emitir, consultarStatus, verificarEmissao };
  return { gateway, emitir, consultarStatus, verificarEmissao };
}

function contexto(emissao: unknown, prontidao?: () => Promise<unknown>) {
  const banco = bancoIntocavel();
  const g = gatewayEdgeFalso(prontidao);
  const ctx = { db: banco.db, gateway: g.gateway, ator: ATOR, regras: { presencaComprador: 1 }, emissaoAutorizada: emissao } as ContextoNfe;
  return { ctx, banco, g };
}

describe('emissaoAutorizada (NFE_EMISSAO_AUTORIZADA)', () => {
  it('só o literal "true" autoriza', () => {
    expect(emissaoAutorizada({ NFE_EMISSAO_AUTORIZADA: 'true' })).toBe(true);
    for (const valor of [undefined, '', 'TRUE', 'True', ' true', 'true ', '1', 'sim', 'false']) {
      expect(emissaoAutorizada({ NFE_EMISSAO_AUTORIZADA: valor })).toBe(false);
    }
  });

  it('cenário 3 — ausente: bloqueado, mesmo com a integração ligada (estado atual do Worker)', () => {
    expect(emissaoAutorizada({})).toBe(false);
    expect(emissaoAutorizada({ NFE_EMISSAO_HABILITADA: 'true', FISCAL_EDGE_SECRET: 'x', NEXT_PUBLIC_SUPABASE_URL: 'https://exemplo.supabase.co' })).toBe(false);
  });

  it('cenário 4 — falha ao ler a configuração: bloqueado', () => {
    const quebrado = new Proxy({}, { get() { throw new Error('ambiente indisponível'); } });
    expect(emissaoAutorizada(quebrado as Record<string, string | undefined>)).toBe(false);
  });
});

describe('servidor: emissão sem autorização para antes de qualquer persistência', () => {
  it('cenários 1 e 2 — emitir pela action/serviço: recusa, sem tocar no banco nem no gateway', async () => {
    const { ctx, banco, g } = contexto(false);
    const r = await emitirNfeHomologacaoServico(ctx, VENDA_ID, HASH);
    expect(r).toEqual({ success: false, codigo: 'EMISSAO_NAO_AUTORIZADA', error: EMISSAO_DESABILITADA });
    expect(banco.acessos).toEqual([]);
    expect(g.emitir).not.toHaveBeenCalled();
  });

  it('cenário 3 — autorização ausente no contexto (fail-closed): recusa', async () => {
    const { ctx, banco, g } = contexto(undefined);
    const r = await emitirNfeHomologacaoServico(ctx, VENDA_ID, HASH);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.codigo).toBe('EMISSAO_NAO_AUTORIZADA');
    expect(banco.acessos).toEqual([]);
    expect(g.emitir).not.toHaveBeenCalled();
  });

  it('reenviar após erro também é emissão: recusa sem ler a tentativa anterior', async () => {
    const { ctx, banco, g } = contexto(false);
    const r = await reenviarNfeAposErroServico(ctx, DOC_ID, 'motivo do reenvio', HASH);
    expect(r).toEqual({ success: false, codigo: 'EMISSAO_NAO_AUTORIZADA', error: EMISSAO_DESABILITADA });
    expect(banco.acessos).toEqual([]);
    expect(g.emitir).not.toHaveBeenCalled();
  });

  it('cenário 9 — com a autorização simulada, o fluxo segue (aqui até o banco falso; nada sai para a rede)', async () => {
    const { ctx, banco, g } = contexto(true);
    await expect(emitirNfeHomologacaoServico(ctx, VENDA_ID, HASH)).rejects.toThrow(/banco acessado/);
    expect(banco.acessos.length).toBeGreaterThan(0);
    expect(g.emitir).not.toHaveBeenCalled();
  });
});

// ── 6D.10 — segunda autorização: flag do Supabase, perguntada à Edge ─────────

describe('servidor: flag NFE_EMISSAO_HABILITADA do Supabase conferida antes de qualquer escrita', () => {
  it('Worker autoriza, Supabase desabilitado: recusa sem tocar no banco nem emitir', async () => {
    const { ctx, banco, g } = contexto(true, async () => ({ tipo: 'prontidao', emissaoHabilitada: false, producaoHabilitada: false, conferenciaAmbienteNotaas: false }));
    expect(await emitirNfeHomologacaoServico(ctx, VENDA_ID, HASH)).toEqual({ success: false, codigo: 'EMISSAO_NAO_AUTORIZADA', error: EMISSAO_DESABILITADA });
    expect(await reenviarNfeAposErroServico(ctx, DOC_ID, 'motivo do reenvio', HASH)).toEqual({ success: false, codigo: 'EMISSAO_NAO_AUTORIZADA', error: EMISSAO_DESABILITADA });
    expect(banco.acessos).toEqual([]);
    expect(g.emitir).not.toHaveBeenCalled();
    expect(g.verificarEmissao).toHaveBeenCalledTimes(2);
  });

  it('sem confirmação segura da Edge (erro, timeout, fora do contrato): recusa com "não confirmada"', async () => {
    const respostasRuins: Array<() => Promise<unknown>> = [
      async () => { throw new Error('rede'); },
      async () => ({ tipo: 'falha', motivo: 'timeout', mensagem: 'Sem resposta da função fiscal.' }),
      async () => ({ tipo: 'prontidao', emissaoHabilitada: 'true' }),
      async () => ({ tipo: 'prontidao' }),
      async () => null,
    ];
    for (const ruim of respostasRuins) {
      const { ctx, banco, g } = contexto(true, ruim);
      expect(await emitirNfeHomologacaoServico(ctx, VENDA_ID, HASH)).toEqual({ success: false, codigo: 'EMISSAO_NAO_AUTORIZADA', error: EMISSAO_NAO_CONFIRMADA });
      expect(banco.acessos).toEqual([]);
      expect(g.emitir).not.toHaveBeenCalled();
    }
  });

  it('Worker sem autorização: nem pergunta à Edge', async () => {
    const { ctx, g } = contexto(false);
    await emitirNfeHomologacaoServico(ctx, VENDA_ID, HASH);
    expect(g.verificarEmissao).not.toHaveBeenCalled();
  });
});

describe('verificarEmissaoPeloGateway (leitura defensiva, fail-closed)', () => {
  const com = (r: () => Promise<unknown>): GatewayNfe => ({ modo: 'edge', emitir: async () => null, consultarStatus: async () => null, verificarEmissao: r });

  it('só { tipo: "prontidao", emissaoHabilitada: true } habilita', async () => {
    expect(await verificarEmissaoPeloGateway(com(async () => ({ tipo: 'prontidao', emissaoHabilitada: true, producaoHabilitada: false, conferenciaAmbienteNotaas: false })))).toEqual({ habilitada: true, producaoHabilitada: false, conferenciaAmbienteNotaas: false });
    expect(await verificarEmissaoPeloGateway(com(async () => ({ tipo: 'prontidao', emissaoHabilitada: false, producaoHabilitada: false, conferenciaAmbienteNotaas: false })))).toEqual({ habilitada: false, motivo: 'desabilitada' });
  });

  it('campo extra, tipo errado, exceção ou gateway sem o método: indisponível', async () => {
    expect(await verificarEmissaoPeloGateway(com(async () => ({ tipo: 'prontidao', emissaoHabilitada: true, extra: 1 })))).toEqual({ habilitada: false, motivo: 'indisponivel' });
    expect(await verificarEmissaoPeloGateway(com(async () => ({ tipo: 'aceita' })))).toEqual({ habilitada: false, motivo: 'indisponivel' });
    expect(await verificarEmissaoPeloGateway(com(async () => { throw new Error('x'); }))).toEqual({ habilitada: false, motivo: 'indisponivel' });
    expect(await verificarEmissaoPeloGateway({ modo: 'edge', emitir: async () => null, consultarStatus: async () => null })).toEqual({ habilitada: false, motivo: 'indisponivel' });
  });

  it('mock dos testes: habilitado por padrão, configurável', async () => {
    expect(await verificarEmissaoPeloGateway(criarGatewayMock())).toEqual({ habilitada: true, producaoHabilitada: false, conferenciaAmbienteNotaas: false });
    expect(await verificarEmissaoPeloGateway(criarGatewayMock({ prontidao: { tipo: 'prontidao', emissaoHabilitada: false, producaoHabilitada: false, conferenciaAmbienteNotaas: false } }))).toEqual({ habilitada: false, motivo: 'desabilitada' });
  });
});

describe('gateway edge: chamada à Edge nfe-prontidao', () => {
  const URL_FUNCOES = 'http://127.0.0.1:1/functions/v1';

  it('POST em /nfe-prontidao com x-fiscal-secret e corpo vazio; resposta no contrato é repassada', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ tipo: 'prontidao', emissaoHabilitada: true, producaoHabilitada: false, conferenciaAmbienteNotaas: false }), { status: 200 }));
    const gw = criarGatewayEdge({ urlFuncoes: URL_FUNCOES, segredo: 'segredo-teste', fetch: f as unknown as typeof fetch });
    expect(await verificarEmissaoPeloGateway(gw)).toEqual({ habilitada: true, producaoHabilitada: false, conferenciaAmbienteNotaas: false });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${URL_FUNCOES}/nfe-prontidao`);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['x-fiscal-secret']).toBe('segredo-teste');
    expect(init.body).toBe('{}');
  });

  it('Edge ainda não publicada (404), 401 ou 500: indisponível — nunca habilitado', async () => {
    for (const status of [404, 401, 500]) {
      const f = vi.fn(async () => new Response('não encontrado', { status }));
      const gw = criarGatewayEdge({ urlFuncoes: URL_FUNCOES, segredo: 's', fetch: f as unknown as typeof fetch });
      expect(await verificarEmissaoPeloGateway(gw)).toEqual({ habilitada: false, motivo: 'indisponivel' });
    }
  });

  it('sem resposta dentro do limite: indisponível', async () => {
    const f = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, rejeita) => {
      init.signal?.addEventListener('abort', () => rejeita(new Error('abortado')));
    }));
    const gw = criarGatewayEdge({ urlFuncoes: URL_FUNCOES, segredo: 's', fetch: f as unknown as typeof fetch, timeoutProntidaoMs: 20 });
    expect(await verificarEmissaoPeloGateway(gw)).toEqual({ habilitada: false, motivo: 'indisponivel' });
  });
});

describe('Edge nfe-prontidao (handler puro)', () => {
  const req = () => new Request('http://local/nfe-prontidao', { method: 'POST', body: '{}' });
  const livre = () => null;
  const corpo = async (r: Response) => ({ status: r.status, corpo: await r.json() });

  it('só a flag "true" com a Notaas configurada habilita; resposta só tem o booleano', async () => {
    const casos: Array<[string | undefined, boolean, boolean]> = [
      ['true', true, true], ['true', false, false], [undefined, true, false], ['false', true, false],
      ['TRUE', true, false], [' true', true, false], ['', true, false],
    ];
    for (const [flag, notaas, esperado] of casos) {
      const h = criaHandlerProntidao({ exigeChamadaInterna: livre, flagEmissao: () => flag, notaasConfigurada: notaas });
      expect(await corpo(await h(req()))).toEqual({ status: 200, corpo: { tipo: 'prontidao', emissaoHabilitada: esperado, producaoHabilitada: false, conferenciaAmbienteNotaas: false } });
    }
  });

  it('a autenticação interna vem antes: chamada barrada não lê a flag', async () => {
    const flag = vi.fn(() => 'true');
    const h = criaHandlerProntidao({
      exigeChamadaInterna: () => new Response(JSON.stringify({ error: 'Não autorizado.' }), { status: 401 }),
      flagEmissao: flag,
      notaasConfigurada: true,
    });
    expect((await h(req())).status).toBe(401);
    expect(flag).not.toHaveBeenCalled();
  });
});

// ── Painel (o que a tela oferece) ─────────────────────────────────────────────

// FIXTURE ARTIFICIAL: valores fiscais sintaticamente válidos, só para chegar a
// uma preparação SEM bloqueios. Não são a classificação de nenhum produto real.
function origemSemBloqueios(): OrigemVendaNfe {
  return {
    venda: {
      id: VENDA_ID, numero: 7, tipo: 'PRE_VENDA', status: 'APROVADA', ativo: true,
      clienteId: '00000000-0000-4000-8000-0000000000c1', formaPagamentoId: '00000000-0000-4000-8000-0000000000f1',
      subtotal: '600.00', descontoValor: '0.00', acrescimo: '0.00', valorFrete: '0.00', valorTotal: '600.00',
      finalidadeCompra: 'USO_PROPRIO',
    },
    cliente: {
      id: '00000000-0000-4000-8000-0000000000c1', tipoPessoa: 'PJ', nomeRazaoSocial: 'CLIENTE TESTE LTDA',
      cpfCnpj: '11.222.333/0001-81', rgIe: '0012345670099', contribuinte: true, cep: '30130-010',
      endereco: 'AVENIDA TESTE', numero: '100', complemento: null, bairro: 'CENTRO', cidade: 'BELO HORIZONTE',
      estado: 'MG', ibge: '3106200', email: null,
    },
    itens: [{
      item: {
        id: '00000000-0000-4000-8000-0000000000a1', ordem: 0, produtoId: '00000000-0000-4000-8000-0000000000b1',
        produtoDescricao: 'PRODUTO TESTE', produtoUnidade: 'UND', quantidade: '1.000', precoUnitario: '600.00',
        descontoItemValor: '0.00', valorTotalItem: '600.00',
      },
      produto: {
        id: '00000000-0000-4000-8000-0000000000b1', codigo: 21, codigoEan: null, ncm: '84713012', cest: null,
        csosn: '102', cfop: '5102', cstPisCofins: '07', origem: '0',
      },
    }],
    formaPagamento: { id: '00000000-0000-4000-8000-0000000000f1', nome: 'BOLETO TESTE', tipo: 'Boleto' },
    emitente: {
      id: '00000000-0000-4000-8000-0000000000e1', ativo: true, ambiente: 'homologacao', cnpj: '11444777000161',
      razaoSocial: 'EMITENTE TESTE LTDA', inscricaoEstadual: '0019876540011', crt: 1, serieNfe: 1,
      naturezaOperacaoPadrao: 'VENDA DE MERCADORIA', uf: 'MG', codigoMunicipioIbge: '3106200',
    },
  };
}

function preparacao(documentos: NfeDocumento[] = []): ResultadoPreparacaoNfe {
  const prep = prepararNfeVenda(origemSemBloqueios(), { presencaComprador: 1 });
  return {
    ...prep,
    venda: { id: VENDA_ID, numero: 7, status: 'APROVADA', clienteNome: 'CLIENTE TESTE LTDA', valorTotal: '600.00', quantidadeItens: 1 },
    documentos: documentos.map(resumo),
  };
}

const MOMENTO = new Date('2026-11-03T12:00:00.000Z');
function documento(extra: Partial<NfeDocumento> = {}): NfeDocumento {
  return {
    id: DOC_ID, empresaId: null, origemTipo: 'venda', origemId: VENDA_ID, tentativa: 1,
    chaveIdempotencia: `venda:${VENDA_ID}:t1`, documentoAnteriorId: null, invoiceId: null, modelo: 55,
    ambiente: 'homologacao', status: 'submitting', numero: null, serie: null, chaveAcesso: null, protocolo: null,
    codigoStatus: null, motivo: null, valorProdutos: '600.00', valorTotal: '600.00', valorTributos: null,
    destinatarioDocumento: '11222333000181', destinatarioNome: 'CLIENTE TESTE LTDA', destinatarioUf: 'MG',
    snapshot: null, payloadEnvio: null, payloadHash: HASH, retornoApi: null, erroDetalhes: null,
    envioIniciadoEm: null, envioProcessandoEm: null, envioIncerto: false, statusConsultadoEm: null,
    solicitadoPor: 'user-teste', emitidaEm: null, canceladaEm: null, createdAt: MOMENTO, updatedAt: MOMENTO,
    ...extra,
  } as NfeDocumento;
}

const autorizada = () => documento({
  status: 'issued', invoiceId: 'inv-teste-0001', envioIniciadoEm: MOMENTO, numero: 1, serie: 1,
  chaveAcesso: '3'.repeat(44), protocolo: '131260153064330', codigoStatus: 100, emitidaEm: MOMENTO,
});

/** Banco falso que devolve só os documentos da venda (visaoPreparacao faz um select). */
const bancoComDocumentos = (docs: NfeDocumento[]) =>
  ({ select: () => ({ from: () => ({ where: async () => docs }) }) }) as unknown as ContextoNfe['db'];

const op = (emissao: boolean): OpcoesPainel => ({ gatewayModo: 'edge', podeConciliar: true, emissaoAutorizada: emissao });

describe('painel: o que a tela oferece', () => {
  it('cenário 5 — venda sem bloqueios, integração ligada, emissão desabilitada: botão indisponível', async () => {
    const prep = preparacao();
    expect(prep.bloqueios).toEqual([]);
    const { db, acessos } = bancoIntocavel();
    const v = await visaoPreparacao(db, prep, op(false));
    expect(v.emissao).toEqual({ permitido: false, motivo: EMISSAO_DESABILITADA });
    expect(acessos).toEqual([]);
  });

  it('controle — com a autorização (simulada), a mesma venda libera o botão', async () => {
    const { db } = bancoIntocavel();
    const v = await visaoPreparacao(db, preparacao(), op(true));
    expect(v.emissao).toEqual({ permitido: true, motivo: null });
  });

  it('cenário 7 — venda já com NF-e autorizada: nada de nova emissão, mesmo autorizado', async () => {
    const doc = autorizada();
    const v = await visaoPreparacao(bancoComDocumentos([doc]), preparacao([doc]), op(true));
    expect(v.emissao.permitido).toBe(false);
    expect(v.emissao.motivo).toBe('Esta venda já tem NF-e em andamento ou autorizada.');
    expect(v.tentativas[0].acoes.reenviar.permitido).toBe(false);
  });

  it('cenário 6 — consultar status continua disponível com a emissão desabilitada', () => {
    const acoes = acoesDoDocumento(autorizada(), { gatewayModo: 'edge', podeConciliar: true, emissaoAutorizada: false, ultima: true, ativoNaVenda: true });
    expect(acoes.consultarStatus).toEqual({ permitido: true, motivo: null });
  });

  it('cenário 8 — envio incerto: a conciliação continua disponível com a emissão desabilitada', () => {
    const incerto = documento({ envioIniciadoEm: MOMENTO, envioIncerto: true });
    const acoes = acoesDoDocumento(incerto, { gatewayModo: 'edge', podeConciliar: true, emissaoAutorizada: false, ultima: true, ativoNaVenda: true });
    expect(acoes.conciliar).toEqual({ permitido: true, motivo: null });
    expect(acoes.reenviar.permitido).toBe(false);
  });

  it('reenviar após erro: só com a autorização; o motivo é o da emissão desabilitada', () => {
    const erro = documento({ status: 'error', envioIniciadoEm: MOMENTO, motivo: 'rejeitada' });
    const c = { gatewayModo: 'edge' as const, podeConciliar: true, ultima: true, ativoNaVenda: false };
    expect(acoesDoDocumento(erro, { ...c, emissaoAutorizada: false }).reenviar).toEqual({ permitido: false, motivo: EMISSAO_DESABILITADA });
    expect(acoesDoDocumento(erro, { ...c, emissaoAutorizada: true }).reenviar).toEqual({ permitido: true, motivo: null });
  });
});
