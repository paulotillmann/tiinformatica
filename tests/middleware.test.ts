// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Testa a DECISÃO do middleware sem subir servidor: chama a função exportada
 * com um NextRequest montado à mão e olha a resposta devolvida (um
 * `NextResponse.redirect` traz `location`; um `NextResponse.next()` não).
 *
 * `getSessionCookie` é mockada porque é o único input externo da decisão.
 */

const getSessionCookieMock = vi.fn();

vi.mock('better-auth/cookies', () => ({
  getSessionCookie: (...args: unknown[]) => getSessionCookieMock(...args),
}));

import { NextRequest } from 'next/server';
import { middleware } from '@/middleware';

function requisicao(pathname: string, metodo = 'GET'): NextRequest {
  return new NextRequest(new URL(`https://app.local${pathname}`), {
    method: metodo,
  });
}

describe('middleware', () => {
  beforeEach(() => {
    getSessionCookieMock.mockReset();
    getSessionCookieMock.mockReturnValue(null);
  });

  it('redireciona rotas de API sem sessão', async () => {
    const res = await middleware(requisicao('/api/vendas'));

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/login');
  });

  it('redireciona páginas protegidas sem sessão', async () => {
    const res = await middleware(requisicao('/dashboard'));

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/login');
  });

  it('não redireciona as rotas de autenticação sem sessão', async () => {
    const res = await middleware(requisicao('/api/auth/get-session'));

    expect(res.headers.get('location')).toBeNull();
  });
});
