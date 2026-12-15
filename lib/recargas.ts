// La pausa tiene una segunda protección en la base de datos para los lectores
// de correo que sigan ejecutando versiones anteriores. Ver RECARGAS.md.
export const brebActivo: boolean = false;
export const rutaRecarga = brebActivo ? "/recargas-automaticas" : "/account/wallet/nequi";
export const tituloRecarga = brebActivo ? "Recarga automática" : "Recargar con Nequi";
export const avisoPausa = "Bre-B está en pausa. Si ya pagaste, conserva la referencia y contacta con soporte. Evita repetir el pago.";
