import { describe, it, expect } from 'vitest';
import { fiscalConfiguracaoSchema, errosPorCampo } from '@/lib/validators/fiscal';

// CNPJ de teste com dígitos verificadores válidos.
const VALIDO = {
  cnpj: '11.222.333/0001-81',
  razaoSocial: 'EMPRESA TESTE LTDA',
  nomeFantasia: '',
  inscricaoEstadual: '123.456.789',
  inscricaoMunicipal: '',
  crt: '1',
  serieNfe: '1',
  naturezaOperacaoPadrao: 'VENDA DE MERCADORIA',
  cep: '89010-000',
  logradouro: 'RUA XV DE NOVEMBRO',
  numero: '100',
  complemento: '',
  bairro: 'CENTRO',
  cidade: 'BLUMENAU',
  codigoMunicipioIbge: '4202404',
  uf: 'sc',
  emailFiscal: '',
  telefone: '(47) 3333-4444',
};

function erros(input: Record<string, unknown>) {
  const r = fiscalConfiguracaoSchema.safeParse(input);
  return r.success ? {} : errosPorCampo(r.error);
}

describe('fiscalConfiguracaoSchema', () => {
  it('normaliza documentos para dígitos e opcionais vazios para null', () => {
    const r = fiscalConfiguracaoSchema.parse(VALIDO);
    expect(r.cnpj).toBe('11222333000181');
    expect(r.cep).toBe('89010000');
    expect(r.inscricaoEstadual).toBe('123456789');
    expect(r.telefone).toBe('4733334444');
    expect(r.uf).toBe('SC');
    expect(r.crt).toBe(1);
    expect(r.nomeFantasia).toBeNull();
    expect(r.emailFiscal).toBeNull();
  });

  it('rejeita CNPJ com dígito verificador errado', () => {
    expect(erros({ ...VALIDO, cnpj: '11.222.333/0001-80' })).toHaveProperty('cnpj', 'CNPJ inválido.');
  });

  it('aceita IE ISENTO em qualquer caixa', () => {
    expect(fiscalConfiguracaoSchema.parse({ ...VALIDO, inscricaoEstadual: 'isento' }).inscricaoEstadual).toBe('ISENTO');
  });

  it('rejeita código IBGE de outra UF', () => {
    // 3550308 = São Paulo/SP
    expect(erros({ ...VALIDO, codigoMunicipioIbge: '3550308' }).codigoMunicipioIbge).toMatch(/não pertence à UF SC/);
  });

  it('rejeita série fora da faixa do contribuinte (890+)', () => {
    expect(erros({ ...VALIDO, serieNfe: '890' })).toHaveProperty('serieNfe');
    expect(erros({ ...VALIDO, serieNfe: '889' })).toEqual({});
  });

  it('rejeita CRT fora de 1–4 e campos obrigatórios vazios', () => {
    const e = erros({ ...VALIDO, crt: '', razaoSocial: '  ', bairro: '' });
    expect(e).toHaveProperty('crt');
    expect(e).toHaveProperty('razaoSocial');
    expect(e).toHaveProperty('bairro');
  });

  it('valida e-mail fiscal quando informado', () => {
    expect(erros({ ...VALIDO, emailFiscal: 'fiscal@' })).toHaveProperty('emailFiscal');
    expect(erros({ ...VALIDO, emailFiscal: 'fiscal@empresa.com.br' })).toEqual({});
  });
});
