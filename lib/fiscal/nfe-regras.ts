// De onde vêm as decisões fiscais da operação (RegrasOperacaoNfe) usadas na
// preparação. Só entra aqui o que o contador definiu; o resto continua
// bloqueando.
//
// Definido pelo contador em 05/10/2026:
//   - presença do comprador: vendas feitas diretamente pela empresa são
//     presenciais (indPres 1, sem intermediador);
//   - consumidor final: NÃO é regra fixa; vem da finalidade da compra gravada
//     em cada venda (uso próprio = 1, revenda = 0), ver nfe-payload.ts.
// Ainda sem definição: tipo de PIX (17 dinâmico / 20 estático). Venda com PIX
// segue bloqueada (PAGAMENTO_PIX_INDEFINIDO).

import type { RegrasOperacaoNfe } from './nfe-payload';

export function regrasOperacaoNfe(): RegrasOperacaoNfe {
  return { presencaComprador: 1 };
}
