// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  STATUS_NFE_VISUAL,
  formatarChaveAcesso,
  formatarMoeda,
} from '@/components/nfe/types';
import { statusNfeEnum } from '@/db/schema/notas-fiscais';

/**
 * O mapa de status é a tradução do vocabulário técnico para o do balcão.
 * Um status novo no enum sem entrada aqui renderiza `undefined` na tela —
 * por isso a cobertura do enum inteiro é testada, não só os casos felizes.
 */
describe('STATUS_NFE_VISUAL', () => {
  it('cobre todos os valores do enum StatusNfe', () => {
    for (const status of statusNfeEnum.enumValues) {
      expect(STATUS_NFE_VISUAL[status]).toBeDefined();
      expect(STATUS_NFE_VISUAL[status].rotulo).toBeTruthy();
    }
  });

  it('não promete conclusão do cancelamento — só que ele foi enviado', () => {
    // O webhook hoje não fecha NFE_CANCEL_REQUESTED (Tarefa 9). O rótulo
    // precisa continuar honesto sobre isso.
    expect(STATUS_NFE_VISUAL.NFE_CANCEL_REQUESTED.rotulo).toBe(
      'Cancelamento enviado',
    );
    expect(STATUS_NFE_VISUAL.NFE_CANCEL_REQUESTED.variante).toBe('processando');
  });

  it('usa o vocabulário do operador nos estados principais', () => {
    expect(STATUS_NFE_VISUAL.NFE_AUTHORIZED).toEqual({
      rotulo: 'Autorizada SEFAZ',
      variante: 'sucesso',
    });
    expect(STATUS_NFE_VISUAL.NFE_ERROR).toEqual({
      rotulo: 'Rejeitada',
      variante: 'erro',
    });
    expect(STATUS_NFE_VISUAL.NFE_PROCESSING).toEqual({
      rotulo: 'Processando na SEFAZ',
      variante: 'processando',
    });
  });
});

describe('formatarChaveAcesso', () => {
  it('devolve travessão quando não há chave', () => {
    expect(formatarChaveAcesso(null)).toBe('—');
  });

  it('quebra a chave de 44 dígitos em blocos de 4', () => {
    const chave = '4'.repeat(44);
    const formatada = formatarChaveAcesso(chave);
    expect(formatada.split(' ')).toHaveLength(11);
    expect(formatada.split(' ').every((b) => b.length === 4)).toBe(true);
  });

  it('descarta separadores já presentes antes de reagrupar', () => {
    expect(formatarChaveAcesso('4326-0814 2859.0100')).toBe(
      '4326 0814 2859 0100',
    );
  });
});

describe('formatarMoeda', () => {
  it('formata string decimal vinda do banco em BRL', () => {
    expect(formatarMoeda('18450.00').replace(/ /g, ' ')).toBe(
      'R$ 18.450,00',
    );
  });

  it('aceita número', () => {
    expect(formatarMoeda(0).replace(/ /g, ' ')).toBe('R$ 0,00');
  });
});
