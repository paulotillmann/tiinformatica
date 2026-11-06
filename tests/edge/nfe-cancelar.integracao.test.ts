// @vitest-environment node
//
// Etapa 7 — Edge nfe-cancelar REAL (Deno) → mock da Notaas em 127.0.0.1 →
// Postgres descartável, pela cadeia do app (serviço → gateway edge). Prova:
//   - trava, motivo, confirmação dupla e prazo conferidos ANTES da Notaas;
//   - pedido aceito: uma chamada a POST /nfe/cancelar só com { invoiceId,
//     motivo }; a nota segue autorizada até a SEFAZ confirmar; a consulta de
//     status leva a cancelled e o banco preenche cancelada_em;
//   - pedido em andamento não é repetido; recusa da Notaas limpa o pedido;
//     incerto mantém o pedido; tudo auditado;
//   - sem segredo/corpo inválido/estado errado: recusa sem chamar a Notaas;
//   - logs sem segredos e sem o motivo.
//
// Exige NFE_TEST_DATABASE_URL (Postgres local) e NFE_DENO_BIN; sem eles, é pulado.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { nfeDocumentos } from '@/db/schema/fiscal';
import {
  consultarStatusNfeServico,
  emitirNfeHomologacaoServico,
  prepararNfeServico,
  type ContextoNfe,
} from '@/lib/fiscal/nfe-servico';
import { cancelarNfeServico } from '@/lib/fiscal/nfe-cancelamento';
import { criarGatewayEdge } from '@/lib/fiscal/nfe-gateway-edge';
import type { GatewayNfe } from '@/lib/fiscal/nfe-gateway';
import { obterArquivoNfeServico } from '@/lib/fiscal/nfe-arquivos';
import { criarBancoDescartavel, temBancoDescartavel, type BancoDescartavel } from '../helpers/banco-descartavel';
import { ATOR_TESTE, REGRAS_TESTE, criarVenda, seedFiscal } from '../helpers/fixture-venda';
import { iniciarNotaasMock, type NotaasMock } from '../helpers/notaas-mock';
import { instalaBloqueioRedeExterna } from '../helpers/rede-local';
import { DENO, subirEdgeLocal, type EdgeLocal } from '../helpers/edge-local';

const habilitado = temBancoDescartavel && DENO !== '';
const SEGREDO = `teste-interno-${randomBytes(16).toString('hex')}`;
const API_KEY = `ntaas_teste_${randomBytes(12).toString('hex')}`;
const MOTIVO = 'Venda desfeita a pedido do cliente (teste local)';

