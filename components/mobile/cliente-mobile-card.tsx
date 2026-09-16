'use client';

import Link from 'next/link';
import {
  User,
  Building,
  Phone,
  MessageSquare,
  MapPin,
  ShoppingBag,
  CheckCircle2,
  XCircle,
  FileText,
} from 'lucide-react';
import type { Cliente } from '@/db/schema/clientes';
import { cn } from '@/lib/utils/cn';

interface ClienteMobileCardProps {
  cliente: Cliente;
}

export function ClienteMobileCard({ cliente }: ClienteMobileCardProps) {
  const isPJ = cliente.tipoPessoa === 'PJ';
  const phone = cliente.celular || cliente.telefone;
  const rawPhone = phone?.replace(/\D/g, '');

  return (
    <div className="group relative rounded-2xl border border-slate-200/90 dark:border-sky-500/20 bg-white dark:bg-[#0a0f1d]/95 p-4 backdrop-blur-md transition-all duration-200 shadow-sm dark:shadow-lg hover:shadow-md space-y-3">
      {/* Top row: Code, Type Badge & Status */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {cliente.codigo && (
            <span className="font-mono text-xs font-bold text-sky-700 dark:text-[#00e5ff] bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-500/30 px-2 py-0.5 rounded-lg">
              #{String(cliente.codigo).padStart(3, '0')}
            </span>
          )}

          <span
            className={cn(
              'text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md border flex items-center gap-1',
              isPJ
                ? 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-500/15 dark:text-purple-300 dark:border-purple-500/30'
                : 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30'
            )}
          >
            {isPJ ? <Building className="h-3 w-3" /> : <User className="h-3 w-3" />}
            <span>{isPJ ? 'Pessoa Jurídica' : 'Pessoa Física'}</span>
          </span>
        </div>

        <span
          className={cn(
            'text-[10px] font-semibold px-2 py-0.5 rounded-full border flex items-center gap-1',
            cliente.ativo
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30'
              : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700'
          )}
        >
          <span className={cn('h-1.5 w-1.5 rounded-full', cliente.ativo ? 'bg-emerald-500' : 'bg-slate-400')} />
          {cliente.ativo ? 'Ativo' : 'Inativo'}
        </span>
      </div>

      {/* Customer Name & Fantasy */}
      <div>
        <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-snug">
          {cliente.nomeRazaoSocial}
        </h3>
        {cliente.nomeFantasia && (
          <p className="text-xs text-slate-500 dark:text-zinc-400 font-medium mt-0.5">
            Fantasia: {cliente.nomeFantasia}
          </p>
        )}
      </div>

      {/* Info Row: Document, Location, Contact */}
      <div className="pt-2 border-t border-slate-100 dark:border-zinc-800/80 space-y-1.5 text-xs text-slate-600 dark:text-zinc-300">
        {cliente.cpfCnpj && (
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
            <FileText className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <span>Doc: {cliente.cpfCnpj}</span>
          </div>
        )}

        {(cliente.cidade || cliente.estado) && (
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
            <MapPin className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <span className="truncate">
              {[cliente.bairro, cliente.cidade, cliente.estado].filter(Boolean).join(' • ')}
            </span>
          </div>
        )}

        {phone && (
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
            <Phone className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <span>{phone}</span>
          </div>
        )}
      </div>

      {/* Action Footer: WhatsApp, Call, Iniciar Venda */}
      <div className="pt-2 border-t border-slate-100 dark:border-zinc-800/80 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {rawPhone && (
            <>
              <a
                href={`https://wa.me/55${rawPhone}?text=Ol%C3%A1%20${encodeURIComponent(cliente.nomeRazaoSocial)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center h-8 w-8 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:border-emerald-500/30 dark:text-emerald-400 active:scale-95 transition-all shadow-2xs cursor-pointer"
                title="Conversar no WhatsApp"
              >
                <MessageSquare className="h-3.5 w-3.5" />
              </a>

              <a
                href={`tel:${rawPhone}`}
                className="inline-flex items-center justify-center h-8 w-8 rounded-xl bg-sky-50 border border-sky-200 text-sky-700 hover:bg-sky-100 dark:bg-sky-500/15 dark:border-sky-500/30 dark:text-sky-400 active:scale-95 transition-all shadow-2xs cursor-pointer"
                title="Ligar para cliente"
              >
                <Phone className="h-3.5 w-3.5" />
              </a>
            </>
          )}
        </div>

        {/* Iniciar Venda Button */}
        <Link
          href={`/mobile/vendas/nova?clienteId=${cliente.id}`}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-[#00e5ff] via-[#38bdf8] to-[#0284c7] text-black text-xs font-bold shadow-xs active:scale-95 transition-transform"
        >
          <ShoppingBag className="h-3.5 w-3.5 stroke-[2.5]" />
          <span>Iniciar Venda</span>
        </Link>
      </div>
    </div>
  );
}
