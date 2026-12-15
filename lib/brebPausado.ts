import { NextResponse } from "next/server";
import { avisoPausa, rutaRecarga } from "./recargas";

export function pausaBreB() {
  return NextResponse.json({ ok: false, error: avisoPausa, code: "BREB_PAUSED", url: rutaRecarga }, {
    status: 409, headers: { "Cache-Control": "private, no-store" },
  });
}
