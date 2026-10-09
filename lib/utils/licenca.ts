import { addDays, addMonths, parseISO, isValid } from 'date-fns';
import type { PrazoLicencaUnidade } from '@/components/products/types';

/**
 * Calcula a data de vencimento de uma licença com base na data de início e prazo configurado
 * @param dataInicio Data de início ou ativação (Date ou string ISO/PT-BR)
 * @param prazoValor Quantidade numérica (ex: 2, 12, 24, 36, 48)
 * @param prazoUnidade Unidade de tempo ('DIAS' | 'MESES')
 * @returns Date com a data calculada de expiração ou null se não houver prazo
 */
export function calcularVencimentoLicenca(
  dataInicio: Date | string | null | undefined,
  prazoValor: number | null | undefined,
  prazoUnidade: PrazoLicencaUnidade | string | null | undefined,
): Date | null {
  if (!dataInicio || !prazoValor || !prazoUnidade) {
    return null;
  }

  let baseDate: Date;
  if (dataInicio instanceof Date) {
    baseDate = dataInicio;
  } else if (typeof dataInicio === 'string') {
    baseDate = parseISO(dataInicio);
    if (!isValid(baseDate)) {
      baseDate = new Date(dataInicio);
    }
  } else {
    return null;
  }

  if (!isValid(baseDate)) {
    return null;
  }

  const normalizedUnidade = prazoUnidade.toUpperCase();
  if (normalizedUnidade === 'DIAS') {
    return addDays(baseDate, prazoValor);
  } else if (normalizedUnidade === 'MESES') {
    return addMonths(baseDate, prazoValor);
  }

  return null;
}

/**
 * Formata o prazo de licença de forma amigável para exibição
 */
export function formatarPrazoLicenca(
  prazoValor: number | null | undefined,
  prazoUnidade: PrazoLicencaUnidade | string | null | undefined,
): string {
  if (!prazoValor || !prazoUnidade) {
    return 'Sem prazo de licença';
  }

  const unit = prazoUnidade.toUpperCase() === 'DIAS' ? (prazoValor === 1 ? 'dia' : 'dias') : (prazoValor === 1 ? 'mês' : 'meses');
  return `${prazoValor} ${unit}`;
}
