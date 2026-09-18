// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * C-1: o webhook do Base ERP é a ÚNICA coisa que move uma nota de
 * NFE_REQUESTED para NFE_AUTHORIZED/NFE_ERROR. Se o middleware redireciona o
 * POST do Base ERP para /login, o handler da rota nunca roda e todo o fluxo
 * assíncrono é código morto — sem nenhum teste falhando, porque os testes da
 * rota chamam `POST` direto e pulam o middleware.
 *
 * Este arquivo testa a DECISÃO do middleware sem subir servidor: chama a
 * função exportada com um NextRequest montado à mão e olha a resposta
 * devolvida (um `NextResponse.redirect` traz `location`; um
 * `NextResponse.next()` não).
 *
 * `getSessionCookie` é mockada porque é o único input externo da decisão —
 * o que interessa aqui é o caminho SEM sessão, que é o do Base ERP.
 */

const getSessionCookieMock = vi.fn();

vi.mock('better-auth/cookies', () => ({
  getSessionCookie: (...args: unknown[]) => getSessionCookieMock(...args),
}));

import { NextRequest } from 'next/server';
import { middleware, config } from '@/middleware';

function requisicao(pathname: string, metodo = 'GET'): NextRequest {
  return new NextRequest(new URL(`https://app.local${pathname}`), {
    method: metodo,
  });
}

/**
 * O matcher do Next é uma string de regex no formato de path. Reproduzi-lo
 * aqui é o que prova que o middleware REALMENTE roda para o path do webhook —
 * sem isso, "a rota é pública" seria uma afirmação sobre código que nunca
 * executa.
 */
function matcherCasa(pathname: string): boolean {
  return config.matcher.some((padrao) =>
    new RegExp(`^${padrao}$`).test(pathname),
  );
}

const CAMINHO_WEBHOOK = '/api/webhooks/base-erp';

describe('middleware', () => {
  beforeEach(() => {
    getSessionCookieMock.mockReset();
    getSessionCookieMock.mockReturnValue(null);
  });

  it('o matcher casa o path do webhook — o middleware roda para ele', () => {
    expect(matcherCasa(CAMINHO_WEBHOOK)).toBe(true);
  });

  // C-1 — a asserção que sustenta a correção.
  it('C-1: NÃO redireciona o POST do webhook do Base ERP quando não há sessão', async () => {
    const res = await middleware(requisicao(CAMINHO_WEBHOOK, 'POST'));

    expect(res.headers.get('location')).toBeNull();
    expect(res.status).toBe(200);
  });

  it('C-1: qualquer rota sob /api/webhooks é pública, não só a do Base ERP', async () => {
    const res = await middleware(requisicao('/api/webhooks/outro', 'POST'));

    expect(res.headers.get('location')).toBeNull();
  });

  // Escopo mínimo: liberar /api inteiro abriria rotas que devem continuar
  // protegidas. Estes dois testes quebram se alguém "resolver" o C-1
  // colocando '/api' em PUBLIC_PATHS.
  it('continua redirecionando outras rotas de API sem sessão', async () => {
    const res = await middleware(requisicao('/api/vendas'));

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/login');
  });

  it('continua redirecionando páginas protegidas sem sessão', async () => {
    const res = await middleware(requisicao('/dashboard'));

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/login');
  });

  it('não redireciona o webhook nem quando existe cookie de sessão', async () => {
    getSessionCookieMock.mockReturnValue('cookie-qualquer');

    const res = await middleware(requisicao(CAMINHO_WEBHOOK, 'POST'));

    expect(res.headers.get('location')).toBeNull();
  });
});
