'use client';

import React, { useRef, useState, useEffect, useCallback } from 'react';
import Image from 'next/image';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface BrandItem {
  id: number;
  name: string;
  logo: string;
}

const BRANDS: BrandItem[] = [
  { id: 1, name: 'Dell', logo: '/img/marcas/brand_1_dell.png' },
  { id: 2, name: 'Lenovo', logo: '/img/marcas/brand_2_lenovo.png' },
  { id: 3, name: 'HP', logo: '/img/marcas/brand_3_hp.png' },
  { id: 4, name: 'Intelbras', logo: '/img/marcas/brand_4_intelbras.png' },
  { id: 5, name: 'Microsoft', logo: '/img/marcas/brand_5_microsoft.png' },
  { id: 6, name: 'Kyocera', logo: '/img/marcas/brand_6_kyocera.png' },
  { id: 7, name: 'Brother', logo: '/img/marcas/brand_7_brother.png' },
  { id: 8, name: 'Hikvision', logo: '/img/marcas/brand_8_hikvision.png' },
  { id: 9, name: 'Epson', logo: '/img/marcas/brand_9_epson.png' },
  { id: 10, name: 'Logitech', logo: '/img/marcas/brand_10_logitech.png' },
  { id: 11, name: 'JBL', logo: '/img/marcas/brand_11_jbl.png' },
  { id: 12, name: 'Samsung', logo: '/img/marcas/brand_12_samsung.png' },
  { id: 13, name: 'Acronis', logo: '/img/marcas/brand_13_acronis.png' },
  { id: 14, name: 'Fortinet', logo: '/img/marcas/brand_14_fortinet.png' },
  { id: 15, name: 'HPE Aruba Networking', logo: '/img/marcas/brand_15_aruba.png' },
  { id: 16, name: 'Ubiquiti Networks', logo: '/img/marcas/brand_16_ubiquiti.png' },
];

/**
 * Função de interpolação suave (cubic ease-out) para rolagem ultra-fluida
 */
function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

