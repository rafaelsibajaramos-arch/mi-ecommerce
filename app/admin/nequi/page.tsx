"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  Ban,
  CalendarDays,
  Check,
  ChevronDown,
  CircleAlert,
  Clock3,
  Inbox,
  Landmark,
  RefreshCw,
  Search,
  Settings2,
  X,
} from "lucide-react";
import { adminFetch } from "@/lib/adminFetch";
import { MatchCountdown } from "@/components/nequi/MatchCountdown";

const sections = {
  recargas: {
    label: "Recargas de hoy",
    title: "Historial de recargas",
    icon: CalendarDays,
    color: "bg-blue-50 text-blue-700",
    help: "Todas las solicitudes de clientes según su fecha de creación.",
  },
  matches: {
    label: "Con match",
    title: "Recargas con match",
    icon: BadgeCheck,
    color: "bg-emerald-50 text-emerald-700",
    help: "Cada envío asignado a un cliente, con su estado de acreditación.",
  },
  disponibles: {
    label: "Disponibles",
    title: "Pagos del banco disponibles",
    icon: ArrowDownLeft,
    color: "bg-cyan-50 text-cyan-700",
    help: "Avisos sin asignar. Los que estén fuera del plazo requieren revisión.",
  },
  buscando: {
    label: "Buscando",
    title: "Solicitudes buscando match",
    icon: Clock3,
    color: "bg-indigo-50 text-indigo-700",
    help: "Las solicitudes sin match vencen a los cinco minutos.",
  },
  revision: {
    label: "Por revisar",
    title: "Casos por revisar",
    icon: CircleAlert,
    color: "bg-amber-50 text-amber-700",
    help: "Comprueba en Nequi los avisos ambiguos, antiguos o posiblemente duplicados.",
  },
  banco: {
    label: "Banco de hoy",
    title: "Historial del banco",
    icon: Landmark,
    color: "bg-violet-50 text-violet-700",
    help: "Todos los avisos según cuándo llegaron al servidor, incluso los anulados.",
  },
};
type Section = keyof typeof sections;
const tabs = Object.keys(sections) as Section[];
const labels: Record<string, string> = {
  ACREDITADO: "Acreditada",
  PENDIENTE: "Pendiente",
  COINCIDENCIA_ENCONTRADA: "Con match",
  VERIFICADO: "Verificada",
  REVISION_MANUAL: "En revisión",
  POSIBLE_DUPLICADO: "Posible duplicado",
  DESCARTADO: "Anulada",
  VENCIDA: "Vencida",
};
type Candidate = { id: string; nombres: string; apellidos: string; cliente: string; fecha: string };
type Entry = {
  id: string;
  nombre_emisor: string;
  nombres: string | null;
  apellidos: string | null;
  monto: number;
  fecha_deteccion: string;
  fecha_recepcion: string;
  estado: string;
  solicitud: string | null;
  evento: string | null;
  cliente: string | null;
  titular: string | null;
  fecha: string;
  vence: string;
  creado: string;
  automatico: boolean;
  motivo: string | null;
  fecha_coincidencia: string | null;
  fecha_anulacion: string | null;
  revertida: boolean;
  etiqueta: string;
  candidatos: Candidate[];
  recarga_id: string | null;
};
type Change = { fecha: string; accion: string; anterior: string | null; nuevo: string; admin_id: string | null };
type Report = {
  items: Entry[];
  total: number;
  devices: {
    id: string;
    etiqueta: string;
    ultima_comunicacion: string;
    vinculado: string;
    revocado: string;
    ultimo_estado: string | null;
    vence: string;
    pendientes: number;
    errores: number;
    ultimo_error: string;
  }[];
  settings: { vigencia_minutos: number; automatico_desde: string | null; destino: string | null; disponible: boolean };
  resumen: Record<Section, number>;
  ahora: string;
  importe: number;
  acreditado: number;
};
const endpoint = "/api/admin/nequi";
const field =
  "min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-500";
const button =
  "rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50";
const secondary =
  "rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50";
const card = "rounded-3xl border border-slate-200 bg-white p-5 shadow-sm";
const format = (v: number) => "$ " + Number(v).toLocaleString("es-CO");
const date = (s: string | null) =>
  s ? new Date(s).toLocaleString("es-CO", { timeZone: "America/Bogota" }) : "Sin contacto";
