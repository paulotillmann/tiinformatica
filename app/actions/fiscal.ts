'use server';

import { headers } from 'next/headers';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { auth } from '@/lib/auth/server';
import { userCanAccessRoute } from '@/lib/auth/permissions';
import { auditLogs } from '@/db/schema/audit-logs';
import { fiscalConfiguracoes, type FiscalConfiguracao } from '@/db/schema/fiscal';
import {
  fiscalConfiguracaoSchema,
  errosPorCampo,
  type FiscalConfiguracaoDados,
} from '@/lib/validators/fiscal';
import {
  FORM_FISCAL_VAZIO,
  type AcaoFiscalResultado,
  type ConfiguracaoFiscalForm,
  type ConfiguracaoFiscalView,
  type ResultadoTesteFiscal,
  type VerificacaoFiscal,
} from '@/components/fiscal/types';

// Tela de permissão cadastrada pela migration 0011. Toda action daqui confere
// sessão E perfil no servidor — esconder a aba na interface não é controle de
// acesso.
const ROTA_FISCAL = '/admin/fiscal';

// Campos que, quando mudam, invalidam o último teste: a configuração validada
// deixa de ser a que está salva.
const CAMPOS_FISCAIS = Object.keys(FORM_FISCAL_VAZIO) as (keyof ConfiguracaoFiscalForm)[];

class AcessoNegado extends Error {}

async function exigeAcessoFiscal() {
  const reqHeaders = await headers();
  const session = await auth.api.getSession({ headers: reqHeaders });
  if (!session?.user) {
    throw new AcessoNegado('Sessão expirada. Faça login novamente.');
  }
  if (!(await userCanAccessRoute(session.user.id, ROTA_FISCAL))) {
    throw new AcessoNegado('Seu perfil não tem acesso às Configurações Fiscais.');
  }
  return {
    userId: session.user.id,
    userName: session.user.name || session.user.email,
    userEmail: session.user.email,
    ipAddress:
      reqHeaders.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      reqHeaders.get('x-real-ip') ||
      '::1',
    userAgent: reqHeaders.get('user-agent') || 'Browser',
  };
}

type Ator = Awaited<ReturnType<typeof exigeAcessoFiscal>>;

/** Nunca repassa ao navegador a mensagem crua do banco ou do fetch. */
function falha(contexto: string, err: unknown, mensagem: string): { success: false; error: string } {
  if (err instanceof AcessoNegado) return { success: false, error: err.message };
  console.error(`[${contexto}]`, err instanceof Error ? err.message : err);
  return { success: false, error: mensagem };
}

// Valores aceitos pela constraint `audit_logs_acao_check` de produção (criada
// fora das migrations). Qualquer outro valor faz o INSERT falhar e derruba a
// transação inteira — eventos específicos vão em `dados_novos.evento`.
type AcaoAuditoria = 'INSERT' | 'UPDATE' | 'DELETE' | 'LOGIN' | 'LOGOFF';

function registroAuditoria(
  ator: Ator,
  acao: AcaoAuditoria,
  registroId: string,
  dadosAntigos: unknown,
  dadosNovos: unknown,
  camposAlterados?: string[],
) {
  return {
    tabela: 'fiscal_configuracoes',
    registroId,
    acao,
    dadosAntigos: dadosAntigos ?? null,
    dadosNovos: dadosNovos ?? null,
    camposAlterados: camposAlterados ?? null,
    userId: ator.userId,
    userName: ator.userName,
    userEmail: ator.userEmail,
    ipAddress: ator.ipAddress,
    userAgent: ator.userAgent,
  };
}

function paraForm(cfg: FiscalConfiguracao): ConfiguracaoFiscalForm {
  return {
    cnpj: cfg.cnpj,
    razaoSocial: cfg.razaoSocial,
    nomeFantasia: cfg.nomeFantasia ?? '',
    inscricaoEstadual: cfg.inscricaoEstadual,
    inscricaoMunicipal: cfg.inscricaoMunicipal ?? '',
    crt: String(cfg.crt),
    serieNfe: String(cfg.serieNfe),
    naturezaOperacaoPadrao: cfg.naturezaOperacaoPadrao,
    cep: cfg.cep,
    logradouro: cfg.logradouro,
    numero: cfg.numero,
    complemento: cfg.complemento ?? '',
    bairro: cfg.bairro,
    cidade: cfg.cidade,
    codigoMunicipioIbge: cfg.codigoMunicipioIbge,
    uf: cfg.uf,
    emailFiscal: cfg.emailFiscal ?? '',
    telefone: cfg.telefone ?? '',
  };
}

