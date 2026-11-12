import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import type { OSRow } from '@/components/ordens-servico/types';
import {
  TIPO_SERVICO_LABELS,
  STATUS_OS_LABELS,
  PRIORIDADE_LABELS,
  type TipoServico,
  type StatusOS,
  type PrioridadeOS,
} from '@/components/ordens-servico/types';

/**
 * Escapa strings para uso seguro dentro de HTML.
 */
function escapeHtml(str: string | null | undefined): string {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Formata data e hora com fallback seguro.
 */
function formatarDataHora(dateStr: string | Date | null | undefined): string {
  if (!dateStr) return '—';
  try {
    const d = typeof dateStr === 'string' ? new Date(dateStr) : dateStr;
    if (Number.isNaN(d.getTime())) return '—';
    return format(d, "dd/MM/yyyy 'às' HH:mm", { locale: ptBR });
  } catch {
    return '—';
  }
}

/**
 * Gera o documento HTML formatado com bordas e estética inspirada no
 * formulário de detalhes da OS do sistema TIinformática, abrindo
 * automaticamente a caixa de diálogo nativa de impressão/Salvar como PDF.
 */
export function imprimirOSConcluidaPdf(os: OSRow): void {
  const numeroOS = String(os.numero ?? '').padStart(4, '0');
  const tipoLabel = TIPO_SERVICO_LABELS[os.tipoServico as TipoServico] || os.tipoServico;
  const statusLabel = STATUS_OS_LABELS[os.status as StatusOS] || os.status;
  const prioridadeLabel = PRIORIDADE_LABELS[os.prioridade as PrioridadeOS] || os.prioridade;

  const dataAberturaFmt = formatarDataHora(os.dataAbertura);
  const dataConclusaoFmt = formatarDataHora(os.dataConclusao || os.updatedAt);
  const dataEmissaoFmt = format(new Date(), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR });

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>Ordem de Serviço #${numeroOS} - ${escapeHtml(os.titulo)}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 12mm 14mm 12mm 14mm;
    }

    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }

    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      color: #0f172a;
      background: #ffffff;
      font-size: 11pt;
      line-height: 1.45;
      padding: 0;
    }

    /* Container com borda elegante cercando o documento */
    .os-container {
      width: 100%;
      border: 1.5px solid #cbd5e1;
      border-radius: 12px;
      overflow: hidden;
      background: #ffffff;
    }

    /* Cabeçalho Institucional */
    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 16px 20px;
      background: linear-gradient(135deg, #050811 0%, #0a1329 100%);
      color: #ffffff;
      border-bottom: 2px solid #00e5ff;
    }

    .brand-section {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .brand-logo {
      width: 44px;
      height: 44px;
      object-fit: contain;
    }

    .brand-text h1 {
      font-size: 16pt;
      font-weight: 800;
      letter-spacing: -0.5px;
      line-height: 1.1;
      color: #ffffff;
    }

    .brand-text h1 span {
      color: #00e5ff;
    }

    .brand-text p {
      font-size: 8pt;
      color: #94a3b8;
      letter-spacing: 0.5px;
      text-transform: uppercase;
      font-weight: 600;
      margin-top: 2px;
    }

    .os-badge-box {
      text-align: right;
    }

    .os-badge-box .badge-title {
      font-size: 8pt;
      font-weight: 700;
      letter-spacing: 1px;
      text-transform: uppercase;
      color: #38bdf8;
    }

    .os-badge-box .badge-number {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 20pt;
      font-weight: 800;
      color: #ffffff;
      line-height: 1;
      margin-top: 2px;
    }

    /* Faixa de Título e Status */
    .os-title-bar {
      padding: 14px 20px;
      background: #f8fafc;
      border-bottom: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
    }

    .os-title-bar h2 {
      font-size: 13pt;
      font-weight: 700;
      color: #0f172a;
      flex: 1;
    }

    .tags-container {
      display: flex;
      gap: 8px;
      align-items: center;
      white-space: nowrap;
    }

    .tag {
      font-size: 8pt;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      padding: 4px 10px;
      border-radius: 9999px;
      display: inline-block;
    }

    .tag-concluido {
      background: #dcfce7;
      color: #166534;
      border: 1px solid #86efac;
    }

    .tag-prioridade {
      background: #f1f5f9;
      color: #334155;
      border: 1px solid #cbd5e1;
    }

    /* Conteúdo interno */
    .content-body {
      padding: 18px 20px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    /* Grid de Informações Básicas com Borda */
    .info-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 10px;
    }

    .info-card {
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 9px 12px;
      background: #f8fafc;
    }

    .info-label {
      font-size: 7.5pt;
      font-weight: 700;
      letter-spacing: 0.6px;
      text-transform: uppercase;
      color: #64748b;
      margin-bottom: 3px;
      display: flex;
      align-items: center;
      gap: 5px;
    }

    .info-value {
      font-size: 10pt;
      font-weight: 600;
      color: #0f172a;
      word-break: break-word;
    }

    /* Blocos de Texto Grande (Descrição e Solução) */
    .section-box {
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      background: #ffffff;
      overflow: hidden;
    }

    .section-header {
      padding: 8px 14px;
      background: #f1f5f9;
      border-bottom: 1px solid #e2e8f0;
      font-size: 8pt;
      font-weight: 800;
      letter-spacing: 0.6px;
      text-transform: uppercase;
      color: #475569;
    }

    .section-content {
      padding: 12px 14px;
      font-size: 10pt;
      color: #1e293b;
      white-space: pre-wrap;
      line-height: 1.5;
    }

    /* Destaque para a Solução Técnica Aplicada */
    .section-box-solution {
      border: 1.5px solid #10b981;
      border-radius: 8px;
      background: #ffffff;
      overflow: hidden;
    }

    .section-box-solution .section-header {
      background: #ecfdf5;
      border-bottom: 1.5px solid #a7f3d0;
      color: #065f46;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .section-box-solution .section-content {
      background: #f0fdf4;
      color: #064e3b;
      font-size: 10pt;
      font-weight: 500;
      line-height: 1.55;
    }

    /* Rodapé institucional */
    .footer {
      padding: 10px 20px;
      background: #f8fafc;
      border-top: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 7.5pt;
      color: #64748b;
    }

    .footer strong {
      color: #334155;
    }

    @media print {
      body {
        background: #ffffff !important;
      }
      .os-container {
        border-color: #94a3b8;
      }
    }
  </style>
</head>
<body>
  <div class="os-container">
    <!-- Cabeçalho Institucional -->
    <div class="header">
      <div class="brand-section">
        <img src="/img/logo_tiinformatica.png" alt="Logo TIinformática" class="brand-logo" onerror="this.style.display='none'" />
        <div class="brand-text">
          <h1>TI<span>informática</span></h1>
          <p>Gestão Empresarial Cloud &amp; Suporte Técnico</p>
        </div>
      </div>
      <div class="os-badge-box">
        <div class="badge-title">Ordem de Serviço</div>
        <div class="badge-number">#${numeroOS}</div>
      </div>
    </div>

    <!-- Barra de Título e Status -->
    <div class="os-title-bar">
      <h2>${escapeHtml(os.titulo)}</h2>
      <div class="tags-container">
        <span class="tag tag-concluido">${escapeHtml(statusLabel)}</span>
        <span class="tag tag-prioridade">Prioridade ${escapeHtml(prioridadeLabel)}</span>
      </div>
    </div>

    <!-- Corpo com Informações em Caixas com Bordas -->
    <div class="content-body">
      <!-- Grid de 4 ou 6 cards informativos -->
      <div class="info-grid">
        <div class="info-card">
          <div class="info-label">Tipo de Atendimento</div>
          <div class="info-value">${escapeHtml(tipoLabel)}</div>
        </div>

        <div class="info-card">
          <div class="info-label">Cliente / Razão Social</div>
          <div class="info-value">${escapeHtml(os.clienteNome || 'Cliente não vinculado')}</div>
        </div>

        <div class="info-card">
          <div class="info-label">Data e Hora de Abertura</div>
          <div class="info-value">${escapeHtml(dataAberturaFmt)}</div>
        </div>

        <div class="info-card">
          <div class="info-label">Data e Hora de Conclusão</div>
          <div class="info-value">${escapeHtml(dataConclusaoFmt)}</div>
        </div>

        <div class="info-card">
          <div class="info-label">Técnico Responsável</div>
          <div class="info-value">${escapeHtml(os.tecnicoNome || 'Não informado')}</div>
        </div>

        <div class="info-card">
          <div class="info-label">Contato / Telefone</div>
          <div class="info-value">${escapeHtml(os.contatoNome || 'Não informado')}${os.contatoTelefone ? ` · ${escapeHtml(os.contatoTelefone)}` : ''}</div>
        </div>
      </div>

      <!-- Descrição do Problema / Chamado -->
      <div class="section-box">
        <div class="section-header">Descrição do Atendimento / Problema Relatado</div>
        <div class="section-content">${escapeHtml(os.descricao || 'Nenhuma descrição informada na abertura.')}</div>
      </div>

      <!-- Solução Técnica Aplicada (Destaque Verde) -->
      <div class="section-box-solution">
        <div class="section-header">
          <span>Solução Técnica Aplicada</span>
          <span style="font-size: 7.5pt; font-weight: 700; color: #047857;">SERVIÇO CONCLUÍDO</span>
        </div>
        <div class="section-content">${escapeHtml(os.solucaoAplicada || 'Atendimento concluído e testado com sucesso.')}</div>
      </div>

      ${os.observacoesInternas ? `
      <!-- Observações Internas (se houver) -->
      <div class="section-box">
        <div class="section-header">Observações Internas</div>
        <div class="section-content">${escapeHtml(os.observacoesInternas)}</div>
      </div>
      ` : ''}
    </div>

    <!-- Rodapé -->
    <div class="footer">
      <div>
        <strong>TIinformática</strong> — Soluções em Tecnologia &amp; Suporte
      </div>
      <div>
        Documento gerado em: <strong>${escapeHtml(dataEmissaoFmt)}</strong>
      </div>
    </div>
  </div>

  <script>
    window.addEventListener('load', function() {
      // Dispara a impressão nativa/salvar PDF imediatamente após o carregamento
      setTimeout(function() {
        window.focus();
        window.print();
      }, 250);
    });
  </script>
</body>
</html>`;

  // Cria um iframe invisível ou abre em nova aba para imprimir
  const printWindow = window.open('', '_blank', 'width=860,height=920');
  if (printWindow) {
    printWindow.document.open();
    printWindow.document.write(html);
    printWindow.document.close();
  } else {
    // Fallback: se pop-up bloqueado, usa um iframe temporário
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = 'none';
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    if (doc) {
      doc.open();
      doc.write(html);
      doc.close();
      iframe.contentWindow?.focus();
      setTimeout(() => {
        iframe.contentWindow?.print();
        setTimeout(() => document.body.removeChild(iframe), 2000);
      }, 300);
    }
  }
}

