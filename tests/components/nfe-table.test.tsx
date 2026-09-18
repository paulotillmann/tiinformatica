import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { NotaFiscalRow } from '@/components/nfe/types';

const cancelarNfeActionMock = vi.fn();
const reemitirNfeActionMock = vi.fn();
const refreshMock = vi.fn();
const toastSuccessMock = vi.fn();
const toastErrorMock = vi.fn();

vi.mock('@/app/actions/notas-fiscais', () => ({
  cancelarNfeAction: (...args: unknown[]) => cancelarNfeActionMock(...args),
  reemitirNfeAction: (...args: unknown[]) => reemitirNfeActionMock(...args),
  emitirNfeAction: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: refreshMock, push: vi.fn() }),
}));

vi.mock('@/lib/toast', () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccessMock(...args),
    error: (...args: unknown[]) => toastErrorMock(...args),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

import { NfeTable } from '@/components/nfe/nfe-table';

function nota(over: Partial<NotaFiscalRow> = {}): NotaFiscalRow {
  return {
    id: 'n1',
    codigo: 1,
    vendaNumero: 42,
    clienteNome: 'TechSul Soluções em TI Ltda',
    status: 'NFE_AUTHORIZED',
    numero: '000014280',
    serie: '1',
    chaveAcesso: '4'.repeat(44),
    protocolo: '143260098124991',
    valorTotal: '18450.00',
    danfeUrl: 'https://exemplo/danfe.pdf',
    xmlUrl: 'https://exemplo/nota.xml',
    erroMensagem: null,
    authorizedAt: new Date('2026-08-26T16:10:00Z'),
    createdAt: new Date('2026-08-26T15:00:00Z'),
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

const VAZIO =
  'Nenhuma nota emitida ainda. Emita a primeira a partir de uma venda aprovada.';

describe('NfeTable — estado vazio x estado de erro (C29)', () => {
  it('mostra o convite de primeira emissão quando não há nota alguma', () => {
    render(<NfeTable notas={[]} erro={null} />);
    expect(screen.getByText(VAZIO)).toBeInTheDocument();
  });

  it('não confunde falha de carregamento com lista vazia', () => {
    render(<NfeTable notas={[]} erro="Não foi possível carregar as notas." />);

    // O texto do estado vazio NÃO pode aparecer: dizer "nenhuma nota emitida"
    // quando na verdade a consulta falhou é uma mentira sobre o dado fiscal.
    expect(screen.queryByText(VAZIO)).not.toBeInTheDocument();
    expect(
      screen.getByText('Não foi possível carregar as notas.'),
    ).toBeInTheDocument();
  });

  it('oferece uma nova tentativa explícita do operador no estado de erro', () => {
    render(<NfeTable notas={[]} erro="Falha de rede." />);
    expect(
      screen.getByRole('button', { name: /tentar novamente/i }),
    ).toBeInTheDocument();
  });
});

describe('NfeTable — linhas', () => {
  it('mostra a mensagem de rejeição na íntegra, sem truncar', () => {
    const mensagem =
      'Rejeicao 209: IE do destinatario invalida para a UF informada — ' +
      'corrija o cadastro do cliente antes de reemitir a nota fiscal.';
    render(
      <NfeTable
        notas={[nota({ status: 'NFE_ERROR', erroMensagem: mensagem })]}
        erro={null}
      />,
    );
    expect(screen.getByText(mensagem)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /reemitir/i })).toBeInTheDocument();
  });

  it('avisa que o retorno da SEFAZ é aguardado, sem prometer prazo', () => {
    render(<NfeTable notas={[nota({ status: 'NFE_PROCESSING' })]} erro={null} />);
    expect(screen.getByText('Aguardando retorno da SEFAZ')).toBeInTheDocument();
    expect(screen.getByText('Processando na SEFAZ')).toBeInTheDocument();
  });

  it('não afirma que o cancelamento foi concluído', () => {
    render(
      <NfeTable notas={[nota({ status: 'NFE_CANCEL_REQUESTED' })]} erro={null} />,
    );
    expect(screen.getByText('Cancelamento enviado')).toBeInTheDocument();
    expect(screen.queryByText('Cancelada')).not.toBeInTheDocument();
  });

  it('libera DANFE, XML e cancelamento só na nota autorizada', () => {
    render(<NfeTable notas={[nota()]} erro={null} />);
    expect(screen.getByRole('link', { name: /danfe/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /xml/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /cancelar/i })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /reemitir/i }),
    ).not.toBeInTheDocument();
  });

  it('esconde DANFE e XML enquanto as URLs não chegaram', () => {
    render(
      <NfeTable notas={[nota({ danfeUrl: null, xmlUrl: null })]} erro={null} />,
    );
    expect(screen.queryByRole('link', { name: /danfe/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /xml/i })).not.toBeInTheDocument();
  });

  it('exibe a chave de acesso em blocos de 4', () => {
    render(<NfeTable notas={[nota()]} erro={null} />);
    expect(screen.getByText(/4444 4444 4444/)).toBeInTheDocument();
  });
});