function paraView(cfg: FiscalConfiguracao | undefined): ConfiguracaoFiscalView {
  return {
    id: cfg?.id ?? null,
    form: cfg ? paraForm(cfg) : { ...FORM_FISCAL_VAZIO },
    ambiente: cfg?.ambiente === 'producao' ? 'producao' : 'homologacao',
    certificadoStatus: cfg?.certificadoStatus ?? null,
    certificadoValidade: cfg?.certificadoValidade?.toISOString() ?? null,
    configuracaoValidada: cfg?.configuracaoValidada ?? false,
    validadaEm: cfg?.validadaEm?.toISOString() ?? null,
    ultimoTesteEm: cfg?.ultimoTesteEm?.toISOString() ?? null,
    ultimoTesteResultado: (cfg?.ultimoTesteResultado as ResultadoTesteFiscal | null) ?? null,
    updatedAt: cfg?.updatedAt?.toISOString() ?? null,
    integracaoConfigurada: Boolean(process.env.FISCAL_EDGE_SECRET && process.env.NEXT_PUBLIC_SUPABASE_URL),
  };
}

async function configuracaoAtiva(): Promise<FiscalConfiguracao | undefined> {
  const [cfg] = await db
    .select()
    .from(fiscalConfiguracoes)
    .where(eq(fiscalConfiguracoes.ativo, true))
    .limit(1);
  return cfg;
}

// ── Leitura ──────────────────────────────────────────────────────────────────

export async function getConfiguracaoFiscalAction(): Promise<AcaoFiscalResultado<ConfiguracaoFiscalView>> {
  try {
    await exigeAcessoFiscal();
    return { success: true, data: paraView(await configuracaoAtiva()) };
  } catch (err) {
    return falha('getConfiguracaoFiscalAction', err, 'Falha ao carregar a configuração fiscal.');
  }
}

// ── Gravação ─────────────────────────────────────────────────────────────────

export async function salvarConfiguracaoFiscalAction(
  input: ConfiguracaoFiscalForm & { ambiente?: string },
): Promise<AcaoFiscalResultado<ConfiguracaoFiscalView>> {
  try {
    const ator = await exigeAcessoFiscal();

    // Parte 1: produção fica bloqueada no servidor, não só no botão da tela.
    if (input.ambiente && input.ambiente !== 'homologacao') {
      return {
        success: false,
        error: 'O ambiente de produção será liberado em etapa posterior, após a validação em homologação.',
      };
    }

    const parsed = fiscalConfiguracaoSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: 'Revise os campos destacados.',
        fieldErrors: errosPorCampo(parsed.error),
      };
    }
    const dados: FiscalConfiguracaoDados = parsed.data;

    const salvo = await db.transaction(async (tx) => {
      const [anterior] = await tx
        .select()
        .from(fiscalConfiguracoes)
        .where(eq(fiscalConfiguracoes.ativo, true))
        .limit(1)
        .for('update');

      if (!anterior) {
        const [novo] = await tx
          .insert(fiscalConfiguracoes)
          .values({ ...dados, ambiente: 'homologacao' })
          .returning();
        await tx.insert(auditLogs).values(registroAuditoria(ator, 'INSERT', novo.id, null, novo));
        return novo;
      }

      const alterados = CAMPOS_FISCAIS.filter(
        (campo) => String(anterior[campo] ?? '') !== String(dados[campo] ?? ''),
      );
      if (alterados.length === 0) return anterior;

      const [atualizado] = await tx
        .update(fiscalConfiguracoes)
        .set({
          ...dados,
          // dado fiscal mudou → o teste anterior não vale para a configuração nova
          configuracaoValidada: false,
          validadaEm: null,
          updatedAt: new Date(),
        })
        .where(eq(fiscalConfiguracoes.id, anterior.id))
        .returning();
      await tx
        .insert(auditLogs)
        .values(registroAuditoria(ator, 'UPDATE', atualizado.id, anterior, atualizado, alterados));
      return atualizado;
    });

    return { success: true, data: paraView(salvo) };
  } catch (err) {
    return falha('salvarConfiguracaoFiscalAction', err, 'Falha ao salvar a configuração fiscal.');
  }
}

// ── Teste ────────────────────────────────────────────────────────────────────

