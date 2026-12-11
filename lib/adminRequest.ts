import { NextRequest, NextResponse } from "next/server";
import { createSupabaseAdmin } from "./supabaseAdmin";

export function errorResponse(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

export const isUuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);

export async function requireUser(request: NextRequest) {
  const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return errorResponse("Inicia sesión para continuar.", 401);

  const db = createSupabaseAdmin();
  const { data: { user }, error } = await db.auth.getUser(token);
  if (error && (!error.status || error.status >= 500 || error.status === 429)) {
    return errorResponse("No se pudo comprobar la sesión. Intenta de nuevo.", 503);
  }
  if (error || !user) return errorResponse("Sesión inválida.", 401);
  return { db, user };
}

export async function requireAdmin(request: NextRequest) {
  const context = await requireUser(request);
  if (context instanceof NextResponse) return context;
  const { db, user } = context;
  const { data, error } = await db.from("profiles").select("role")
    .eq("id", user.id).is("deleted_at", null).maybeSingle();
  if (error) return errorResponse("No se pudo comprobar el perfil.", 503);
  if (data?.role !== "admin") return errorResponse("Acceso denegado.", 403);
  return context;
}
