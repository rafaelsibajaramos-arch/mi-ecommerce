import { NextRequest, NextResponse } from "next/server";
import { revalidateTag, unstable_cache } from "next/cache";
import { errorResponse, requireAdmin } from "@/lib/adminRequest";
import { PUBLIC_BROWSING_UNAVAILABLE, publicSettings, invalidateSettings, SETTINGS_TAG } from "@/lib/publicBrowsing";

export const dynamic = "force-dynamic";

// Solo presentación. Las comprobaciones de permisos se mantienen fuera de la caché.
const displaySettings = unstable_cache(publicSettings, [SETTINGS_TAG], { tags: [SETTINGS_TAG], revalidate: 30 });

export async function GET() {
  const settings = await displaySettings().catch(() => null);
  if (!settings) return errorResponse(PUBLIC_BROWSING_UNAVAILABLE, 503);
  return NextResponse.json(settings, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: NextRequest) {
  const context = await requireAdmin(request);
  if (context instanceof NextResponse) return context;
  const body = await request.json().catch(() => null);
  if (typeof body?.enabled !== "boolean") return errorResponse("Valor inválido.");

  const { data, error } = await context.db.from("site_settings")
    .update({ public_browsing_enabled: body.enabled }).not("public_browsing_enabled", "is", null)
    .select("public_browsing_enabled");
  if (error || !data?.length) return errorResponse("No se pudo guardar la configuración.", 503);

  invalidateSettings();
  revalidateTag(SETTINGS_TAG, { expire: 0 });
  return NextResponse.json({ enabled: body.enabled });
}