interface RespostaEdgeTeste {
  ok?: boolean;
  verificacoes?: VerificacaoFiscal[];
  apiKeyMascarada?: string | null;
  webhookSecretConfigurado?: boolean;
}

async function chamaEdgeTeste(): Promise<{ verificacoes: VerificacaoFiscal[]; extra: RespostaEdgeTeste }> {
  const baseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, '');
  const segredo = process.env.FISCAL_EDGE_SECRET;
  if (!baseUrl || !segredo) {
    return {
      verificacoes: [
        {
          id: 'edge',
          ok: false,
          mensagem: 'Integração server-side não configurada (FISCAL_EDGE_SECRET ausente no servidor).',
        },
      ],
      extra: {},
    };
  }

  try {
    const resp = await fetch(`${baseUrl}/functions/v1/nfe-testar-configuracao`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': segredo },
      body: '{}',
      signal: AbortSignal.timeout(20_000),
      cache: 'no-store',
    });
    if (!resp.ok) {
      console.error('[testarConfiguracaoFiscal] Edge Function respondeu', resp.status);
      const mensagem =
        resp.status === 404
          ? 'Edge Function nfe-testar-configuracao não publicada.'
          : resp.status === 401 || resp.status === 503
            ? 'Edge Function fiscal sem os secrets configurados.'
            : `Edge Function fiscal respondeu com erro ${resp.status}.`;
      return { verificacoes: [{ id: 'edge', ok: false, mensagem }], extra: {} };
    }
    const corpo = (await resp.json()) as RespostaEdgeTeste;
    return { verificacoes: corpo.verificacoes ?? [], extra: corpo };
  } catch (err) {
    console.error('[testarConfiguracaoFiscal] Falha ao chamar a Edge Function:', err instanceof Error ? err.message : err);
    return {
      verificacoes: [{ id: 'edge', ok: false, mensagem: 'Não foi possível contatar a Edge Function fiscal.' }],
      extra: {},
    };
  }
}

export async function testarConfiguracaoFiscalAction(): Promise<AcaoFiscalResultado<ConfiguracaoFiscalView>> {
  try {
    const ator = await exigeAcessoFiscal();

    const cfg = await configuracaoAtiva();
    if (!cfg) {
      return { success: false, error: 'Salve a configuração fiscal antes de testá-la.' };
    }

    // 1. validação local, com as mesmas regras da gravação
    const local = fiscalConfiguracaoSchema.safeParse(paraForm(cfg));
    const verificacoes: VerificacaoFiscal[] = [
      local.success
        ? { id: 'validacao_local', ok: true, mensagem: 'Dados do emitente válidos.' }
        : {
            id: 'validacao_local',
            ok: false,
            mensagem: `Dados inválidos: ${Object.values(errosPorCampo(local.error)).join(' ')}`,
          },
    ];

    // 2. servidor → Edge Function → Notaas (sem emitir nada)
    const edge = await chamaEdgeTeste();
    verificacoes.push(...edge.verificacoes);

    const resultado: ResultadoTesteFiscal = {
      escopo: 'preliminar',
      ok: verificacoes.every((v) => v.ok),
      verificacoes,
      apiKeyMascarada: edge.extra.apiKeyMascarada ?? null,
      webhookSecretConfigurado: edge.extra.webhookSecretConfigurado ?? null,
      testadoEm: new Date().toISOString(),
    };

    // O teste é só uma pré-validação (dados locais + autenticação básica). Ele
    // NÃO marca `configuracao_validada`: essa flag, que vai liberar produção,
    // fica reservada à emissão controlada em homologação da Parte 2.
    const agora = new Date();
    const [atualizado] = await db.transaction(async (tx) => {
      const linhas = await tx
        .update(fiscalConfiguracoes)
        .set({
          ultimoTesteEm: agora,
          ultimoTesteResultado: resultado,
          updatedAt: agora,
        })
        .where(eq(fiscalConfiguracoes.id, cfg.id))
        .returning();
      await tx.insert(auditLogs).values(
        registroAuditoria(
          ator,
          'UPDATE',
          cfg.id,
          { ultimo_teste_em: cfg.ultimoTesteEm },
          { evento: 'TESTE_CONFIGURACAO', ultimo_teste_em: agora, resultado },
        ),
      );
      return linhas;
    });

    return { success: true, data: paraView(atualizado) };
  } catch (err) {
    return falha('testarConfiguracaoFiscalAction', err, 'Falha ao testar a configuração fiscal.');
  }
}
