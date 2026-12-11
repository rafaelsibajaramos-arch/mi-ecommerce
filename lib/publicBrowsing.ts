import { createSupabaseAdmin } from './supabaseAdmin';

export const PUBLIC_BROWSING_UNAVAILABLE = 'La configuración de la tienda no está disponible temporalmente.';

let pendingRead: Promise<boolean> | undefined;

async function readPublicBrowsing(): Promise<boolean> {
  const { data, error } = await createSupabaseAdmin()
    .from('site_settings')
    .select('public_browsing_enabled')
    .limit(1)
    .abortSignal(AbortSignal.timeout(3_000))
    .maybeSingle();
  if (error) throw error;
  return data?.public_browsing_enabled === true;
}

export function publicBrowsingEnabled(): Promise<boolean> {
  return pendingRead ??= readPublicBrowsing().finally(() => {
    pendingRead = undefined;
  });
}
