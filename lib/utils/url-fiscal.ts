/**
 * I-3 — validação de esquema das URLs de DANFE/XML.
 *
 * O XML e o DANFE chegam pelo payload do webhook do Base ERP e vão direto
 * para `href` na tela de notas (`components/nfe/nfe-table.tsx`) — inclusive no
 * "Baixar XMLs em Lote", que monta um `<a>` e dispara `click()` por código.
 * React NÃO sanitiza `href`: um `javascript:` persistido vira execução de
 * script na sessão do operador, e no caminho do lote sem sequer exigir um
 * clique deliberado sobre o link.
 *
 * Exigir o token do webhook para chegar aqui não muda a natureza do problema:
 * é dado não confiável virando escrita sem validação. A guarda é de esquema,
 * não de domínio — não inventamos nenhuma regra sobre onde o Base ERP hospeda
 * os arquivos, só recusamos o que não é uma URL http(s) absoluta.
 *
 * `http:` só é aceito fora de produção, para sandbox/ambiente local.
 *
 * Módulo sem dependências de propósito: é usado no servidor (extração do
 * webhook) e no cliente (defesa na renderização), e não pode arrastar o
 * acesso ao banco para o bundle do browser.
 */
export function urlFiscalSegura(valor: unknown): string | null {
  if (typeof valor !== 'string') return null;

  const texto = valor.trim();
  if (texto === '') return null;

  let url: URL;
  try {
    url = new URL(texto);
  } catch {
    // URL relativa ou lixo: não serve como link de documento fiscal.
    return null;
  }

  if (url.protocol === 'https:') return texto;

  const emProducao = process.env.NODE_ENV === 'production';
  if (url.protocol === 'http:' && !emProducao) return texto;

  return null;
}
