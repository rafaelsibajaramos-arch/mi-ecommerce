import { NextRequest, NextResponse } from "next/server";
import { errorResponse, isUuid, requireUser } from "../../../lib/adminRequest";
import { notifyCatalogStockChanged } from "../../../lib/catalogBroadcast";

const errors: Record<string, string> = {
  INVALID_CART: "Revisa las cantidades del carrito.",
  PROFILE_MISSING: "No encontramos un perfil activo para tu sesión. Contacta a soporte.",
  INSUFFICIENT_BALANCE: "Saldo insuficiente para esta compra.",
  PRODUCT_UNAVAILABLE: "Algún producto o variante ya no está disponible. Actualiza el catálogo.",
  PRICE_CHANGED: "El precio cambió. Vuelve a añadir el producto con el precio actualizado.",
  INSUFFICIENT_STOCK: "No hay suficientes licencias disponibles para completar tu compra.",
  REQUEST_USED: "Esta solicitud ya se procesó. Revisa tus pedidos.",
};

export async function POST(request: NextRequest) {
  const context = await requireUser(request);
  if (context instanceof NextResponse) return context;
  const body = await request.json().catch(() => null);
  if (!Array.isArray(body?.cart) || !body.cart.length) return errorResponse("Tu carrito está vacío.");
  // Los clientes abiertos antes de la publicación aún no envían requestId.
  const requestId = body.requestId ?? crypto.randomUUID();
  if (!isUuid(requestId)) return errorResponse("Identificador de compra inválido.");
  const cart = [];
  for (const item of body.cart) {
    if (!isUuid(item?.id) || (item.variantId != null && !isUuid(item.variantId)) ||
        !Number.isSafeInteger(item.quantity) || item.quantity <= 0 || item.quantity > 2147483647 ||
        !Number.isFinite(item.price) || item.price < 0) {
      return errorResponse("Hay un producto inválido en el carrito.");
    }
    cart.push({ id: item.id, variant_id: item.variantId ?? null, quantity: item.quantity, price: item.price });
  }

  // Postgres valida los precios y el inventario con las filas bloqueadas. El usuario
  // siempre viene del token verificado, nunca del correo ni del cuerpo de la petición.
  const { data, error } = await context.db.rpc("sm_checkout", {
    p_user: context.user.id, p_cart: cart, p_request: requestId,
  });
  if (error || !data?.receipt?.id) {
    const message = error?.code === "P0001" && errors[error.message];
    if (message) return errorResponse(message, 409);
    console.error("[checkout] Falló la confirmación", { code: error?.code });
    return errorResponse("No pudimos confirmar la compra. Revisa tus pedidos antes de modificar el carrito.", 503);
  }

  const receipt = data.receipt;
  const productIds = Array.from(new Set<string>([
    ...cart.map((line) => line.id),
    ...receipt.items.map((item: { product_id: string }) => item.product_id),
  ]));
  if (!data.repeated) await notifyCatalogStockChanged("checkout", productIds);
  return NextResponse.json({
    ok: true, orderId: receipt.id, orderNumber: receipt.order_number,
    redirectTo: "/account/orders", receipt, productIds,
  }, { headers: { "Cache-Control": "private, no-store" } });
}