describe.skipIf(!habilitado)('Etapa 7 — Edge nfe-cancelar (Edge real + mock local)', { timeout: 120_000 }, () => {
  let banco: BancoDescartavel;
  let mock: NotaasMock;
  let edge: EdgeLocal;
  let desfazTrava: () => void;

  const gatewayEdge = () => criarGatewayEdge({ urlFuncoes: edge.url, segredo: SEGREDO, timeoutMs: 15_000, timeoutConsultaMs: 15_000, timeoutCancelamentoMs: 15_000 });
  const ctx = (gateway: GatewayNfe = gatewayEdge(), cancelamentoAutorizado = true): ContextoNfe =>
    ({ db: banco.db, gateway, ator: ATOR_TESTE, regras: REGRAS_TESTE, emissaoAutorizada: true, cancelamentoAutorizado });
  const linha = async (id: string) => (await banco.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.id, id)))[0];
  const eventos = async (id: string) =>
    (await banco.sql<{ e: string }[]>`select dados_novos->>'evento' e from audit_logs where registro_id = ${id}
       and dados_novos->>'evento' like 'NFE_CANCELAMENTO%' order by created_at, id`).map((r) => r.e);

  /** NF-e autorizada; `recente` = dentro do prazo de 24 h. */
  async function autorizada(recente = true) {
    const { vendaId } = await criarVenda(banco.db);
    const prep = await prepararNfeServico(ctx(), vendaId);
    const r = await emitirNfeHomologacaoServico(ctx(), vendaId, prep.success ? prep.data.payloadHash! : '');
    if (!r.success) throw new Error(r.error);
    const d = await linha(r.data.documento.id);
    mock.autoriza(d.invoiceId!, recente ? new Date(Date.now() - 60_000).toISOString() : undefined);
    await consultarStatusNfeServico(ctx(), d.id);
    const atual = await linha(d.id);
    expect(atual).toMatchObject({ status: 'issued' });
    mock.reinicia('202');
    return atual;
  }
  const cancela = (id: string, numero: number | null, motivo = MOTIVO, c = ctx()) => cancelarNfeServico(c, id, motivo, String(numero));

  beforeAll(async () => {
    desfazTrava = instalaBloqueioRedeExterna();
    banco = await criarBancoDescartavel();
    await seedFiscal(banco.db, banco.sql);
    mock = await iniciarNotaasMock();
    edge = await subirEdgeLocal({ segredoInterno: SEGREDO, apiKey: API_KEY, notaasBaseUrl: mock.baseUrl, bancoUrl: banco.url });
  }, 120_000);

  afterAll(async () => {
    edge?.processo.kill();
    await mock?.encerrar();
    await banco?.encerrar();
    desfazTrava?.();
  }, 60_000);

  beforeEach(() => mock.reinicia('202'));

  it('pedido aceito: uma chamada só com { invoiceId, motivo }; segue autorizada até a SEFAZ; status → cancelled com cancelada_em', async () => {
    const d = await autorizada();
    const emissoes = mock.chamadas.length;
    const r = await cancela(d.id, d.numero);
    expect(r).toMatchObject({ success: true, data: { resultado: 'SOLICITADO' } });
    expect(mock.pedidosCancelamento).toEqual([{ invoiceId: d.invoiceId, motivo: MOTIVO, temApiKey: true, chaves: ['invoiceId', 'motivo'] }]);
    const pedido = await linha(d.id);
    expect(pedido).toMatchObject({ status: 'issued', cancelamentoMotivo: MOTIVO, cancelamentoSolicitadoPor: ATOR_TESTE.userId, canceladaEm: null });
    expect(await eventos(d.id)).toEqual(['NFE_CANCELAMENTO_SOLICITADO', 'NFE_CANCELAMENTO_ACEITO']);

    // A SEFAZ confirma; a consulta de status (já existente) aplica.
    mock.muda(d.invoiceId!, 'cancelled');
    await consultarStatusNfeServico(ctx(), d.id);
    const cancelada = await linha(d.id);
    expect(cancelada.status).toBe('cancelled');
    expect(cancelada.canceladaEm).not.toBeNull();
    expect(cancelada.protocolo).toBe(d.protocolo); // o protocolo da autorização não muda
    expect(mock.chamadas.length).toBe(emissoes); // nenhuma emissão

    // Depois de cancelada: nada mais a cancelar; o DANFE sai (com a marca, ver danfe-pdf).
    expect(await cancela(d.id, d.numero)).toMatchObject({ success: false, codigo: 'ESTADO_NAO_PERMITE', error: 'A NF-e já está cancelada.' });
    const pdf = await obterArquivoNfeServico({ db: banco.db, gateway: gatewayEdge(), ator: ATOR_TESTE }, d.id, 'danfe', 'visualizar');
    expect(pdf.success).toBe(true);
  });

  it('pedido em andamento não é repetido (nem pelo serviço, nem chamando a Edge direto)', async () => {
    const d = await autorizada();
    await cancela(d.id, d.numero);
    mock.reinicia('202');
    expect(await cancela(d.id, d.numero)).toMatchObject({ success: false, codigo: 'ESTADO_NAO_PERMITE', error: expect.stringMatching(/já solicitado/) });
    const direto = await fetch(`${edge.url}/nfe-cancelar`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': SEGREDO },
      body: JSON.stringify({ documentoId: d.id, motivo: MOTIVO, usuarioId: 'outro' }),
    });
    expect(direto.status).toBe(409);
    expect(await direto.json()).toMatchObject({ tipo: 'recusado', motivo: 'em_andamento' });
    expect(mock.pedidosCancelamento).toHaveLength(0);
  });

  it('fora do prazo de 24 h: recusado antes da Notaas; nada gravado', async () => {
    const d = await autorizada(false); // autorizada em 28/09/2026
    const r = await cancela(d.id, d.numero);
    expect(r).toMatchObject({ success: false, codigo: 'ESTADO_NAO_PERMITE', error: expect.stringMatching(/prazo legal/) });
    expect(mock.pedidosCancelamento).toHaveLength(0);
    expect(await linha(d.id)).toMatchObject({ status: 'issued', cancelamentoMotivo: null });
    expect(await eventos(d.id)).toEqual([]);
  });

  it('Notaas recusa (422 prazo): pedido limpo, auditado, mensagem da Notaas', async () => {
    const d = await autorizada();
    mock.cenarioCancelamento = '422_prazo';
    const r = await cancela(d.id, d.numero);
    expect(r).toMatchObject({ success: false, codigo: 'CANCELAMENTO_RECUSADO', error: expect.stringMatching(/Prazo de cancelamento/) });
    expect(mock.pedidosCancelamento).toHaveLength(1);
    expect(await linha(d.id)).toMatchObject({ status: 'issued', cancelamentoMotivo: null, cancelamentoSolicitadoEm: null });
    expect(await eventos(d.id)).toEqual(['NFE_CANCELAMENTO_SOLICITADO', 'NFE_CANCELAMENTO_RECUSADO']);
  });

  it('Notaas 401: mensagem genérica, sem a API key', async () => {
    const d = await autorizada();
    mock.cenarioCancelamento = '401';
    const r = await cancela(d.id, d.numero);
    expect(r).toMatchObject({ success: false, codigo: 'CANCELAMENTO_RECUSADO' });
    expect(JSON.stringify(r)).not.toContain(API_KEY);
  });

  it('Notaas sem resposta (timeout): incerto, pedido mantido, auditado', async () => {
    const d = await autorizada();
    mock.cenarioCancelamento = 'timeout';
    const r = await cancela(d.id, d.numero);
    expect(r).toMatchObject({ success: false, codigo: 'CANCELAMENTO_INCERTO' });
    expect(await linha(d.id)).toMatchObject({ status: 'issued', cancelamentoMotivo: MOTIVO });
    expect(await eventos(d.id)).toEqual(['NFE_CANCELAMENTO_SOLICITADO', 'NFE_CANCELAMENTO_INCERTO']);
  });

  it('travas do app: sem NFE_CANCELAMENTO_AUTORIZADO, motivo curto ou confirmação errada → nada sai', async () => {
    const d = await autorizada();
    expect(await cancela(d.id, d.numero, MOTIVO, ctx(gatewayEdge(), false))).toMatchObject({ success: false, codigo: 'CANCELAMENTO_NAO_AUTORIZADO' });
    expect(await cancela(d.id, d.numero, 'curto')).toMatchObject({ success: false, codigo: 'MOTIVO_OBRIGATORIO' });
    expect(await cancelarNfeServico(ctx(), d.id, MOTIVO, String((d.numero ?? 0) + 1))).toMatchObject({ success: false, codigo: 'CONFIRMACAO_INVALIDA' });
    expect(await cancelarNfeServico(ctx(), d.id, MOTIVO, '')).toMatchObject({ success: false, codigo: 'CONFIRMACAO_INVALIDA' });
    expect(mock.pedidosCancelamento).toHaveLength(0);
    expect(await eventos(d.id)).toEqual([]);
  });

  it('Edge direto: sem segredo 401, GET 405, corpo extra 400, nota não autorizada 409 — sem Notaas', async () => {
    const { vendaId } = await criarVenda(banco.db);
    const prep = await prepararNfeServico(ctx(), vendaId);
    const naFila = await emitirNfeHomologacaoServico(ctx(), vendaId, prep.success ? prep.data.payloadHash! : '');
    if (!naFila.success) throw new Error(naFila.error);
    const id = naFila.data.documento.id;
    mock.reinicia('202');
    const post = (corpo: unknown, segredo = SEGREDO) => fetch(`${edge.url}/nfe-cancelar`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': segredo }, body: JSON.stringify(corpo),
    });
    expect((await post({ documentoId: id, motivo: MOTIVO, usuarioId: 'u' }, 'errado')).status).toBe(401);
    expect((await fetch(`${edge.url}/nfe-cancelar`)).status).toBe(405);
    expect((await post({ documentoId: id, motivo: MOTIVO, usuarioId: 'u', invoiceId: 'outro' })).status).toBe(400);
    const r = await post({ documentoId: id, motivo: MOTIVO, usuarioId: 'u' });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ tipo: 'recusado', motivo: 'estado' });
    expect(mock.pedidosCancelamento).toHaveLength(0);
  });

  it('logs da Edge: sem API key, segredo nem o motivo', () => {
    const logs = edge.logs();
    expect(logs).toContain('[nfe-cancelar]');
    for (const proibido of [API_KEY, SEGREDO, MOTIVO]) expect(logs).not.toContain(proibido);
  });
});
