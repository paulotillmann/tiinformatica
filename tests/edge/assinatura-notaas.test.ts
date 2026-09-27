import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  assinaturaNotaasValida,
  comparaSegura,
  descreveAssinatura,
  hmacSha256Hex,
} from '@/supabase/functions/_shared/assinatura';

const SEGREDO = 'segredo-de-teste';
const CORPO = '{"event":"nfe.issued","deliveryId":"d1","data":{"invoiceId":"inv_1"}}';

describe('assinatura do webhook Notaas', () => {
  it('gera o mesmo HMAC-SHA256 hex que o node:crypto', async () => {
    const esperado = createHmac('sha256', SEGREDO).update(CORPO, 'utf8').digest('hex');
    expect(await hmacSha256Hex(SEGREDO, CORPO)).toBe(esperado);
  });

  it('aceita a assinatura correta, inclusive em maiúsculas', async () => {
    const sig = createHmac('sha256', SEGREDO).update(CORPO).digest('hex');
    expect(await assinaturaNotaasValida(SEGREDO, CORPO, sig)).toBe(true);
    expect(await assinaturaNotaasValida(SEGREDO, CORPO, sig.toUpperCase())).toBe(true);
  });

  it('recusa corpo alterado, segredo errado, header ausente ou segredo vazio', async () => {
    const sig = createHmac('sha256', SEGREDO).update(CORPO).digest('hex');
    expect(await assinaturaNotaasValida(SEGREDO, CORPO.replace('d1', 'd2'), sig)).toBe(false);
    expect(await assinaturaNotaasValida('outro', CORPO, sig)).toBe(false);
    expect(await assinaturaNotaasValida(SEGREDO, CORPO, null)).toBe(false);
    expect(await assinaturaNotaasValida('', CORPO, sig)).toBe(false);
  });

  // docs.notaas.com.br/docs/webhooks: header = "sha256=" + HMAC hex do rawBody.
  // (a página /docs/nfe/webhooks mostra o hex sem prefixo; os dois são aceitos)
  it('aceita o formato com prefixo sha256= enviado pela Notaas', async () => {
    const hex = createHmac('sha256', SEGREDO).update(CORPO, 'utf8').digest('hex');
    expect(await assinaturaNotaasValida(SEGREDO, CORPO, `sha256=${hex}`)).toBe(true);
    expect(await assinaturaNotaasValida(SEGREDO, CORPO, `SHA256=${hex.toUpperCase()}`)).toBe(true);
  });

  it('recusa prefixo com HMAC errado, outro algoritmo ou prefixo vazio', async () => {
    const hex = createHmac('sha256', SEGREDO).update(CORPO, 'utf8').digest('hex');
    const errado = createHmac('sha256', 'outro').update(CORPO, 'utf8').digest('hex');
    expect(await assinaturaNotaasValida(SEGREDO, CORPO, `sha256=${errado}`)).toBe(false);
    expect(await assinaturaNotaasValida(SEGREDO, CORPO, `sha1=${hex}`)).toBe(false);
    expect(await assinaturaNotaasValida(SEGREDO, CORPO, 'sha256=')).toBe(false);
  });

  it('o HMAC é sobre o corpo bruto: JSON reserializado não valida', async () => {
    const bruto = '{ "event": "nfe.issued",  "deliveryId": "d1" }';
    const sig = 'sha256=' + createHmac('sha256', SEGREDO).update(bruto, 'utf8').digest('hex');
    expect(await assinaturaNotaasValida(SEGREDO, bruto, sig)).toBe(true);
    expect(await assinaturaNotaasValida(SEGREDO, JSON.stringify(JSON.parse(bruto)), sig)).toBe(false);
  });

  it('descreveAssinatura mostra só o formato, nunca o valor', () => {
    const hex = 'ab'.repeat(32);
    expect(descreveAssinatura(`sha256=${hex}`)).toBe('prefixo=sha256= tipo=hex tamanho=64');
    expect(descreveAssinatura(hex)).toBe('prefixo=nenhum tipo=hex tamanho=64');
    expect(descreveAssinatura(null)).toBe('ausente');
    expect(descreveAssinatura(`sha256=${hex}`)).not.toContain(hex);
  });

  it('comparaSegura distingue tamanhos diferentes', () => {
    expect(comparaSegura('abc', 'abc')).toBe(true);
    expect(comparaSegura('abc', 'abcd')).toBe(false);
    expect(comparaSegura('', 'a')).toBe(false);
  });
});
