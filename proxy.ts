import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from '@supabase/ssr';
import { PUBLIC_BROWSING_UNAVAILABLE, publicBrowsingEnabled } from './lib/publicBrowsing';

export async function proxy(request: NextRequest) {
  if (['/', '/contact'].includes(request.nextUrl.pathname)) {
    const enabled = await publicBrowsingEnabled().catch(() => null);
    if (enabled === null) {
      return new NextResponse(PUBLIC_BROWSING_UNAVAILABLE, {
        status: 503,
        headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
    if (enabled) return NextResponse.next({ request });
    const auth = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      cookies: { getAll: () => request.cookies.getAll(), setAll: () => {} },
    });
    const { data, error } = await auth.auth.getUser();
    if (error || !data.user) return NextResponse.redirect(new URL('/login', request.url));
  }
  return NextResponse.next({ request });
}

export const config = {
  matcher: ["/", "/contact", "/admin/:path*", "/account/:path*"],
};
