// Gateway real da emissão: chama a Edge Function nfe-emitir com o
// documentoId e o segredo interno (x-fiscal-secret). A Edge fala com a Notaas
// e grava o resultado; aqui só se transporta a resposta.
//
// Leitura da resposta:
//   - corpo no contrato (tem `tipo`) → é devolvido como veio; emitirPeloGateway
//     ainda valida com zod;
//   - fora do contrato com 400/401/404/405 → a chamada nem chegou a enviar
//     (recusada);
//   - qualquer outra coisa (5xx da plataforma, timeout, rede) → incerta: a Edge
//     pode ter enviado. Nunca se presume sucesso nem falha limpa.
//
// consultarStatus chama a Edge nfe-status só com { documentoId }: o invoiceId
// consultado é o gravado no banco. conciliarInvoice chama a Edge
// nfe-conciliar. Nas duas, fora do contrato vira `falha` — nunca sucesso.
// verificarEmissao chama a Edge nfe-prontidao (só lê as travas de emissão e
// de produção das Edges); qualquer resposta fora do contrato bloqueia a emissão.
//
// obterXml / obterXmlCancelamento (Edge nfe-xml) e gerarDanfe (Edge nfe-danfe)
// só leem: devolvem o XML autorizado, o XML do evento de cancelamento ou o
// PDF, ou a falha como veio. Quem confere é nfe-arquivos.ts.
//
// cancelar (Edge nfe-cancelar) pede o cancelamento. Fora do contrato, 5xx ou
// timeout = incerto (a Edge pode ter pedido); 400/401/404/405 sem contrato =
// recusado antes de pedir.

import type { GatewayNfe } from './nfe-gateway';

export interface ConfigGatewayEdge {
  /** https://<ref>.supabase.co/functions/v1 */
  urlFuncoes: string;
  segredo: string;
  /** Maior que o timeout da Edge com a Notaas (25 s). */
  timeoutMs?: number;
  /** Status/conciliação: maior que o timeout da Edge com a Notaas (10 s). */
  timeoutConsultaMs?: number;
  /** Prontidão: a Edge só lê um Secret; resposta lenta = bloqueado. */
  timeoutProntidaoMs?: number;
  /** XML/DANFE: Notaas (15 s) na 1ª vez + geração do PDF. */
  timeoutArquivoMs?: number;
  /** Cancelamento: maior que o timeout da Edge com a Notaas (25 s). */
  timeoutCancelamentoMs?: number;
  /** Entrega por e-mail (anexos + SMTP); padrão 90 s. */
  timeoutEmailMs?: number;
  fetch?: typeof fetch;
}

const RECUSA_ANTES_DE_ENVIAR = new Set([400, 401, 404, 405]);

