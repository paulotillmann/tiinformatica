import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decideTransicao } from '@/lib/fiscal/nfe-status';
import {
  consultarPeloGateway,
  emitirPeloGateway,
  gatewayDesativado,
  obterGatewayNfe,
} from '@/lib/fiscal/nfe-gateway';
import { criarGatewayMock, respostas } from '@/lib/fiscal/nfe-gateway-mock';
import { sanitizaTexto } from '@/lib/fiscal/nfe-servico';

describe('máquina de estados (status só anda para a frente)', () => {
  it('caminho normal', () => {
    expect(decideTransicao('submitting', 'queued')).toBe('aplicar');
    expect(decideTransicao('queued', 'processing')).toBe('aplicar');
    expect(decideTransicao('processing', 'issued')).toBe('aplicar');
    expect(decideTransicao('processing', 'error')).toBe('aplicar');
    expect(decideTransicao('issued', 'cancelled')).toBe('aplicar');
    expect(decideTransicao('queued', 'queued')).toBe('igual');
  });

  it('issued nunca regride', () => {
    for (const s of ['submitting', 'queued', 'processing', 'error', 'inutilized'] as const) {
      expect(decideTransicao('issued', s)).toBe('ignorar');
    }
  });

  it('error só vai para issued (a Notaas pode reprocessar e autorizar)', () => {
    expect(decideTransicao('error', 'issued')).toBe('aplicar');
    expect(decideTransicao('error', 'queued')).toBe('ignorar');
    expect(decideTransicao('error', 'processing')).toBe('ignorar');
  });

  it('nada volta para submitting nem sai de estados finais', () => {
    for (const s of ['queued', 'processing', 'issued', 'error', 'cancelled', 'inutilized'] as const) {
      expect(decideTransicao(s, 'submitting')).toBe('ignorar');
    }
    expect(decideTransicao('cancelled', 'issued')).toBe('ignorar');
    expect(decideTransicao('processing', 'queued')).toBe('ignorar');
  });
});

describe('gateway: leitura defensiva', () => {
  it('resposta fora do contrato na emissão vira incerta, nunca sucesso', async () => {
    for (const lixo of [{ ok: true }, { tipo: 'aceita' }, { tipo: 'aceita', invoiceId: 'x', status: 'autorizada', tpAmb: 2 }, null, 'ok']) {
      const r = await emitirPeloGateway(criarGatewayMock({ emitir: () => lixo }), 'doc');
      expect(r).toMatchObject({ tipo: 'incerta', motivo: 'resposta_inesperada' });
    }
  });

  it('exceção no gateway vira incerta/falha', async () => {
    const g = criarGatewayMock({ emitir: () => { throw new Error('x'); }, status: () => { throw new Error('x'); } });
    expect(await emitirPeloGateway(g, 'doc')).toMatchObject({ tipo: 'incerta' });
    expect(await consultarPeloGateway(g, 'doc', 'inv')).toMatchObject({ tipo: 'falha', motivo: 'resposta_inesperada' });
  });

  it('respostas válidas do mock passam intactas', async () => {
    const aceita = respostas.aceita('queued');
    expect(await emitirPeloGateway(criarGatewayMock({ emitir: aceita }), 'doc')).toEqual(aceita);
    expect(await emitirPeloGateway(criarGatewayMock({ emitir: respostas.timeout() }), 'doc')).toMatchObject({ tipo: 'incerta', motivo: 'timeout' });
    expect(await consultarPeloGateway(criarGatewayMock({ status: respostas.status('issued') }), 'doc', 'inv')).toMatchObject({ tipo: 'ok', status: 'issued', codigoStatus: 100 });
  });

  it('chave de acesso fora do formato é recusada', async () => {
    const r = await consultarPeloGateway(criarGatewayMock({ status: respostas.status('issued', { chaveAcesso: '123' }) }), 'doc', 'inv');
    expect(r).toMatchObject({ tipo: 'falha', motivo: 'resposta_inesperada' });
  });
});

describe('gateway das actions na E3', () => {
  it('é o desativado: não cria nada, não sai para a rede', async () => {
    expect(obterGatewayNfe()).toBe(gatewayDesativado);
    expect(obterGatewayNfe().modo).toBe('desativado');
    expect(await emitirPeloGateway(gatewayDesativado, 'doc')).toMatchObject({ tipo: 'recusada', httpStatus: 503 });
  });

  it('o mock não é importado pelo código de produção', () => {
    for (const arquivo of ['app/actions/nfe.ts', 'lib/fiscal/nfe-gateway.ts', 'lib/fiscal/nfe-gateway-edge.ts', 'lib/fiscal/nfe-servico.ts']) {
      expect(readFileSync(resolve(__dirname, '../..', arquivo), 'utf8')).not.toMatch(/(from|import\()\s*['"][^'"]*nfe-gateway-mock/);
    }
  });
});

describe('actions de NF-e', () => {
  const fonte = readFileSync(resolve(__dirname, '../../app/actions/nfe.ts'), 'utf8');
  const exportadas = [...fonte.matchAll(/export async function (\w+)\([^)]*\)[^{]*\{\s*try \{\s*(const ator = )?await exigeAcessoNfe\((ROTA_FISCAL)?\);/g)].map((m) => m[1]);

  it('toda action exportada confere sessão e permissão antes de qualquer coisa', () => {
    const todas = [...fonte.matchAll(/export async function (\w+)/g)].map((m) => m[1]);
    expect(todas).toEqual(['prepararNfe', 'listarPainelNfe', 'detalharNfe', 'listarVendasParaNfe', 'emitirNfeHomologacao', 'consultarStatusNfe', 'reenviarNfeAposErro', 'conciliarNfe', 'enviarNfePorEmail', 'cancelarNfe']);
    expect(exportadas).toEqual(todas);
  });

  it('a permissão conferida é a da tela /nfe', () => {
    expect(fonte).toContain("const ROTA_NFE = '/nfe';");
    expect(fonte).toMatch(/userCanAccessRoute\(session\.user\.id, ROTA_NFE\)/);
  });

  it('a conciliação exige também a permissão fiscal', () => {
    expect(fonte).toContain("const ROTA_FISCAL = '/admin/fiscal';");
    expect(fonte).toMatch(/export async function conciliarNfe\([^)]*\)[^{]*\{\s*try \{\s*const ator = await exigeAcessoNfe\(ROTA_FISCAL\);/);
  });

  it('o envio por e-mail (Etapa 8) confere sessão e a tela /nfe antes de tudo', () => {
    expect(fonte).toMatch(/export async function enviarNfePorEmail\([^)]*\)[^{]*\{\s*try \{\s*const ator = await exigeAcessoNfe\(\);/);
  });

  it('o cancelamento exige também a permissão fiscal', () => {
    expect(fonte).toMatch(/export async function cancelarNfe\([^)]*\)[^{]*\{\s*try \{\s*const ator = await exigeAcessoNfe\(ROTA_FISCAL\);/);
  });
});

describe('sanitização de texto externo', () => {
  it('remove chave da Notaas e caracteres de controle, e corta', () => {
    expect(sanitizaTexto('erro com ntaas_abc123XYZ na mensagem')).toBe('erro com ntaas_[redacted] na mensagem');
    expect(sanitizaTexto('a\u0000b\u0007c')).toBe('abc');
    expect(sanitizaTexto('x'.repeat(900))).toHaveLength(500);
    expect(sanitizaTexto(null)).toBeNull();
  });
});
