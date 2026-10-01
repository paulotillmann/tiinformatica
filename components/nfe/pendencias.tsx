// Bloqueios e avisos da preparação, agrupados pela categoria que o servidor
// devolve. Bloqueio impede a emissão; aviso só informa. Nada é corrigido
// aqui: a correção é no cadastro (ou é decisão fiscal ainda pendente).

import { AlertOctagon, Info } from 'lucide-react';
import type { CategoriaOcorrencia, OcorrenciaVisao } from '@/lib/fiscal/nfe-painel';

const CATEGORIAS: Record<CategoriaOcorrencia, string> = {
  VENDA: 'Venda',
  CLIENTE: 'Cliente',
  PRODUTO: 'Produto',
  PAGAMENTO: 'Pagamento',
  OPERACAO_FISCAL: 'Operação fiscal',
  EMITENTE: 'Emitente / configuração fiscal',
  OUTROS: 'Outros',
};
const ORDEM: CategoriaOcorrencia[] = ['VENDA', 'CLIENTE', 'PRODUTO', 'PAGAMENTO', 'OPERACAO_FISCAL', 'EMITENTE', 'OUTROS'];

function agrupa(lista: OcorrenciaVisao[]) {
  return ORDEM.map((c) => ({ categoria: c, itens: lista.filter((o) => o.categoria === c) })).filter((g) => g.itens.length > 0);
}

export function ListaPendencias({ tipo, ocorrencias }: { tipo: 'bloqueio' | 'aviso'; ocorrencias: OcorrenciaVisao[] }) {
  if (ocorrencias.length === 0) return null;
  const bloqueio = tipo === 'bloqueio';
  const Icone = bloqueio ? AlertOctagon : Info;
  return (
    <section
      aria-labelledby={`titulo-${tipo}`}
      data-pendencias={tipo}
      className={bloqueio ? 'rounded-4 border border-danger/30 bg-danger-bg/60 p-4' : 'rounded-4 border border-warning/40 bg-warning-bg/60 p-4'}
    >
      <h4 id={`titulo-${tipo}`} className={`flex items-center gap-2 text-sm font-bold ${bloqueio ? 'text-danger' : 'text-warning'}`}>
        <Icone size={16} aria-hidden="true" />
        {bloqueio ? `Bloqueios (${ocorrencias.length}) — impedem a emissão` : `Avisos (${ocorrencias.length}) — não impedem a emissão`}
      </h4>
      <div className="mt-3 space-y-3">
        {agrupa(ocorrencias).map((g) => (
          <div key={g.categoria}>
            <p className="text-[11px] font-bold uppercase tracking-wider text-fg-muted">{CATEGORIAS[g.categoria]}</p>
            <ul className="mt-1 space-y-1">
              {g.itens.map((o, i) => (
                <li key={`${o.codigo}-${o.item ?? 'x'}-${i}`} className="flex gap-2 text-xs text-fg-primary">
                  <span aria-hidden="true" className={bloqueio ? 'text-danger' : 'text-warning'}>•</span>
                  <span>{o.mensagem}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