// ── Interação ────────────────────────────────────────────────────────────────
//
// Os testes acima verificam apenas PRESENÇA de botão. Estes exercitam o
// caminho completo — clique, digitação, retorno da action — porque esta é a
// única interface de um fluxo fiscal irreversível e nada além destes testes
// impede uma regressão silenciosa nos guards.

/** Mensagem longa de propósito: o requisito é exibi-la SEM truncar. */
const REJEICAO_LONGA =
  'Rejeicao 539: duplicidade de NF-e com diferenca na chave de acesso — ' +
  'a serie 1 ja possui uma nota autorizada para este pedido. Verifique o ' +
  'numero sequencial configurado no Base ERP antes de tentar de novo.';

function abrirModalCancelamento() {
  render(<NfeTable notas={[nota()]} erro={null} />);
  fireEvent.click(screen.getByRole('button', { name: /^cancelar$/i }));
  return {
    motivo: screen.getByLabelText(/motivo do cancelamento/i),
    enviar: screen.getByRole('button', { name: /enviar cancelamento/i }),
  };
}

describe('NfeTable — modal de cancelamento (interação)', () => {
  it('abre o modal pelo clique, sem chamar a action', () => {
    abrirModalCancelamento();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // ASSERÇÃO QUE SUSTENTA O PESO: abrir o modal não pode cancelar nada.
    // Ligar o botão da linha direto na action quebra aqui.
    expect(cancelarNfeActionMock).not.toHaveBeenCalled();
  });

  it('mantém o envio bloqueado com motivo abaixo de 15 caracteres', () => {
    const { motivo, enviar } = abrirModalCancelamento();

    fireEvent.change(motivo, { target: { value: 'curto demais' } }); // 12
    // ASSERÇÃO QUE SUSTENTA O PESO: remover `disabled={!motivoValido…}`
    // quebra este expect. O mínimo de 15 é regra do backend (§19) e a UI
    // não pode deixar o operador esbarrar nela depois de já ter enviado.
    expect(enviar).toBeDisabled();

    fireEvent.click(enviar);
    expect(cancelarNfeActionMock).not.toHaveBeenCalled();
  });

  it('não conta espaços em branco para atingir o mínimo', () => {
    const { motivo, enviar } = abrirModalCancelamento();

    // 12 caracteres reais + espaços = 22 na string crua, 12 no trim.
    fireEvent.change(motivo, { target: { value: '     curto demais     ' } });
    // ASSERÇÃO QUE SUSTENTA O PESO: trocar `motivo.trim().length` por
    // `motivo.length` no cálculo do gate quebra aqui.
    expect(enviar).toBeDisabled();
  });

  it('envia o motivo já trimado quando o mínimo é atingido', async () => {
    cancelarNfeActionMock.mockResolvedValue({ success: true });
    const { motivo, enviar } = abrirModalCancelamento();

    fireEvent.change(motivo, {
      target: { value: '  Cliente desistiu da compra  ' },
    });
    expect(enviar).toBeEnabled();

    fireEvent.click(enviar);

    // ASSERÇÃO QUE SUSTENTA O PESO: o motivo vai para o documento fiscal e
    // não pode ser alterado depois. Remover o `.trim()` da chamada quebra
    // aqui, porque a string crua tem espaços nas pontas.
    await waitFor(() =>
      expect(cancelarNfeActionMock).toHaveBeenCalledWith(
        'n1',
        'Cliente desistiu da compra',
      ),
    );
  });

  it('fecha o modal e avisa que o cancelamento foi ENVIADO, não concluído', async () => {
    cancelarNfeActionMock.mockResolvedValue({ success: true });
    const { motivo, enviar } = abrirModalCancelamento();

    fireEvent.change(motivo, {
      target: { value: 'Pedido cancelado pelo cliente' },
    });
    fireEvent.click(enviar);

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );

    // ASSERÇÃO QUE SUSTENTA O PESO: o webhook não fecha
    // NFE_CANCEL_REQUESTED hoje (Tarefa 9). Um texto de sucesso que afirme
    // "nota cancelada" seria mentira; este expect trava o "enviado".
    const [titulo, opcoes] = toastSuccessMock.mock.calls[0];
    expect(String(titulo)).toMatch(/enviado/i);
    expect(String(opcoes.description)).not.toMatch(/\bcancelada\b/i);
    expect(refreshMock).toHaveBeenCalled();
  });

  it('mostra a recusa na íntegra e NÃO reenvia sozinho', async () => {
    cancelarNfeActionMock.mockResolvedValue({
      success: false,
      error: REJEICAO_LONGA,
    });
    const { motivo, enviar } = abrirModalCancelamento();

    fireEvent.change(motivo, {
      target: { value: 'Erro de digitacao no pedido' },
    });
    fireEvent.click(enviar);

    // A mensagem inteira, sem corte, dentro do modal que continua aberto.
    expect(await screen.findByText(REJEICAO_LONGA)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // ASSERÇÃO QUE SUSTENTA O PESO: um `cancelarNfeAction` aceito lá fora
    // cuja gravação local falhou deixa a nota em estado ambíguo (C25/C27).
    // Qualquer retry automático aqui manda um segundo cancelamento ao Base
    // ERP sem o operador saber. Exatamente uma chamada por clique.
    expect(cancelarNfeActionMock).toHaveBeenCalledTimes(1);
  });
});

