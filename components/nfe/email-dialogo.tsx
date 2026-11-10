'use client';

// Entrega da NF-e ao cliente por e-mail (Etapa 8). A pessoa confere (e pode
// corrigir) o e-mail do destinatário — vem do cadastro do cliente — e vê o
// que vai anexado. A cópia oculta para a empresa é automática. O servidor
// confere tudo de novo (trava, estado, e-mail, envio repetido) e a Edge
// registra o envio antes de falar com o servidor de e-mail.

import * as React from 'react';
import { Mail, Paperclip } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { enviarNfePorEmail } from '@/app/actions/nfe';
import type { TentativaNfeVisao } from '@/lib/fiscal/nfe-painel';
import { Alerta, Carregando, Dialogo } from './dialogo';

interface Props {
  aberto: boolean;
  onFechar: () => void;
  tentativa: TentativaNfeVisao;
  rotuloVenda: string;
  emailCliente: string | null;
  onConcluido: (mensagem: string) => void;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function EmailDialogo({ aberto, onFechar, tentativa, rotuloVenda, emailCliente, onConcluido }: Props) {
  // Montado só enquanto aberto (ver detalhe-nfe.tsx): o estado nasce limpo.
  const [email, setEmail] = React.useState(emailCliente ?? '');
  const [enviando, setEnviando] = React.useState(false);
  const [erro, setErro] = React.useState<string | null>(null);

  const cancelada = tentativa.situacao === 'CANCELADA';
  const anexos = cancelada
    ? ['XML do evento de cancelamento', 'XML autorizado', 'DANFE (PDF) com a marca de cancelada']
    : ['DANFE (PDF)', 'XML autorizado'];
  const valido = EMAIL.test(email.trim());

  const enviar = async () => {
    if (enviando || !valido) return;
    setEnviando(true);
    setErro(null);
    try {
      const r = await enviarNfePorEmail(tentativa.id, email.trim());
      if (r.success) onConcluido(`NF-e enviada para ${r.data.destinatario}${r.data.copia ? ` (cópia para ${r.data.copia})` : ''}.`);
      else setErro(r.error);
    } catch {
      setErro('Não foi possível concluir agora. Confira o histórico de envios antes de tentar de novo.');
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Dialogo
      aberto={aberto}
      onFechar={onFechar}
      ocupado={enviando}
      largura="lg"
      icone={<Mail size={20} className="text-accent-9" aria-hidden="true" />}
      titulo={cancelada ? 'Enviar cancelamento por e-mail' : 'Enviar NF-e por e-mail'}
      descricao={`${rotuloVenda} · NF-e nº ${tentativa.numero ?? '—'}${tentativa.serie !== null ? ` · série ${tentativa.serie}` : ''}`}
      rodape={
        <>
          <Button variant="outline" onClick={onFechar} disabled={enviando}>Voltar</Button>
          <Button onClick={enviar} disabled={!valido || enviando} aria-busy={enviando} className="gap-1.5" data-acao="confirmar-envio-email">
            {enviando ? <Carregando rotulo="Enviando" /> : <Mail size={14} aria-hidden="true" />}
            Enviar e-mail
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {erro && <Alerta tom="perigo" titulo={erro} />}
        {tentativa.ambiente !== 'producao' && (
          <Alerta tom="atencao" titulo="NF-e de homologação: o e-mail sai marcado como SEM VALOR FISCAL." />
        )}
        <div className="space-y-1.5">
          <label htmlFor="email-destinatario" className="block text-xs font-semibold text-fg-secondary">E-mail do cliente *</label>
          <Input
            id="email-destinatario"
            type="email"
            inputMode="email"
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-required="true"
            aria-invalid={email !== '' && !valido}
            placeholder="cliente@empresa.com.br"
          />
          {!emailCliente && (
            <p className="text-xs text-fg-muted" data-aviso="sem-email">O cliente não tem e-mail no cadastro. Informe aqui (e atualize o cadastro do cliente).</p>
          )}
        </div>
        <div className="rounded-4 border border-border/60 bg-brand-50/60 p-3 text-xs">
          <p className="mb-1 flex items-center gap-1.5 font-semibold text-fg-primary"><Paperclip size={13} aria-hidden="true" /> Anexos</p>
          <ul className="list-disc space-y-0.5 pl-5 text-fg-secondary">
            {anexos.map((a) => <li key={a}>{a}</li>)}
          </ul>
          <p className="mt-2 text-fg-muted">Uma cópia oculta vai para o e-mail da empresa.</p>
        </div>
      </div>
    </Dialogo>
  );
}
