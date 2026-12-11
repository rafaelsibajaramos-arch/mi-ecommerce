import { NextRequest, NextResponse } from "next/server";
import { errorResponse, isUuid, requireAdmin } from "../../../../../lib/adminRequest";

export async function POST(request: NextRequest) {
  const context = await requireAdmin(request);
  if (context instanceof NextResponse) return context;
  const body = await request.json().catch(() => null);
  if (!isUuid(body?.userId) || !["credit", "debit"].includes(body.type) ||
      (body.reverseId != null ? !isUuid(body.reverseId) || body.type !== "debit"
        : !Number.isFinite(body.amount) || body.amount <= 0)) {
    return errorResponse("Movimiento inválido.");
  }
  const { data, error } = await context.db.rpc("sm_manual_wallet", {
    p_admin: context.user.id, p_user: body.userId, p_type: body.type,
    p_amount: body.reverseId ? null : body.amount, p_reverse: body.reverseId ?? null,
  });
  if (error?.message === "INSUFFICIENT_BALANCE") return errorResponse("Saldo insuficiente o cliente inactivo.");
  if (error?.message === "INVALID_REVERSAL") return errorResponse("La recarga ya fue revertida o no es manual.", 409);
  if (error) return errorResponse("No se pudo confirmar el movimiento. Revisa el historial antes de repetirlo.", 503);
  return NextResponse.json(data);
}
