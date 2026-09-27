import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// A constraint `audit_logs_acao_check` de produção (fora das migrations) só
// aceita estes valores. Um `acao` diferente derruba a transação inteira da
// action — foi o que fez "Testar configuração" falhar sempre com a mensagem
// genérica. O tipo `AcaoAuditoria` já barra isso no typecheck; este teste
// cobre o caso de alguém afrouxar o tipo de volta para `string`.
const ACOES_ACEITAS = ['INSERT', 'UPDATE', 'DELETE', 'LOGIN', 'LOGOFF'];

const fonte = readFileSync(resolve(__dirname, '../../app/actions/fiscal.ts'), 'utf8');

describe('auditoria das actions fiscais', () => {
  const chamadas = [...fonte.matchAll(/registroAuditoria\(\s*ator,\s*'([^']+)'/g)].map((m) => m[1]);

  it('encontra as chamadas de auditoria (salvar INSERT/UPDATE e testar)', () => {
    expect(chamadas.length).toBeGreaterThanOrEqual(3);
  });

  it('só usa ações aceitas por audit_logs_acao_check', () => {
    for (const acao of chamadas) expect(ACOES_ACEITAS).toContain(acao);
  });

  it('o tipo do parâmetro acao continua restrito às ações aceitas', () => {
    expect(fonte).toMatch(/type AcaoAuditoria = 'INSERT' \| 'UPDATE' \| 'DELETE' \| 'LOGIN' \| 'LOGOFF';/);
    expect(fonte).toMatch(/acao: AcaoAuditoria,/);
  });

  it('o teste de configuração é identificado em dados_novos.evento', () => {
    expect(fonte).toContain("evento: 'TESTE_CONFIGURACAO'");
    expect(chamadas).not.toContain('TESTE_CONFIGURACAO');
  });
});
