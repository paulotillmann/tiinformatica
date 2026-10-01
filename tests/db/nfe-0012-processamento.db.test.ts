// @vitest-environment node
//
// E4.1.1 — trava de processamento (envio_processando_em) separada de
// envio_incerto, direto no banco (CHECK + trigger da 0012). PostgreSQL
// descartável e local; sem NFE_TEST_DATABASE_URL, é pulado.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { criarBancoDescartavel, temBancoDescartavel, type BancoDescartavel } from '../helpers/banco-descartavel';

describe.skipIf(!temBancoDescartavel)('0012 — envio_processando_em (trava da Edge)', { timeout: 60_000 }, () => {
  let banco: BancoDescartavel;

  beforeAll(async () => {
    banco = await criarBancoDescartavel();
  }, 120_000);
  afterAll(async () => banco?.encerrar(), 60_000);

  /** Documento reivindicado (envio_iniciado_em preenchido), sem processamento. */
  async function reivindicado(): Promise<string> {
    const [d] = await banco.sql<{ id: string }[]>`
      insert into nfe_documentos (origem_tipo, origem_id, ambiente, payload_envio, payload_hash)
      values ('venda', ${randomUUID()}, 'homologacao', '{"modelo":55}'::jsonb, ${'a'.repeat(64)})
      returning id`;
    await banco.sql`update nfe_documentos set envio_iniciado_em = now() where id = ${d.id}`;
    return d.id;
  }
  async function processando(): Promise<string> {
    const id = await reivindicado();
    await banco.sql`update nfe_documentos set envio_processando_em = now() where id = ${id}`;
    return id;
  }
  const linha = async (id: string) =>
    (await banco.sql`select status, invoice_id, envio_incerto, envio_processando_em from nfe_documentos where id = ${id}`)[0];

  it('coluna nasce nula e documento não nasce com processamento', async () => {
    const id = await reivindicado();
    expect((await linha(id)).envio_processando_em).toBeNull();
    await expect(banco.sql`
      insert into nfe_documentos (origem_tipo, origem_id, ambiente, envio_processando_em)
      values ('venda', ${randomUUID()}, 'homologacao', now())`).rejects.toThrow();
  });

  it('processamento só depois da reivindicação (envio_iniciado_em)', async () => {
    const [d] = await banco.sql<{ id: string }[]>`
      insert into nfe_documentos (origem_tipo, origem_id, ambiente, payload_envio, payload_hash)
      values ('venda', ${randomUUID()}, 'homologacao', '{"modelo":55}'::jsonb, ${'a'.repeat(64)}) returning id`;
    await expect(banco.sql`update nfe_documentos set envio_processando_em = now() where id = ${d.id}`)
      .rejects.toThrow(/nfe_documentos_envio_processando_check/);
  });

  it('processamento e envio_incerto não coexistem (incerto não é "em andamento")', async () => {
    const id = await processando();
    await expect(banco.sql`update nfe_documentos set envio_incerto = true where id = ${id}`)
      .rejects.toThrow(/nfe_documentos_envio_processando_check/);
    const r = await linha(id);
    expect(r.envio_incerto).toBe(false);
    expect(r.envio_processando_em).not.toBeNull();
  });

  it('só uma aquisição: UPDATE ... WHERE envio_processando_em IS NULL devolve 1 linha uma vez', async () => {
    const id = await reivindicado();
    const tentativas = await Promise.all(Array.from({ length: 10 }, () => banco.sql`
      update nfe_documentos set envio_processando_em = now()
       where id = ${id} and status = 'submitting' and invoice_id is null
         and envio_iniciado_em is not null and envio_processando_em is null and envio_incerto = false
      returning id`));
    expect(tentativas.filter((t) => t.length === 1)).toHaveLength(1);
  });

  it('marcador adquirido não é trocado por outro valor', async () => {
    const id = await processando();
    await expect(banco.sql`update nfe_documentos set envio_processando_em = now() + interval '1 second' where id = ${id}`)
      .rejects.toThrow(/já foi adquirido/);
  });

  it('SEM lease: liberar o marcador sem resultado é recusado', async () => {
    const id = await processando();
    await expect(banco.sql`update nfe_documentos set envio_processando_em = null where id = ${id}`)
      .rejects.toThrow(/só é liberado com resultado/);
    expect((await linha(id)).envio_processando_em).not.toBeNull();
  });

  it('registrar o resultado sem liberar o marcador é recusado (CHECK)', async () => {
    const id = await processando();
    await expect(banco.sql`update nfe_documentos set status = 'error' where id = ${id}`)
      .rejects.toThrow(/nfe_documentos_envio_processando_check/);
    await expect(banco.sql`update nfe_documentos set invoice_id = ${randomUUID()}, status = 'queued' where id = ${id}`)
      .rejects.toThrow(/nfe_documentos_envio_processando_check/);
  });

  it('liberação com resultado: invoiceId/queued, error ou incerto', async () => {
    const a = await processando();
    await banco.sql`update nfe_documentos set invoice_id = ${randomUUID()}, status = 'queued', envio_processando_em = null where id = ${a}`;
    expect(await linha(a)).toMatchObject({ status: 'queued', envio_incerto: false, envio_processando_em: null });

    const b = await processando();
    await banco.sql`update nfe_documentos set status = 'error', envio_processando_em = null where id = ${b}`;
    expect(await linha(b)).toMatchObject({ status: 'error', envio_incerto: false, envio_processando_em: null });

    const c = await processando();
    await banco.sql`update nfe_documentos set envio_incerto = true, envio_processando_em = null where id = ${c}`;
    expect(await linha(c)).toMatchObject({ status: 'submitting', envio_incerto: true, envio_processando_em: null });
  });

  it('depois do resultado, o processamento não é readquirido', async () => {
    const id = await processando();
    await banco.sql`update nfe_documentos set envio_incerto = true, envio_processando_em = null where id = ${id}`;
    await expect(banco.sql`update nfe_documentos set envio_processando_em = now() where id = ${id}`)
      .rejects.toThrow(/nfe_documentos_envio_processando_check/);
  });

  it('envio incerto não volta a false em submitting sem invoiceId (liberaria novo envio)', async () => {
    const id = await processando();
    await banco.sql`update nfe_documentos set envio_incerto = true, envio_processando_em = null where id = ${id}`;
    await expect(banco.sql`update nfe_documentos set envio_incerto = false where id = ${id}`)
      .rejects.toThrow(/envio incerto só é resolvido/);
    // resolvido com invoiceId (conciliação futura) ou com error: permitido
    await banco.sql`update nfe_documentos set envio_incerto = false, invoice_id = ${randomUUID()}, status = 'queued' where id = ${id}`;
    expect(await linha(id)).toMatchObject({ status: 'queued', envio_incerto: false });
  });

  it('documento com marcador (possível envio) não é apagado', async () => {
    const id = await processando();
    await expect(banco.sql`delete from nfe_documentos where id = ${id}`).rejects.toThrow(/não pode ser apagado/);
  });
});