describe('NfeTable — reemissão (interação)', () => {
  const notaRejeitada = () =>
    nota({ status: 'NFE_ERROR', erroMensagem: 'Rejeicao 209 original.' });

  it('chama a action com o id da nota ao clicar em Reemitir', async () => {
    reemitirNfeActionMock.mockResolvedValue({ success: true });
    render(<NfeTable notas={[notaRejeitada()]} erro={null} />);

    fireEvent.click(screen.getByRole('button', { name: /reemitir/i }));

    // ASSERÇÃO QUE SUSTENTA O PESO: reemitir a nota errada é emitir um
    // documento fiscal indevido.
    await waitFor(() =>
      expect(reemitirNfeActionMock).toHaveBeenCalledWith('n1'),
    );
    expect(refreshMock).toHaveBeenCalled();
  });

  it('não afirma autorização depois de uma reemissão aceita', async () => {
    reemitirNfeActionMock.mockResolvedValue({ success: true });
    render(<NfeTable notas={[notaRejeitada()]} erro={null} />);

    fireEvent.click(screen.getByRole('button', { name: /reemitir/i }));
    await waitFor(() => expect(toastSuccessMock).toHaveBeenCalled());

    // ASSERÇÃO QUE SUSTENTA O PESO: HTTP 200 não é autorização da SEFAZ.
    const [titulo, opcoes] = toastSuccessMock.mock.calls[0];
    expect(`${titulo} ${opcoes.description}`).not.toMatch(/autorizad/i);
  });

  it('deixa o motivo da recusa VISÍVEL na tela, não só num toast que some', async () => {
    reemitirNfeActionMock.mockResolvedValue({
      success: false,
      error: REJEICAO_LONGA,
    });
    render(<NfeTable notas={[notaRejeitada()]} erro={null} />);

    fireEvent.click(screen.getByRole('button', { name: /reemitir/i }));

    // ASSERÇÃO QUE SUSTENTA O PESO: um toast de 4s que leva embora o motivo
    // da rejeição é truncamento pelo tempo. A mensagem precisa estar no DOM
    // da tela, onde o operador possa lê-la enquanto corrige o cadastro.
    // Devolver isto para `toast.error` sozinho quebra aqui.
    expect(await screen.findByText(REJEICAO_LONGA)).toBeInTheDocument();

    // e a rejeição original da SEFAZ continua visível ao lado dela
    expect(screen.getByText('Rejeicao 209 original.')).toBeInTheDocument();
  });

  it('não redispara a reemissão sozinha em caso de falha', async () => {
    reemitirNfeActionMock.mockResolvedValue({
      success: false,
      error: REJEICAO_LONGA,
    });
    render(<NfeTable notas={[notaRejeitada()]} erro={null} />);

    fireEvent.click(screen.getByRole('button', { name: /reemitir/i }));
    await screen.findByText(REJEICAO_LONGA);

    // ASSERÇÃO QUE SUSTENTA O PESO: mesma razão do cancelamento — um
    // `reemitirNfe` aceito pelo Base ERP com gravação local falha (C27) não
    // pode virar segunda emissão automática.
    expect(reemitirNfeActionMock).toHaveBeenCalledTimes(1);
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it('mostra a falha da reemissão mesmo quando a nota não tem erroMensagem', async () => {
    reemitirNfeActionMock.mockResolvedValue({
      success: false,
      error: 'Base ERP indisponível (HTTP 503).',
    });
    render(
      <NfeTable
        notas={[nota({ status: 'NFE_ERROR', erroMensagem: null })]}
        erro={null}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /reemitir/i }));

    // ASSERÇÃO QUE SUSTENTA O PESO: se o painel de falha só existisse
    // pendurado no `erroMensagem` da nota, este caso perderia a mensagem.
    expect(
      await screen.findByText('Base ERP indisponível (HTTP 503).'),
    ).toBeInTheDocument();
  });
});

