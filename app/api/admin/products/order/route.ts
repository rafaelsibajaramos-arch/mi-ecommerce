import { NextRequest, NextResponse } from "next/server";
import { errorResponse, isUuid, requireAdmin } from "../../../../../lib/adminRequest";

export async function POST(request: NextRequest) {
  const context = await requireAdmin(request);
  if (context instanceof NextResponse) return context;
  const body = await request.json().catch(() => null);
  if (!Array.isArray(body?.changes) || !body.changes.length || body.changes.length > 1000 ||
      !body.changes.every((c: Record<string, unknown>) => isUuid(c?.id) &&
        Number.isInteger(c.position) && (c.previous === null || Number.isInteger(c.previous)))) {
    return errorResponse("Orden inválido.");
  }
  const { error } = await context.db.rpc("sm_sort_products", { p_changes: body.changes });
  if (error) return errorResponse("No se pudo guardar el orden. Actualiza el listado.", 409);
  return NextResponse.json({ ok: true });
}
