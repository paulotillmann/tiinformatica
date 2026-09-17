// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Mocks no nível de fronteira: `processarEventoFiscal` orquestra leituras e
 * escritas em três tabelas (`webhook_eventos`, `notas_fiscais`,
 * `integracao_requisicoes`) mais um insert em `audit_logs`. `podeTransicionar`
 * NÃO é mockada — é lógica de domínio pura, já coberta em invoices.test.ts, e
 * mocá-la aqui esconderia justamente o tipo de bug que a máquina de estados
 * existe para pegar (mesma convenção de tests/actions/notas-fiscais.test.ts, C14).
 *
 * O mock de `db` importa o schema real dentro da fábrica (fábrica assíncrona,
 * suportada pelo vitest) para poder despachar `update(table)` pela IDENTIDADE
 * da tabela — a mesma referência que webhook-handler.ts importa, já que o
 * módulo do schema não é mockado. Para os SELECTs, que não recebem a tabela
 * de volta no formato usado aqui, o despacho é pela FORMA da cadeia: só
 * `notas_fiscais` usa `.orderBy()` antes de `.limit()`; `webhook_eventos` e
 * `integracao_requisicoes` usam `.limit()` direto, distinguidos pela ORDEM —
 * o código sempre busca o evento primeiro e, só depois de achar a nota, busca
 * a trava — a mesma ordem que este mock reproduz.
 */

const webhookEventoSelectMock = vi.fn();
const travaSelectMock = vi.fn();
const notaSelectMock = vi.fn();

const webhookEventoUpdateMock = vi.fn();
const notaUpdateMock = vi.fn();
const travaUpdateMock = vi.fn();
const auditInsertMock = vi.fn();

let semOrderByChamadas = 0;

vi.mock('@/lib/db/client', async () => {
  const schema = await import('@/db/schema/notas-fiscais');

  return {
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => {
              semOrderByChamadas += 1;
              return semOrderByChamadas === 1
                ? webhookEventoSelectMock()
                : travaSelectMock();
            },
            orderBy: () => ({ limit: () => notaSelectMock() }),
          }),
        }),
      }),
      update: (table: unknown) => ({
        set: (valores: unknown) => ({
          where: () => {
            if (table === schema.webhookEventos) {
              return Promise.resolve(webhookEventoUpdateMock(valores));
            }
            if (table === schema.notasFiscais) {
              return Promise.resolve(notaUpdateMock(valores));
            }
            if (table === schema.integracaoRequisicoes) {
              return Promise.resolve(travaUpdateMock(valores));
            }
            throw new Error('update() em tabela inesperada no mock de teste');
          },
        }),
      }),
      insert: () => ({
        values: (valores: unknown) => Promise.resolve(auditInsertMock(valores)),
      }),
    },
  };
});

import {
  extrairIdentificadores,
  processarEventoFiscal,
} from '@/lib/integrations/base-erp/webhook-handler';

const EVENTO_AUTORIZADO = {
  id: 'evt-db-1',
  provider: 'BASE_ERP',
  eventId: 'evt_00001',
  eventType: 'INVOICE_NFE_AUTHORIZED',
  payload: {
    id: 'evt_00001',
    event: 'INVOICE_NFE_AUTHORIZED',
    externalReference: 'VENDA-000001',
    invoice: {
      number: '123',
      series: '1',
      accessKey: '35200812345000',
      protocol: '135200000000000',
      xmlUrl: 'https://base.erp/xml/123',
      danfeUrl: 'https://base.erp/danfe/123',
    },
  },
  processedAt: null,
  erroProcessamento: null,
  createdAt: new Date(),
};

const EVENTO_ERRO = {
  ...EVENTO_AUTORIZADO,
  id: 'evt-db-2',
  eventId: 'evt_00002',
  eventType: 'INVOICE_NFE_ERROR',
  payload: {
    id: 'evt_00002',
    event: 'INVOICE_NFE_ERROR',
    externalReference: 'VENDA-000001',
    error: { code: 'REJEICAO_SEFAZ', message: 'CPF do destinatário inválido' },
  },
};

const NOTA_REQUESTED = {
  id: 'nota-1',
  vendaId: 'venda-1',
  status: 'NFE_REQUESTED',
  externalReference: 'VENDA-000001',
  ativo: true,
  createdAt: new Date(),
};

const TRAVA_INDETERMINADA = {
  id: 'trava-1',
  provider: 'BASE_ERP',
  operation: 'EMIT_INVOICE',
  entityId: 'venda-1',
  status: 'INDETERMINADO',
  createdAt: new Date(Date.now() - 60_000),
};

