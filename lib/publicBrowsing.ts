import { createSupabaseAdmin } from "./supabaseAdmin";

export const PUBLIC_BROWSING_UNAVAILABLE = "La configuración de la tienda no está disponible temporalmente.";
export const SETTINGS_TAG = "streamingmayor-public-settings";

type Settings = { enabled: boolean; faviconUrl: string | null };
let pendingRead: Promise<Settings> | undefined;

async function readSettings(): Promise<Settings> {
  const { data, error } = await createSupabaseAdmin()
    .from("site_settings")
    .select("public_browsing_enabled, favicon_url")
    .limit(1)
    .abortSignal(AbortSignal.timeout(3_000))
    .maybeSingle();
  if (error) throw error;
  return { enabled: data?.public_browsing_enabled === true, faviconUrl: data?.favicon_url ?? null };
}

export function invalidateSettings() {
  pendingRead = undefined;
}

export function publicSettings() {
  if (pendingRead) return pendingRead;
  const request = readSettings().finally(() => {
    if (pendingRead === request) pendingRead = undefined;
  });
  pendingRead = request;
  return request;
}

// La autorización del proxy y del catálogo requiere el estado actual, incluso si
// otra instancia acaba de desactivar la exploración pública.
export async function publicBrowsingEnabled() {
  return (await publicSettings()).enabled;
}
