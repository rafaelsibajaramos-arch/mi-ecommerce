import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requireAdmin } from "../../../../../lib/adminRequest";

export async function POST(request: NextRequest) {
  const context = await requireAdmin(request);
  if (context instanceof NextResponse) return context;
  const body = await request.json().catch(() => null);
  if (!body || !Number.isInteger(body.page) || body.page < 1 || body.page > 1000000 ||
    typeof body.email !== "string" || body.email.length > 320 || typeof body.credits !== "boolean" ||
    [body.from, body.to].some((d) => d !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(d))) {
    return errorResponse("Filtros inválidos.");
  }
  const { data, error } = await context.db.rpc("sm_wallet_page", {
    p_page: body.page, p_credits: body.credits, p_email: body.email.trim(),
    p_from: body.from || null, p_to: body.to || null,
  }).abortSignal(request.signal);
  if (error) return errorResponse("No se pudieron cargar los movimientos.", 503);
  return NextResponse.json(data, { headers: { "Cache-Control": "private, no-store" } });
}
