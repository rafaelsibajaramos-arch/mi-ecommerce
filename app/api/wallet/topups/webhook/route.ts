import { NextResponse } from "next/server";

import { brebActivo } from "@/lib/recargas";

export const runtime = "nodejs";

export async function POST() {
  if (!brebActivo) return NextResponse.json({ ok: true, paused: true });
  return NextResponse.json({ ok: true, message: "Wompi fue deshabilitado. Las recargas ahora se validan por correo oficial de Bre-B / Llaves." });
}