// ── Várias notas ao mesmo tempo ──────────────────────────────────────────────
//
// Toda a bateria acima usa array de UMA nota, o que torna invisível qualquer
// defeito de estado compartilhado entre linhas. A tela real lista dezenas de
// notas e é normal haver mais de uma rejeitada ao mesmo tempo. Estes testes
// existem para fechar essa classe inteira, não só o caso que a originou.

const FALHA_A =
  'Rejeicao 610: valor do ICMS destacado nao confere com a base de calculo ' +
  'informada no item 3 do pedido. Revise a tributacao do produto.';
const FALHA_B = 'Base ERP indisponível (HTTP 503).';

function duasRejeitadas() {
  return [
    nota({
      id: 'n1',
      codigo: 1,
      numero: '000000001',
      erroMensagem: 'Rejeicao A original.',
      status: 'NFE_ERROR',
    }),
    nota({
      id: 'n2',
      codigo: 2,
      numero: '000000002',
      erroMensagem: 'Rejeicao B original.',
      status: 'NFE_ERROR',
    }),
  ];
}

describe('NfeTable — falhas de reemissão em notas diferentes não se atropelam', () => {
  it('mexer na nota B não apaga o motivo de rejeição exibido na nota A', async () => {
    reemitirNfeActionMock
      .mockResolvedValueOnce({ success: false, error: FALHA_A })
      .mockResolvedValueOnce({ success: true });

    render(<NfeTable notas={duasRejeitadas()} erro={null} />);
    const botoes = screen.getAllByRole('button', { name: /reemitir/i });

    fireEvent.click(botoes[0]);
    expect(await screen.findByText(FALHA_A)).toBeInTheDocument();

    // O operador vai cuidar de outra nota, sem ter fechado nem tentado A de novo.
    fireEvent.click(botoes[1]);
    await waitFor(() =>
      expect(reemitirNfeActionMock).toHaveBeenCalledTimes(2),
    );
    expect(reemitirNfeActionMock).toHaveBeenLastCalledWith('n2');

    // ASSERÇÃO QUE SUSTENTA O PESO: com `erroReemissao` como slot único e
    // `setErroReemissao(null)` incondicional, o painel de A some aqui. É
    // exatamente o motivo de rejeição que o painel persistente existe para
    // preservar — e sumiria por uma ação numa nota alheia.
    expect(screen.getByText(FALHA_A)).toBeInTheDocument();
  });

  it('mostra as duas falhas ao mesmo tempo, cada uma na sua linha', async () => {
    reemitirNfeActionMock
      .mockResolvedValueOnce({ success: false, error: FALHA_A })
      .mockResolvedValueOnce({ success: false, error: FALHA_B });

    render(<NfeTable notas={duasRejeitadas()} erro={null} />);
    const botoes = screen.getAllByRole('button', { name: /reemitir/i });

    fireEvent.click(botoes[0]);
    await screen.findByText(FALHA_A);
    fireEvent.click(botoes[1]);
    await screen.findByText(FALHA_B);

    // ASSERÇÃO QUE SUSTENTA O PESO: um slot único só consegue exibir uma das
    // duas. Duas notas rejeitadas ao mesmo tempo é situação corriqueira.
    expect(screen.getByText(FALHA_A)).toBeInTheDocument();
    expect(screen.getByText(FALHA_B)).toBeInTheDocument();
  });

  it('fechar o aviso de uma nota não fecha o da outra', async () => {
    reemitirNfeActionMock
      .mockResolvedValueOnce({ success: false, error: FALHA_A })
      .mockResolvedValueOnce({ success: false, error: FALHA_B });

    render(<NfeTable notas={duasRejeitadas()} erro={null} />);
    const botoes = screen.getAllByRole('button', { name: /reemitir/i });

    fireEvent.click(botoes[0]);
    await screen.findByText(FALHA_A);
    fireEvent.click(botoes[1]);
    await screen.findByText(FALHA_B);

    const fechar = screen.getAllByRole('button', {
      name: /fechar aviso de falha na reemissão/i,
    });
    expect(fechar).toHaveLength(2);
    fireEvent.click(fechar[0]);

    // ASSERÇÃO QUE SUSTENTA O PESO: dispensar tem que ser por nota. O `X` de
    // A limpando o aviso de B seria o mesmo defeito por outra porta.
    expect(screen.queryByText(FALHA_A)).not.toBeInTheDocument();
    expect(screen.getByText(FALHA_B)).toBeInTheDocument();
  });

  it('tentar de novo limpa só o aviso da própria nota', async () => {
    reemitirNfeActionMock
      .mockResolvedValueOnce({ success: false, error: FALHA_A })
      .mockResolvedValueOnce({ success: false, error: FALHA_B })
      .mockResolvedValueOnce({ success: true });

    render(<NfeTable notas={duasRejeitadas()} erro={null} />);
    const botoes = screen.getAllByRole('button', { name: /reemitir/i });

    fireEvent.click(botoes[0]);
    await screen.findByText(FALHA_A);
    fireEvent.click(botoes[1]);
    await screen.findByText(FALHA_B);

    // Terceira tentativa: A de novo, agora aceita.
    fireEvent.click(botoes[0]);
    await waitFor(() =>
      expect(screen.queryByText(FALHA_A)).not.toBeInTheDocument(),
    );

    // ASSERÇÃO QUE SUSTENTA O PESO: é a promessa literal da docstring —
    // "some só quando o operador fecha ou tenta DE NOVO". O aviso de B não
    // foi fechado nem retentado, então continua.
    expect(screen.getByText(FALHA_B)).toBeInTheDocument();
  });

  it('a rejeição original de cada nota continua na sua própria linha', async () => {
    reemitirNfeActionMock.mockResolvedValueOnce({
      success: false,
      error: FALHA_A,
    });

    render(<NfeTable notas={duasRejeitadas()} erro={null} />);
    fireEvent.click(screen.getAllByRole('button', { name: /reemitir/i })[0]);
    await screen.findByText(FALHA_A);

    // ASSERÇÃO QUE SUSTENTA O PESO: o painel novo não pode canibalizar nem
    // duplicar o `erroMensagem` gravado na nota — são dois fatos distintos
    // (o que a SEFAZ recusou antes, e o que falhou na tentativa de agora).
    expect(screen.getByText('Rejeicao A original.')).toBeInTheDocument();
    expect(screen.getByText('Rejeicao B original.')).toBeInTheDocument();
  });
});

