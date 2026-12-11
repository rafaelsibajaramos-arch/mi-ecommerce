import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requireAdmin } from "../../../../../lib/adminRequest";

export async function POST(request: NextRequest) {
  const context = await requireAdmin(request);
  if (context instanceof NextResponse) return context;

  const body = await request.json().catch(() => null);
  if (!body || !Number.isInteger(body.page) || body.page < 1 || body.page > 1000000 ||
    !["ACTIVE", "REVERTED", "ALL"].includes(body.status) ||
    typeof body.search !== "string" || body.search.length > 500) {
    return errorResponse("Filtros inválidos.");
  }

  const { data, error } = await context.db.rpc("sm_orders_page", {
    p_page: body.page, p_status: body.status, p_search: body.search.trim(),
  }).abortSignal(request.signal);
  if (error) return errorResponse("No se pudieron cargar los pedidos.", 503);
  return NextResponse.json(data, { headers: { "Cache-Control": "private, no-store" } });
}
