import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { NotaFiscalRow } from '@/components/nfe/types';

const cancelarNfeActionMock = vi.fn();
const reemitirNfeActionMock = vi.fn();
const refreshMock = vi.fn();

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
    success: vi.fn(),
    error: vi.fn(),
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