// ── Reemissões simultâneas ───────────────────────────────────────────────────
//
// O estado de "em voo" também precisa ser por nota. Com um slot único, a
// reemissão de B reabilita o botão de A enquanto a requisição de A ainda está
// no ar — e um segundo clique em A manda um segundo `reemitirNfe` ao Base ERP
// para a MESMA nota, antes de a primeira escrita local ter acontecido.
//
// A Tarefa 7 aceitou essa janela de requisição duplicada como risco residual
// (C27) na premissa de que ela exige duas falhas em sequência. Uma lacuna de
// UI que a torne alcançável por clique comum destrói essa premissa, e a
// Tarefa 9 ainda não respondeu se o Base ERP trata `invoiceReissue` repetido
// como inofensivo.

/** Promessa controlada pelo teste, para inspecionar o estado "em voo". */
function deferido<T>() {
  let resolver!: (valor: T) => void;
  const promessa = new Promise<T>((r) => {
    resolver = r;
  });
  return { promessa, resolver };
}

describe('NfeTable — reemissões simultâneas não se desbloqueiam', () => {
  /** Uma promessa pendente por notaId, resolvida quando o teste mandar. */
  function pendentePorNota() {
    const mapa: Record<
      string,
      ReturnType<typeof deferido<{ success: boolean; error?: string }>>
    > = {};
    reemitirNfeActionMock.mockImplementation((id: string) => {
      mapa[id] ??= deferido<{ success: boolean; error?: string }>();
      return mapa[id].promessa;
    });
    return mapa;
  }

  const chamadasPara = (id: string) =>
    reemitirNfeActionMock.mock.calls.filter((c) => c[0] === id);

  it('disparar a reemissão de B não reabilita o botão de A em voo', async () => {
    const pendentes = pendentePorNota();
    render(<NfeTable notas={duasRejeitadas()} erro={null} />);
    const botoes = screen.getAllByRole('button', { name: /reemitir/i });

    fireEvent.click(botoes[0]);
    await waitFor(() => expect(botoes[0]).toBeDisabled());

    // Operador vai cuidar de outra nota enquanto A ainda está no ar.
    fireEvent.click(botoes[1]);
    await waitFor(() => expect(botoes[1]).toBeDisabled());

    // ASSERÇÃO QUE SUSTENTA O PESO: com `reemitindoId` como slot único,
    // `setReemitindoId('n2')` reabilita o botão de A aqui.
    expect(botoes[0]).toBeDisabled();

    // E o bloqueio tem que segurar de verdade: clicar em A de novo não pode
    // virar uma segunda requisição de reemissão para a MESMA nota.
    fireEvent.click(botoes[0]);
    expect(chamadasPara('n1')).toHaveLength(1);

    pendentes.n1.resolver({ success: true });
    pendentes.n2.resolver({ success: true });
    await waitFor(() => expect(botoes[0]).toBeEnabled());
  });

  it('a conclusão de B não reabilita o botão de A que ainda está em voo', async () => {
    const pendentes = pendentePorNota();
    render(<NfeTable notas={duasRejeitadas()} erro={null} />);
    const botoes = screen.getAllByRole('button', { name: /reemitir/i });

    fireEvent.click(botoes[0]);
    fireEvent.click(botoes[1]);
    await waitFor(() => expect(botoes[1]).toBeDisabled());

    // B termina primeiro; A continua no ar.
    pendentes.n2.resolver({ success: true });
    await waitFor(() => expect(botoes[1]).toBeEnabled());

    // ASSERÇÃO QUE SUSTENTA O PESO: com slot único, o `finally` de B faz
    // `setReemitindoId(null)` e libera o botão de A junto — mesmo defeito,
    // pela porta da conclusão em vez da do disparo.
    expect(botoes[0]).toBeDisabled();
    fireEvent.click(botoes[0]);
    expect(chamadasPara('n1')).toHaveLength(1);

    pendentes.n1.resolver({ success: true });
    await waitFor(() => expect(botoes[0]).toBeEnabled());
  });

  it('libera o botão da nota depois que a própria reemissão termina', async () => {
    const pendentes = pendentePorNota();
    render(<NfeTable notas={duasRejeitadas()} erro={null} />);
    const botoes = screen.getAllByRole('button', { name: /reemitir/i });

    fireEvent.click(botoes[0]);
    await waitFor(() => expect(botoes[0]).toBeDisabled());

    pendentes.n1.resolver({ success: false, error: FALHA_A });

    // ASSERÇÃO QUE SUSTENTA O PESO: sem a remoção da própria chave no
    // `finally`, o operador ficaria com o botão morto para sempre depois de
    // uma recusa — justamente quando precisa tentar de novo.
    await waitFor(() => expect(botoes[0]).toBeEnabled());
    expect(await screen.findByText(FALHA_A)).toBeInTheDocument();
  });
});

