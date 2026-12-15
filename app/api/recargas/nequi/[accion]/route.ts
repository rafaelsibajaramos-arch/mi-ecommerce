import { NextRequest } from "next/server";
import { createSupabaseAdmin } from "@/lib/supabaseAdmin";
import { codeMatches, deviceActions, parseDeviceBody, sha, validEnvelope, validSignature } from "@/lib/nequi/protocol";
import { fail, json, readSmallBody, secure, throttle } from "@/lib/nequi/http";

export const runtime = "nodejs";

export async function POST(request: NextRequest, ctx: { params: Promise<{ accion: string }> }) {
  if (!secure(request)) return fail("HTTPS_REQUIRED", 403);
  if (throttle(request)) return fail("RATE_LIMIT", 429);
  const { accion } = await ctx.params;
  if (!deviceActions.includes(accion) || request.nextUrl.search) return fail("INVALID", 400);
  const header = (key: string) => request.headers.get(key) ?? "";
  const envelope = {
    device: header("x-device-id"), time: header("x-timestamp"),
    nonce: header("x-nonce"), signature: header("x-signature"),
  };
  if (!validEnvelope(envelope)) return fail("UNAUTHORIZED", 401);
  const input = await readSmallBody(request);
  const body: Record<string, unknown> | null = input && parseDeviceBody(accion, input.value);
  if (!body || !input) return fail("INVALID");

  try {
    const db = createSupabaseAdmin();
    const { data: device, error: readError } = await db.from("nequi_dispositivos")
      .select("codigo_hash,clave_publica,revocado").eq("id", envelope.device).maybeSingle();
    if (readError) return fail("UNAVAILABLE", 503);
    if (!device || device.revocado) return fail("UNAUTHORIZED", 401);
    const link = accion === "vincular";
    if (link && (device.clave_publica ? device.clave_publica !== body.public_key :
        !codeMatches(device.codigo_hash, String(body.code)))) return fail("UNAUTHORIZED", 401);
    const key = link ? String(body.public_key) : device.clave_publica;
    if (!key || !validSignature(key, accion, envelope, input.raw)) return fail("UNAUTHORIZED", 401);
    const { data, error } = await db.rpc("nq_ingreso", {
      p_device: envelope.device, p_ts: Number(envelope.time), p_nonce: envelope.nonce,
      p_clave: key, p_accion: accion, p_datos: link ? {} : body, p_hash: link ? sha(String(body.code)) : null,
    });
    if (error) return fail("UNAVAILABLE", 503);
    if (data === "RATE_LIMIT") return fail(data, 429);
    if (data === "CONFLICT" || data === "REPLAY") return fail(data, 409);
    if (data === "INVALID") return fail(data, 400);
    if (!["LINKED", "STORED", "REVOKED", "ONLINE"].includes(data)) return fail("UNAUTHORIZED", 401);
    return json({ ok: true, status: data, ...(data === "STORED" && { event_id: body.event_id }) });
  } catch { return fail("UNAVAILABLE", 503); }
}
