// E5 — tela /nfe (jsdom). As server actions são substituídas por mocks: a
// tela só pode mostrar o que elas devolvem e chamar o que elas oferecem.
// Nenhuma rede, nenhum banco.

import * as React from 'react';
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll, afterEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent, waitFor, within, act, cleanup } from '@testing-library/react';
import {
  AVISOS_REAIS, BLOQUEIOS_REAIS, CHAVE, DOC_ID, VENDA_ID,
  acoes, autorizada, detalhe, linha, painel, previa, tentativa, vendaElegivel,
} from './fixtures';

const acoesNfe = vi.hoisted(() => ({
  listarPainelNfe: vi.fn(),
  detalharNfe: vi.fn(),
  listarVendasParaNfe: vi.fn(),
  prepararNfe: vi.fn(),
  emitirNfeHomologacao: vi.fn(),
  consultarStatusNfe: vi.fn(),
  reenviarNfeAposErro: vi.fn(),
  conciliarNfe: vi.fn(),
  cancelarNfe: vi.fn(),
  enviarNfePorEmail: vi.fn(),
}));
vi.mock('@/app/actions/nfe', () => acoesNfe);

const avisosToast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast: avisosToast }));

vi.mock('next/link', () => ({
  default: ({ href, children, ...resto }: { href: string; children: React.ReactNode }) => <a href={href} {...resto}>{children}</a>,
}));

import NfePage from '@/app/(app)/nfe/page';
import { instalaBloqueioRedeExterna } from '../helpers/rede-local';

// Qualquer fetch para fora da máquina aborta o teste (a tela não deve fazer nenhum).
let desfazTrava: () => void;
beforeAll(() => { desfazTrava = instalaBloqueioRedeExterna(); });
afterAll(() => desfazTrava?.());

const ok = <T,>(data: T) => ({ success: true as const, data });
const falha = (error: string, codigo = 'FALHA_INTERNA') => ({ success: false as const, codigo, error });

async function abrePagina(p = painel()) {
  acoesNfe.listarPainelNfe.mockResolvedValue(ok(p));
  const r = render(<NfePage />);
  await waitFor(() => expect(screen.queryByText('Carregando NF-e…')).not.toBeInTheDocument());
  return r;
}

async function abreDetalhe(tentativas = [tentativa()], extraDetalhe = {}) {
  acoesNfe.detalharNfe.mockResolvedValue(ok(detalhe(tentativas, extraDetalhe)));
  await abrePagina(painel([linha({}, tentativas[0])]));
  fireEvent.click(screen.getAllByRole('button', { name: /Ver detalhes da NF-e da Venda nº 7/ })[0]);
  const dialogo = await screen.findByRole('dialog', { name: 'NF-e — Venda nº 7' });
  await within(dialogo).findByText(/^Tentativa \d$/, { selector: 'h3' });
  return dialogo;
}

beforeEach(() => {
  for (const f of Object.values(acoesNfe)) f.mockReset();
  for (const f of Object.values(avisosToast)) f.mockReset();
});

