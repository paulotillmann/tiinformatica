// Aritmética monetária da NF-e em inteiros (centavos e milésimos de unidade).
//
// Os valores chegam do banco como texto de `numeric` ("1480.00", "2.000").
// Nada aqui passa por float até o último passo (montar o número do payload),
// para que soma, rateio e conferência de totais sejam exatos.

/** Texto decimal → inteiro escalado (casas = 2 → centavos). null se inválido ou com casas demais. */
export function paraInteiro(valor: string | number | null | undefined, casas: number): number | null {
  if (valor === null || valor === undefined) return null;
  const texto = String(valor).trim();
  const m = /^(-)?(\d+)(?:\.(\d+))?$/.exec(texto);
  if (!m) return null;
  const [, sinal, inteira, fracao = ''] = m;
  // "1.500" com casas = 2: zeros à direita além da escala não mudam o valor
  const fracaoAjustada = fracao.replace(/0+$/, '');
  if (fracaoAjustada.length > casas) return null;
  const n = Number(inteira) * 10 ** casas + Number(fracaoAjustada.padEnd(casas, '0') || '0');
  if (!Number.isSafeInteger(n)) return null;
  return sinal ? -n : n;
}

export const centavos = (v: string | number | null | undefined) => paraInteiro(v, 2);
export const milesimos = (v: string | number | null | undefined) => paraInteiro(v, 3);

/** Centavos → texto com 2 casas ("148000" → "1480.00"), para o snapshot. */
export function textoCentavos(c: number): string {
  const sinal = c < 0 ? '-' : '';
  const abs = Math.abs(c);
  return `${sinal}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Milésimos → texto com 3 casas ("2000" → "2.000"), para o snapshot. */
export function textoMilesimos(m: number): string {
  return `${Math.floor(m / 1000)}.${String(m % 1000).padStart(3, '0')}`;
}

/** Centavos → número em reais para o payload (148000 → 1480, 12345 → 123.45). */
export const reais = (c: number) => c / 100;

/** Milésimos → número de unidades para o payload (2500 → 2.5). */
export const unidades = (m: number) => m / 1000;

/**
 * Valor bruto do item (vProd) = quantidade × valor unitário, arredondado
 * para centavos pela metade para cima. Inteiros positivos:
 * milésimos × centavos / 1000.
 */
export function valorBrutoCentavos(quantidadeMilesimos: number, unitarioCentavos: number): number {
  const produto = BigInt(quantidadeMilesimos) * BigInt(unitarioCentavos);
  return Number((produto + 500n) / 1000n);
}

/**
 * Rateio proporcional de `total` (centavos) pelas `bases` (centavos).
 *
 * Cada parcela é o piso de total × base / soma(bases); a sobra de centavos
 * do arredondamento vai inteira para o ÚLTIMO item elegível (base > 0). A
 * soma das parcelas é sempre exatamente `total`, e a mesma entrada dá sempre
 * a mesma saída (a ordem das bases é a ordem dos itens).
 *
 * Itens com base 0 recebem 0. Sem nenhuma base positiva, só total 0 é
 * rateável — o chamador trata esse caso como bloqueio.
 */
export function ratear(total: number, bases: readonly number[]): number[] | null {
  if (!Number.isSafeInteger(total) || total < 0) return null;
  if (bases.some((b) => !Number.isSafeInteger(b) || b < 0)) return null;
  const partes = bases.map(() => 0);
  if (total === 0) return partes;

  const soma = bases.reduce((a, b) => a + b, 0);
  const ultimo = bases.reduce((idx, b, i) => (b > 0 ? i : idx), -1);
  if (soma === 0 || ultimo < 0) return null;

  let distribuido = 0;
  bases.forEach((b, i) => {
    partes[i] = Number((BigInt(total) * BigInt(b)) / BigInt(soma));
    distribuido += partes[i];
  });
  partes[ultimo] += total - distribuido;
  return partes;
}
