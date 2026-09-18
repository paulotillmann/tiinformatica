import { listarNotasAction } from '@/app/actions/notas-fiscais';
import { NfeTable } from '@/components/nfe/nfe-table';

/**
 * A lista de notas fiscais é lida do banco a cada request: um documento
 * fiscal prerenderizado no build seria um retrato congelado de um dado que
 * muda por webhook. `force-dynamic` mantém o Next fora do caminho.
 */
export const dynamic = 'force-dynamic';

/**
 * Server Component: busca as notas e entrega para o Client Component.
 *
 * Todo o shell visual (PageHeader, cards, busca, filtros, tabela) vive dentro
 * de `NfeTable` porque `PageHeader` é Client Component e recebe `icon={Receipt}`
 * — um componente não atravessa a fronteira RSC como prop serializável. Esta
 * página, portanto, só faz o que Server Component faz melhor: ler o dado.
 */
export default async function NfePage() {
  const resultado = await listarNotasAction();

  return (
    <NfeTable
      notas={resultado.data ?? []}
      erro={
        resultado.success
          ? null
          : (resultado.error ?? 'Não foi possível carregar as notas.')
      }
    />
  );
}
