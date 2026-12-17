import { NextResponse, type NextRequest } from 'next/server';
import { COOKIE, PANEL_COOKIE, PANEL_EXTENSION_ID, valid } from '@/lib/session';

// Gate every page on a signed session cookie. /login and /api/health stay open:
// health has to be reachable before you can sign in, or diagnosing a bad
// configuration would require the very session the configuration prevents.
// /api/research/* is Grokbot's door: it has no session, only an ingest key that the
// database checks itself (lib/research-door.ts). /research-submit is the same door as a
// plain form, for when the bot can only drive a browser. Neither reads anything else.
const OPEN = ['/login', '/api/health', '/api/research/', '/research-submit'];

// /panel is iframed by the Chrome extension. It, and /login (which the panel
// shows when signed out), may be framed by that extension and nothing else.
const FRAMEABLE = ['/panel', '/login'];
const isPanel = (path: string) => path === '/panel' || path.startsWith('/panel/');

function withFraming(res: NextResponse, path: string) {
  if (FRAMEABLE.some((p) => path === p || path.startsWith(p + '/'))) {
    res.headers.set('Content-Security-Policy',
      `frame-ancestors 'self' chrome-extension://${PANEL_EXTENSION_ID}`);
  }
  return res;
}

export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const secret = process.env.CONSOLE_PASSWORD;
  const consoleOk = await valid(request.cookies.get(COOKIE)?.value, secret);
  // panel_session only ever counts on /panel (and its server actions, which post to /panel)
  const panelOk = await valid(request.cookies.get(PANEL_COOKIE)?.value, secret, 'panel');
  const ok = consoleOk || (isPanel(path) && panelOk);

  if (OPEN.some((p) => path.startsWith(p))) {
    if (path.startsWith('/login')) {
      const next = request.nextUrl.searchParams.get('next') ?? '';
      const url = request.nextUrl.clone();
      url.search = '';
      if (isPanel(next.split('?')[0]) && (panelOk || consoleOk)) {
        return NextResponse.redirect(new URL(next, request.url));
      }
      if (consoleOk) {
        url.pathname = '/dashboard';
        return NextResponse.redirect(url);
      }
    }
    return withFraming(NextResponse.next(), path);
  }

  if (!ok) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    // keep the panel's ?domain= so signing in lands back on the same company
    const back = isPanel(path) ? path + request.nextUrl.search : path;
    url.search = path === '/' ? '' : `?next=${encodeURIComponent(back)}`;
    return withFraming(NextResponse.redirect(url), path);
  }
  return withFraming(NextResponse.next(), path);
}

export const config = {
  // icon.svg is the app/ file-convention favicon. It has to sit alongside
  // favicon.ico here or the gate redirects it to /login, which is exactly the
  // page where a missing tab icon shows.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg).*)'],
};
