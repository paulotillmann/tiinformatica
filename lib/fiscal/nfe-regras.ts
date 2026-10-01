// De onde vêm as decisões fiscais da operação (RegrasOperacaoNfe) usadas na
// preparação.
//
// Hoje de lugar nenhum: consumidor final, presença do comprador e tipo de PIX
// não existem em tabela alguma e ainda dependem de definição do contador. Por
// isso a função devolve `{}` e toda preparação bloqueia nesses três pontos.
// Quando a decisão chegar, ela entra aqui (ou numa coluna, com migration
// própria) — nunca como default escondido no motor da E2.

import type { RegrasOperacaoNfe } from './nfe-payload';

export function regrasOperacaoNfe(): RegrasOperacaoNfe {
  return {};
}
