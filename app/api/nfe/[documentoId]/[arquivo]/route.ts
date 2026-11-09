// GET /api/nfe/{documentoId}/{danfe|xml|xml-cancelamento}?finalidade=visualizar|imprimir|baixar
//
// Entrega o DANFE (PDF, gerado na hora), o XML autorizado ou o XML do evento
// de cancelamento de uma NF-e.
// Exige sessão e acesso à tela /nfe, conferidos AQUI (o middleware só vê se há
// cookie). Regras, conferência e auditoria em lib/fiscal/nfe-arquivos.ts.
// Erros voltam em JSON { error } sem detalhe interno.

import { db } from '@/lib/db/client';
import { auth } from '@/lib/auth/server';
import { userCanAccessRoute } from '@/lib/auth/permissions';
import { obterGatewayNfe } from '@/lib/fiscal/nfe-gateway';
import { obterArquivoNfeServico, type ArquivoNfe, type FinalidadeArquivo } from '@/lib/fiscal/nfe-arquivos';
import type { CodigoErroNfe } from '@/lib/fiscal/nfe-servico';

const ROTA_NFE = '/nfe';

const HTTP: Partial<Record<CodigoErroNfe, number>> = {
  PARAMETRO_INVALIDO: 400,
  DOCUMENTO_NAO_ENCONTRADO: 404,
  ESTADO_NAO_PERMITE: 409,
  DADOS_EXTERNOS_CONFLITANTES: 409,
  INTEGRACAO_DESATIVADA: 503,
  CONFERENCIA_EXTERNA_FALHOU: 502,
};

const erro = (status: number, mensagem: string) =>
  Response.json({ error: mensagem }, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(req: Request, { params }: { params: Promise<{ documentoId: string; arquivo: string }> }) {
  try {
    const session = await auth.api.getSession({ headers: req.headers });
    if (!session?.user) return erro(401, 'Sessão expirada. Faça login novamente.');
    if (!(await userCanAccessRoute(session.user.id, ROTA_NFE))) return erro(403, 'Seu perfil não tem acesso à NF-e.');

    const { documentoId, arquivo } = await params;
    const finalidade = new URL(req.url).searchParams.get('finalidade') ?? 'baixar';
    if (arquivo !== 'danfe' && arquivo !== 'xml' && arquivo !== 'xml-cancelamento') return erro(400, 'Pedido inválido.');

    const r = await obterArquivoNfeServico(
      {
        db,
        gateway: obterGatewayNfe(),
        ator: {
          userId: session.user.id,
          userName: session.user.name || session.user.email,
          userEmail: session.user.email,
          ipAddress: req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || '::1',
          userAgent: req.headers.get('user-agent') || 'Browser',
        },
      },
      documentoId,
      arquivo as ArquivoNfe,
      finalidade as FinalidadeArquivo,
    );
    if (!r.success) return erro(HTTP[r.codigo] ?? 500, r.error);

    const disposicao = finalidade === 'baixar' ? 'attachment' : 'inline';
    return new Response(new Uint8Array(r.data.conteudo), {
      status: 200,
      headers: {
        'Content-Type': r.data.tipoMime,
        'Content-Disposition': `${disposicao}; filename="${r.data.nome}"`,
        'Content-Length': String(r.data.conteudo.length),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Xml-Sha256': r.data.xmlSha256,
      },
    });
  } catch (err) {
    console.error('[api/nfe/arquivo]', err instanceof Error ? err.message : err);
    return erro(500, 'Falha ao obter o arquivo da NF-e.');
  }
}