const errorText = (e: unknown) => (e instanceof Error ? e.message : "Operación no confirmada.");
const filters = { date: "", name: "", amount: null as number | null, state: "" };
const daily = (tab: Section) => tab === "recargas" || tab === "banco";
const bogotaDay = (value: string) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Bogota" }).format(new Date(value));
const stateOptions: Record<Section, string[]> = {
  recargas: ["PENDIENTE", "COINCIDENCIA_ENCONTRADA", "VERIFICADO", "ACREDITADO", "DESCARTADO", "VENCIDA"],
  buscando: ["PENDIENTE"],
  disponibles: ["PENDIENTE"],
  matches: ["ACREDITADO", "COINCIDENCIA_ENCONTRADA", "VERIFICADO"],
  revision: ["REVISION_MANUAL", "POSIBLE_DUPLICADO"],
  banco: Object.keys(labels).filter((k) => k !== "VENCIDA"),
};

function status(row: Entry) {
  if (row.estado === "PENDIENTE") return row.solicitud ? "Buscando" : "Disponible";
  if (row.estado === "DESCARTADO" && !row.solicitud) return "Anulado";
  return labels[row.estado] || row.estado;
}

function statusStyle(state: string) {
  if (state === "ACREDITADO") return "bg-emerald-50 text-emerald-800";
  if (state === "DESCARTADO") return "bg-rose-50 text-rose-700";
  if (state === "VENCIDA") return "bg-slate-100 text-slate-600";
  if (["POSIBLE_DUPLICADO", "REVISION_MANUAL"].includes(state)) return "bg-amber-50 text-amber-800";
  return "bg-blue-50 text-blue-700";
}

function form(e: FormEvent<HTMLFormElement>) {
  e.preventDefault();
  return Object.fromEntries(new FormData(e.currentTarget).entries());
}

