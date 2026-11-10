// @vitest-environment node
//
// Etapa 8 — entrega ao cliente por e-mail pela cadeia real: serviço (Next) →
// gateway edge → Edge nfe-email REAL (Deno) → (nfe-xml / nfe-danfe no mesmo
// processo) → servidor SMTP FALSO em 127.0.0.1, com o mock da Notaas e um
// Postgres descartável. Nada sai da máquina. Prova:
//   - trava NFE_EMAIL_AUTORIZADO e e-mail inválido recusam antes de tudo;
//   - autorizada: DANFE (PDF) + XML autorizado; cancelada: XML do
//     cancelamento + XML autorizado + DANFE cancelado; os anexos são os
//     XMLs guardados (mesmo hash);
//   - cópia oculta para a empresa no envelope, nunca no cabeçalho;
//   - registro em nfe_envios_email (enviando → resultado, uma vez) e
//     auditoria; clique duplo não envia de novo;
//   - SMTP recusando: registro "recusado", nada aceito; sem resposta final:
//     "incerto";
//   - logs sem a senha da caixa.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomBytes, createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { nfeDocumentos } from '@/db/schema/fiscal';
import { consultarStatusNfeServico, emitirNfeHomologacaoServico, prepararNfeServico, type ContextoNfe } from '@/lib/fiscal/nfe-servico';
import { cancelarNfeServico } from '@/lib/fiscal/nfe-cancelamento';
import { enviarNfePorEmailServico } from '@/lib/fiscal/nfe-email';
import { obterArquivoNfeServico } from '@/lib/fiscal/nfe-arquivos';
import { criarGatewayEdge } from '@/lib/fiscal/nfe-gateway-edge';
import { criarBancoDescartavel, temBancoDescartavel, type BancoDescartavel } from '../helpers/banco-descartavel';
import { ATOR_TESTE, REGRAS_TESTE, criarVenda, seedFiscal } from '../helpers/fixture-venda';
import { iniciarNotaasMock, type NotaasMock } from '../helpers/notaas-mock';
import { instalaBloqueioRedeExterna } from '../helpers/rede-local';
import { DENO, subirEdgeLocal, type EdgeLocal } from '../helpers/edge-local';
import { iniciarSmtpFalso, type SmtpFalso } from '../helpers/smtp-falso';

const habilitado = temBancoDescartavel && DENO !== '';
const SEGREDO = `teste-interno-${randomBytes(16).toString('hex')}`;
const API_KEY = `ntaas_teste_${randomBytes(12).toString('hex')}`;
const USUARIO = 'financeiro@tiinformatica.net';
const SENHA = `senha-${randomBytes(8).toString('hex')}`;
const CLIENTE = 'cliente@exemplo.com.br';

/** Partes do MIME: cabeçalho e anexos (nome → bytes). */
function lerMime(dados: string) {
  const cabecalho = dados.split('\r\n\r\n')[0];
  const anexos = new Map<string, Buffer>();
  for (const m of dados.matchAll(/Content-Disposition: attachment; filename="([^"]+)"\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n(?:\r\n)?--/g)) {
    anexos.set(m[1], Buffer.from(m[2].replace(/\s/g, ''), 'base64'));
  }
  return { cabecalho, anexos };
}
const sha = (b: Buffer | Uint8Array) => createHash('sha256').update(b).digest('hex');