describe('extrairIdentificadores', () => {
  it('lê id e event no formato raiz', () => {
    const r = extrairIdentificadores({
      id: 'evt_123',
      event: 'INVOICE_NFE_AUTHORIZED',
      externalReference: 'VENDA-000001',
    });
    expect(r.eventId).toBe('evt_123');
    expect(r.eventType).toBe('INVOICE_NFE_AUTHORIZED');
    expect(r.externalReference).toBe('VENDA-000001');
  });

  it('lê externalReference aninhado em invoice', () => {
    const r = extrairIdentificadores({
      id: 'evt_124',
      event: 'INVOICE_NFE_ERROR',
      invoice: { externalReference: 'VENDA-000002' },
    });
    expect(r.externalReference).toBe('VENDA-000002');
  });

  it('deriva um eventId estável quando o payload não traz id', () => {
    const payload = {
      event: 'INVOICE_NFE_CREATED',
      externalReference: 'VENDA-000003',
    };
    const a = extrairIdentificadores(payload);
    const b = extrairIdentificadores(payload);
    // Mesmo evento → mesma chave → deduplicação continua funcionando
    expect(a.eventId).toBe(b.eventId);
    expect(a.eventId).toContain('VENDA-000003');
  });

  it('não quebra com payload vazio', () => {
    const r = extrairIdentificadores({});
    expect(r.eventType).toBe('DESCONHECIDO');
    expect(r.externalReference).toBeNull();
  });
});

