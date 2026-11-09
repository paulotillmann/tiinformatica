// DANFE e XML no navegador: busca na rota /api/nfe/{id}/{arquivo} (que confere
// sessão, permissão e audita) e só então abre, imprime ou baixa. Erro da rota
// vira mensagem para a tela; nada é guardado no navegador além do blob
// temporário (revogado em seguida).

export type AcaoArquivo = 'visualizar-danfe' | 'imprimir-danfe' | 'baixar-danfe' | 'baixar-xml' | 'baixar-xml-cancelamento';

const PEDIDO: Record<AcaoArquivo, { arquivo: 'danfe' | 'xml' | 'xml-cancelamento'; finalidade: 'visualizar' | 'imprimir' | 'baixar' }> = {
  'visualizar-danfe': { arquivo: 'danfe', finalidade: 'visualizar' },
  'imprimir-danfe': { arquivo: 'danfe', finalidade: 'imprimir' },
  'baixar-danfe': { arquivo: 'danfe', finalidade: 'baixar' },
  'baixar-xml': { arquivo: 'xml', finalidade: 'baixar' },
  'baixar-xml-cancelamento': { arquivo: 'xml-cancelamento', finalidade: 'baixar' },
};

export const urlArquivoNfe = (documentoId: string, acao: AcaoArquivo) => {
  const p = PEDIDO[acao];
  return `/api/nfe/${encodeURIComponent(documentoId)}/${p.arquivo}?finalidade=${p.finalidade}`;
};

export type ArquivoBaixado = { ok: true; blob: Blob; nome: string } | { ok: false; erro: string };

const nomeDe = (disposicao: string | null, padrao: string) => /filename="([^"]+)"/.exec(disposicao ?? '')?.[1] ?? padrao;

export async function buscarArquivoNfe(documentoId: string, acao: AcaoArquivo, f: typeof fetch = fetch): Promise<ArquivoBaixado> {
  try {
    const resp = await f(urlArquivoNfe(documentoId, acao), { credentials: 'same-origin', cache: 'no-store' });
    if (!resp.ok) {
      let erro = 'Não foi possível obter o arquivo agora. Tente novamente em instantes.';
      try {
        const corpo = (await resp.json()) as { error?: unknown };
        if (typeof corpo.error === 'string' && corpo.error) erro = corpo.error;
      } catch {
        // mantém a mensagem genérica
      }
      return { ok: false, erro };
    }
    const arquivo = PEDIDO[acao].arquivo;
    const padrao = arquivo === 'xml' ? 'NFe.xml' : arquivo === 'xml-cancelamento' ? 'NFe-cancelamento.xml' : 'DANFE.pdf';
    return { ok: true, blob: await resp.blob(), nome: nomeDe(resp.headers.get('content-disposition'), padrao) };
  } catch {
    return { ok: false, erro: 'Falha de conexão ao obter o arquivo. Verifique a internet e tente novamente.' };
  }
}

const REVOGAR_MS = 60_000;

/** Baixa o blob com o nome dado. */
export function salvarBlob(blob: Blob, nome: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nome;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), REVOGAR_MS);
}

/** Mostra o PDF numa aba já aberta pelo clique (evita bloqueio de pop-up). */
export function mostrarNaAba(aba: Window, blob: Blob) {
  const url = URL.createObjectURL(blob);
  aba.location.href = url;
  setTimeout(() => URL.revokeObjectURL(url), REVOGAR_MS);
}

/**
 * Abre o diálogo de impressão do navegador com o PDF (iframe invisível). Se o
 * navegador não deixar imprimir por ali, abre o PDF numa aba para imprimir.
 */
export function imprimirBlob(blob: Blob) {
  const url = URL.createObjectURL(blob);
  const quadro = document.createElement('iframe');
  quadro.style.position = 'fixed';
  quadro.style.width = '0';
  quadro.style.height = '0';
  quadro.style.border = '0';
  quadro.style.right = '0';
  quadro.style.bottom = '0';
  quadro.setAttribute('aria-hidden', 'true');
  quadro.src = url;
  quadro.onload = () => {
    try {
      quadro.contentWindow?.focus();
      quadro.contentWindow?.print();
    } catch {
      window.open(url, '_blank');
    }
  };
  document.body.appendChild(quadro);
  setTimeout(() => { quadro.remove(); URL.revokeObjectURL(url); }, REVOGAR_MS);
}
