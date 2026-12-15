import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, isUuid } from "@/lib/adminRequest";
import { dbError, fail, json, readSmallBody, secure } from "@/lib/nequi/http";
import { nameField, sha, states, validAmount } from "@/lib/nequi/protocol";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  if (!secure(request)) return fail("Se requiere HTTPS.", 403);
  const ctx = await requireAdmin(request);
  if (ctx instanceof NextResponse) return ctx;
  const input = (await readSmallBody(request))?.value;
  if (!input || typeof input !== "object") return fail("Solicitud inválida.");
  const b = input as Record<string, unknown>;
  const action = b.action;
  const db = ctx.db;

  if (action === "listar") {
    const section = b.section ?? "banco";
    if (typeof section !== "string" || !["recargas","buscando","matches","disponibles","revision","banco"].includes(section))
      return fail("Sección inválida.");
    const date = b.date === "hoy" || (section === "banco" && !b.date)
      ? new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Bogota" }).format(new Date())
      : typeof b.date === "string" ? b.date : "";
    const start = date ? Date.parse(date + "T00:00:00-05:00") : null;
    if ((date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(start) ||
        new Date(start as number).toISOString().slice(0, 10) !== date)) ||
        !validAmount(b.page, 1, 100000) || typeof b.name !== "string" || b.name.length > 150 ||
        (b.amount !== null && !validAmount(b.amount)) || (b.state && (typeof b.state !== "string" || ![...states,"VENCIDA"].includes(b.state)))) {
      return fail("Filtros inválidos.");
    }
    const { data, error } = await db.rpc("nq_tablero", {
      p_seccion: section,
      p_nombre: b.name.trim() || null, p_monto: b.amount, p_estado: b.state || null,
      p_desde: start === null ? null : new Date(start).toISOString(),
      p_hasta: start === null ? null : new Date(start + 86400000).toISOString(), p_page: b.page,
    }).abortSignal(request.signal);
    return error ? dbError(error) : json(data);
  }

  if (action === "historial" && isUuid(b.id)) {
    const { data, error } = await db.from("nequi_auditoria").select("accion,anterior,nuevo,fecha,admin_id")
      .eq("registro", b.id).eq("entidad", "evento").order("fecha", { ascending: false });
    return error ? dbError(error) : json({ history: data });
  }

  if (action === "aprobar") {
    const email = typeof b.email === "string" ? b.email.trim().toLowerCase() : "";
    const reference = typeof b.reference === "string" ? b.reference.trim().toUpperCase().replace(/[ -]/g, "") : "";
    if (!isUuid(b.id) || typeof b.expected !== "string" ||
        !["REVISION_MANUAL","POSIBLE_DUPLICADO","COINCIDENCIA_ENCONTRADA","VERIFICADO"].includes(b.expected) ||
        typeof b.withoutRequest !== "boolean" || !validAmount(b.amount, 1000, 99999999) || b.confirmed !== true)
      return fail("Confirma que comprobaste el ingreso y el destinatario.");
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail("Ingresa el correo del cliente.");
    if (b.expected === "POSIBLE_DUPLICADO" && !/^[A-Z0-9]{5,31}$/.test(reference))
      return fail("Este aviso puede estar repetido. Indica la referencia del ingreso distinto que comprobaste en Nequi.");
    const { data, error } = await db.rpc("nq_aprobar", {
      p_admin: ctx.user.id, p_id: b.id, p_datos: {
        email, amount:b.amount, expected:b.expected, confirmed:true, withoutRequest:b.withoutRequest,
        ...(b.expected === "POSIBLE_DUPLICADO" ? {hash:sha("NEQUI:" + reference)} : {}),
      },
    });
    return error ? dbError(error) : json(data);
  }

  if (action === "anular") {
    // El RPC comprueba el estado bajo bloqueo antes de retirar el registro.
    const quickVoid = typeof b.expected === "string" && (
      (b.kind === "banco" && ["PENDIENTE","REVISION_MANUAL","POSIBLE_DUPLICADO"].includes(b.expected)) ||
      (b.kind === "solicitud" && ["PENDIENTE","COINCIDENCIA_ENCONTRADA","VERIFICADO"].includes(b.expected))
    );
    const reason = (typeof b.reason === "string" ? b.reason.trim() : "") ||
      (quickVoid ? "Anulación desde el panel Nequi" : "");
    if (!isUuid(b.id) || (b.kind !== "banco" && b.kind !== "solicitud") ||
        typeof b.expected !== "string" || !states.includes(b.expected) || reason.length < 3 || reason.length > 200)
      return fail("Revisa la operación e indica un motivo de entre 3 y 200 caracteres.");
    const { data, error } = await db.rpc("nq_anular", {
      p_admin: ctx.user.id, p_id: b.id, p_tipo: b.kind, p_estado: b.expected, p_motivo: reason,
    });
    return error ? dbError(error) : json(data);
  }

  let id = b.id;
  let details: Record<string, unknown> = {};
  let pairCode: string | undefined;
  if (action === "configurar") {
    if (!validAmount(b.minutes, 1, 1440) || typeof b.destination !== "string" ||
        (b.destination && !/^3\d{9}$/.test(b.destination))) return fail("Revisa la vigencia o el celular de destino.");
    details = { minutes: b.minutes, destination: b.destination };
    id = null;
  } else if (action === "vincular") {
    if (typeof b.label !== "string" || !b.label.trim() || b.label.length > 48) return fail("Indica el nombre del equipo.");
    id = randomUUID();
    const secret = randomBytes(16).toString("hex");
    pairCode = id + "." + secret;
    details = { label: b.label.trim(), hash: sha(secret) };
  } else if (!isUuid(id)) return fail("Registro inválido.");
  else if (action === "clasificar") {
    const given = nameField(b.given), family = nameField(b.family);
    if (!given || !family) return fail("Confirma los nombres y apellidos del emisor.");
    details = { given, family };
  } else if (action === "verificar") {
    const reference = typeof b.reference === "string" ? b.reference.trim().toUpperCase().replace(/[ -]/g, "") : "";
    if (b.confirmed !== true || !isUuid(b.requestId) || !validAmount(b.amount, 1000, 99999999) ||
        !/^[A-Z0-9]{5,31}$/.test(reference)) return fail("Confirma en Nequi la referencia bancaria y el valor recibido.");
    details = { requestId: b.requestId, amount: b.amount, confirmed: true, hash: sha("NEQUI:" + reference) };
  } else if (action !== "revocar" && action !== "acreditar") {
    return fail("Acción inválida.");
  }

  const { data, error } = await db.rpc("nq_admin", {
    p_admin: ctx.user.id, p_accion: action, p_id: id, p_datos: details,
  });
  return error ? dbError(error) : json({ ...data, pairCode });
}
