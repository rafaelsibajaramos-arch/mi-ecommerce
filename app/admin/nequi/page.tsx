"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { adminFetch } from "@/lib/adminFetch";

type Candidate = { id: string; nombres: string; apellidos: string; cliente: string; fecha: string };
type Entry = {
  id: string; nombre_emisor: string; nombres: string | null; apellidos: string | null;
  monto: number; fecha_deteccion: string; fecha_recepcion: string; estado: string;
  etiqueta: string; candidatos: Candidate[]; recarga_id: string | null;
};
type Change = { fecha: string; accion: string; anterior: string | null; nuevo: string; admin_id: string | null };
type Report = {
  items: Entry[]; total: number;
  devices: { id: string; etiqueta: string; ultima_comunicacion: string; vinculado: string; revocado: string;
    ultimo_estado: string | null; vence: string; pendientes: number; errores: number; ultimo_error: string }[];
  settings: { vigencia_minutos: number; destino: string | null; disponible: boolean };
  pending: { id: string; nombres: string; apellidos: string; creado: string; monto: number }[];
};
const endpoint = "/api/admin/nequi";
const states = ["PENDIENTE", "COINCIDENCIA_ENCONTRADA", "REVISION_MANUAL", "POSIBLE_DUPLICADO", "VERIFICADO", "ACREDITADO", "DESCARTADO"];
const field = "min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-500";
const button = "rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50";
const secondary = "rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50";
const card = "rounded-3xl border border-slate-200 bg-white p-5 shadow-sm";
const format = (v: number) => "$ " + Number(v).toLocaleString("es-CO");
const date = (s: string) => s ? new Date(s).toLocaleString("es-CO", { timeZone: "America/Bogota" }) : "Sin contacto";
const errorText = (e: unknown) => e instanceof Error ? e.message : "Operación no confirmada.";
const filters = { date: "", name: "", amount: null as number | null, state: "" };