export function LandingBrandsCarousel() {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [isPaused, setIsPaused] = useState(false);
  const animationFrameRef = useRef<number | null>(null);

  // Rolagem animada customizada super suave (glide fluido)
  const smoothAnimateScroll = useCallback((delta: number, duration = 650) => {
    const el = scrollRef.current;
    if (!el) return;

    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
    }

    const start = el.scrollLeft;
    const maxScroll = el.scrollWidth - el.clientWidth;
    let target = start + delta;

    // Se atingir o fim da fila, volta suavemente ao início
    if (target > maxScroll - 5) {
      if (start >= maxScroll - 10) {
        target = 0;
        duration = 1000;
      } else {
        target = maxScroll;
      }
    } else if (target < 0) {
      target = 0;
    }

    const change = target - start;
    const startTime = performance.now();

    const animate = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(elapsed / duration, 1);
      const eased = easeOutCubic(progress);

      el.scrollLeft = start + change * eased;

      if (progress < 1) {
        animationFrameRef.current = requestAnimationFrame(animate);
      } else {
        animationFrameRef.current = null;
      }
    };

    animationFrameRef.current = requestAnimationFrame(animate);
  }, []);

  // Rolagem manual acionada pelas setas
  const handleScroll = useCallback(
    (direction: 'left' | 'right') => {
      const scrollAmount = 260;
      smoothAnimateScroll(direction === 'left' ? -scrollAmount : scrollAmount, 600);
    },
    [smoothAnimateScroll]
  );

  // Rolagem automática suave a cada 3.2s (pausando ao passar o mouse ou tocar)
  useEffect(() => {
    if (isPaused) return;

    const interval = setInterval(() => {
      smoothAnimateScroll(220, 750);
    }, 3200);

    return () => {
      clearInterval(interval);
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
      }
    };
  }, [isPaused, smoothAnimateScroll]);

  return (
    <div className="w-full mb-14 sm:mb-16 relative">
      {/* Título "Marcas parceiras" com linhas divisórias gradientes para o tema escuro */}
      <div className="flex items-center justify-center gap-4 sm:gap-6 mb-6 sm:mb-8 px-2">
        <div className="h-px bg-gradient-to-r from-transparent via-cyan-500/40 to-cyan-500/80 flex-1" />
        <h3 className="font-tight font-extrabold italic text-white text-xl sm:text-2xl lg:text-3xl tracking-tight shrink-0 select-none drop-shadow-[0_0_12px_rgba(0,240,255,0.3)]">
          Marcas parceiras
        </h3>
        <div className="h-px bg-gradient-to-l from-transparent via-cyan-500/40 to-cyan-500/80 flex-1" />
      </div>

      {/* Carrossel Horizontal sem Fundo / sem Quadro — Apenas Setas e Logos */}
      <div
        className="relative flex items-center gap-1 sm:gap-3"
        onMouseEnter={() => setIsPaused(true)}
        onMouseLeave={() => setIsPaused(false)}
        onTouchStart={() => setIsPaused(true)}
        onTouchEnd={() => setIsPaused(false)}
      >
        {/* Seta Esquerda — Sem fundo branco, ícone branco ampliado */}
        <button
          type="button"
          onClick={() => {
            setIsPaused(true);
            handleScroll('left');
          }}
          className="p-1 sm:p-2 bg-transparent text-white hover:text-cyan-400 transition-all hover:scale-125 active:scale-95 shrink-0 z-10 cursor-pointer drop-shadow-[0_0_12px_rgba(0,240,255,0.4)] focus:outline-none"
          aria-label="Rolar marcas para a esquerda"
        >
          <ChevronLeft className="w-8 h-8 sm:w-11 sm:h-11 md:w-12 md:h-12 stroke-[2.2]" />
        </button>

        {/* Trilho de Rolagem com Marcas — Sem barra de rolagem visível */}
        <div
          ref={scrollRef}
          className="marcas-scrollbar overflow-x-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden flex items-center gap-4 sm:gap-6 py-4 px-2 w-full select-none"
        >
          {BRANDS.map((brand) => (
            <div
              key={brand.id}
              className="flex flex-col items-center gap-2 shrink-0 group cursor-pointer"
              title={brand.name}
            >
              {/* Círculo da Marca com Logo Ampliada */}
              <div className="w-24 h-24 sm:w-28 sm:h-28 md:w-32 md:h-32 rounded-full bg-white border-2 border-white/90 shadow-[0_6px_20px_rgba(0,0,0,0.45)] flex items-center justify-center p-2.5 sm:p-3 group-hover:border-cyan-400 group-hover:scale-105 group-hover:shadow-[0_0_25px_rgba(0,240,255,0.5)] transition-all duration-300">
                <div className="relative w-full h-full flex items-center justify-center">
                  <Image
                    src={brand.logo}
                    alt={brand.name}
                    width={140}
                    height={70}
                    className="object-contain max-h-12 sm:max-h-14 md:max-h-16 w-auto max-w-[90%] md:max-w-[92%] group-hover:scale-110 transition-transform duration-300 drop-shadow-xs"
                  />
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Seta Direita — Sem fundo branco, ícone branco ampliado */}
        <button
          type="button"
          onClick={() => {
            setIsPaused(true);
            handleScroll('right');
          }}
          className="p-1 sm:p-2 bg-transparent text-white hover:text-cyan-400 transition-all hover:scale-125 active:scale-95 shrink-0 z-10 cursor-pointer drop-shadow-[0_0_12px_rgba(0,240,255,0.4)] focus:outline-none"
          aria-label="Rolar marcas para a direita"
        >
          <ChevronRight className="w-8 h-8 sm:w-11 sm:h-11 md:w-12 md:h-12 stroke-[2.2]" />
        </button>
      </div>
    </div>
  );
}