describe('processarEventoFiscal', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    // vi.restoreAllMocks() não zera o histórico de vi.fn() simples (C10) —
    // limpa explicitamente os mocks usados para contar chamadas.
    webhookEventoSelectMock.mockClear();
    travaSelectMock.mockClear();
    notaSelectMock.mockClear();
    webhookEventoUpdateMock.mockClear();
    notaUpdateMock.mockClear();
    travaUpdateMock.mockClear();
    auditInsertMock.mockClear();
    semOrderByChamadas = 0;

    webhookEventoSelectMock.mockResolvedValue([EVENTO_AUTORIZADO]);
    notaSelectMock.mockResolvedValue([NOTA_REQUESTED]);
    // Sem trava pendurada por padrão — cada teste de reconciliação liga isto
    // explicitamente.
    travaSelectMock.mockResolvedValue([]);
    webhookEventoUpdateMock.mockResolvedValue(undefined);
    notaUpdateMock.mockResolvedValue(undefined);
    travaUpdateMock.mockResolvedValue(undefined);
    auditInsertMock.mockResolvedValue(undefined);
  });

  it('sai sem tocar nada quando o evento já foi processado', async () => {
    webhookEventoSelectMock.mockResolvedValue([
      { ...EVENTO_AUTORIZADO, processedAt: new Date() },
    ]);

    await processarEventoFiscal('evt-db-1');

    expect(notaSelectMock).not.toHaveBeenCalled();
    expect(webhookEventoUpdateMock).not.toHaveBeenCalled();
  });

  it('transiciona a nota para NFE_AUTHORIZED e grava os dados fiscais retornados', async () => {
    await processarEventoFiscal('evt-db-1');

    expect(notaUpdateMock).toHaveBeenCalledTimes(1);
    const patch = notaUpdateMock.mock.calls[0][0];
    expect(patch.status).toBe('NFE_AUTHORIZED');
    expect(patch.numero).toBe('123');
    expect(patch.chaveAcesso).toBe('35200812345000');
    expect(patch.authorizedAt).toBeInstanceOf(Date);

    expect(auditInsertMock).toHaveBeenCalledTimes(1);
    expect(auditInsertMock.mock.calls[0][0].acao).toBe('INVOICE_NFE_AUTHORIZED');

    expect(webhookEventoUpdateMock).toHaveBeenCalledTimes(1);
    expect(webhookEventoUpdateMock.mock.calls[0][0].processedAt).toBeInstanceOf(
      Date,
    );
  });

  it('grava erroCodigo/erroMensagem quando o evento é INVOICE_NFE_ERROR', async () => {
    webhookEventoSelectMock.mockResolvedValue([EVENTO_ERRO]);

    await processarEventoFiscal('evt-db-2');

    expect(notaUpdateMock).toHaveBeenCalledTimes(1);
    const patch = notaUpdateMock.mock.calls[0][0];
    expect(patch.status).toBe('NFE_ERROR');
    expect(patch.erroCodigo).toBe('REJEICAO_SEFAZ');
    expect(patch.erroMensagem).toBe('CPF do destinatário inválido');
  });

  it('marca processado sem transicionar quando a nota já está no status do evento (entrega duplicada)', async () => {
    notaSelectMock.mockResolvedValue([
      { ...NOTA_REQUESTED, status: 'NFE_AUTHORIZED' },
    ]);

    await processarEventoFiscal('evt-db-1');

    expect(notaUpdateMock).not.toHaveBeenCalled();
    expect(webhookEventoUpdateMock).toHaveBeenCalledTimes(1);
    expect(webhookEventoUpdateMock.mock.calls[0][0].erroProcessamento).toBeUndefined();
  });

  it('marca processado com erro quando a transição não é permitida pela máquina de estados', async () => {
    notaSelectMock.mockResolvedValue([
      { ...NOTA_REQUESTED, status: 'NFE_CANCELLED' },
    ]);

    await processarEventoFiscal('evt-db-1');

    expect(notaUpdateMock).not.toHaveBeenCalled();
    expect(webhookEventoUpdateMock).toHaveBeenCalledTimes(1);
    expect(webhookEventoUpdateMock.mock.calls[0][0].erroProcessamento).toMatch(
      /não é permitida/,
    );
  });

  // ── Reconciliação herdada da Tarefa 5 ───────────────────────────────────
  // emitirNfeAction recusa nova emissão enquanto a trava EMIT_INVOICE da
  // venda estiver INDETERMINADO (C20) ou PENDING órfã (C21). A chegada de
  // QUALQUER evento fiscal desta venda prova que o Base ERP recebeu o POST
  // /invoice original — por isso o webhook precisa destravar essa linha.
  describe('reconciliação da trava de emissão (integracao_requisicoes)', () => {
    it('libera a trava quando ela está em INDETERMINADO', async () => {
      travaSelectMock.mockResolvedValue([TRAVA_INDETERMINADA]);

      await processarEventoFiscal('evt-db-1');

      expect(travaUpdateMock).toHaveBeenCalledTimes(1);
      const patch = travaUpdateMock.mock.calls[0][0];
      expect(patch.status).toBe('SUCCESS');
      expect(patch.responsePayload).toMatchObject({
        reconciliadoViaWebhook: true,
        webhookEventoId: EVENTO_AUTORIZADO.id,
      });
    });

    it('libera a trava quando ela está em PENDING (órfã — nenhuma tentativa nova depois do webhook)', async () => {
      travaSelectMock.mockResolvedValue([
        { ...TRAVA_INDETERMINADA, status: 'PENDING' },
      ]);

      await processarEventoFiscal('evt-db-1');

      expect(travaUpdateMock).toHaveBeenCalledTimes(1);
      expect(travaUpdateMock.mock.calls[0][0].status).toBe('SUCCESS');
    });

    it('NÃO mexe na trava quando ela já está em SUCCESS', async () => {
      travaSelectMock.mockResolvedValue([
        { ...TRAVA_INDETERMINADA, status: 'SUCCESS' },
      ]);

      await processarEventoFiscal('evt-db-1');

      expect(travaUpdateMock).not.toHaveBeenCalled();
    });

    it('NÃO mexe na trava quando ela já está em ERROR (já permite retry por conta própria)', async () => {
      travaSelectMock.mockResolvedValue([
        { ...TRAVA_INDETERMINADA, status: 'ERROR' },
      ]);

      await processarEventoFiscal('evt-db-1');

      expect(travaUpdateMock).not.toHaveBeenCalled();
    });

    it('não quebra quando não existe nenhuma linha de trava para a venda', async () => {
      travaSelectMock.mockResolvedValue([]);

      await expect(processarEventoFiscal('evt-db-1')).resolves.toBeUndefined();
      expect(travaUpdateMock).not.toHaveBeenCalled();
    });

    it('libera a trava mesmo quando o evento é uma entrega duplicada (nota já no status alvo)', async () => {
      notaSelectMock.mockResolvedValue([
        { ...NOTA_REQUESTED, status: 'NFE_AUTHORIZED' },
      ]);
      travaSelectMock.mockResolvedValue([TRAVA_INDETERMINADA]);

      await processarEventoFiscal('evt-db-1');

      // A nota não é tocada de novo (já está no status alvo)...
      expect(notaUpdateMock).not.toHaveBeenCalled();
      // ...mas a trava é liberada mesmo assim: o evento prova que o Base ERP
      // recebeu a solicitação, independente de a nota já ter sido atualizada.
      expect(travaUpdateMock).toHaveBeenCalledTimes(1);
      expect(travaUpdateMock.mock.calls[0][0].status).toBe('SUCCESS');
    });

    it('libera a trava mesmo quando a transição da nota não é permitida', async () => {
      notaSelectMock.mockResolvedValue([
        { ...NOTA_REQUESTED, status: 'NFE_CANCELLED' },
      ]);
      travaSelectMock.mockResolvedValue([TRAVA_INDETERMINADA]);

      await processarEventoFiscal('evt-db-1');

      expect(notaUpdateMock).not.toHaveBeenCalled();
      expect(travaUpdateMock).toHaveBeenCalledTimes(1);
      expect(travaUpdateMock.mock.calls[0][0].status).toBe('SUCCESS');
    });
  });
});
