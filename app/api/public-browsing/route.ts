import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { createSupabaseAdmin } from '@/lib/supabaseAdmin';
import { PUBLIC_BROWSING_UNAVAILABLE, publicBrowsingEnabled } from '@/lib/publicBrowsing';
export const dynamic = 'force-dynamic';
export async function GET() {
  const headers = { 'Cache-Control': 'no-store' };
  const enabled = await publicBrowsingEnabled().catch(() => null);
  if (enabled === null) {
    return NextResponse.json({ error: PUBLIC_BROWSING_UNAVAILABLE }, { status: 503, headers });
  }
  return NextResponse.json({ enabled }, { headers });
}
export async function PUT(request: NextRequest) {
  try {
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '') || '';
    if (!token) return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
    const auth = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
    const { data: { user }, error } = await auth.auth.getUser(token);
    if (error || !user) return NextResponse.json({ error: 'Sesión inválida' }, { status: 401 });
    const admin = createSupabaseAdmin();
    const { data: profile } = await admin.from('profiles').select('role').eq('id', user.id).maybeSingle();
    if (profile?.role !== 'admin') return NextResponse.json({ error: 'Sin permisos' }, { status: 403 });
    const body = await request.json();
    if (typeof body.enabled !== 'boolean') return NextResponse.json({ error: 'Valor inválido' }, { status: 400 });
    const { data: saved, error: saveError } = await admin.from('site_settings').update({ public_browsing_enabled: body.enabled }).not('public_browsing_enabled', 'is', null).select('public_browsing_enabled');
    if (saveError) throw saveError;
    if (!saved?.length) throw new Error('No existe la configuración del sitio.');
    return NextResponse.json({ enabled: body.enabled });
  } catch { return NextResponse.json({ error: 'No se pudo guardar la configuración.' }, { status: 500 }); }
}
