// Máquina de estados de nfe_documentos.status do nosso lado.
//
// A tabela de transições é UMA só, em supabase/functions/_shared/nfe-estado.ts
// (módulo puro, sem dependências externas), usada também pelas Edge Functions que aplicam
// status e webhook. Aqui só se reexporta para o código do Next.
//
// Estado só anda para a frente. O que a Notaas disser que significaria voltar
// (issued → processing, error → queued, ...) é ignorado e vira aviso, nunca
// escrita. O trigger da 0012 garante o essencial no banco (nada volta para
// submitting; issued só vai para cancelled).

export {
  decideTransicao,
  planejaInforme,
  situacaoDocumento,
  LIMITE_EXECUCAO_EDGE_MS,
  type DecisaoTransicao,
  type InformeNotaas,
  type PlanoInforme,
  type SituacaoNfe,
} from '@/supabase/functions/_shared/nfe-estado';