export default function MonitorPage() {
  const [report, setReport] = useState<Report>();
  const [checkedAt, setCheckedAt] = useState(0);
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState(filters);
  const [open, setOpen] = useState("");
  const [changes, setChanges] = useState<Change[]>([]);
  const [revision, setRevision] = useState(0);
  const [message, setMessage] = useState("");
  const [pairCode, setPairCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  async function copyPairCode() {
    try { await navigator.clipboard.writeText(pairCode); setCopied(true); }
    catch { setMessage("Selecciona el código completo y cópialo manualmente."); }
  }
  const refresh = useCallback(() => setRevision((v) => v + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    adminFetch<Report>(endpoint, { action: "listar", ...filter, page }, signal)
      .then((r) => { if (!signal.aborted) { setReport(r); setCheckedAt(Date.now()); } })
      .catch((err) => { if (!signal.aborted) setMessage(errorText(err)); });
    return () => controller.abort();
  }, [filter, page, revision]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    adminFetch<{ history: Change[] }>(endpoint, { action: "historial", id: open }, controller.signal)
      .then((res) => { if (!controller.signal.aborted) setChanges(res.history); })
      .catch((err) => { if (!controller.signal.aborted) setMessage(errorText(err)); });
    return () => controller.abort();
  }, [open, revision]);

  async function execute(action: string, body: object, question?: string) {
    if (busy || (question && !window.confirm(question))) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await adminFetch<{ pairCode?: string }>(endpoint, { action, ...body });
      if (result.pairCode) { setPairCode(result.pairCode); setCopied(false); }
      if (action === "revocar") setPairCode("");
      setMessage(action === "verificar" ? "Movimiento verificado. Aún falta acreditar." :
        action === "acreditar" ? "Saldo acreditado y registrado en la billetera." : "Cambios guardados.");
      refresh();
    } catch (err) { setMessage(errorText(err)); }
    finally { setBusy(false); }
  }

  function form(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    return Object.fromEntries(new FormData(e.currentTarget).entries());
  }

  return <section className="space-y-5 pb-10 text-slate-900">
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <p className="text-xs font-bold uppercase tracking-[0.22em] text-blue-600">Nequi directo · COP</p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight">Monitor de recargas Nequi</h1>
        <p className="mt-1 text-sm text-slate-600">Confirma el ingreso en los movimientos de tu cuenta antes de acreditar.</p>
      </div>
      <button className={secondary} onClick={refresh}>Actualizar</button>
    </header>
    {message && <div role="status" className="sticky top-3 z-10 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900">{message}</div>}
    {report && <div className={card + " space-y-2 text-sm"}>
      <h2 className="text-lg font-bold">{report.settings.disponible ? "Recargas Nequi disponibles" : "Recargas en espera"}</h2>
      <p className="text-slate-600">{!report.settings.destino ? "Guarda el número de destino para recibir las transferencias." :
        report.settings.disponible ? "Los clientes con sesión iniciada ya pueden consultar el número y registrar su transferencia." :
        "Activa el monitoreo y pulsa Probar conexión en el teléfono. Actualiza esta página para confirmar la conexión."}</p>
      <p className="text-xs leading-5 text-slate-500">Sin un equipo vinculado que informe su estado en las últimas 24 horas, se oculta el destino y se pausan las solicitudes nuevas. El estado de conexión no confirma el permiso de notificaciones. Compruébalo en el teléfono.</p>
    </div>}
    <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold">Dispositivos</h2>
        <form className="flex max-w-full flex-wrap gap-2" onSubmit={(e) => { const b = form(e); void execute("vincular", b); }}>
          <input required className={field} aria-label="Nombre del dispositivo" name="label" maxLength={48} placeholder="Nombre del teléfono" />
          <button disabled={busy} className={button}>Crear código</button>
        </form>
      </div>
      <p className="mt-3 text-sm leading-6 text-slate-600">Crea un código y pégalo en Recargas Monitor → Configurar servidor. Vincula el teléfono, activa el monitoreo y pulsa Probar conexión.</p>
      {pairCode && <div className="mt-4 space-y-3 rounded-xl bg-slate-950 p-4 text-white">
        <p className="text-sm">Pega este código en Recargas Monitor. Caduca en 10 minutos y solo sirve para un equipo.</p>
        <code className="block break-all text-sm text-blue-200">{pairCode}</code>
        <div className="flex flex-wrap gap-2">
          <button className={secondary} onClick={copyPairCode}>{copied ? "Copiado" : "Copiar código"}</button>
          <button className={secondary} onClick={() => setPairCode("")}>Ocultar código</button>
        </div>
      </div>}
      {report?.devices.length === 0 && <p className="mt-3 text-sm text-slate-500">Todavía no hay equipos vinculados.</p>}
      {report?.devices.map((d) => <div key={d.id} className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4 text-sm">
        <div>
          <strong>{d.etiqueta}</strong>{" · "}{d.revocado ? "Revocado" : d.vinculado ? "Vinculado" :
            Date.parse(d.vence) < checkedAt ? "Código vencido" : "Esperando vinculación"}
          <p className="text-slate-500">Última comunicación · {date(d.ultima_comunicacion)}</p>
          {d.vinculado && !d.revocado && <p className="text-slate-500">Último estado · {d.ultimo_estado ? date(d.ultimo_estado) : "Pulsa Probar conexión en el celular"}</p>}
        </div>
        <span>{d.pendientes} en cola · {d.errores} errores {d.ultimo_error}</span>
        {!d.revocado && <button className={secondary} disabled={busy} onClick={() =>
          execute("revocar", { id: d.id }, "¿Revocar el acceso de este equipo? Sus envíos pendientes se bloquearán.")}>Revocar</button>}
      </div>)}
      {report && <form key={JSON.stringify(report.settings)} className="mt-4 flex flex-wrap items-end gap-3 border-t pt-4" onSubmit={(e) => {
        const b = form(e);
        void execute("configurar", { destination: b.destination, minutes: Number(b.minutes) },
          "¿Guardar la vigencia, recalcular los pendientes y actualizar el destino visible a los clientes?");
      }}>
        <label className="grid gap-1 text-xs">Vigencia en minutos (antes o después)
          <input type="number" min="1" max="1440" required name="minutes" defaultValue={report.settings.vigencia_minutos} className={field}/>
        </label>
        <label className="grid gap-1 text-xs">Celular de destino (vacío para pausar)
          <input name="destination" placeholder="Sin publicar" defaultValue={report.settings.destino || ""} pattern="3[0-9]{9}" className={field}/>
        </label>
        <button className={secondary} disabled={busy}>Guardar ajustes</button>
      </form>}
    </section>
    <details className={card}>
      <summary className="cursor-pointer font-semibold">Solicitudes pendientes · últimas 15</summary>
      {report?.pending.map((s) => <div key={s.id} className="mt-2 flex flex-wrap justify-between gap-2 border-t py-2 text-sm">
        <span>{s.id.slice(0,8)} · {s.nombres} {s.apellidos}</span><span>{format(s.monto)} · {date(s.creado)}</span>
      </div>)}
    </details>
    <form className={card + " flex flex-wrap gap-2"} onSubmit={(e) => {
      const b = form(e);
      setOpen(""); setPage(1);
      setFilter({ date: String(b.date), name: String(b.name), state: String(b.state), amount: b.amount ? Number(b.amount) : null });
    }} onReset={() => { setFilter(filters); setPage(1); setOpen(""); }}>
      <input type="date" aria-label="Fecha en Colombia" name="date" className={field} />
      <input placeholder="Nombre del emisor" aria-label="Nombre" name="name" maxLength={150} className={field}/>
      <input placeholder="Monto exacto" aria-label="Monto" name="amount" type="number" min="1" className={field}/>
      <select aria-label="Estado" name="state" className={field}>
        <option value="">Todos los estados</option>
        {states.map((s) => <option key={s} value={s}>{s.replaceAll("_"," ")}</option>)}
      </select>
      <button className={button}>Filtrar</button><button className={secondary} type="reset">Limpiar</button>
    </form>

    {!report && !message && <p>Cargando avisos…</p>}
    {report?.items.length === 0 && <p className={card}>Sin notificaciones para estos filtros.</p>}
    {report?.items.map((row) => {
      const locked = ["ACREDITADO","DESCARTADO","VERIFICADO"].includes(row.estado);
      const expanded = row.id === open;
      return <article className={card} key={row.id}>
        <button className="flex w-full flex-wrap items-center justify-between gap-4 text-left" aria-expanded={expanded}
          onClick={() => { setChanges([]); setOpen(expanded ? "" : row.id); }}>
          <div>
            <h3 className="font-semibold">{row.nombre_emisor}</h3>
            <p className="text-xs text-slate-500">{date(row.fecha_deteccion)} · {row.etiqueta}</p>
          </div>
          <strong className="text-lg">{format(row.monto)}</strong>
          <span className={"rounded-full px-3 py-1 text-xs font-semibold " + (row.estado === "ACREDITADO" ? "bg-emerald-50 text-emerald-700" :
            row.estado === "POSIBLE_DUPLICADO" || row.estado === "REVISION_MANUAL" ? "bg-amber-50 text-amber-800" : "bg-blue-50 text-blue-800")}>
            {row.estado.replaceAll("_"," ")}
          </span>
          <span className="text-sm text-blue-700">{expanded ? "Cerrar" : "Revisar →"}</span>
        </button>
        {expanded && <div className="mt-4 space-y-4 break-words border-t border-slate-100 pt-4 text-sm">
          <p>Recibida el {date(row.fecha_recepcion)} · {row.recarga_id ? "Solicitud " + row.recarga_id : "Sin asignar"}</p>
          {!locked && <form className="grid gap-2 sm:grid-cols-2" onSubmit={(e) => {
            const b = form(e);
            void execute("clasificar", { id: row.id, ...b });
          }}>
            <p className="sm:col-span-2">Confirma los nombres y apellidos del emisor con información fiable. Si hay dudas, deja el caso en revisión.</p>
            <input name="given" required placeholder="Nombres confirmados" aria-label="Nombres confirmados" defaultValue={row.nombres || ""} className={field}/>
            <input name="family" required placeholder="Apellidos confirmados" aria-label="Apellidos confirmados" defaultValue={row.apellidos || ""} className={field}/>
            <button disabled={busy} className={secondary}>Comprobar coincidencias</button>
          </form>}
          {row.candidatos.length > 0 && <form className="grid gap-3 rounded-xl bg-slate-50 p-4"
            key={row.estado + row.candidatos.map((c) => c.id).join("")}
            onSubmit={(e) => {
              const b = form(e);
              void execute("verificar", { id: row.id, amount: Number(b.amount), requestId: b.requestId,
                reference: b.reference, confirmed: b.checked === "on" }, "¿Confirmas el movimiento en tu cuenta Nequi y el cliente elegido? Esta acción reserva la referencia.");
            }}>
            <strong>{locked ? "Solicitud vinculada" : "Solicitudes por revisar"}</strong>
            {row.candidatos.map((s) => <label key={s.id} className="flex items-start gap-2">
              {!locked && <input required name="requestId" type="radio" value={s.id}/>}
              <span>{s.nombres} {s.apellidos} · {s.cliente} · {date(s.fecha)} · {s.id.slice(0,8)}</span>
            </label>)}
            {!locked && row.nombres && <>
              <p>Comprueba en Nequi que el ingreso es directo, pertenece a este cliente y no se acreditó antes por otro canal.</p>
              <input name="reference" required autoComplete="off" placeholder="Referencia real del banco" aria-label="Referencia del banco" className={field}/>
              <input name="amount" inputMode="numeric" pattern="[1-9][0-9]{3,7}" maxLength={8} required placeholder="Monto que muestra el banco" aria-label="Monto del banco" className={field}/>
              <label><input required name="checked" type="checkbox"/> Comprobé el ingreso en mi cuenta Nequi y la titularidad del envío.</label>
              <button className={button} disabled={busy}>Registrar verificación bancaria</button>
            </>}
          </form>}
          {row.estado === "VERIFICADO" && <button disabled={busy} className={button} onClick={() =>
            execute("acreditar", { id: row.id }, "¿Acreditar " + format(row.monto) + " al cliente " + row.candidatos[0]?.cliente + "?")}>
            Acreditar {format(row.monto)}
          </button>}
          {!locked && <button disabled={busy} className={secondary} onClick={() =>
            execute("descartar", { id: row.id }, "¿Descartar este aviso sin acreditar saldo?")}>Descartar aviso</button>}
          <h4 className="font-semibold">Historial del evento</h4>
          {changes.map((h, i) => <p key={i} className="text-xs text-slate-600">{date(h.fecha)} · {h.accion} · {h.anterior || "Inicio"} → {h.nuevo} · {h.admin_id ? "Admin " + h.admin_id.slice(0, 8) : "Sistema"}</p>)}
        </div>}
      </article>;
    })}
    {report && <footer className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <button className={secondary} disabled={page === 1} onClick={() => { setPage(page-1); setOpen(""); }}>Anterior</button>
      <span>{report.total} eventos · Página {page}</span>
      <button className={secondary} disabled={page*15 >= report.total} onClick={() => { setPage(page+1); setOpen(""); }}>Siguiente</button>
    </footer>}
  </section>;
}
