import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const emitirNfeActionMock = vi.fn();
const refreshMock = vi.fn();
const toastSuccessMock = vi.fn();
const toastErrorMock = vi.fn();

vi.mock('@/app/actions/notas-fiscais', () => ({
  emitirNfeAction: (...args: unknown[]) => emitirNfeActionMock(...args),
  cancelarNfeAction: vi.fn(),
  reemitirNfeAction: vi.fn(),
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

import { EmitirNfeButton } from '@/components/nfe/emitir-nfe-button';

beforeEach(() => {
  vi.clearAllMocks();
});

const RECUSA_LONGA =
  'CPF/CNPJ do destinatario invalido para emissao de NF-e — o cadastro do ' +
  'cliente esta com 11 digitos mas o regime tributario exige inscricao ' +
  'estadual. Corrija o cadastro no Base ERP antes de emitir novamente.';

/** Promessa que o teste controla, para inspecionar o estado "em voo". */
function deferido<T>() {
  let resolver!: (valor: T) => void;
  const promessa = new Promise<T>((r) => {
    resolver = r;
  });
  return { promessa, resolver };
}

function abrirConfirmacao() {
  render(<EmitirNfeButton vendaId="v-1" vendaNumero={42} />);
  fireEvent.click(screen.getByRole('button', { name: /emitir nf-e/i }));
  return screen.getByRole('button', { name: /confirmar emissão/i });
}

describe('EmitirNfeButton — confirmação de ação irreversível', () => {
  it('não emite nada só por clicar no botão da linha', () => {
    render(<EmitirNfeButton vendaId="v-1" vendaNumero={42} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /emitir nf-e/i }));

    // ASSERÇÃO QUE SUSTENTA O PESO: a emissão é irreversível — nota
    // autorizada só sai por cancelamento formal na SEFAZ. Ligar o gatilho
    // direto na action, sem passar pelo modal, quebra aqui.
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(emitirNfeActionMock).not.toHaveBeenCalled();
  });

  it('avisa que a emissão é irreversível antes de confirmar', () => {
    abrirConfirmacao();
    expect(screen.getByText(/irreversível/i)).toBeInTheDocument();
  });

  it('desistir fecha o modal sem emitir', () => {
    abrirConfirmacao();
    fireEvent.click(screen.getByRole('button', { name: /voltar/i }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // ASSERÇÃO QUE SUSTENTA O PESO: a saída pelo "Voltar" é a única forma
    // de o operador se arrepender; ela não pode disparar nada.
    expect(emitirNfeActionMock).not.toHaveBeenCalled();
  });

  it('emite a venda correta ao confirmar', async () => {
    emitirNfeActionMock.mockResolvedValue({ success: true, data: {} });
    const confirmar = abrirConfirmacao();

    fireEvent.click(confirmar);

    // ASSERÇÃO QUE SUSTENTA O PESO: emitir a venda errada é emitir um
    // documento fiscal indevido no CNPJ da empresa.
    await waitFor(() => expect(emitirNfeActionMock).toHaveBeenCalledWith('v-1'));
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(refreshMock).toHaveBeenCalled();
  });

  it('não afirma autorização da SEFAZ nem promete prazo', async () => {
    emitirNfeActionMock.mockResolvedValue({ success: true, data: {} });
    const confirmar = abrirConfirmacao();

    fireEvent.click(confirmar);
    await waitFor(() => expect(toastSuccessMock).toHaveBeenCalled());

    // ASSERÇÃO QUE SUSTENTA O PESO: HTTP 200 no pedido de emissão não é
    // autorização da SEFAZ (§12) — quem move o status é o webhook. Trocar o
    // texto para "NF-e autorizada" ou "em até X minutos" quebra aqui.
    const [titulo, opcoes] = toastSuccessMock.mock.calls[0];
    const texto = `${titulo} ${opcoes.description}`;
    expect(texto).not.toMatch(/autorizad/i);
    expect(texto).not.toMatch(/minuto|segundo|hora|instante/i);
  });
});

describe('EmitirNfeButton — guards de envio', () => {
  it('bloqueia o duplo clique enquanto a emissão está em voo', async () => {
    const { promessa, resolver } = deferido<{ success: boolean }>();
    emitirNfeActionMock.mockReturnValue(promessa);
    const confirmar = abrirConfirmacao();

    fireEvent.click(confirmar);
    await waitFor(() => expect(confirmar).toBeDisabled());

    // Operador impaciente: clica de novo antes da resposta chegar.
    fireEvent.click(confirmar);
    fireEvent.click(confirmar);

    // ASSERÇÃO QUE SUSTENTA O PESO: remover `disabled={enviando}` OU o
    // `if (enviando) return` de `confirmar` faz esta contagem passar de 1.
    // Duas emissões para a mesma venda são duas NF-e na SEFAZ, e a segunda
    // só sai por cancelamento formal.
    expect(emitirNfeActionMock).toHaveBeenCalledTimes(1);

    resolver({ success: true });
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
  });

  it('não deixa fechar o modal no meio do envio', async () => {
    const { promessa, resolver } = deferido<{ success: boolean }>();
    emitirNfeActionMock.mockReturnValue(promessa);
    const confirmar = abrirConfirmacao();

    fireEvent.click(confirmar);
    await waitFor(() => expect(confirmar).toBeDisabled());

    fireEvent.click(screen.getByRole('button', { name: /voltar/i }));

    // ASSERÇÃO QUE SUSTENTA O PESO: fechar no meio do envio esconderia do
    // operador o resultado de uma emissão que já saiu — ele não saberia se
    // a nota foi ou não para a fila.
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    resolver({ success: true });
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
  });
});

describe('EmitirNfeButton — recusa do Base ERP', () => {
  it('mostra o motivo da recusa na íntegra e mantém o modal aberto', async () => {
    emitirNfeActionMock.mockResolvedValue({
      success: false,
      error: RECUSA_LONGA,
    });
    const confirmar = abrirConfirmacao();

    fireEvent.click(confirmar);

    // ASSERÇÃO QUE SUSTENTA O PESO: a mensagem carrega o motivo da recusa e
    // é o que o operador usa para corrigir o cadastro. `findByText` com a
    // string COMPLETA quebra em qualquer truncate/line-clamp.
    expect(await screen.findByText(RECUSA_LONGA)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('NÃO redispara a emissão sozinho depois de uma falha', async () => {
    emitirNfeActionMock.mockResolvedValue({
      success: false,
      error: RECUSA_LONGA,
    });
    const confirmar = abrirConfirmacao();

    fireEvent.click(confirmar);
    await screen.findByText(RECUSA_LONGA);

    // ASSERÇÃO QUE SUSTENTA O PESO: a emissão pode ter sido aceita do lado
    // do Base ERP mesmo com falha local (C18). Retry automático aqui vira
    // NF-e duplicada. O retry é sempre ato explícito do operador.
    expect(emitirNfeActionMock).toHaveBeenCalledTimes(1);
    expect(refreshMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it('reabilita o botão para uma nova tentativa manual', async () => {
    emitirNfeActionMock.mockResolvedValue({
      success: false,
      error: RECUSA_LONGA,
    });
    const confirmar = abrirConfirmacao();

    fireEvent.click(confirmar);
    await screen.findByText(RECUSA_LONGA);

    // ASSERÇÃO QUE SUSTENTA O PESO: sem o `finally { setEnviando(false) }`
    // o operador ficaria preso num modal morto depois de corrigir o
    // cadastro noutra aba.
    expect(confirmar).toBeEnabled();

    emitirNfeActionMock.mockResolvedValue({ success: true, data: {} });
    fireEvent.click(confirmar);
    await waitFor(() => expect(emitirNfeActionMock).toHaveBeenCalledTimes(2));
  });
});

describe('EmitirNfeButton — variante compacta', () => {
  it('expõe nome acessível na versão ícone-only da linha de vendas', () => {
    render(<EmitirNfeButton vendaId="v-1" vendaNumero={7} compact />);
    // ASSERÇÃO QUE SUSTENTA O PESO: sem `aria-label` o botão da tabela de
    // vendas fica sem nome acessível (só um ícone), invisível para leitor
    // de tela e para navegação por teclado assistida.
    expect(
      screen.getByRole('button', { name: 'Emitir NF-e' }),
    ).toBeInTheDocument();
  });

  it('identifica a venda no modal para o operador conferir', () => {
    render(<EmitirNfeButton vendaId="v-1" vendaNumero={7} compact />);
    fireEvent.click(screen.getByRole('button', { name: 'Emitir NF-e' }));

    // ASSERÇÃO QUE SUSTENTA O PESO: numa tabela com muitas linhas, o modal
    // precisa dizer QUAL venda vai virar nota fiscal.
    expect(screen.getByText('Venda #0007')).toBeInTheDocument();
  });
});
