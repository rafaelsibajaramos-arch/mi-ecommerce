import { createSupabaseAdmin } from "./supabaseAdmin";

export async function notifyCatalogStockChanged(source: "checkout" | "order-reversal", productIds: string[]) {
  const db = createSupabaseAdmin();
  const channel = db.channel("streamingmayor-catalog-invalidation");
  try {
    await channel.httpSend("catalog-updated", { source, productIds, updatedAt: Date.now() });
  } catch {
    // La compra ya está confirmada. Realtime y la actualización local siguen disponibles.
  } finally {
    await db.removeChannel(channel).catch(() => undefined);
  }
}