// ── 1. Sem mocks no código ───────────────────────────────────────────────────
describe('1/36. código da tela', () => {
  const raiz = resolve(__dirname, '../..');
  const fontes = [
    readFileSync(resolve(raiz, 'app/(app)/nfe/page.tsx'), 'utf8'),
    ...readdirSync(resolve(raiz, 'components/nfe')).map((f) => readFileSync(resolve(raiz, 'components/nfe', f), 'utf8')),
  ].join('\n');

  it('sem dados fictícios da versão antiga', () => {
    for (const mock of ['INVOICES_SAMPLE', '312 NF-e', 'SEFAZ Online', 'Latência', '42ms', 'TechSul', 'Hospital Regional', 'R$ 648.950', '000.014.28']) {
      expect(fontes).not.toContain(mock);
    }
  });

  it('sem inutilização; cancelar só pela action; DANFE e XML só pela rota /api/nfe; nada fala com a Notaas ou com as Edges direto', () => {
    expect(fontes).not.toMatch(/nfe-danfe|nfe-xml|nfe-cancelar|inutilizarNfe/i);
    expect(fontes).not.toMatch(/fetch\(|notaas\.com|functions\/v1|x-fiscal-secret|x-api-key/i);
    // o único endereço de arquivo que a tela conhece é a rota própria
    expect([...fontes.matchAll(/`(\/api\/[^`]*)`/g)].map((x) => x[1])).toEqual(['/api/nfe/${encodeURIComponent(documentoId)}/${p.arquivo}?finalidade=${p.finalidade}']);
    // regra fiscal não é refeita no navegador
    expect(fontes).not.toMatch(/\.cfop|\.csosn|\.ncm|cstPisCofins/);
  });
});

// ── 2–4. Lista ───────────────────────────────────────────────────────────────
describe('lista e indicadores', () => {
  it('2. estado vazio real: zeros e mensagem, sem documento de demonstração', async () => {
    await abrePagina();
    expect(screen.getByText('Nenhuma NF-e emitida até o momento.')).toBeInTheDocument();
    expect(screen.getByText('As notas aparecerão aqui após a preparação e emissão das vendas.')).toBeInTheDocument();
    const regiao = screen.getByRole('region', { name: 'Indicadores de NF-e' });
    expect(within(regiao).getAllByText('0')).toHaveLength(5);
    expect(screen.getByText(/Configuração fiscal não validada/)).toBeInTheDocument();
    expect(screen.getByText(/Emissão de NF-e temporariamente desabilitada/)).toBeInTheDocument();
  });

  it('3. lista real: venda, cliente mascarado, valor, número/série, situação', async () => {
    await abrePagina(painel([linha({}, autorizada())]));
    const tabela = screen.getByRole('table');
    expect(within(tabela).getByText('Venda nº 7')).toBeInTheDocument();
    expect(within(tabela).getByText('11.***.***/0001-81')).toBeInTheDocument();
    expect(within(tabela).getByText('R$ 1.480,00')).toBeInTheDocument();
    expect(within(tabela).getByText('42 / 1')).toBeInTheDocument();
    expect(within(tabela).getByText('Autorizada')).toBeInTheDocument();
  });

  it('4. filtros: busca, status, situação e período', async () => {
    const linhas = [
      linha({ vendaId: 'v1', vendaNumero: 11, clienteNome: 'ALFA LTDA' }, autorizada({ criadoEm: '2026-09-01T10:00:00.000Z' })),
      linha({ vendaId: 'v2', vendaNumero: 22, clienteNome: 'BETA SA' }, tentativa({ status: 'error', situacao: 'ERRO_CONFIRMADO', criadoEm: '2026-09-15T10:00:00.000Z' })),
      linha({ vendaId: 'v3', vendaNumero: 33, clienteNome: 'GAMA ME' }, tentativa({ situacao: 'CONCILIACAO_NECESSARIA', status: 'submitting', envioIncerto: true, criadoEm: '2026-09-25T10:00:00.000Z' })),
    ];
    await abrePagina(painel(linhas));
    const tabela = () => within(screen.getByRole('table'));
    const vendasVisiveis = () => tabela().queryAllByText(/^Venda nº \d+$/).map((e) => e.textContent);

    fireEvent.change(screen.getByLabelText('Buscar por venda ou cliente'), { target: { value: 'beta' } });
    expect(vendasVisiveis()).toEqual(['Venda nº 22']);
    fireEvent.click(screen.getByRole('button', { name: /Limpar/ }));

    fireEvent.change(screen.getByLabelText('Filtrar por status'), { target: { value: 'issued' } });
    expect(vendasVisiveis()).toEqual(['Venda nº 11']);
    fireEvent.click(screen.getByRole('button', { name: /Limpar/ }));

    fireEvent.change(screen.getByLabelText('Filtrar por situação'), { target: { value: 'CONCILIACAO_NECESSARIA' } });
    expect(vendasVisiveis()).toEqual(['Venda nº 33']);
    fireEvent.click(screen.getByRole('button', { name: /Limpar/ }));

    fireEvent.change(screen.getByLabelText('Criadas a partir de'), { target: { value: '2026-09-10' } });
    fireEvent.change(screen.getByLabelText('Criadas até'), { target: { value: '2026-09-20' } });
    expect(vendasVisiveis()).toEqual(['Venda nº 22']);

    fireEvent.change(screen.getByLabelText('Buscar por venda ou cliente'), { target: { value: 'ninguém' } });
    expect(screen.getByText('Nenhuma NF-e corresponde aos filtros.')).toBeInTheDocument();
  });

  it('11–17. cada situação/estado tem selo próprio', async () => {
    const casos: Array<[Parameters<typeof tentativa>[0], string]> = [
      [{ status: 'queued', situacao: 'NA_FILA_NOTAAS' }, 'Na fila da Notaas'],
      [{ status: 'processing', situacao: 'PROCESSANDO_SEFAZ' }, 'Processando na SEFAZ'],
      [{ status: 'issued', situacao: 'AUTORIZADA' }, 'Autorizada'],
      [{ status: 'error', situacao: 'ERRO_CONFIRMADO' }, 'Erro'],
      [{ status: 'cancelled', situacao: 'CANCELADA' }, 'Cancelada'],
      [{ status: 'inutilized', situacao: 'INUTILIZADA' }, 'Inutilizada'],
      [{ status: 'submitting', situacao: 'EM_PROCESSAMENTO_OU_CONCILIACAO', envioProcessando: true }, 'Envio em processamento'],
      [{ status: 'submitting', situacao: 'AGUARDANDO_ENVIO' }, 'Aguardando envio'],
      [{ status: 'submitting', situacao: 'CONCILIACAO_NECESSARIA', envioIncerto: true }, 'Conciliação necessária'],
    ];
    await abrePagina(painel(casos.map(([t], i) => linha({ vendaId: `v${i}`, vendaNumero: i + 1 }, t))));
    const tabela = within(screen.getByRole('table'));
    for (const [t, rotulo] of casos) {
      expect(tabela.getAllByText(rotulo).some((e) => e.closest('[data-situacao]')?.getAttribute('data-situacao') === t!.situacao)).toBe(true);
    }
    expect(tabela.getByText('Envio incerto')).toBeInTheDocument();
  });

  it('34. estrutura responsiva: tabela no desktop, cartões em telas menores', async () => {
    await abrePagina(painel([linha()]));
    const tabela = document.querySelector('[data-layout="tabela"]')!;
    const cartoes = document.querySelector('[data-layout="cartoes"]')!;
    expect(tabela.className).toMatch(/\bhidden\b/);
    expect(tabela.className).toMatch(/\blg:block\b/);
    expect(cartoes.className).toMatch(/\blg:hidden\b/);
    expect(within(cartoes as HTMLElement).getByText('Venda nº 7')).toBeInTheDocument();
  });

  it('31. erro da action vira mensagem amigável (sem stack)', async () => {
    acoesNfe.listarPainelNfe.mockResolvedValue(falha('Falha ao carregar as NF-e.'));
    render(<NfePage />);
    expect(await screen.findByText('Falha ao carregar as NF-e.')).toBeInTheDocument();
    acoesNfe.listarPainelNfe.mockRejectedValue(new Error('TypeError: at Object.<anonymous> (servidor.ts:12)'));
    fireEvent.click(screen.getByRole('button', { name: /Atualizar/ }));
    expect(await screen.findByText(/Não foi possível carregar as NF-e agora/)).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain('servidor.ts');
  });
});

// ── 5–10. Preparação ─────────────────────────────────────────────────────────
describe('preparação', () => {
  async function abrePrevia(p = previa()) {
    acoesNfe.listarVendasParaNfe.mockResolvedValue(ok([vendaElegivel()]));
    acoesNfe.prepararNfe.mockResolvedValue(ok(p));
    await abrePagina();
    fireEvent.click(screen.getByRole('button', { name: /Preparar NF-e/ }));
    const dialogo = await screen.findByRole('dialog', { name: 'Preparar NF-e' });
    fireEvent.click(await within(dialogo).findByRole('button', { name: 'Preparar NF-e da Venda nº 7' }));
    return screen.findByRole('dialog', { name: 'Prévia da NF-e — Venda nº 7' });
  }

  it('5. escolher a venda chama só prepararNfe e mostra o resumo', async () => {
    const d = await abrePrevia();
    expect(acoesNfe.prepararNfe).toHaveBeenCalledWith(VENDA_ID);
    expect(acoesNfe.emitirNfeHomologacao).not.toHaveBeenCalled();
    for (const texto of ['CLIENTE TESTE LTDA', '11.***.***/0001-81', 'R$ 1.480,00', 'BOLETO', 'Homologação (sem valor fiscal)', 'VENDA DE MERCADORIA']) {
      expect(within(d).getByText(texto)).toBeInTheDocument();
    }
    expect(within(d).getByText('Nenhuma pendência encontrada.')).toBeInTheDocument();
  });

  it('6–8. bloqueios agrupados por categoria, avisos à parte; emitir indisponível', async () => {
    const d = await abrePrevia(previa({ bloqueios: BLOQUEIOS_REAIS, avisos: AVISOS_REAIS, payloadHash: null, emissao: { permitido: false, motivo: 'Existem pendências fiscais que precisam ser corrigidas antes da emissão.' } }));
    expect(within(d).getByText('Existem pendências fiscais que precisam ser corrigidas antes da emissão.')).toBeInTheDocument();
    const bloqueios = d.querySelector('[data-pendencias="bloqueio"]') as HTMLElement;
    const avisos = d.querySelector('[data-pendencias="aviso"]') as HTMLElement;
    expect(within(bloqueios).getByText(/Bloqueios \(6\) — impedem a emissão/)).toBeInTheDocument();
    for (const cat of ['Cliente', 'Produto', 'Pagamento', 'Operação fiscal']) expect(within(bloqueios).getByText(cat)).toBeInTheDocument();
    for (const b of BLOQUEIOS_REAIS) expect(within(bloqueios).getByText(b.mensagem)).toBeInTheDocument();
    expect(within(avisos).getByText(/Avisos \(1\) — não impedem a emissão/)).toBeInTheDocument();
    expect(within(avisos).getByText('Cliente sem CEP (opcional na NF-e).')).toBeInTheDocument();
    const emitir = within(d).getByRole('button', { name: /Emitir NF-e em homologação/ });
    expect(emitir).toBeDisabled();
    fireEvent.click(emitir);
    expect(acoesNfe.emitirNfeHomologacao).not.toHaveBeenCalled();
  });

  it('9. sem NFE_EMISSAO_HABILITADA: sem pendências, mas a emissão segue indisponível e explicada', async () => {
    const d = await abrePrevia(previa({ emissao: { permitido: false, motivo: 'A integração com a Notaas ainda não está habilitada neste ambiente.' } }));
    expect(within(d).getByText('Emissão indisponível')).toBeInTheDocument();
    expect(within(d).getByText('A integração com a Notaas ainda não está habilitada neste ambiente.')).toBeInTheDocument();
    expect(within(d).getByRole('button', { name: /Emitir NF-e em homologação/ })).toBeDisabled();
    expect(acoesNfe.emitirNfeHomologacao).not.toHaveBeenCalled();
  });

  it('9b. integração ligada, sem NFE_EMISSAO_AUTORIZADA: venda sem pendências, botão desabilitado e aviso na página', async () => {
    const mensagem = 'Emissão de NF-e temporariamente desabilitada. A preparação e a consulta de documentos continuam disponíveis.';
    const d = await abrePrevia(previa({ bloqueios: [], emissao: { permitido: false, motivo: mensagem } }));
    expect(within(d).getByText(mensagem)).toBeInTheDocument();
    const emitir = within(d).getByRole('button', { name: /Emitir NF-e em homologação/ });
    expect(emitir).toBeDisabled();
    fireEvent.click(emitir);
    expect(acoesNfe.emitirNfeHomologacao).not.toHaveBeenCalled();
    // o painel aberto por abrePrevia vem com emissaoHabilitada: false
    expect(screen.getByText(mensagem, { selector: '[data-aviso="emissao-desabilitada"]' })).toBeInTheDocument();
  });

  it('10. emissão em andamento: botão desabilitado e com loading; clique duplo não repete a action', async () => {
    let conclui!: (v: unknown) => void;
    acoesNfe.emitirNfeHomologacao.mockReturnValue(new Promise((r) => (conclui = r)));
    const d = await abrePrevia();
    const emitir = within(d).getByRole('button', { name: /Emitir NF-e em homologação/ });
    fireEvent.click(emitir);
    fireEvent.click(emitir);
    fireEvent.click(emitir);
    await waitFor(() => expect(emitir).toBeDisabled());
    expect(emitir).toHaveAttribute('aria-busy', 'true');
    expect(within(d).getByRole('status', { name: 'Emitindo' })).toBeInTheDocument();
    expect(acoesNfe.emitirNfeHomologacao).toHaveBeenCalledTimes(1);
    expect(acoesNfe.emitirNfeHomologacao).toHaveBeenCalledWith(VENDA_ID, 'a'.repeat(64), 'homologacao');
    acoesNfe.detalharNfe.mockResolvedValue(ok(detalhe([tentativa()])));
    await act(async () => conclui(falha('A emissão com a Notaas ainda não está habilitada neste ambiente.', 'INTEGRACAO_DESATIVADA')));
    expect(await within(d).findByText('A emissão com a Notaas ainda não está habilitada neste ambiente.')).toBeInTheDocument();
  });
});

// ── 13–20. Detalhe ───────────────────────────────────────────────────────────
describe('detalhe', () => {
  it('13. autorizada: número, série, chave legível com copiar, protocolo, data, cStat, xMotivo, valor', async () => {
    const escreve = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText: escreve } });
    const d = await abreDetalhe([autorizada()]);
    const dados = d.querySelector('[data-dados="autorizacao"]') as HTMLElement;
    expect(within(dados).getByText('42')).toBeInTheDocument();
    expect(within(dados).getByText('3126 0911 4447 7700 0161 5500 1000 0000 4210 0000 0420')).toBeInTheDocument();
    expect(within(dados).getByText('131260000000042')).toBeInTheDocument();
    expect(within(dados).getByText('100')).toBeInTheDocument();
    expect(within(dados).getByText('Autorizado o uso da NF-e')).toBeInTheDocument();
    expect(within(dados).getByText('R$ 1.480,00')).toBeInTheDocument();
    fireEvent.click(within(dados).getByRole('button', { name: 'Copiar chave de acesso' }));
    await waitFor(() => expect(escreve).toHaveBeenCalledWith(CHAVE));
    expect(dados.querySelector('[data-aviso="sem-numero"]')).toBeNull();
  });

  it('13b. 6D.10 — ambiente informado pela Notaas: homologação, produção em destaque, ou "não informado"', async () => {
    const casos: Array<[1 | 2 | null, string]> = [
      [2, 'Homologação (tpAmb 2)'],
      [1, 'PRODUÇÃO (tpAmb 1)'],
      [null, 'Não informado — use "Consultar status"'],
    ];
    for (const [tpAmb, texto] of casos) {
      const d = await abreDetalhe([autorizada({ tpAmb })]);
      const dados = d.querySelector('[data-dados="autorizacao"]') as HTMLElement;
      const campo = dados.querySelector(`[data-tp-amb="${tpAmb ?? 'nao-informado'}"]`) as HTMLElement;
      expect(campo).toHaveTextContent(texto);
      cleanup();
    }
  });

  it('14. autorizada pelo webhook, ainda sem número/série: estado parcial aceito, não é erro', async () => {
    const d = await abreDetalhe([autorizada({ numero: null, serie: null })]);
    const dados = d.querySelector('[data-dados="autorizacao"]') as HTMLElement;
    expect(within(dados).getAllByText('—').length).toBeGreaterThanOrEqual(2);
    expect(dados.querySelector('[data-aviso="sem-numero"]')).not.toBeNull();
    expect(within(d).getByText('NF-e autorizada pela SEFAZ (homologação, sem valor fiscal).')).toBeInTheDocument();
    expect(within(d).queryByRole('alert')).toBeNull();
  });

  it('18. envio incerto: alerta destacado, nunca "emitir novamente" nem reenvio', async () => {
    const d = await abreDetalhe([tentativa({ status: 'submitting', situacao: 'CONCILIACAO_NECESSARIA', envioIncerto: true, invoiceIdMascarado: null, acoes: acoes({ conciliar: { permitido: true, motivo: null }, reenviar: { permitido: false, motivo: 'O envio desta tentativa não foi confirmado.' } }) })]);
    expect(within(d).getByText('Não foi possível confirmar o resultado do envio.')).toBeInTheDocument();
    expect(within(d).getByText('Para evitar emissão duplicada, o sistema bloqueou um novo envio até que a situação seja conciliada.')).toBeInTheDocument();
    expect(within(d).queryByRole('button', { name: /Emitir|Reenviar/ })).toBeNull();
    expect(within(d).getByRole('button', { name: 'Conciliar NF-e' })).toBeInTheDocument();
  });

  it('19. processamento ativo: "Envio em processamento", sem reenviar/conciliar/editar', async () => {
    const d = await abreDetalhe([tentativa({
      status: 'submitting', situacao: 'EM_PROCESSAMENTO_OU_CONCILIACAO', envioProcessando: true, invoiceIdMascarado: null,
      acoes: acoes({ conciliar: { permitido: false, motivo: 'O envio desta tentativa ainda pode estar em andamento.' }, reenviar: { permitido: false, motivo: 'O envio desta tentativa não foi confirmado.' } }),
    })]);
    expect(within(d).getAllByText('Envio em processamento').length).toBeGreaterThanOrEqual(1);
    expect(within(d).queryByRole('button', { name: /Reenviar|Conciliar|Emitir|Limpar/ })).toBeNull();
    expect(within(d).getByRole('button', { name: /Consultar status/ })).toBeInTheDocument();
  });

  it('20/25. conciliação necessária: botão só com a ação liberada pelo servidor (sem /admin/fiscal, não aparece)', async () => {
    const base = { status: 'submitting' as const, situacao: 'CONCILIACAO_NECESSARIA' as const, envioProcessando: true, invoiceIdMascarado: null };
    let d = await abreDetalhe([tentativa({ ...base, acoes: acoes({ conciliar: { permitido: true, motivo: null } }) })]);
    expect(within(d).getByText('Conciliação necessária', { selector: 'p' })).toBeInTheDocument();
    expect(within(d).getByRole('button', { name: 'Conciliar NF-e' })).toBeInTheDocument();
    cleanup();

    d = await abreDetalhe([tentativa({ ...base, acoes: acoes({ conciliar: { permitido: false, motivo: 'Seu perfil não tem acesso à conciliação fiscal.' } }) })], { podeConciliar: false });
    expect(within(d).queryByRole('button', { name: 'Conciliar NF-e' })).toBeNull();
    expect(within(d).getByText('Seu perfil não tem acesso à conciliação fiscal.')).toBeInTheDocument();
    expect(acoesNfe.conciliarNfe).not.toHaveBeenCalled();
  });

  it('30. consultar status: chama a action, relê o detalhe e a lista, atualiza o selo', async () => {
    const d = await abreDetalhe([tentativa()]);
    acoesNfe.consultarStatusNfe.mockResolvedValue(ok({ documento: {}, alterado: true, avisos: [] }));
    acoesNfe.detalharNfe.mockResolvedValue(ok(detalhe([autorizada()])));
    const chamadasLista = acoesNfe.listarPainelNfe.mock.calls.length;
    fireEvent.click(within(d).getByRole('button', { name: /Consultar status/ }));
    await waitFor(() => expect(d.querySelector('[data-situacao="AUTORIZADA"]')).not.toBeNull());
    expect(d.querySelector('[data-situacao="NA_FILA_NOTAAS"]')).toBeNull();
    expect(acoesNfe.consultarStatusNfe).toHaveBeenCalledWith(DOC_ID);
    expect(acoesNfe.listarPainelNfe.mock.calls.length).toBeGreaterThan(chamadasLista);
    expect(avisosToast.success).toHaveBeenCalledWith('Status atualizado.');
  });

  it('31. consulta recusada: mensagem do servidor, nada muda', async () => {
    const d = await abreDetalhe([tentativa()]);
    acoesNfe.consultarStatusNfe.mockResolvedValue(falha('Não foi possível consultar o status agora. Tente novamente em instantes.', 'CONFERENCIA_EXTERNA_FALHOU'));
    fireEvent.click(within(d).getByRole('button', { name: /Consultar status/ }));
    await waitFor(() => expect(avisosToast.error).toHaveBeenCalledWith('Não foi possível consultar o status agora. Tente novamente em instantes.'));
    expect(d.querySelector('[data-situacao="NA_FILA_NOTAAS"]')).not.toBeNull();
    expect(acoesNfe.detalharNfe).toHaveBeenCalledTimes(1); // nada foi relido: nada mudou
  });

  it('28/29. histórico t3 → t2 → t1 e eventos como o servidor devolveu (sem duplicar)', async () => {
    const t = [
      autorizada({ id: 'd3', tentativa: 3 }),
      tentativa({ id: 'd2', tentativa: 2, status: 'error', situacao: 'ERRO_CONFIRMADO', motivo: 'Rejeição 225', acoes: acoes({ reenviar: { permitido: false, motivo: 'Já existe uma tentativa posterior para esta venda.' } }) }),
      tentativa({ id: 'd1', tentativa: 1, status: 'error', situacao: 'ERRO_CONFIRMADO', motivo: 'Payload inválido' }),
    ];
    const d = await abreDetalhe(t, {
      eventos: [
        { data: '2026-09-20T13:00:00.000Z', evento: 'NFE_EMISSAO_INICIADA', tentativa: 1, status: null, origem: null, autor: 'Teste' },
        { data: '2026-09-20T15:00:00.000Z', evento: 'NFE_STATUS_ATUALIZADO', tentativa: 3, status: 'issued', origem: 'webhook', autor: 'Notaas webhook' },
        { data: '2026-09-20T15:01:00.000Z', evento: 'NFE_CONFIGURACAO_VALIDADA', tentativa: 3, status: null, origem: 'webhook', autor: 'Notaas webhook' },
      ],
    });
    const hist = d.querySelector('[data-historico="tentativas"]') as HTMLElement;
    expect([...hist.querySelectorAll('[data-tentativa]')].map((e) => e.getAttribute('data-tentativa'))).toEqual(['3', '2', '1']);
    expect(within(hist).getByText('Rejeição 225')).toBeInTheDocument();
    expect(within(hist).getByText('Payload inválido')).toBeInTheDocument();
    const eventos = d.querySelector('[data-historico="eventos"]') as HTMLElement;
    expect(within(eventos).getAllByText(/Status atualizado/)).toHaveLength(1);
    expect(within(eventos).getByText(/Configuração fiscal validada/)).toBeInTheDocument();
    expect(within(d).queryByRole('button', { name: /Reenviar/ })).toBeNull();
  });

  it('32/33/36. HTML sem segredo, payload, snapshot, documento completo; sem cancelar', async () => {
    const d = await abreDetalhe([autorizada({ acoes: acoes({ arquivos: { permitido: true, motivo: null } }) })]);
    const html = document.body.innerHTML;
    for (const proibido of ['ntaas_', 'x-api-key', 'x-fiscal-secret', 'FISCAL_EDGE_SECRET', 'SERVICE_ROLE', 'postgres://', '"payload', 'payloadEnvio', 'snapshot', '11222333000181', '11.222.333/0001-81']) {
      expect(html).not.toContain(proibido);
    }
    expect(within(d).queryByRole('button', { name: /Cancelar NF-e|Inutilizar/i })).toBeNull();
  });
});

// ── Etapa 7. Cancelamento ───────────────────────────────────────────────────
describe('cancelamento', () => {
  const MOTIVO = 'Venda desfeita a pedido do cliente';
  const liberada = (extra: Partial<Parameters<typeof autorizada>[0]> = {}) => autorizada({
    prazoCancelamentoAte: '2026-09-21T15:01:02.000Z',
    acoes: acoes({ cancelar: { permitido: true, motivo: null } }),
    ...extra,
  });
  const abreDialogo = async () => {
    const d = await abreDetalhe([liberada()]);
    fireEvent.click(within(d).getByRole('button', { name: 'Cancelar NF-e' }));
    return screen.findByRole('dialog', { name: 'Cancelar NF-e' });
  };

  it('botão só quando o servidor libera; senão, o motivo aparece', async () => {
    const d = await abreDetalhe([autorizada({ acoes: acoes({ cancelar: { permitido: false, motivo: 'O prazo legal de cancelamento (24 horas após a autorização) já terminou.' } }) })]);
    expect(within(d).queryByRole('button', { name: 'Cancelar NF-e' })).toBeNull();
    expect(within(d).getByText(/prazo legal de cancelamento/)).toBeInTheDocument();
  });

  it('autorizada dentro do prazo: botão e prazo nos dados da NF-e', async () => {
    const d = await abreDetalhe([liberada()]);
    expect(within(d).getByRole('button', { name: 'Cancelar NF-e' })).toBeEnabled();
    expect(d.querySelector('[data-prazo-cancelamento]')).not.toBeNull();
  });

  it('etapa 1: motivo com menos de 15 caracteres não avança', async () => {
    const c = await abreDialogo();
    fireEvent.change(within(c).getByLabelText(/Motivo do cancelamento/), { target: { value: 'curto' } });
    fireEvent.click(within(c).getByRole('button', { name: 'Continuar' }));
    expect(within(c).getByText(/entre 15 e 255 caracteres/)).toBeInTheDocument();
    expect(acoesNfe.cancelarNfe).not.toHaveBeenCalled();
  });

  it('etapa 2: só libera com o número certo E a ciência; envia motivo e número', async () => {
    acoesNfe.cancelarNfe.mockResolvedValue(ok({ resultado: 'SOLICITADO', documento: {} }));
    const c = await abreDialogo();
    fireEvent.change(within(c).getByLabelText(/Motivo do cancelamento/), { target: { value: MOTIVO } });
    fireEvent.click(within(c).getByRole('button', { name: 'Continuar' }));
    const confirmar = within(c).getByRole('button', { name: /Cancelar NF-e definitivamente/ });
    expect(confirmar).toBeDisabled();
    fireEvent.change(within(c).getByLabelText(/digite o número da NF-e/), { target: { value: '41' } });
    fireEvent.click(within(c).getByRole('checkbox'));
    expect(confirmar).toBeDisabled();
    fireEvent.change(within(c).getByLabelText(/digite o número da NF-e/), { target: { value: '42' } });
    expect(confirmar).toBeEnabled();
    fireEvent.click(confirmar);
    await waitFor(() => expect(acoesNfe.cancelarNfe).toHaveBeenCalledWith(DOC_ID, MOTIVO, '42'));
    await waitFor(() => expect(avisosToast.success).toHaveBeenCalledWith(expect.stringMatching(/Cancelamento solicitado/)));
    expect(acoesNfe.cancelarNfe).toHaveBeenCalledTimes(1);
  });

  it('recusa do servidor aparece no diálogo; nada é dado como cancelado', async () => {
    acoesNfe.cancelarNfe.mockResolvedValue(falha('Prazo de cancelamento superior ao previsto na Legislação', 'CANCELAMENTO_RECUSADO'));
    const c = await abreDialogo();
    fireEvent.change(within(c).getByLabelText(/Motivo do cancelamento/), { target: { value: MOTIVO } });
    fireEvent.click(within(c).getByRole('button', { name: 'Continuar' }));
    fireEvent.change(within(c).getByLabelText(/digite o número da NF-e/), { target: { value: '42' } });
    fireEvent.click(within(c).getByRole('checkbox'));
    fireEvent.click(within(c).getByRole('button', { name: /Cancelar NF-e definitivamente/ }));
    expect(await within(c).findByText(/Prazo de cancelamento superior/)).toBeInTheDocument();
    expect(avisosToast.success).not.toHaveBeenCalled();
  });

  it('pedido em aberto: aviso "aguardando a SEFAZ"; cancelada: data do cancelamento', async () => {
    let d = await abreDetalhe([autorizada({ cancelamentoSolicitadoEm: '2026-09-20T16:00:00.000Z' })]);
    expect(within(d).getByText(/Cancelamento solicitado — aguardando a SEFAZ/)).toBeInTheDocument();
    cleanup();
    d = await abreDetalhe([autorizada({ status: 'cancelled', situacao: 'CANCELADA', canceladaEm: '2026-09-20T16:05:00.000Z' })]);
    expect(within(d).getByText(/^NF-e cancelada em/)).toBeInTheDocument();
    expect(d.querySelector('[data-cancelada-em]')).not.toBeNull();
  });
});

// ── 6E.6. DANFE e XML ────────────────────────────────────────────────────────
describe('DANFE e XML', () => {
  const liberado = () => autorizada({ acoes: acoes({ arquivos: { permitido: true, motivo: null } }) });
  const BOTOES = ['Visualizar DANFE', 'Imprimir DANFE', 'Baixar DANFE', 'Baixar XML'];
  let fetchFalso: ReturnType<typeof vi.fn>;
  const respostaPdf = () => new Response(new Blob(['%PDF-1.7']), {
    status: 200, headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="DANFE-${CHAVE}.pdf"` },
  });

  beforeEach(() => {
    fetchFalso = vi.fn();
    vi.stubGlobal('fetch', fetchFalso);
    URL.createObjectURL = vi.fn(() => 'blob:teste');
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('nota autorizada liberada pelo servidor: os quatro botões', async () => {
    const d = await abreDetalhe([liberado()]);
    for (const b of BOTOES) expect(within(d).getByRole('button', { name: b })).toBeEnabled();
  });

  it('sem liberação do servidor (ex.: não autorizada): nenhum botão, motivo explicado', async () => {
    const d = await abreDetalhe([tentativa()]);
    for (const b of BOTOES) expect(within(d).queryByRole('button', { name: b })).toBeNull();
    expect(within(d).getByText(/DANFE e XML só existem para NF-e autorizada ou cancelada/)).toBeInTheDocument();
  });

  it('cancelada: botões e aviso da marca CANCELADA', async () => {
    const d = await abreDetalhe([autorizada({ status: 'cancelled', situacao: 'CANCELADA', acoes: acoes({ arquivos: { permitido: true, motivo: null } }) })]);
    expect(within(d).getByRole('button', { name: 'Baixar DANFE' })).toBeInTheDocument();
    expect(within(d).getByText(/marca "NF-e CANCELADA"/)).toBeInTheDocument();
  });

  it('Baixar XML: pede SÓ à rota própria e relê o detalhe (o acesso entra nos eventos)', async () => {
    const d = await abreDetalhe([liberado()]);
    fetchFalso.mockResolvedValue(new Response(new Blob(['<nfeProc/>']), {
      status: 200, headers: { 'content-type': 'application/xml', 'content-disposition': `attachment; filename="${CHAVE}-procNFe.xml"` },
    }));
    const chamadasAntes = acoesNfe.detalharNfe.mock.calls.length;
    fireEvent.click(within(d).getByRole('button', { name: 'Baixar XML' }));
    await waitFor(() => expect(acoesNfe.detalharNfe.mock.calls.length).toBeGreaterThan(chamadasAntes));
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    expect(fetchFalso.mock.calls[0][0]).toBe(`/api/nfe/${DOC_ID}/xml?finalidade=baixar`);
    expect(avisosToast.error).not.toHaveBeenCalled();
  });

  it('recusa da rota (ex.: sem permissão) vira a mensagem do servidor; nada é aberto', async () => {
    const d = await abreDetalhe([liberado()]);
    fetchFalso.mockResolvedValue(Response.json({ error: 'Seu perfil não tem acesso à NF-e.' }, { status: 403 }));
    fireEvent.click(within(d).getByRole('button', { name: 'Baixar DANFE' }));
    await waitFor(() => expect(avisosToast.error).toHaveBeenCalledWith('Seu perfil não tem acesso à NF-e.'));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('Visualizar: abre a aba no clique e mostra o PDF nela; erro fecha a aba', async () => {
    const d = await abreDetalhe([liberado()]);
    const aba = { location: { href: '' }, close: vi.fn() };
    const abrir = vi.spyOn(window, 'open').mockReturnValue(aba as unknown as Window);
    fetchFalso.mockResolvedValueOnce(respostaPdf());
    fireEvent.click(within(d).getByRole('button', { name: 'Visualizar DANFE' }));
    await waitFor(() => expect(aba.location.href).toBe('blob:teste'));
    expect(fetchFalso.mock.calls[0][0]).toBe(`/api/nfe/${DOC_ID}/danfe?finalidade=visualizar`);

    fetchFalso.mockResolvedValueOnce(Response.json({ error: 'Falhou.' }, { status: 502 }));
    fireEvent.click(within(d).getByRole('button', { name: 'Visualizar DANFE' }));
    await waitFor(() => expect(aba.close).toHaveBeenCalled());
    expect(avisosToast.error).toHaveBeenCalledWith('Falhou.');
    abrir.mockRestore();
  });

  it('Visualizar com pop-up bloqueado: avisa e não busca nada', async () => {
    const d = await abreDetalhe([liberado()]);
    const abrir = vi.spyOn(window, 'open').mockReturnValue(null);
    fireEvent.click(within(d).getByRole('button', { name: 'Visualizar DANFE' }));
    expect(avisosToast.error).toHaveBeenCalledWith(expect.stringMatching(/bloqueou a nova aba/));
    expect(fetchFalso).not.toHaveBeenCalled();
    abrir.mockRestore();
  });

  it('enquanto gera, os botões ficam desabilitados (clique duplo não repete)', async () => {
    const d = await abreDetalhe([liberado()]);
    let libera!: (r: Response) => void;
    fetchFalso.mockReturnValue(new Promise<Response>((r) => { libera = r; }));
    fireEvent.click(within(d).getByRole('button', { name: 'Baixar DANFE' }));
    await waitFor(() => expect(within(d).getByRole('button', { name: /Baixar XML/ })).toBeDisabled());
    fireEvent.click(within(d).getByRole('button', { name: /Baixar DANFE/ }));
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    await act(async () => { libera(respostaPdf()); });
    await waitFor(() => expect(within(d).getByRole('button', { name: 'Baixar XML' })).toBeEnabled());
  });
});

// ── 21–24. Conciliação ───────────────────────────────────────────────────────
describe('conciliação', () => {
  const incerta = () => tentativa({ status: 'submitting', situacao: 'CONCILIACAO_NECESSARIA', envioIncerto: true, invoiceIdMascarado: null, acoes: acoes({ conciliar: { permitido: true, motivo: null } }) });
  async function abreConciliacao() {
    const d = await abreDetalhe([incerta()]);
    fireEvent.click(within(d).getByRole('button', { name: 'Conciliar NF-e' }));
    return screen.findByRole('dialog', { name: 'Conciliar NF-e' });
  }

  it('21/23/24. caso A: exige invoiceId e motivo; confirma antes; envia SÓ invoiceId + motivo', async () => {
    const c = await abreConciliacao();
    fireEvent.click(within(c).getByRole('radio', { name: /Localizei a NF-e na Notaas/ }));
    expect(within(c).queryByLabelText(/Status|Número|Série|Chave|Protocolo|cStat/i)).toBeNull();
    fireEvent.click(within(c).getByRole('button', { name: 'Continuar' }));
    expect(within(c).getByText('Informe o identificador da NF-e (invoiceId) encontrado na Notaas.')).toBeInTheDocument();
    fireEvent.change(within(c).getByLabelText(/Identificador da NF-e na Notaas/), { target: { value: '  inv-123456789  ' } });
    fireEvent.click(within(c).getByRole('button', { name: 'Continuar' }));
    expect(within(c).getByText('Informe o motivo/observação da conciliação.')).toBeInTheDocument();
    fireEvent.change(within(c).getByLabelText(/Motivo/), { target: { value: 'Achei no painel da Notaas' } });
    fireEvent.click(within(c).getByRole('button', { name: 'Continuar' }));
    expect(within(c).getByText('O sistema consultará a Notaas para validar se esta NF-e pertence a esta venda.')).toBeInTheDocument();
    expect(acoesNfe.conciliarNfe).not.toHaveBeenCalled();

    acoesNfe.conciliarNfe.mockResolvedValue(ok({ resultado: 'CONCILIADA', documento: {}, avisos: [] }));
    acoesNfe.detalharNfe.mockResolvedValue(ok(detalhe([autorizada()])));
    fireEvent.click(within(c).getByRole('button', { name: 'Consultar a Notaas e conciliar' }));
    await waitFor(() => expect(acoesNfe.conciliarNfe).toHaveBeenCalledTimes(1));
    expect(acoesNfe.conciliarNfe).toHaveBeenCalledWith(DOC_ID, { tipo: 'VINCULAR_INVOICE', invoiceId: 'inv-123456789' }, 'Achei no painel da Notaas');
    await waitFor(() => expect(avisosToast.success).toHaveBeenCalledWith('NF-e conciliada: os dados foram confirmados na Notaas.'));
  });

  it('22/24. caso B: exige confirmação explícita e motivo; não emite nada', async () => {
    const c = await abreConciliacao();
    fireEvent.click(within(c).getByRole('radio', { name: /Confirmei que a NF-e não existe/ }));
    expect(within(c).getByText('Use esta opção somente após confirmar no painel da Notaas que nenhuma NF-e foi criada para esta tentativa.')).toBeInTheDocument();
    fireEvent.change(within(c).getByLabelText(/Motivo/), { target: { value: 'Não há nota no painel' } });
    fireEvent.click(within(c).getByRole('button', { name: 'Continuar' }));
    expect(within(c).getByText('Confirme que verificou no painel da Notaas que nenhuma NF-e foi criada.')).toBeInTheDocument();
    fireEvent.click(within(c).getByRole('checkbox'));
    fireEvent.change(within(c).getByLabelText(/Motivo/), { target: { value: '   ' } });
    fireEvent.click(within(c).getByRole('button', { name: 'Continuar' }));
    expect(within(c).getByText('Informe o motivo/observação da conciliação.')).toBeInTheDocument();
    fireEvent.change(within(c).getByLabelText(/Motivo/), { target: { value: 'Não há nota no painel' } });
    fireEvent.click(within(c).getByRole('button', { name: 'Continuar' }));

    acoesNfe.conciliarNfe.mockResolvedValue(ok({ resultado: 'RESOLVIDA_SEM_NFE', documento: {}, avisos: [] }));
    acoesNfe.detalharNfe.mockResolvedValue(ok(detalhe([tentativa({ status: 'error', situacao: 'ERRO_CONFIRMADO', acoes: acoes({ reenviar: { permitido: true, motivo: null } }) })])));
    fireEvent.click(within(c).getByRole('button', { name: 'Confirmar que a NF-e não existe' }));
    await waitFor(() => expect(acoesNfe.conciliarNfe).toHaveBeenCalledWith(DOC_ID, { tipo: 'CONFIRMAR_INEXISTENTE' }, 'Não há nota no painel'));
    expect(acoesNfe.emitirNfeHomologacao).not.toHaveBeenCalled();
    expect(acoesNfe.reenviarNfeAposErro).not.toHaveBeenCalled();
    // reenvio aparece depois, como ação SEPARADA
    expect(await screen.findByRole('button', { name: 'Reenviar NF-e' })).toBeInTheDocument();
  });

  it('recusa do servidor (evidência insuficiente) aparece e nada é dado como conciliado', async () => {
    const c = await abreConciliacao();
    fireEvent.click(within(c).getByRole('radio', { name: /Localizei/ }));
    fireEvent.change(within(c).getByLabelText(/Identificador da NF-e na Notaas/), { target: { value: 'inv-errado-123' } });
    fireEvent.change(within(c).getByLabelText(/Motivo/), { target: { value: 'x' } });
    fireEvent.click(within(c).getByRole('button', { name: 'Continuar' }));
    acoesNfe.conciliarNfe.mockResolvedValue(falha('A nota informada não confere com este documento; nada foi gravado. (não conferiu: destinatario)', 'EVIDENCIA_INSUFICIENTE'));
    fireEvent.click(within(c).getByRole('button', { name: 'Consultar a Notaas e conciliar' }));
    expect(await within(c).findByText(/não confere com este documento/)).toBeInTheDocument();
    expect(avisosToast.success).not.toHaveBeenCalled();
  });
});

// ── 26–27. Reenvio ───────────────────────────────────────────────────────────
describe('reenvio após erro', () => {
  const comErro = () => tentativa({ status: 'error', situacao: 'ERRO_CONFIRMADO', motivo: 'Rejeição 225: Falha no Schema XML', acoes: acoes({ reenviar: { permitido: true, motivo: null } }) });

  it('26. prepara a venda de novo antes; mostra tentativa anterior e a nova; exige motivo', async () => {
    let conclui!: (v: unknown) => void;
    acoesNfe.prepararNfe.mockReturnValue(new Promise((r) => (conclui = r)));
    const d = await abreDetalhe([comErro()]);
    fireEvent.click(within(d).getByRole('button', { name: 'Reenviar NF-e' }));
    const r = await screen.findByRole('dialog', { name: 'Reenviar NF-e' });
    expect(acoesNfe.prepararNfe).toHaveBeenCalledWith(VENDA_ID);
    expect(within(r).getByRole('button', { name: 'Confirmar reenvio' })).toBeDisabled();
    expect(within(r).getByText(/será criada a tentativa 2/)).toBeInTheDocument();
    expect(within(r).getByText('Motivo do erro: Rejeição 225: Falha no Schema XML')).toBeInTheDocument();
    await act(async () => conclui(ok(previa({ avisos: AVISOS_REAIS }))));
    expect(within(r).getByText('Cliente sem CEP (opcional na NF-e).')).toBeInTheDocument();
    fireEvent.click(within(r).getByRole('button', { name: 'Confirmar reenvio' }));
    expect(await within(r).findByText('Informe o motivo do reenvio.')).toBeInTheDocument();
    expect(acoesNfe.reenviarNfeAposErro).not.toHaveBeenCalled();

    acoesNfe.reenviarNfeAposErro.mockResolvedValue(ok({ resultado: 'NOVA_TENTATIVA', anterior: {}, novaTentativa: { tentativa: 2 }, avisos: [] }));
    acoesNfe.detalharNfe.mockResolvedValue(ok(detalhe([tentativa({ id: 'd2', tentativa: 2 }), comErro()])));
    fireEvent.change(within(r).getByLabelText(/Motivo do reenvio/), { target: { value: 'NCM corrigido' } });
    fireEvent.click(within(r).getByRole('button', { name: 'Confirmar reenvio' }));
    // E5.1: a confirmação leva o payloadHash da prévia que foi mostrada
    await waitFor(() => expect(acoesNfe.reenviarNfeAposErro).toHaveBeenCalledWith(DOC_ID, 'NCM corrigido', 'a'.repeat(64), 'homologacao'));
    expect(acoesNfe.emitirNfeHomologacao).not.toHaveBeenCalled();
  });

  it('O/P. dados alterados: prévia descartada, mensagem amigável, nova preparação e nova confirmação com o hash novo', async () => {
    const H1 = '1'.repeat(64);
    const H2 = '2'.repeat(64);
    acoesNfe.prepararNfe.mockResolvedValueOnce(ok(previa({ payloadHash: H1 })));
    const d = await abreDetalhe([comErro()]);
    fireEvent.click(within(d).getByRole('button', { name: 'Reenviar NF-e' }));
    const r = await screen.findByRole('dialog', { name: 'Reenviar NF-e' });
    fireEvent.change(await within(r).findByLabelText(/Motivo do reenvio/), { target: { value: 'NCM corrigido' } });

    acoesNfe.reenviarNfeAposErro.mockResolvedValueOnce(falha('Os dados da venda foram alterados desde a última preparação. Revise a NF-e novamente antes de reenviar.', 'HASH_DIVERGENTE'));
    fireEvent.click(within(r).getByRole('button', { name: 'Confirmar reenvio' }));
    expect(await within(r).findByText('Os dados da venda foram alterados desde a última preparação.')).toBeInTheDocument();
    expect(acoesNfe.reenviarNfeAposErro).toHaveBeenLastCalledWith(DOC_ID, 'NCM corrigido', H1, 'homologacao');
    // a prévia vista não vale mais: sem resumo, sem motivo, sem como confirmar; nenhum código técnico na tela
    expect(r.querySelector('[data-previa]')).toBeNull();
    expect(within(r).queryByLabelText(/Motivo do reenvio/)).toBeNull();
    expect(within(r).getByRole('button', { name: 'Confirmar reenvio' })).toBeDisabled();
    expect(r.innerHTML).not.toMatch(/HASH_DIVERGENTE|HASH_MISMATCH|SHA256|payload/i);
    expect(acoesNfe.reenviarNfeAposErro).toHaveBeenCalledTimes(1);
    expect(acoesNfe.prepararNfe).toHaveBeenCalledTimes(1); // nada foi repreparado em silêncio

    // Revisar novamente: nova prévia (H2) com os dados atuais; exige nova confirmação
    acoesNfe.prepararNfe.mockResolvedValueOnce(ok(previa({ payloadHash: H2, avisos: AVISOS_REAIS })));
    fireEvent.click(within(r).getByRole('button', { name: 'Revisar novamente' }));
    expect(await within(r).findByText('Cliente sem CEP (opcional na NF-e).')).toBeInTheDocument();
    expect(acoesNfe.prepararNfe).toHaveBeenCalledTimes(2);
    const motivo = within(r).getByLabelText(/Motivo do reenvio/) as HTMLTextAreaElement;
    expect(motivo.value).toBe('');
    fireEvent.click(within(r).getByRole('button', { name: 'Confirmar reenvio' }));
    expect(await within(r).findByText('Informe o motivo do reenvio.')).toBeInTheDocument();
    expect(acoesNfe.reenviarNfeAposErro).toHaveBeenCalledTimes(1);

    acoesNfe.reenviarNfeAposErro.mockResolvedValueOnce(ok({ resultado: 'NOVA_TENTATIVA', anterior: {}, novaTentativa: { tentativa: 2 }, avisos: [] }));
    acoesNfe.detalharNfe.mockResolvedValue(ok(detalhe([tentativa({ id: 'd2', tentativa: 2 }), comErro()])));
    fireEvent.change(motivo, { target: { value: 'NCM corrigido e revisado' } });
    fireEvent.click(within(r).getByRole('button', { name: 'Confirmar reenvio' }));
    await waitFor(() => expect(acoesNfe.reenviarNfeAposErro).toHaveBeenLastCalledWith(DOC_ID, 'NCM corrigido e revisado', H2, 'homologacao'));
    expect(acoesNfe.reenviarNfeAposErro).toHaveBeenCalledTimes(2);
  });

  it('o navegador não calcula hash: só devolve o que a preparação trouxe', () => {
    const fonte = readFileSync(resolve(__dirname, '../../components/nfe/reenvio-dialogo.tsx'), 'utf8');
    expect(fonte).toContain('previa.payloadHash');
    expect(fonte).not.toMatch(/sha256|createHash|crypto\.subtle|jsonCanonico|hashPayload/i);
  });

  it('27. bloqueio novo na preparação atual impede o reenvio', async () => {
    acoesNfe.prepararNfe.mockResolvedValue(ok(previa({ bloqueios: [BLOQUEIOS_REAIS[0]], payloadHash: null })));
    const d = await abreDetalhe([comErro()]);
    fireEvent.click(within(d).getByRole('button', { name: 'Reenviar NF-e' }));
    const r = await screen.findByRole('dialog', { name: 'Reenviar NF-e' });
    expect(await within(r).findByText('Item 1: produto sem CFOP.')).toBeInTheDocument();
    const confirmar = within(r).getByRole('button', { name: 'Confirmar reenvio' });
    expect(confirmar).toBeDisabled();
    fireEvent.click(confirmar);
    expect(within(r).queryByLabelText(/Motivo do reenvio/)).toBeNull();
    expect(acoesNfe.reenviarNfeAposErro).not.toHaveBeenCalled();
  });
});

// ── Etapa 8. Entrega ao cliente por e-mail ──────────────────────────────────
describe('envio por e-mail', () => {
  const liberada = () => autorizada({ acoes: acoes({ enviarEmail: { permitido: true, motivo: null } }) });

  it('botão só quando o servidor libera; senão, o motivo aparece', async () => {
    const d = await abreDetalhe([autorizada({ acoes: acoes({ enviarEmail: { permitido: false, motivo: 'Envio de NF-e por e-mail não autorizado neste ambiente (trava NFE_EMAIL_AUTORIZADO).' } }) })]);
    expect(within(d).queryByRole('button', { name: 'Enviar por e-mail' })).toBeNull();
    expect(within(d).getByText(/trava NFE_EMAIL_AUTORIZADO/)).toBeInTheDocument();
  });

  it('e-mail do cadastro vem preenchido; inválido não envia; válido envia uma vez com o e-mail conferido', async () => {
    acoesNfe.enviarNfePorEmail.mockResolvedValue(ok({ resultado: 'ENVIADO', destinatario: 'novo@exemplo.com.br', copia: 'financeiro@tiinformatica.net', anexos: [] }));
    const d = await abreDetalhe([liberada()]);
    fireEvent.click(within(d).getByRole('button', { name: 'Enviar por e-mail' }));
    const c = await screen.findByRole('dialog', { name: 'Enviar NF-e por e-mail' });
    const campo = within(c).getByLabelText(/E-mail do cliente/) as HTMLInputElement;
    expect(campo.value).toBe('cliente@exemplo.com.br');
    expect(within(c).getByText('DANFE (PDF)')).toBeInTheDocument();
    fireEvent.change(campo, { target: { value: 'invalido' } });
    expect(within(c).getByRole('button', { name: /Enviar e-mail/ })).toBeDisabled();
    fireEvent.change(campo, { target: { value: 'novo@exemplo.com.br' } });
    fireEvent.click(within(c).getByRole('button', { name: /Enviar e-mail/ }));
    await waitFor(() => expect(acoesNfe.enviarNfePorEmail).toHaveBeenCalledWith(DOC_ID, 'novo@exemplo.com.br'));
    await waitFor(() => expect(avisosToast.success).toHaveBeenCalledWith(expect.stringMatching(/enviada para novo@exemplo.com.br/)));
    expect(acoesNfe.enviarNfePorEmail).toHaveBeenCalledTimes(1);
  });

  it('cliente sem e-mail no cadastro: aviso para informar; recusa do servidor aparece no diálogo', async () => {
    acoesNfe.enviarNfePorEmail.mockResolvedValue(falha('O servidor de e-mail recusou o envio (autenticacao): falhou', 'EMAIL_RECUSADO'));
    const d = await abreDetalhe([liberada()], { emailCliente: null });
    fireEvent.click(within(d).getByRole('button', { name: 'Enviar por e-mail' }));
    const c = await screen.findByRole('dialog', { name: 'Enviar NF-e por e-mail' });
    expect(c.querySelector('[data-aviso="sem-email"]')).not.toBeNull();
    fireEvent.change(within(c).getByLabelText(/E-mail do cliente/), { target: { value: 'a@b.com.br' } });
    fireEvent.click(within(c).getByRole('button', { name: /Enviar e-mail/ }));
    expect(await within(c).findByText(/recusou o envio/)).toBeInTheDocument();
  });

  it('histórico de envios no detalhe', async () => {
    const d = await abreDetalhe([liberada()], {
      envios: [{ id: 'e1', documentoId: DOC_ID, tipo: 'autorizacao', destinatario: 'cliente@exemplo.com.br', copia: 'financeiro@tiinformatica.net', status: 'enviado', anexos: [], resposta: null, criadoEm: '2026-11-10T12:00:00.000Z', concluidoEm: '2026-11-10T12:00:02.000Z' }],
    });
    const h = d.querySelector('[data-historico="envios"]')!;
    expect(h.textContent).toMatch(/Enviado · cliente@exemplo.com.br/);
    expect(h.textContent).toMatch(/Cópia oculta: financeiro@tiinformatica.net/);
  });
});

// ── Etiqueta de ambiente no título ──────────────────────────────────────────
describe('etiqueta de ambiente no título', () => {
  it('segue a configuração fiscal ativa: Produção ou Homologação', async () => {
    const { unmount } = await abrePagina(painel([], { configuracao: { ambiente: 'producao', validada: true, validadaEm: '2026-11-09T21:15:04.000Z' } }));
    const titulo = screen.getByRole('heading', { name: /NF-e/ }).parentElement!.parentElement!;
    expect(within(titulo).getByText('Produção')).toBeInTheDocument();
    expect(within(titulo).queryByText('Homologação')).toBeNull();
    unmount();
    await abrePagina(painel([], { configuracao: { ambiente: 'homologacao', validada: true, validadaEm: null } }));
    expect(screen.getAllByText('Homologação').length).toBeGreaterThan(0);
  });
});