describe.skipIf(!habilitado)('Etapa 8 — Edge nfe-email (Edge real + SMTP falso + mock Notaas)', { timeout: 120_000 }, () => {
  let banco: BancoDescartavel;
  let mock: NotaasMock;
  let smtp: SmtpFalso;
  let edge: EdgeLocal;
  let desfazTrava: () => void;

  const gw = () => criarGatewayEdge({ urlFuncoes: edge.url, segredo: SEGREDO, timeoutMs: 15_000, timeoutConsultaMs: 15_000, timeoutCancelamentoMs: 15_000, timeoutEmailMs: 30_000 });
  const ctx = (email = true): ContextoNfe => ({
    db: banco.db, gateway: gw(), ator: ATOR_TESTE, regras: REGRAS_TESTE, emissaoAutorizada: true, cancelamentoAutorizado: true, emailAutorizado: email,
  });
  const linha = async (id: string) => (await banco.db.select().from(nfeDocumentos).where(eq(nfeDocumentos.id, id)))[0];
  const envios = (id: string) => banco.sql`select status, destinatario, copia, anexos, message_id, resposta, concluido_em from nfe_envios_email where documento_id = ${id} order by criado_em`;

  async function autorizada() {
    const { vendaId } = await criarVenda(banco.db);
    const prep = await prepararNfeServico(ctx(), vendaId);
    const r = await emitirNfeHomologacaoServico(ctx(), vendaId, prep.success ? prep.data.payloadHash! : '');
    if (!r.success) throw new Error(r.error);
    const d = await linha(r.data.documento.id);
    mock.autoriza(d.invoiceId!, new Date(Date.now() - 60_000).toISOString());
    await consultarStatusNfeServico(ctx(), d.id);
    return linha(d.id);
  }

  beforeAll(async () => {
    desfazTrava = instalaBloqueioRedeExterna();
    banco = await criarBancoDescartavel();
    await seedFiscal(banco.db, banco.sql);
    mock = await iniciarNotaasMock();
    smtp = await iniciarSmtpFalso({ usuario: USUARIO, senha: SENHA });
    edge = await subirEdgeLocal({
      segredoInterno: SEGREDO, apiKey: API_KEY, notaasBaseUrl: mock.baseUrl, bancoUrl: banco.url,
      smtp: { porta: smtp.porta, usuario: USUARIO, senha: SENHA },
    });
  }, 180_000);

  afterAll(async () => {
    edge?.processo.kill();
    await smtp?.encerrar();
    await mock?.encerrar();
    await banco?.encerrar();
    desfazTrava?.();
  }, 60_000);

  beforeEach(() => {
    mock.reinicia('202');
    smtp.reinicia('normal');
  });

  it('sem a trava NFE_EMAIL_AUTORIZADO ou com e-mail inválido: recusa antes de qualquer envio', async () => {
    const d = await autorizada();
    expect(await enviarNfePorEmailServico(ctx(false), d.id, CLIENTE)).toMatchObject({ success: false, codigo: 'EMAIL_NAO_AUTORIZADO' });
    expect(await enviarNfePorEmailServico(ctx(), d.id, 'nao-e-email')).toMatchObject({ success: false, codigo: 'EMAIL_INVALIDO' });
    expect(smtp.conexoes).toBe(0);
    expect(await envios(d.id)).toHaveLength(0);
  });

  it('autorizada: DANFE + XML autorizado (o guardado), cópia oculta no envelope, registro e auditoria', async () => {
    const d = await autorizada();
    const r = await enviarNfePorEmailServico(ctx(), d.id, ` ${CLIENTE.toUpperCase()} `);
    expect(r).toMatchObject({ success: true, data: { resultado: 'ENVIADO', destinatario: CLIENTE, copia: USUARIO } });

    expect(smtp.mensagens).toHaveLength(1);
    const m = smtp.mensagens[0];
    expect(m.de).toBe(USUARIO);
    expect(m.para).toEqual([CLIENTE, USUARIO]);
    const { cabecalho, anexos } = lerMime(m.dados);
    expect(cabecalho).toContain(`To: <${CLIENTE}>`);
    expect(cabecalho).not.toContain(USUARIO.split('@')[0] + '@tiinformatica.net>\r\nBcc');
    expect(cabecalho).not.toMatch(/^Bcc:/im);
    expect([...anexos.keys()]).toEqual([`${d.chaveAcesso}-procNFe.xml`, `DANFE-${d.chaveAcesso}.pdf`]);
    expect(anexos.get(`DANFE-${d.chaveAcesso}.pdf`)!.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const [guardado] = await banco.sql`select sha256 from nfe_xml_autorizados where documento_id = ${d.id}`;
    expect(sha(anexos.get(`${d.chaveAcesso}-procNFe.xml`)!)).toBe(guardado.sha256);

    const [reg] = await envios(d.id);
    expect(reg).toMatchObject({ status: 'enviado', destinatario: CLIENTE, copia: USUARIO });
    expect(reg.message_id).toMatch(/@tiinformatica\.net$/);
    expect(reg.concluido_em).not.toBeNull();
    expect((reg.anexos as Array<{ sha256: string }>)[0].sha256).toBe(guardado.sha256);
    const ev = await banco.sql`select dados_novos->>'evento' e, dados_novos->>'destinatario' dest from audit_logs where registro_id = ${d.id} and dados_novos->>'evento' like 'NFE_EMAIL%' order by created_at`;
    expect(ev.map((e) => e.e)).toEqual(['NFE_EMAIL_SOLICITADO', 'NFE_EMAIL_ENVIADO']);
    expect(ev[0].dest).toBe('c…@exemplo.com.br');

    // Clique duplo: não envia de novo.
    expect(await enviarNfePorEmailServico(ctx(), d.id, CLIENTE)).toMatchObject({ success: false, error: expect.stringMatching(/acabou de ser enviada/) });
    expect(smtp.mensagens).toHaveLength(1);
  });

  it('cancelada: XML do cancelamento + XML autorizado + DANFE cancelado', async () => {
    const d = await autorizada();
    expect(await cancelarNfeServico(ctx(), d.id, 'Venda desfeita a pedido do cliente (teste)', String(d.numero))).toMatchObject({ success: true });
    mock.muda(d.invoiceId!, 'cancelled');
    await consultarStatusNfeServico(ctx(), d.id);
    expect((await linha(d.id)).status).toBe('cancelled');
    const r = await enviarNfePorEmailServico(ctx(), d.id, CLIENTE);
    expect(r).toMatchObject({ success: true });
    const { cabecalho, anexos } = lerMime(smtp.mensagens[0].dados);
    expect([...anexos.keys()]).toEqual([
      `${d.chaveAcesso}-procEventoNFe-cancelamento.xml`, `${d.chaveAcesso}-procNFe.xml`, `DANFE-${d.chaveAcesso}-CANCELADA.pdf`,
    ]);
    expect(anexos.get(`${d.chaveAcesso}-procEventoNFe-cancelamento.xml`)!.toString('utf8')).toContain('<tpEvento>110111</tpEvento>');
    expect(cabecalho).toMatch(/^Subject: =\?UTF-8\?B\?/m);
    expect((await envios(d.id))[0]).toMatchObject({ status: 'enviado' });
    // O XML do cancelamento ficou guardado (mesmo fluxo do download).
    expect(await banco.sql`select 1 from nfe_xml_eventos where documento_id = ${d.id}`).toHaveLength(1);
    const dl = await obterArquivoNfeServico({ db: banco.db, gateway: gw(), ator: ATOR_TESTE }, d.id, 'xml-cancelamento', 'baixar');
    expect(dl.success).toBe(true);
  });

  it('servidor de e-mail recusa: registro "recusado", nada aceito; sem resposta final: "incerto"', async () => {
    const d = await autorizada();
    smtp.reinicia('auth_recusada');
    const r = await enviarNfePorEmailServico(ctx(), d.id, CLIENTE);
    expect(r).toMatchObject({ success: false, codigo: 'EMAIL_RECUSADO', error: expect.stringMatching(/autenticacao/) });
    expect(smtp.mensagens).toHaveLength(0);
    expect((await envios(d.id))[0]).toMatchObject({ status: 'recusado', message_id: null });

    // Recusado não bloqueia nova tentativa.
    smtp.reinicia('sem_resposta_final');
    const incerto = await enviarNfePorEmailServico(ctx(), d.id, CLIENTE);
    expect(incerto).toMatchObject({ success: false, codigo: 'EMAIL_INCERTO' });
    expect((await envios(d.id)).map((e) => e.status)).toEqual(['recusado', 'incerto']);
  }, 120_000);

  it('NF-e que não está autorizada nem cancelada: recusa sem tocar no SMTP', async () => {
    const { vendaId } = await criarVenda(banco.db);
    const prep = await prepararNfeServico(ctx(), vendaId);
    const r = await emitirNfeHomologacaoServico(ctx(), vendaId, prep.success ? prep.data.payloadHash! : '');
    const id = r.success ? r.data.documento.id : '';
    expect(await enviarNfePorEmailServico(ctx(), id, CLIENTE)).toMatchObject({ success: false, codigo: 'ESTADO_NAO_PERMITE' });
    const direto = await fetch(`${edge.url}/nfe-email`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': SEGREDO },
      body: JSON.stringify({ documentoId: id, destinatario: CLIENTE, usuarioId: 'u' }),
    });
    expect(direto.status).toBe(409);
    const semSegredo = await fetch(`${edge.url}/nfe-email`, { method: 'POST', body: JSON.stringify({ documentoId: id, destinatario: CLIENTE, usuarioId: 'u' }) });
    expect(semSegredo.status).toBe(401);
    expect(smtp.conexoes).toBe(0);
  });

  it('logs da Edge sem a senha da caixa nem o segredo interno', () => {
    expect(edge.logs()).not.toContain(SENHA);
    expect(edge.logs()).not.toContain(SEGREDO);
  });

  // ── Etapa 8.4: envio AUTOMÁTICO ─────────────────────────────────────────────
  describe('envio automático (Etapa 8.4)', () => {
    let edgeAuto: EdgeLocal;
    const gwAuto = () => criarGatewayEdge({ urlFuncoes: edgeAuto.url, segredo: SEGREDO, timeoutMs: 15_000, timeoutConsultaMs: 15_000, timeoutCancelamentoMs: 15_000, timeoutEmailMs: 30_000 });
    const ctxAuto = (): ContextoNfe => ({ ...ctx(), gateway: gwAuto() });
    const esperaAte = async (cond: () => Promise<boolean>, ms = 15_000) => {
      const fim = Date.now() + ms;
      while (Date.now() < fim) { if (await cond()) return true; await new Promise((r) => setTimeout(r, 200)); }
      return false;
    };
    const emailDoCliente = (email: string | null) => banco.sql`update clientes set email = ${email} where cpf_cnpj = '11.222.333/0001-81'`;
    const auditoria = (id: string, evento: string) =>
      banco.sql`select dados_novos from audit_logs where registro_id = ${id} and dados_novos->>'evento' = ${evento} order by created_at`;

    /** Autoriza pela consulta de status NA Edge com o automático ligado. */
    async function autorizadaAuto() {
      const { vendaId } = await criarVenda(banco.db);
      const prep = await prepararNfeServico(ctxAuto(), vendaId);
      const r = await emitirNfeHomologacaoServico(ctxAuto(), vendaId, prep.success ? prep.data.payloadHash! : '');
      if (!r.success) throw new Error(r.error);
      const d = await linha(r.data.documento.id);
      mock.autoriza(d.invoiceId!, new Date(Date.now() - 60_000).toISOString());
      await consultarStatusNfeServico(ctxAuto(), d.id);
      return linha(d.id);
    }

    beforeAll(async () => {
      edgeAuto = await subirEdgeLocal({
        segredoInterno: SEGREDO, apiKey: API_KEY, notaasBaseUrl: mock.baseUrl, bancoUrl: banco.url,
        smtp: { porta: smtp.porta, usuario: USUARIO, senha: SENHA }, emailAutomatico: 'true',
      });
    }, 180_000);
    afterAll(async () => { edgeAuto?.processo.kill(); await emailDoCliente(null); });

    it('trava desligada: o disparo automático é ignorado, nada enviado', async () => {
      const d = await autorizada();
      const r = await fetch(`${edge.url}/nfe-email`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': SEGREDO },
        body: JSON.stringify({ documentoId: d.id, automatico: true }),
      });
      expect(await r.json()).toEqual({ tipo: 'ignorado', motivo: 'automatico_desligado' });
      expect(smtp.conexoes).toBe(0);
    });

    it('cliente sem e-mail: não envia; registra NFE_EMAIL_SEM_DESTINATARIO (para envio manual)', async () => {
      await emailDoCliente(null);
      const d = await autorizadaAuto();
      expect(await esperaAte(async () => (await auditoria(d.id, 'NFE_EMAIL_SEM_DESTINATARIO')).length === 1)).toBe(true);
      expect(await envios(d.id)).toHaveLength(0);
      expect(smtp.conexoes).toBe(0);
    });

    it('autorizada: envia sozinha ao e-mail do cadastro, com cópia; uma vez só; o manual continua disponível', async () => {
      await emailDoCliente(CLIENTE);
      const d = await autorizadaAuto();
      expect(await esperaAte(async () => (await envios(d.id)).some((e) => e.status === 'enviado'))).toBe(true);
      const [reg] = await banco.sql`select destinatario, copia, solicitado_por, tipo from nfe_envios_email where documento_id = ${d.id}`;
      expect(reg).toEqual({ destinatario: CLIENTE, copia: USUARIO, solicitado_por: 'automatico', tipo: 'autorizacao' });
      expect(smtp.mensagens.at(-1)!.para).toEqual([CLIENTE, USUARIO]);
      expect((await auditoria(d.id, 'NFE_EMAIL_ENVIADO'))[0].dados_novos).toMatchObject({ automatico: true });

      // Nova consulta (sem mudança) e um disparo repetido: nada a mais.
      await consultarStatusNfeServico(ctxAuto(), d.id);
      const repetido = await fetch(`${edgeAuto.url}/nfe-email`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': SEGREDO },
        body: JSON.stringify({ documentoId: d.id, automatico: true }),
      });
      expect(await repetido.json()).toEqual({ tipo: 'ignorado', motivo: 'ja_enviado' });
      expect(await envios(d.id)).toHaveLength(1);

      // Manual, para outro e-mail: segue funcionando.
      expect(await enviarNfePorEmailServico(ctxAuto(), d.id, 'outro@exemplo.com.br')).toMatchObject({ success: true });
      expect(await envios(d.id)).toHaveLength(2);
    });

    it('cancelada: o e-mail do cancelamento também sai sozinho', async () => {
      await emailDoCliente(CLIENTE);
      const d = await autorizadaAuto();
      await esperaAte(async () => (await envios(d.id)).some((e) => e.status === 'enviado'));
      expect(await cancelarNfeServico(ctxAuto(), d.id, 'Venda desfeita a pedido do cliente (teste)', String(d.numero))).toMatchObject({ success: true });
      mock.muda(d.invoiceId!, 'cancelled');
      await consultarStatusNfeServico(ctxAuto(), d.id);
      expect(await esperaAte(async () => (await banco.sql`select 1 from nfe_envios_email where documento_id = ${d.id} and tipo = 'cancelamento' and status = 'enviado'`).length === 1)).toBe(true);
      expect(smtp.mensagens.at(-1)!.dados).toContain('procEventoNFe-cancelamento.xml');
    });

    it('logs da Edge do automático sem senha nem segredo interno', () => {
      expect(edgeAuto.logs()).not.toContain(SENHA);
      expect(edgeAuto.logs()).not.toContain(SEGREDO);
      expect(edgeAuto.logs()).toMatch(/\[email-automatico\] documento=[0-9a-f-]{36} http=200 resultado=enviado/);
    });
  });
});
