// Formatação de exibição da tela /nfe. Só apresentação: nenhum valor é
// calculado ou decidido aqui.

export function moeda(valor: string | number | null | undefined): string {
  if (valor === null || valor === undefined || valor === '') return '—';
  const n = typeof valor === 'number' ? valor : Number(valor);
  return Number.isFinite(n) ? n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : '—';
}

export function dataHora(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function data(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('pt-BR');
}

/** Chave de acesso em blocos de 4 dígitos, para leitura. */
export function chaveEmBlocos(chave: string | null | undefined): string {
  return chave ? chave.replace(/(\d{4})(?=\d)/g, '$1 ') : '—';
}

export function numeroVenda(numero: number | null | undefined): string {
  return numero === null || numero === undefined ? 'Venda sem número' : `Venda nº ${numero}`;
}

/** Número/série da NF-e; ausente é "—" (o webhook de autorização não traz esses dados). */
export function numeroSerie(numero: number | null, serie: number | null): string {
  if (numero === null && serie === null) return '—';
  return `${numero ?? '—'} / ${serie ?? '—'}`;
}
