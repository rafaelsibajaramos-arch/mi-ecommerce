import { NextRequest, NextResponse } from "next/server";
import { requireUser, isUuid } from "@/lib/adminRequest";
import { dbError, fail, json, readSmallBody, secure } from "@/lib/nequi/http";
import { exact, nameField, validAmount } from "@/lib/nequi/protocol";

export async function POST(request: NextRequest) {
  if (!secure(request)) return fail("Se requiere HTTPS.", 403);
  const context = await requireUser(request);
  if (context instanceof NextResponse) return context;
  const { db, user } = context;
  const body = (await readSmallBody(request))?.value;
  if (exact(body, ["action"]) && body.action === "listar") {
    const { data, error } = await db.rpc("nq_cliente", { p_user: user.id });
    return error ? dbError(error) : json(data);
  }
  if (!exact(body, ["attempt","given","family","amount"]) || !isUuid(body.attempt) ||
      !validAmount(body.amount, 1000, 99999999)) return fail("Ingresa el monto exacto en pesos desde $1.000.");
  const given = nameField(body.given), family = nameField(body.family);
  if (!given || !family) return fail("Escribe al menos dos palabras distintas del nombre de quien transfirió.");
  const { data, error } = await db.rpc("nq_solicitar", {
    p_user: user.id, p_intento: body.attempt, p_nombres: given, p_apellidos: family, p_monto: body.amount,
  });
  return error ? dbError(error) : json({ ok: true, id: data });
}
