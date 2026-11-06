// Código de barras CODE-128, subconjunto C (pares de dígitos), como o leiaute
// do DANFE exige para a chave de acesso (44 dígitos → 22 pares).
//
// Puro: devolve só as larguras (em módulos) de barras e espaços alternados,
// começando por barra. Quem desenha decide o tamanho do módulo.

/** Larguras barra/espaço de cada símbolo 0–106 (106 = parada, 13 módulos). */
const PADROES = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const INICIO_C = 105;
const PARADA = 106;

export class CodigoBarrasInvalido extends Error {}

/** Valores dos símbolos (início C, pares, verificador, parada). */
export function simbolosCode128C(digitos: string): number[] {
  if (!/^(\d{2})+$/.test(digitos)) throw new CodigoBarrasInvalido('CODE-128C exige quantidade par de dígitos');
  const pares = (digitos.match(/\d{2}/g) ?? []).map(Number);
  const soma = pares.reduce((s, v, i) => s + v * (i + 1), INICIO_C);
  return [INICIO_C, ...pares, soma % 103, PARADA];
}

/** Larguras alternadas (barra, espaço, barra…) em módulos, sem zona de silêncio. */
export function larguras128C(digitos: string): number[] {
  return simbolosCode128C(digitos).flatMap((s) => [...PADROES[s]].map(Number));
}

/** Para testes: cada padrão tem 11 módulos (a parada, 13). */
export const PADROES_128 = PADROES;