// ── I-3: defesa em profundidade na renderização ──────────────────────────────
// A validação principal está na extração do webhook (webhook-handler.ts), mas
// notas já gravadas antes desta onda podem ter uma URL suja persistida. Estes
// testes olham o `href` REAL do DOM — verificar só que o link aparece passaria
// com o bug intacto.
describe('NfeTable — URLs de DANFE/XML não confiáveis (I-3)', () => {
  it('não renderiza href javascript: para DANFE nem para XML', () => {
    render(
      <NfeTable
        notas={[
          nota({
            danfeUrl: 'javascript:alert(1)',
            xmlUrl: 'javascript:alert(2)',
          }),
        ]}
        erro={null}
      />,
    );

    const links = screen.queryAllByRole('link', { name: /danfe|xml/i });
    for (const link of links) {
      expect(link.getAttribute('href') ?? '').not.toMatch(/^javascript:/i);
    }
    expect(screen.queryByRole('link', { name: /danfe/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /^xml$/i })).toBeNull();
  });

  it('continua renderizando os links quando as URLs são https', () => {
    render(<NfeTable notas={[nota()]} erro={null} />);

    expect(
      screen.getByRole('link', { name: /danfe/i }).getAttribute('href'),
    ).toBe('https://exemplo/danfe.pdf');
    expect(
      screen.getByRole('link', { name: /^xml$/i }).getAttribute('href'),
    ).toBe('https://exemplo/nota.xml');
  });

  it('não conta uma nota com XML inválido como XML disponível no download em lote', () => {
    render(
      <NfeTable
        notas={[nota({ id: 'n9', xmlUrl: 'javascript:alert(3)' })]}
        erro={null}
      />,
    );

    // O botão de lote só existe/habilita quando há XML utilizável — uma URL
    // que nunca pode ser baixada não é XML disponível.
    const botao = screen.queryByRole('button', { name: /baixar xmls em lote/i });
    if (botao) expect(botao).toBeDisabled();
  });
});
