import { NextRequest, NextResponse } from "next/server";
import { parseFlatMessage } from "./protocol";

export function json(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export function fail(error: string, status = 400) {
  return json({ ok: false, error }, status);
}

// Vercel termina TLS en el proxy. Fuera de Vercel solo aceptar una URL HTTPS.
export function secure(request: NextRequest) {
  const proto = request.headers.get("x-forwarded-proto");
  return request.nextUrl.protocol === "https:" && (!proto || proto === "https");
}

export async function readSmallBody(request: NextRequest) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" ||
      Number(request.headers.get("content-length")) > 2048 || !request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let count = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      count += value.length;
      if (count > 2048) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    const value = parseFlatMessage(raw);
    return value === null ? null : { raw, value };
  } catch { return null; }
}

const hits = new Map<string, { until: number; count: number }>();
// Limitar incluso peticiones sin firma antes de acceder a Supabase. El límite
// persistente por equipo vinculado está dentro de nq_ingreso.
export function throttle(request: NextRequest) {
  const key = (process.env.VERCEL ? request.headers.get("x-vercel-forwarded-for") : null)?.slice(0, 64) || "shared";
  const now = Date.now();
  if (hits.size >= 1024) {
    for (const [k, value] of hits) if (value.until < now) hits.delete(k);
    if (hits.size >= 1024 && !hits.has(key)) return true;
  }
  const hit = hits.get(key);
  if (hit && hit.until > now) return ++hit.count > 120;
  hits.set(key, { until: now + 60000, count: 1 });
  return false;
}

export function dbError(error: { code?: string; message?: string }) {
  const messages: Record<string, string> = {
    CHANNEL_OFFLINE: "El receptor de Nequi no está disponible. Si ya pagaste, contacta con soporte y evita repetir el envío.",
    FORBIDDEN: "Acceso denegado.", INVALID: "Revisa los datos ingresados.",
    INVALID_PARTITION: "Los nombres y apellidos deben conservar todas las palabras del aviso.",
    CONFLICT: "El registro cambió o ya fue procesado. Actualiza el panel.",
    UNVERIFIED: "Falta comprobar el movimiento bancario y su monto exacto.",
    NO_MATCH: "El nombre, apellido, monto o momento de la solicitud no coincide.",
    EMAIL_UNKNOWN: "No hay una única cuenta activa con ese correo. Compruébalo antes de aprobar.",
    EMAIL_MISMATCH: "El correo no corresponde a las solicitudes compatibles con este pago.",
    INSUFFICIENT_BALANCE: "El cliente ya usó parte del saldo. La recarga sigue intacta porque la anulación dejaría saldo negativo.",
    RATE_LIMIT: "Demasiadas solicitudes. Intenta más tarde.",
  };
  if (error.code === "23505") return fail("Ya se usó esa referencia o solicitud.", 409);
  const key = error.message ?? "";
  if (error.code === "P0001" && Object.hasOwn(messages, key)) {
    return fail(messages[key], key === "FORBIDDEN" ? 403 : key === "RATE_LIMIT" ? 429 : 409);
  }
  return fail("No se pudo confirmar la operación. Revisa el historial antes de repetirla.", 503);
}