export default function MonitorPage() {
  const [section, setSection] = useState<Section>("recargas");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [filter, setFilter] = useState({ ...filters, date: "hoy" });
  const [formKey, setFormKey] = useState(0);
  const [cancelling, setCancelling] = useState<Entry | null>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [report, setReport] = useState<Report>();
  const [checkedAt, setCheckedAt] = useState(0);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState("");
  const [changes, setChanges] = useState<Change[]>([]);
  const [revision, setRevision] = useState(0);
  const [message, setMessage] = useState("");
  const [pairCode, setPairCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  async function copyPairCode() {
    try {
      await navigator.clipboard.writeText(pairCode);
      setCopied(true);
    } catch {
      setMessage("Selecciona el código completo y cópialo manualmente.");
    }
  }
  const refresh = useCallback(() => setRevision((v) => v + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    adminFetch<Report>(endpoint, { action: "listar", ...filter, section, page }, signal)
      .then((r) => {
        if (signal.aborted) return;
        if (!r.items.length && page > 1) {
          setPage(Math.max(1, Math.ceil(r.total / 15)));
          return;
        }
        setReport(r);
        setCheckedAt(Date.parse(r.ahora));
        setOffset(Date.parse(r.ahora) - Date.now());
        setError("");
      })
      .catch((err) => {
        if (!signal.aborted) setError(errorText(err));
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [filter, section, page, revision]);

  useEffect(() => {
    if (!report || open || busy || settingsOpen || cancelling || loading || error) return;
    const next = report.items
      .filter((x) => x.solicitud && x.estado === "PENDIENTE")
      .map((x) => Date.parse(x.vence) - offset - Date.now() + 200);
    const update = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const timer = setTimeout(update, Math.max(1000, Math.min(45000, ...next)));
    document.addEventListener("visibilitychange", update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [report, offset, open, busy, settingsOpen, cancelling, loading, error, refresh]);

  const eventId = report?.items.find((x) => x.id === open)?.evento;
  useEffect(() => {
    if (!eventId) return;
    const controller = new AbortController();
    adminFetch<{ history: Change[] }>(endpoint, { action: "historial", id: eventId }, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setChanges(res.history);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setMessage(errorText(err));
      });
    return () => controller.abort();
  }, [eventId, revision]);

  async function execute(action: string, body: object, question?: string) {
    if (busy || (question && !window.confirm(question))) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await adminFetch<{ pairCode?: string; reversed?: boolean }>(endpoint, { action, ...body });
      if (result.pairCode) {
        setPairCode(result.pairCode);
        setCopied(false);
      }
      if (action === "revocar") setPairCode("");
      if (action === "anular") {
        modal.current?.close();
        setCancelling(null);
      }
      if (["anular", "acreditar", "clasificar"].includes(action)) setOpen("");
      setMessage(
        action === "anular"
          ? result.reversed
            ? "Recarga anulada y saldo descontado."
            : "Anulación registrada. El saldo sigue igual."
          : action === "verificar"
            ? "Movimiento verificado. Aún falta acreditar."
            : action === "acreditar"
              ? "Saldo acreditado y registrado en la billetera."
              : "Cambios guardados.",
      );
      refresh();
    } catch (err) {
      setError(errorText(err));
      if (action === "anular") {
        modal.current?.close();
        setCancelling(null);
      }
    } finally {
      setBusy(false);
    }
  }

  function navigate(tab: Section, values = { ...filters, date: daily(tab) ? "hoy" : "" }, index = 1) {
    setSection(tab);
    setFilter(values);
    setPage(index);
    setOpen("");
    setError("");
    setMessage("");
    setReport(undefined);
    setFormKey((x) => x + 1);
    setLoading(true);
    refresh();
  }
  const active = sections[section];
  const requestList = section === "recargas" || section === "buscando";
  const today = report ? bogotaDay(report.ahora) : "";
  const canOperate = report?.settings.disponible && report.settings.automatico_desde;
  const dateValue = filter.date === "hoy" ? today : filter.date;
  const selectedDate =
    filter.date === "hoy" ? "Hoy" : filter.date ? filter.date.split("-").reverse().join("/") : "Todas las fechas";

  return (
    <section className="space-y-5 pb-10 text-slate-900">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-xs font-bold uppercase tracking-[.18em] text-blue-700">Nequi directo</span>
            {report && (
              <span
                className={
                  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold " +
                  (canOperate ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800")
                }
              >
                <span className="size-1.5 rounded-full bg-current" />
                {canOperate ? "Automático activo" : "En pausa"}
              </span>
            )}
          </div>
          <h1 className="mt-2 text-3xl font-extrabold tracking-tight sm:text-4xl">Recargas Nequi</h1>
          <p className="mt-1.5 text-sm text-slate-500">
            Monto exacto · Dos palabras del titular · 5 minutos de búsqueda
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            className={secondary + " inline-flex items-center gap-2"}
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen((x) => !x)}
          >
            <Settings2 size={16} /> Configuración
          </button>
          <button
            className={button + " inline-flex items-center gap-2"}
            disabled={busy || loading}
            onClick={() => {
              setLoading(true);
              refresh();
            }}
          >
            <RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Actualizar
          </button>
        </div>
      </header>
      {message && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900"
        >
          {message}
          <button aria-label="Cerrar mensaje" onClick={() => setMessage("")}>
            <X size={16} />
          </button>
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900"
        >
          {error}
          <button
            className={secondary}
            onClick={() => {
              setLoading(true);
              refresh();
            }}
          >
            Actualizar
          </button>
        </div>
      )}
      {report && !report.settings.disponible && !settingsOpen && (
        <button
          className="w-full rounded-2xl border border-amber-200 bg-amber-50 p-4 text-left text-sm text-amber-900"
          onClick={() => setSettingsOpen(true)}
        >
          Solicitudes en pausa. Revisa el destino y la conexión del teléfono en Configuración.
        </button>
      )}
      {settingsOpen && (
        <div className="space-y-3">
          {report && (
            <div className={card + " space-y-2 text-sm"}>
              <h2 className="text-lg font-bold">
                {report.settings.disponible ? "Recargas Nequi disponibles" : "Recargas en espera"}
              </h2>
              <p className="text-slate-600">
                {!report.settings.destino
                  ? "Guarda el número de destino para recibir las transferencias."
                  : report.settings.disponible
                    ? "Los clientes con sesión iniciada ya pueden consultar el número y registrar su transferencia."
                    : "Activa el monitoreo y pulsa Probar conexión en el teléfono. Actualiza esta página para confirmar la conexión."}
              </p>
              <p className="text-xs leading-5 text-slate-500">
                Sin un equipo vinculado que informe su estado en las últimas 24 horas, se oculta el destino y se pausan
                las solicitudes nuevas. El estado de conexión no confirma el permiso de notificaciones. Compruébalo en
                el teléfono.
              </p>
            </div>
          )}
          <section className={card}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-bold">Dispositivos</h2>
              <form
                className="flex max-w-full flex-wrap gap-2"
                onSubmit={(e) => {
                  const b = form(e);
                  void execute("vincular", b);
                }}
              >
                <input
                  required
                  className={field}
                  aria-label="Nombre del dispositivo"
                  name="label"
                  maxLength={48}
                  placeholder="Nombre del teléfono"
                />
                <button disabled={busy} className={button}>
                  Crear código
                </button>
              </form>
            </div>
            <p className="mt-3 text-sm leading-6 text-slate-600">
              Crea un código y pégalo en Recargas Monitor → Configurar servidor. Vincula el teléfono, activa el
              monitoreo y pulsa Probar conexión.
            </p>
            {pairCode && (
              <div className="mt-4 space-y-3 rounded-xl bg-slate-950 p-4 text-white">
                <p className="text-sm">
                  Pega este código en Recargas Monitor. Caduca en 10 minutos y solo sirve para un equipo.
                </p>
                <code className="block break-all text-sm text-blue-200">{pairCode}</code>
                <div className="flex flex-wrap gap-2">
                  <button className={secondary} onClick={copyPairCode}>
                    {copied ? "Copiado" : "Copiar código"}
                  </button>
                  <button className={secondary} onClick={() => setPairCode("")}>
                    Ocultar código
                  </button>
                </div>
              </div>
            )}
            {report?.devices.length === 0 && (
              <p className="mt-3 text-sm text-slate-500">Todavía no hay equipos vinculados.</p>
            )}
            {report?.devices.map((d) => (
              <div
                key={d.id}
                className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4 text-sm"
              >
                <div>
                  <strong>{d.etiqueta}</strong>
                  {" · "}
                  {d.revocado
                    ? "Revocado"
                    : d.vinculado
                      ? "Vinculado"
                      : Date.parse(d.vence) < checkedAt
                        ? "Código vencido"
                        : "Esperando vinculación"}
                  <p className="text-slate-500">Última comunicación · {date(d.ultima_comunicacion)}</p>
                  {d.vinculado && !d.revocado && (
                    <p className="text-slate-500">
                      Último estado · {d.ultimo_estado ? date(d.ultimo_estado) : "Pulsa Probar conexión en el celular"}
                    </p>
                  )}
                </div>
                <span>
                  {d.pendientes} en cola · {d.errores} errores {d.ultimo_error}
                </span>
                {!d.revocado && (
                  <button
                    className={secondary}
                    disabled={busy}
                    onClick={() =>
                      execute(
                        "revocar",
                        { id: d.id },
                        "¿Revocar el acceso de este equipo? Sus envíos pendientes se bloquearán.",
                      )
                    }
                  >
                    Revocar
                  </button>
                )}
              </div>
            ))}
            {report && (
              <form
                key={JSON.stringify(report.settings)}
                className="mt-4 flex flex-wrap items-end gap-3 border-t pt-4"
                onSubmit={(e) => {
                  const b = form(e);
                  void execute(
                    "configurar",
                    { destination: b.destination, minutes: Number(b.minutes) },
                    "¿Actualizar el destino y el margen para avisos previos? La búsqueda seguirá durando cinco minutos.",
                  );
                }}
              >
                <label className="grid gap-1 text-xs">
                  Antigüedad máxima del aviso previo (minutos)
                  <input
                    type="number"
                    min="1"
                    max="1440"
                    required
                    name="minutes"
                    defaultValue={report.settings.vigencia_minutos}
                    className={field}
                  />
                </label>
                <label className="grid gap-1 text-xs">
                  Celular de destino (vacío para pausar)
                  <input
                    name="destination"
                    placeholder="Sin publicar"
                    defaultValue={report.settings.destino || ""}
                    pattern="3[0-9]{9}"
                    className={field}
                  />
                </label>
                <button className={secondary} disabled={busy}>
                  Guardar ajustes
                </button>
              </form>
            )}
          </section>
          <p className="px-2 text-xs leading-5 text-slate-600">
            Solo los avisos nuevos de un teléfono vinculado pueden generar un abono automático. El aviso se recibe desde
            Android. Si hay dudas, comprueba el movimiento en Nequi.
          </p>
        </div>
      )}

      <nav className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6" aria-label="Vistas de recargas">
        {tabs.map((tab) => {
          const { label, color, icon: Icon } = sections[tab];
          const chosen = section === tab;
          return (
            <button
              key={tab}
              aria-pressed={chosen}
              disabled={busy}
              onClick={() => navigate(tab)}
              className={
                "rounded-[22px] border p-3.5 text-left shadow-sm transition sm:p-4 " +
                (chosen
                  ? "border-blue-600 bg-blue-600 text-white shadow-blue-200"
                  : "border-slate-200 bg-white hover:border-blue-300")
              }
            >
              <div className="flex items-center justify-between gap-1">
                <span className={"grid size-8 place-items-center rounded-xl " + (chosen ? "bg-white/20" : color)}>
                  <Icon size={17} />
                </span>
                <strong className="text-2xl font-extrabold tabular-nums">{report?.resumen[tab] ?? "—"}</strong>
              </div>
              <div className={"mt-3 text-sm font-semibold " + (chosen ? "text-white" : "text-slate-600")}>{label}</div>
            </button>
          );
        })}
      </nav>

      <div className="overflow-hidden rounded-[26px] border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4 p-5 sm:p-6">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-extrabold tracking-tight">{active.title}</h2>
              <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600">
                {selectedDate}
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-500">{active.help}</p>
          </div>
          {report && (
            <div className="sm:text-right">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {requestList && section === "buscando"
                  ? "Solicitado"
                  : section === "disponibles" || section === "revision"
                    ? "Sin acreditar"
                    : "Acreditado"}
              </p>
              <p className="text-2xl font-extrabold tabular-nums">
                {format(["buscando", "disponibles", "revision"].includes(section) ? report.importe : report.acreditado)}
              </p>
            </div>
          )}
        </div>

        <form
          key={formKey + ":" + today}
          className="grid grid-cols-2 gap-2 px-5 pb-5 sm:flex sm:flex-wrap sm:px-6"
          onSubmit={(e) => {
            const b = form(e);
            navigate(section, {
              date: String(b.date),
              name: String(b.name),
              state: String(b.state || ""),
              amount: b.amount ? Number(b.amount) : null,
            });
          }}
        >
          <label className="relative min-w-0 flex-1 sm:min-w-[130px]">
            <Search size={15} className="absolute left-3 top-3.5 text-slate-400" />
            <input
              type="search"
              name="name"
              aria-label="Nombre"
              placeholder={requestList ? "Titular" : "Emisor"}
              defaultValue={filter.name}
              maxLength={150}
              className={field + " w-full pl-9"}
            />
          </label>
          <input
            type="number"
            min="1"
            name="amount"
            placeholder="Monto exacto"
            aria-label="Monto exacto"
            defaultValue={filter.amount ?? ""}
            className={field + " w-full sm:w-32"}
          />
          {stateOptions[section].length > 1 && (
            <select name="state" aria-label="Estado" defaultValue={filter.state} className={field + " max-w-full"}>
              <option value="">Todos los estados</option>
              {stateOptions[section].map((k) => (
                <option key={k} value={k}>
                  {k === "PENDIENTE" ? (requestList ? "Buscando" : "Disponible") : labels[k]}
                </option>
              ))}
            </select>
          )}
          <input
            type="date"
            name="date"
            aria-label="Fecha en Colombia"
            defaultValue={dateValue}
            className={field + " max-w-full " + (stateOptions[section].length === 1 ? "col-span-2" : "")}
          />
          <div className="col-span-2 flex flex-wrap gap-2">
            <button className={button}>Filtrar</button>
            <button type="button" className={secondary} onClick={() => navigate(section, { ...filters, date: "hoy" })}>
              Hoy
            </button>
            <button type="button" className={secondary} onClick={() => navigate(section, filters)}>
              Limpiar
            </button>
          </div>
        </form>
        <div className="flex flex-wrap justify-between gap-1 border-y border-slate-100 bg-slate-50 px-5 py-3 text-xs font-semibold text-slate-500 sm:px-6">
          <span>
            {report
              ? report.total + " " + (requestList ? "solicitudes" : "movimientos")
              : loading
                ? "Cargando…"
                : "Sin datos"}
          </span>
          <span>
            Hora de Colombia
            {report &&
              " · " +
                new Date(report.ahora).toLocaleTimeString("es-CO", {
                  timeZone: "America/Bogota",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
          </span>
        </div>
        {report?.items.length === 0 && (
          <div className="grid justify-items-center gap-2 px-5 py-12 text-center">
            <Inbox size={32} className="text-slate-400" />
            <p className="font-semibold">Sin resultados en esta vista</p>
            <button className="text-sm font-semibold text-blue-700" onClick={() => navigate(section, filters)}>
              Ver todas las fechas
            </button>
          </div>
        )}
        {report?.items.map((row) => {
          const expanded = row.id === open;
          const locked = ["ACREDITADO", "DESCARTADO", "VERIFICADO"].includes(row.estado);
          const canVoid = !["DESCARTADO", "VENCIDA"].includes(row.estado);
          const waiting = row.estado === "PENDIENTE" && row.solicitud;
          const oldNotice =
            row.estado === "PENDIENTE" &&
            !row.solicitud &&
            (Date.parse(row.fecha_deteccion) < checkedAt - report.settings.vigencia_minutos * 60000 ||
              Date.parse(row.fecha_deteccion) < Date.parse(report.settings.automatico_desde || ""));
          return (
            <article key={row.id} className="border-b border-slate-100 last:border-0">
              <div
                className={
                  "flex flex-wrap items-center gap-3 px-5 py-4 sm:px-6 " +
                  (expanded ? "bg-blue-50/50" : "hover:bg-slate-50/60")
                }
              >
                <button
                  type="button"
                  className="grid min-w-0 flex-1 basis-full sm:basis-[460px] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 text-left md:grid-cols-[minmax(0,1fr)_auto_auto_20px] md:gap-x-5"
                  aria-expanded={expanded}
                  onClick={() => {
                    setChanges([]);
                    setOpen(expanded ? "" : row.id);
                  }}
                >
                  <span className="min-w-0">
                    <span className="block break-words text-sm font-bold">
                      {requestList ? row.titular : row.nombre_emisor}
                    </span>
                    {row.cliente && (
                      <span className="mt-0.5 block break-all text-xs text-slate-600">{row.cliente}</span>
                    )}
                    <span className="mt-1 block text-xs text-slate-500">
                      {date(row.fecha)} · {row.id.slice(0, 8)}
                    </span>
                  </span>
                  <span className="text-right">
                    <strong className="block text-base font-extrabold tabular-nums">{format(row.monto)}</strong>
                    {row.automatico && <span className="text-xs text-slate-500">Automática</span>}
                    {oldNotice && <span className="text-xs text-amber-800">Fuera de plazo</span>}
                    {waiting && (
                      <span className="text-xs font-bold text-blue-700">
                        <MatchCountdown deadline={row.vence} offset={offset} />
                      </span>
                    )}
                  </span>
                  <span className={"w-fit rounded-full px-3 py-1.5 text-xs font-bold " + statusStyle(row.estado)}>
                    {row.estado === "ACREDITADO" && <Check className="mr-1 inline" size={13} />}
                    {status(row)}
                  </span>
                  <ChevronDown
                    className={"justify-self-end text-slate-400 transition-transform " + (expanded ? "rotate-180" : "")}
                    size={17}
                  />
                </button>
                {canVoid && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setCancelling(row);
                      modal.current?.showModal();
                    }}
                    className="ml-auto inline-flex items-center gap-1.5 rounded-xl border border-rose-100 px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-50"
                  >
                    <Ban size={14} /> Anular
                  </button>
                )}
              </div>
              {expanded && (
                <div className="space-y-4 break-words bg-slate-50 px-5 py-5 text-sm sm:px-6">
                  <div className="grid gap-3 sm:grid-cols-2">
                    {row.solicitud && (
                      <div className="rounded-2xl border border-slate-200 bg-white p-4">
                        <p className="text-xs font-semibold text-slate-500">Solicitud · {row.solicitud.slice(0, 8)}</p>
                        <p className="mt-1 font-semibold">{row.titular}</p>
                        <p className="break-all">{row.cliente}</p>
                        <p className="mt-1 text-xs text-slate-500">{date(row.creado)}</p>
                      </div>
                    )}
                    {row.etiqueta && (
                      <div className="rounded-2xl border border-slate-200 bg-white p-4">
                        <p className="text-xs font-semibold text-slate-500">Aviso Nequi · {row.etiqueta}</p>
                        <p className="mt-1 font-semibold">{row.nombre_emisor}</p>
                        <p className="text-xs text-slate-500">Detectado · {date(row.fecha_deteccion)}</p>
                        <p className="text-xs text-slate-500">Recibido · {date(row.fecha_recepcion)}</p>
                        {row.fecha_coincidencia && (
                          <p className="mt-1 text-xs font-bold text-emerald-700">
                            Match · {date(row.fecha_coincidencia)}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                  {row.motivo && (
                    <p className="rounded-xl bg-rose-50 p-3 text-rose-900">
                      {date(row.fecha_anulacion)} · {row.revertida ? "Saldo descontado" : "Sin cambio de saldo"} ·{" "}
                      {row.motivo}
                    </p>
                  )}
                  {row.estado === "VENCIDA" && (
                    <p>
                      Terminó la búsqueda de cinco minutos. El cliente puede crear otra solicitud sin repetir el pago.
                    </p>
                  )}
                  {row.evento && !["ACREDITADO", "DESCARTADO"].includes(row.estado) && (
                    <details open={section === "revision" || row.estado === "VERIFICADO"}>
                      <summary className="cursor-pointer font-semibold text-blue-700">
                        Revisión manual de excepciones
                      </summary>
                      <div className="mt-4 space-y-3">
                        {!locked && (
                          <form
                            className="grid gap-2 sm:grid-cols-2"
                            onSubmit={(e) => {
                              const b = form(e);
                              void execute("clasificar", { id: row.evento, ...b });
                            }}
                          >
                            <p className="sm:col-span-2">
                              Confirma los nombres y apellidos del emisor con información fiable. Si hay dudas, deja el
                              caso en revisión.
                            </p>
                            <input
                              name="given"
                              required
                              placeholder="Nombres confirmados"
                              aria-label="Nombres confirmados"
                              defaultValue={row.nombres || ""}
                              className={field}
                            />
                            <input
                              name="family"
                              required
                              placeholder="Apellidos confirmados"
                              aria-label="Apellidos confirmados"
                              defaultValue={row.apellidos || ""}
                              className={field}
                            />
                            <button disabled={busy} className={secondary}>
                              Comprobar coincidencias
                            </button>
                          </form>
                        )}
                        {row.candidatos.length > 0 && (
                          <form
                            className="grid gap-3 rounded-xl bg-slate-50 p-4"
                            key={row.estado + row.candidatos.map((c) => c.id).join("")}
                            onSubmit={(e) => {
                              const b = form(e);
                              void execute(
                                "verificar",
                                {
                                  id: row.evento,
                                  amount: Number(b.amount),
                                  requestId: b.requestId,
                                  reference: b.reference,
                                  confirmed: b.checked === "on",
                                },
                                "¿Confirmas el movimiento en tu cuenta Nequi y el cliente elegido? Esta acción reserva la referencia.",
                              );
                            }}
                          >
                            <strong>{locked ? "Solicitud vinculada" : "Solicitudes por revisar"}</strong>
                            {row.candidatos.map((s) => (
                              <label key={s.id} className="flex items-start gap-2">
                                {!locked && <input required name="requestId" type="radio" value={s.id} />}
                                <span>
                                  {s.nombres} {s.apellidos} · {s.cliente} · {date(s.fecha)} · {s.id.slice(0, 8)}
                                </span>
                              </label>
                            ))}
                            {!locked && row.nombres && (
                              <>
                                <p>
                                  Comprueba en Nequi que el ingreso es directo, pertenece a este cliente y no se
                                  acreditó antes por otro canal.
                                </p>
                                <input
                                  name="reference"
                                  required
                                  autoComplete="off"
                                  placeholder="Referencia real del banco"
                                  aria-label="Referencia del banco"
                                  className={field}
                                />
                                <input
                                  name="amount"
                                  inputMode="numeric"
                                  pattern="[1-9][0-9]{3,7}"
                                  maxLength={8}
                                  required
                                  placeholder="Monto que muestra el banco"
                                  aria-label="Monto del banco"
                                  className={field}
                                />
                                <label>
                                  <input required name="checked" type="checkbox" /> Comprobé el ingreso en mi cuenta
                                  Nequi y la titularidad del envío.
                                </label>
                                <button className={button} disabled={busy}>
                                  Registrar verificación bancaria
                                </button>
                              </>
                            )}
                          </form>
                        )}
                        {row.estado === "VERIFICADO" && (
                          <button
                            disabled={busy}
                            className={button}
                            onClick={() =>
                              execute(
                                "acreditar",
                                { id: row.evento },
                                "¿Acreditar " + format(row.monto) + " al cliente " + row.candidatos[0]?.cliente + "?",
                              )
                            }
                          >
                            Acreditar {format(row.monto)}
                          </button>
                        )}
                      </div>
                    </details>
                  )}
                  {row.evento && (
                    <div className="space-y-1">
                      <h4 className="font-semibold">Historial del aviso</h4>
                      {changes.map((h, i) => (
                        <p key={i} className="text-xs text-slate-600">
                          {date(h.fecha)} · {h.accion.replaceAll("_", " ")} · {labels[h.anterior || ""] || "Inicio"} →{" "}
                          {labels[h.nuevo] || h.nuevo}
                          {" · "}
                          {h.admin_id ? "Admin " + h.admin_id.slice(0, 8) : "Sistema"}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </article>
          );
        })}
        {report && report.total > 15 && (
          <footer className="flex flex-wrap items-center justify-between gap-3 p-5 text-sm">
            <button className={secondary} disabled={page === 1} onClick={() => navigate(section, filter, page - 1)}>
              <ArrowLeft className="mr-1 inline" size={14} />
              Anterior
            </button>
            <span>
              Página {page} de {Math.ceil(report.total / 15)}
            </span>
            <button
              className={secondary}
              disabled={page * 15 >= report.total}
              onClick={() => navigate(section, filter, page + 1)}
            >
              Siguiente
              <ArrowRight className="ml-1 inline" size={14} />
            </button>
          </footer>
        )}
      </div>

      <dialog
        ref={modal}
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-3xl bg-white p-6 text-slate-900 shadow-2xl backdrop:bg-slate-950/50"
        aria-labelledby="void-title"
        onClose={() => setCancelling(null)}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        {cancelling && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              const values = form(e);
              void execute("anular", {
                id: cancelling.solicitud || cancelling.evento,
                kind: cancelling.solicitud ? "solicitud" : "banco",
                expected: cancelling.estado,
                reason: String(values.reason).trim(),
              });
            }}
          >
            <h2 id="void-title" className="flex items-center gap-2 text-xl font-bold">
              <Ban size={20} className="text-rose-600" />
              {cancelling.solicitud ? "Anular recarga" : "Anular aviso del banco"}
            </h2>
            <div className="break-words rounded-2xl bg-slate-50 p-4 text-sm">
              <p className="font-semibold">
                {cancelling.nombre_emisor} · {format(cancelling.monto)}
              </p>
              {cancelling.cliente && <p>{cancelling.cliente}</p>}
              <p className="mt-1 text-xs text-slate-500">
                {date(cancelling.fecha)} · {status(cancelling)}
              </p>
            </div>
            <p className="text-sm leading-6 text-slate-700">
              {cancelling.estado === "ACREDITADO"
                ? "Se descontarán " +
                  format(cancelling.monto) +
                  " de la billetera del cliente y el aviso quedará anulado."
                : cancelling.solicitud
                  ? "Se cerrará la solicitud y se anulará el aviso vinculado, si existe. El saldo seguirá igual."
                  : "Este aviso dejará de participar en las coincidencias. El saldo de los clientes seguirá igual."}{" "}
              Esta acción no devuelve dinero en Nequi.
            </p>
            <label className="grid gap-1 text-sm font-semibold">
              Motivo
              <textarea
                required
                minLength={3}
                maxLength={200}
                rows={2}
                name="reason"
                placeholder="Escribe el motivo de la anulación"
                className={field + " font-normal"}
              />
            </label>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={secondary} disabled={busy} onClick={() => modal.current?.close()}>
                Volver
              </button>
              <button
                disabled={busy}
                className="rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-rose-700"
              >
                {busy
                  ? "Procesando…"
                  : cancelling.estado === "ACREDITADO"
                    ? "Anular y descontar"
                    : "Confirmar anulación"}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </section>
  );
}