export function criarGatewayEdge(cfg: ConfigGatewayEdge): GatewayNfe {
  const f = cfg.fetch ?? fetch;
  const timeoutMs = cfg.timeoutMs ?? 40_000;
  // Consulta (status/conciliação) não emite nada: timeout só vira falha.
  const chamaConsulta = async (url: string, corpo: unknown, limiteMs = cfg.timeoutConsultaMs ?? 20_000): Promise<unknown> => {
    const controle = new AbortController();
    const timer = setTimeout(() => controle.abort(), limiteMs);
    try {
      const resp = await f(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': cfg.segredo },
        body: JSON.stringify(corpo),
        signal: controle.signal,
      });
      const texto = await resp.text();
      try {
        const lido = JSON.parse(texto);
        if (lido && typeof lido === 'object' && 'tipo' in lido) return lido;
      } catch {
        // cai no retorno abaixo
      }
      return { tipo: 'falha', motivo: resp.status >= 500 ? 'erro_servidor' : 'recusada', mensagem: `Função fiscal respondeu HTTP ${resp.status}.` };
    } catch {
      return controle.signal.aborted
        ? { tipo: 'falha', motivo: 'timeout', mensagem: 'Sem resposta da função fiscal.' }
        : { tipo: 'falha', motivo: 'resposta_inesperada', mensagem: 'Falha de comunicação com a função fiscal.' };
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    modo: 'edge',
    async emitir({ documentoId }) {
      const controle = new AbortController();
      const timer = setTimeout(() => controle.abort(), timeoutMs);
      try {
        const resp = await f(`${cfg.urlFuncoes}/nfe-emitir`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': cfg.segredo },
          body: JSON.stringify({ documentoId }),
          signal: controle.signal,
        });
        const texto = await resp.text();
        let corpo: unknown = null;
        try {
          corpo = JSON.parse(texto);
        } catch {
          corpo = null;
        }
        if (corpo && typeof corpo === 'object' && 'tipo' in corpo) return corpo;
        if (RECUSA_ANTES_DE_ENVIAR.has(resp.status)) {
          return { tipo: 'recusada', httpStatus: resp.status, mensagem: 'A função de emissão recusou a chamada.' };
        }
        return { tipo: 'incerta', motivo: 'erro_servidor', httpStatus: resp.status, mensagem: `Função de emissão respondeu HTTP ${resp.status}.` };
      } catch {
        return controle.signal.aborted
          ? { tipo: 'incerta', motivo: 'timeout', httpStatus: null, mensagem: 'Sem resposta da função de emissão.' }
          : { tipo: 'incerta', motivo: 'resposta_inesperada', httpStatus: null, mensagem: 'Falha de comunicação com a função de emissão.' };
      } finally {
        clearTimeout(timer);
      }
    },
    async consultarStatus({ documentoId }) {
      return chamaConsulta(`${cfg.urlFuncoes}/nfe-status`, { documentoId });
    },
    async conciliarInvoice(pedido) {
      return chamaConsulta(`${cfg.urlFuncoes}/nfe-conciliar`, pedido);
    },
    async verificarEmissao() {
      return chamaConsulta(`${cfg.urlFuncoes}/nfe-prontidao`, {}, cfg.timeoutProntidaoMs ?? 8_000);
    },
    async obterXml({ documentoId }) {
      return chamaConsulta(`${cfg.urlFuncoes}/nfe-xml`, { documentoId }, cfg.timeoutArquivoMs ?? 30_000);
    },
    async obterXmlCancelamento({ documentoId }) {
      return chamaConsulta(`${cfg.urlFuncoes}/nfe-xml`, { documentoId, tipo: 'cancelamento' }, cfg.timeoutArquivoMs ?? 30_000);
    },
    async enviarEmail(pedido) {
      const controle = new AbortController();
      const timer = setTimeout(() => controle.abort(), cfg.timeoutEmailMs ?? 90_000);
      try {
        const resp = await f(`${cfg.urlFuncoes}/nfe-email`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': cfg.segredo },
          body: JSON.stringify(pedido),
          signal: controle.signal,
        });
        const texto = await resp.text();
        try {
          const lido = JSON.parse(texto);
          if (lido && typeof lido === 'object' && 'tipo' in lido) return lido;
        } catch {
          // cai nos retornos abaixo
        }
        if (RECUSA_ANTES_DE_ENVIAR.has(resp.status)) {
          return { tipo: 'recusado', motivo: 'chamada_recusada', mensagem: 'A função de e-mail recusou a chamada.' };
        }
        return { tipo: 'incerto', mensagem: `Função de e-mail respondeu HTTP ${resp.status}.` };
      } catch {
        return { tipo: 'incerto', mensagem: controle.signal.aborted ? 'Sem resposta da função de e-mail.' : 'Falha de comunicação com a função de e-mail.' };
      } finally {
        clearTimeout(timer);
      }
    },
    async cancelar(pedido) {
      const controle = new AbortController();
      const timer = setTimeout(() => controle.abort(), cfg.timeoutCancelamentoMs ?? 40_000);
      try {
        const resp = await f(`${cfg.urlFuncoes}/nfe-cancelar`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': cfg.segredo },
          body: JSON.stringify(pedido),
          signal: controle.signal,
        });
        const texto = await resp.text();
        try {
          const lido = JSON.parse(texto);
          if (lido && typeof lido === 'object' && 'tipo' in lido) return lido;
        } catch {
          // cai nos retornos abaixo
        }
        if (RECUSA_ANTES_DE_ENVIAR.has(resp.status)) {
          return { tipo: 'recusado', motivo: 'chamada_recusada', mensagem: 'A função de cancelamento recusou a chamada.' };
        }
        return { tipo: 'incerto', mensagem: `Função de cancelamento respondeu HTTP ${resp.status}.` };
      } catch {
        return { tipo: 'incerto', mensagem: controle.signal.aborted ? 'Sem resposta da função de cancelamento.' : 'Falha de comunicação com a função de cancelamento.' };
      } finally {
        clearTimeout(timer);
      }
    },
    async gerarDanfe({ documentoId }) {
      const controle = new AbortController();
      const timer = setTimeout(() => controle.abort(), cfg.timeoutArquivoMs ?? 30_000);
      try {
        const resp = await f(`${cfg.urlFuncoes}/nfe-danfe`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-fiscal-secret': cfg.segredo },
          body: JSON.stringify({ documentoId }),
          signal: controle.signal,
        });
        if (resp.status === 200 && (resp.headers.get('content-type') ?? '').startsWith('application/pdf')) {
          return {
            tipo: 'pdf',
            pdf: new Uint8Array(await resp.arrayBuffer()),
            xmlSha256: resp.headers.get('x-xml-sha256'),
            folhas: Number(resp.headers.get('x-danfe-folhas')),
          };
        }
        const texto = await resp.text();
        try {
          const lido = JSON.parse(texto);
          if (lido && typeof lido === 'object' && 'tipo' in lido) return lido;
        } catch {
          // cai no retorno abaixo
        }
        return { tipo: 'falha', motivo: resp.status >= 500 ? 'erro_servidor' : 'recusada', mensagem: `Função fiscal respondeu HTTP ${resp.status}.` };
      } catch {
        return controle.signal.aborted
          ? { tipo: 'falha', motivo: 'timeout', mensagem: 'Sem resposta da função fiscal.' }
          : { tipo: 'falha', motivo: 'resposta_inesperada', mensagem: 'Falha de comunicação com a função fiscal.' };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
