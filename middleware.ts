import { NextResponse, type NextRequest } from 'next/server';
import { getSessionCookie } from 'better-auth/cookies';

// Rotas públicas — o restante exige sessão Better-Auth.
//
// C-1: `/api/webhooks` entra aqui porque o Base ERP chama o webhook fiscal
// (`/api/webhooks/base-erp`) como servidor, sem cookie de sessão nenhum. O
// matcher abaixo casa esse path (ele não tem ponto), então sem esta entrada o
// POST do Base ERP era redirecionado para /login e o handler nunca rodava —
// nenhuma nota saía de NFE_REQUESTED. O prefixo é o mínimo possível de
// propósito: liberar `/api` inteiro abriria rotas que precisam continuar
// protegidas. A autenticação do webhook NÃO é a sessão: é o header
// `asaas-access-token`, validado dentro do próprio handler da rota.
const PUBLIC_PATHS = [
  '/login',
  '/registro',
  '/mobile',
  '/api/auth',
  '/api/webhooks',
];

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  const sessionCookie = getSessionCookie(req);

  // Se já autenticado e tentar acessar as páginas de login
  if (sessionCookie) {
    if (pathname === '/mobile') {
      return NextResponse.redirect(new URL('/mobile/dashboard', req.url));
    }
    if (pathname === '/login' || pathname === '/registro') {
      return NextResponse.redirect(new URL('/dashboard', req.url));
    }
  }

  // Permite acesso às rotas públicas exatas ou prefixadas (incluindo a Landing Page em '/')
  if (
    pathname === '/' ||
    pathname === '/mobile' ||
    PUBLIC_PATHS.some((p) => p !== '/mobile' && pathname.startsWith(p))
  ) {
    return NextResponse.next();
  }

  // Se não autenticado
  if (!sessionCookie) {
    // Se o usuário estava tentando acessar qualquer rota mobile (/mobile/*)
    if (pathname.startsWith('/mobile/')) {
      const mobileLoginUrl = new URL('/mobile', req.url);
      mobileLoginUrl.searchParams.set('redirect', pathname);
      return NextResponse.redirect(mobileLoginUrl);
    }

    // Caso contrário, redireciona para o login desktop
    const loginUrl = new URL('/login', req.url);
    loginUrl.searchParams.set('redirect', pathname);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\..*).*)'],
};

