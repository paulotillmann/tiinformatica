'use client';

import React from 'react';
import Image from 'next/image';

function InstagramIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect width="20" height="20" x="2" y="2" rx="5" ry="5" />
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
      <line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />
    </svg>
  );
}

export function LandingFooter() {

  return (
    <footer className="bg-[#02050c] border-t border-cyan-500/15 pt-2 sm:pt-3 pb-0 relative overflow-hidden">
      {/* Background glow sutil */}
      <div className="pointer-events-none absolute bottom-0 left-1/2 -translate-x-1/2 w-[600px] h-[200px] bg-cyan-500/5 blur-[100px]" />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10 py-4 sm:py-5">
        {/* Linha: Copyright + Instagram Oficial */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-400 font-sans">
          <p>© {new Date().getFullYear()} TI Informática — Todos os direitos reservados</p>

          <div className="flex items-center gap-4">
            <a
              href="https://www.instagram.com/tiinformaticanet"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 text-xs sm:text-sm text-slate-300 hover:text-pink-400 transition-all group"
              title="Siga a TI Informática no Instagram"
            >
              <InstagramIcon className="w-4 h-4 text-pink-400 group-hover:scale-110 transition-transform" />
              <span className="font-tight font-medium text-slate-300 group-hover:text-white transition-colors">@tiinformaticanet</span>
            </a>
          </div>
        </div>
      </div>

      {/* Barra Inferior com a mesma paleta da página em tom mais claro (#0a1936) */}
      <div className="w-full bg-[#0a1936] border-t border-cyan-500/20 text-slate-300 py-3.5 px-4 sm:px-6 lg:px-8 relative z-20 shadow-[0_-4px_12px_rgba(0,0,0,0.3)]">
        <div className="max-w-7xl mx-auto flex flex-col lg:flex-row items-center justify-between gap-3 sm:gap-4">
          {/* Logo da TI Informática à esquerda (+12px: 48x48) */}
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="relative w-12 h-12">
              <Image
                src="/img/logo_tiinformatica.png"
                alt="TI Informática"
                width={48}
                height={48}
                className="object-contain w-full h-full"
              />
            </div>
          </div>

          {/* Dados Oficiais da Empresa no Centro */}
          <div className="flex flex-col items-center justify-center text-center font-sans px-2">
            <div className="text-[11px] sm:text-xs text-slate-300 leading-relaxed flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5">
              <span className="font-bold text-white tracking-wide uppercase">TI INFORMÁTICA</span>
              <span>Avenida Teodolino Pereira de Araújo, 1273 - Sala 511</span>
              <span>Centro</span>
              <span>38440-062</span>
              <span>Araguari</span>
              <span>MG</span>
              <span className="font-semibold text-cyan-200">14.133.397/0001-02</span>
            </div>
            <div className="text-[11px] sm:text-xs mt-0.5 font-medium">
              <a
                href="https://wa.me/5534993390722"
                target="_blank"
                rel="noopener noreferrer"
                className="text-cyan-400 hover:text-cyan-300 hover:underline transition-colors font-semibold"
              >
                (34) 99339-0722
              </a>
            </div>
          </div>

          {/* TECHNOCODE à direita com logo branca (+8px: 40x40) */}
          <div className="flex items-center gap-2 shrink-0">
            <a
              href="https://wa.me/5534988322462?text=Ol%C3%A1%20Paulo%2C%20gostaria%20de%20um%20or%C3%A7amento%20de%20desenvolvimento"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2.5 hover:opacity-80 transition-opacity"
              title="TECHNOCODE Desenvolvimento de Sistemas"
            >
              <div className="relative w-10 h-10 flex items-center justify-center">
                <Image
                  src="/img/technocode-logo-white.png"
                  alt="TECHNOCODE"
                  width={40}
                  height={40}
                  className="object-contain w-full h-full drop-shadow-[0_0_6px_rgba(255,255,255,0.3)]"
                />
              </div>
              <span className="font-black text-xs sm:text-sm text-white tracking-tight font-tight">
                TECHNOCODE
              </span>
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
