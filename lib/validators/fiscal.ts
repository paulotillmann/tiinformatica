import { z } from 'zod';
import { isValidCNPJ, onlyDigits } from '@/lib/utils/masks-and-validators';

/**
 * Validação da Configuração Fiscal do emitente (NF-e modelo 55).
 *
 * Usada nos dois lados: na tela, para apontar o erro no campo antes de enviar,
 * e na server action, que é quem realmente decide — nada que chega do
 * navegador é gravado sem passar por aqui de novo.
 */

// Código IBGE de cada UF: os dois primeiros dígitos do código do município.
export const UF_CODIGO_IBGE: Record<string, string> = {
  RO: '11', AC: '12', AM: '13', RR: '14', PA: '15', AP: '16', TO: '17',
  MA: '21', PI: '22', CE: '23', RN: '24', PB: '25', PE: '26', AL: '27', SE: '28', BA: '29',
  MG: '31', ES: '32', RJ: '33', SP: '35',
  PR: '41', SC: '42', RS: '43',
  MS: '50', MT: '51', GO: '52', DF: '53',
};

export const UFS = Object.keys(UF_CODIGO_IBGE).sort();

// Código de Regime Tributário aceito pela SEFAZ no leiaute 4.00.
export const CRT_OPCOES = [
  { value: 1, label: '1 — Simples Nacional' },
  { value: 2, label: '2 — Simples Nacional, excesso de sublimite de receita bruta' },
  { value: 3, label: '3 — Regime Normal' },
  { value: 4, label: '4 — Simples Nacional — MEI' },
] as const;

const obrigatorio = (campo: string) =>
  z.string({ error: `${campo} é obrigatório.` }).trim().min(1, `${campo} é obrigatório.`);

const opcional = z
  .string()
  .trim()
  .optional()
  .nullable()
  .transform((v) => (v ? v : null));

export const fiscalConfiguracaoSchema = z
  .object({
    cnpj: obrigatorio('CNPJ')
      .transform(onlyDigits)
      .refine(isValidCNPJ, 'CNPJ inválido.'),
    razaoSocial: obrigatorio('Razão Social').max(60, 'Razão Social: máximo de 60 caracteres (limite da NF-e).'),
    nomeFantasia: opcional,
    inscricaoEstadual: obrigatorio('Inscrição Estadual')
      .transform((v) => (v.toUpperCase() === 'ISENTO' ? 'ISENTO' : onlyDigits(v)))
      .refine(
        (v) => v === 'ISENTO' || (v.length >= 2 && v.length <= 14),
        'Inscrição Estadual: informe de 2 a 14 dígitos ou ISENTO.',
      ),
    inscricaoMunicipal: opcional,
    crt: z.coerce
      .number({ error: 'Selecione o regime tributário (CRT).' })
      .int()
      .min(1, 'Selecione o regime tributário (CRT).')
      .max(4, 'Selecione o regime tributário (CRT).'),

    serieNfe: z.coerce
      .number({ error: 'Série inválida.' })
      .int('Série inválida.')
      .min(0, 'Série deve estar entre 0 e 889.')
      // 890–899 são reservadas à emissão avulsa pelo Fisco e 900–999 ao SCAN.
      .max(889, 'Série deve estar entre 0 e 889.'),
    naturezaOperacaoPadrao: obrigatorio('Natureza da operação').max(60, 'Natureza da operação: máximo de 60 caracteres.'),

    cep: obrigatorio('CEP')
      .transform(onlyDigits)
      .refine((v) => v.length === 8, 'CEP deve ter 8 dígitos.'),
    logradouro: obrigatorio('Logradouro'),
    numero: obrigatorio('Número'),
    complemento: opcional,
    bairro: obrigatorio('Bairro'),
    cidade: obrigatorio('Município'),
    codigoMunicipioIbge: obrigatorio('Código IBGE do município')
      .transform(onlyDigits)
      .refine((v) => v.length === 7, 'Código IBGE deve ter 7 dígitos.'),
    uf: obrigatorio('UF')
      .transform((v) => v.toUpperCase())
      .refine((v) => v in UF_CODIGO_IBGE, 'UF inválida.'),

    emailFiscal: opcional.refine(
      (v) => v === null || z.email().safeParse(v).success,
      'E-mail fiscal inválido.',
    ),
    telefone: opcional
      .transform((v) => (v ? onlyDigits(v) : null))
      .refine((v) => v === null || v.length === 10 || v.length === 11, 'Telefone deve ter DDD + número.'),
  })
  .superRefine((cfg, ctx) => {
    if (
      cfg.uf in UF_CODIGO_IBGE &&
      cfg.codigoMunicipioIbge.length === 7 &&
      !cfg.codigoMunicipioIbge.startsWith(UF_CODIGO_IBGE[cfg.uf])
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['codigoMunicipioIbge'],
        message: `Código IBGE não pertence à UF ${cfg.uf} (deveria começar com ${UF_CODIGO_IBGE[cfg.uf]}).`,
      });
    }
  });

export type FiscalConfiguracaoInput = z.input<typeof fiscalConfiguracaoSchema>;
export type FiscalConfiguracaoDados = z.output<typeof fiscalConfiguracaoSchema>;

/** Converte o erro do zod em `{ campo: mensagem }`, ficando com a 1ª mensagem de cada campo. */
export function errosPorCampo(error: z.ZodError): Record<string, string> {
  const erros: Record<string, string> = {};
  for (const issue of error.issues) {
    const campo = String(issue.path[0] ?? '_');
    if (!erros[campo]) erros[campo] = issue.message;
  }
  return erros;
}
