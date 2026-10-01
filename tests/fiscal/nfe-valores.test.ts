import { describe, it, expect } from 'vitest';
import {
  centavos,
  milesimos,
  paraInteiro,
  ratear,
  reais,
  textoCentavos,
  valorBrutoCentavos,
} from '@/lib/fiscal/nfe-valores';

describe('conversão exata de numeric', () => {
  it('lê texto do banco sem float', () => {
    expect(centavos('1480.00')).toBe(148000);
    expect(centavos('0.10')).toBe(10);
    expect(centavos('7')).toBe(700);
    expect(milesimos('2.000')).toBe(2000);
    expect(milesimos('0.333')).toBe(333);
  });

  it('zeros além da escala são aceitos; casas significativas a mais não', () => {
    expect(paraInteiro('1.500', 2)).toBe(150);
    expect(centavos('0.005')).toBeNull();
    expect(milesimos('1.0001')).toBeNull();
  });

  it('recusa texto que não é número', () => {
    for (const v of ['', 'abc', '1,50', '1.2.3', ' ', null, undefined]) expect(centavos(v)).toBeNull();
  });

  it('volta para texto e para reais sem perda', () => {
    expect(textoCentavos(148000)).toBe('1480.00');
    expect(textoCentavos(5)).toBe('0.05');
    expect(reais(12345)).toBe(123.45);
    expect(0.1 + 0.2).not.toBe(0.3); // o motivo de tudo isso
    expect(reais(centavos('0.10')! + centavos('0.20')!)).toBe(0.3);
  });
});

describe('14. valor bruto = quantidade × unitário', () => {
  it('arredonda para centavos pela metade para cima', () => {
    expect(valorBrutoCentavos(3000, 3333)).toBe(9999); // 3 × 33,33
    expect(valorBrutoCentavos(2000, 60000)).toBe(120000); // 2 × 600,00
    expect(valorBrutoCentavos(1500, 99)).toBe(149); // 1,5 × 0,99 = 1,485 → 1,49
    expect(valorBrutoCentavos(333, 1000)).toBe(333); // 0,333 × 10,00
    expect(valorBrutoCentavos(1, 1)).toBe(0); // 0,001 × 0,01
  });
});

describe('16/17. rateio proporcional', () => {
  const soma = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

  it('divide exatamente quando a conta fecha', () => {
    expect(ratear(1000, [30000, 70000])).toEqual([300, 700]);
  });

  it('sobra de centavos vai inteira para o último item elegível', () => {
    expect(ratear(100, [1000, 1000, 1000])).toEqual([33, 33, 34]);
    expect(ratear(10, [500, 500, 0])).toEqual([5, 5, 0]);
    expect(ratear(1, [300, 300, 0])).toEqual([0, 1, 0]);
  });

  it('a soma é sempre exatamente o total', () => {
    const casos: Array<[number, number[]]> = [
      [9999, [1, 2, 3, 4, 5, 6, 7]],
      [1, [123457, 98765, 1]],
      [50000, [33333, 33333, 33334]],
      [777, [100000, 1, 1, 1]],
    ];
    for (const [total, bases] of casos) expect(soma(ratear(total, bases)!)).toBe(total);
  });

  it('é determinístico', () => {
    const bases = [12345, 6789, 1011, 1213];
    expect(ratear(4321, bases)).toEqual(ratear(4321, bases));
  });

  it('item de base zero não recebe nada; total zero dá zeros', () => {
    expect(ratear(0, [100, 200])).toEqual([0, 0]);
    expect(ratear(300, [0, 100, 200])![0]).toBe(0);
  });

  it('sem base positiva, ou com entrada inválida, devolve null', () => {
    expect(ratear(100, [0, 0])).toBeNull();
    expect(ratear(100, [])).toBeNull();
    expect(ratear(-1, [100])).toBeNull();
    expect(ratear(100, [-5, 100])).toBeNull();
    expect(ratear(1.5, [100])).toBeNull();
  });
});
