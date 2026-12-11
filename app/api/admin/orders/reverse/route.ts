import { NextRequest, NextResponse } from "next/server";
import { errorResponse, isUuid, requireAdmin } from "../../../../../lib/adminRequest";
import { notifyCatalogStockChanged } from "../../../../../lib/catalogBroadcast";

export async function POST(request: NextRequest) {
  const context = await requireAdmin(request);
  if (context instanceof NextResponse) return context;
  const body = await request.json().catch(() => null);
  if (!isUuid(body?.orderId)) return errorResponse("Debes seleccionar un pedido válido.");

  const { data, error } = await context.db.rpc("sm_reverse_order", {
    p_order_id: body.orderId, p_admin_id: context.user.id,
  });
  if (error) {
    if (error.code === "P0001") return errorResponse(error.message, 409);
    return errorResponse("No se pudo confirmar la reversión. Revisa el historial.", 503);
  }
  await notifyCatalogStockChanged("order-reversal", data.productIds ?? []);
  return NextResponse.json({
    ok: true, refundAmount: Number(data.refund_amount), releasedLicenses: Number(data.released_licenses),
  });
}
