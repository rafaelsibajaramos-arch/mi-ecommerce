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
    label: "Historial de recargas",
    title: "Historial de recargas",
    icon: CalendarDays,
    color: "bg-blue-50 text-blue-700",
    help: "Todas las solicitudes, incluidas las acreditadas, anuladas y vencidas.",
  },
  matches: {
    label: "Con match",
    title: "Recargas con match",
    icon: BadgeCheck,
    color: "bg-emerald-50 text-emerald-700",
    help: "Envíos vinculados a una solicitud y su estado de acreditación.",
  },
  disponibles: {
    label: "Disponibles",
    title: "Pagos del banco disponibles",
    icon: ArrowDownLeft,
    color: "bg-cyan-50 text-cyan-700",
    help: "Transferencias sin usar de todas las fechas. Al anular una, se retira de esta lista.",
  },
  buscando: {
    label: "Buscando",
    title: "Solicitudes buscando match",
    icon: Clock3,
    color: "bg-indigo-50 text-indigo-700",
    help: "Cada solicitud busca un pago durante 5 minutos. Al vencer, queda en el historial de recargas.",
  },
  revision: {
    label: "Por revisar",
    title: "Casos por revisar",
    icon: CircleAlert,
    color: "bg-amber-50 text-amber-700",
    help: "Para aprobar un pago, comprueba el ingreso en Nequi e indica el correo del cliente.",
  },
  banco: {
    label: "Banco de hoy",
    title: "Transferencias del banco",
    icon: Landmark,
    color: "bg-violet-50 text-violet-700",
    help: "",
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
  estado: string;
  solicitud: string | null;
  evento: string | null;
  cliente: string | null;
  titular: string | null;
  fecha: string;
  vence: string;
  automatico: boolean;
  candidatos: Candidate[];
};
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
const daily = (tab: Section) => tab === "banco";
const bogotaDay = (value: string) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Bogota" }).format(new Date(value));
const stateOptions: Record<Section, string[]> = {
  recargas: ["PENDIENTE", "COINCIDENCIA_ENCONTRADA", "VERIFICADO", "ACREDITADO", "DESCARTADO", "VENCIDA"],
  buscando: ["PENDIENTE"],
  disponibles: ["PENDIENTE"],
  matches: ["ACREDITADO", "COINCIDENCIA_ENCONTRADA", "VERIFICADO"],
  revision: ["REVISION_MANUAL", "POSIBLE_DUPLICADO", "COINCIDENCIA_ENCONTRADA", "VERIFICADO"],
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

function ApprovePayment({
  row,
  busy,
  execute,
  close,
}: {
  row: Entry;
  busy: boolean;
  execute: (action: string, body: object) => Promise<void>;
  close: () => void;
}) {
  const duplicate = row.estado === "POSIBLE_DUPLICADO";
  return (
    <form
      className="space-y-4 text-sm"
      onSubmit={(event) => {
        const b = form(event);
        void execute("aprobar", {
          id: row.evento,
          expected: row.estado,
          amount: row.monto,
          email: String(b.email).trim(),
          withoutRequest: row.candidatos.length === 0,
          confirmed: b.confirmed === "on",
          ...(duplicate ? { reference: b.reference } : {}),
        });
      }}
    >
      <h2 id="review-title" className="text-xl font-bold">
        Aprobar recarga
      </h2>
      <div className="rounded-2xl bg-slate-50 p-4">
        <p className="break-words font-semibold">{row.nombre_emisor}</p>
        <p className="mt-1 text-xl font-bold tabular-nums">{format(row.monto)}</p>
        <p className="mt-1 text-xs text-slate-500">{date(row.fecha_deteccion)}</p>
      </div>
      <label className="grid gap-1.5 font-semibold">
        Correo del cliente
        <input
          required
          autoFocus
          name="email"
          type="email"
          autoComplete="off"
          maxLength={254}
          className={field + " w-full font-normal"}
          placeholder="cliente@ejemplo.com"
        />
      </label>
      <p className="text-xs leading-5 text-slate-600">
        {row.candidatos.length === 0
          ? "Sin solicitud vigente. El saldo se abonará a la cuenta del correo que escribas."
          : "El correo debe pertenecer a un cliente con una solicitud compatible."}
      </p>
      {duplicate && (
        <div className="space-y-2 rounded-xl bg-amber-50 p-3">
          <p className="text-amber-900">
            Posible duplicado. Comprueba en Nequi que sea otro ingreso antes de aprobarlo.
          </p>
          <label className="grid gap-1 font-semibold">
            Referencia del movimiento
            <input
              name="reference"
              required
              autoComplete="off"
              className={field + " w-full font-normal"}
              placeholder="Referencia en Nequi"
            />
          </label>
        </div>
      )}
      <label className="flex items-start gap-2 text-slate-700">
        <input className="mt-1" required name="confirmed" type="checkbox" />
        Comprobé el ingreso en Nequi, el correo del cliente y que este pago no se haya acreditado antes.
      </label>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={secondary} disabled={busy} onClick={close}>
          Volver
        </button>
        <button
          disabled={busy}
          className="rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
        >
          {busy ? "Aprobando…" : "Aprobar " + format(row.monto)}
        </button>
      </div>
    </form>
  );
}

function BankRows({ items }: { items: Entry[] }) {
  return (
    <table className="w-full table-fixed text-left text-sm" aria-label="Transferencias del banco">
      <colgroup>
        <col />
        <col className="w-[27%] sm:w-[24%]" />
        <col className="w-[32%] sm:w-[25%]" />
      </colgroup>
      <thead className="border-y border-slate-100 bg-slate-50 text-xs text-slate-500">
        <tr>
          <th scope="col" className="py-3 pl-4 font-semibold sm:pl-6">
            Nombre
          </th>
          <th scope="col" className="py-3 text-right font-semibold">
            Monto
          </th>
          <th scope="col" className="py-3 pr-4 text-right font-semibold sm:pr-6">
            Estado
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {items.map((row) => {
          const label =
            row.estado === "ACREDITADO"
              ? "Aprobada"
              : row.estado === "DESCARTADO"
                ? "Anulada"
                : row.estado === "PENDIENTE"
                  ? "Disponible"
                  : "En revisión";
          return (
            <tr key={row.id} className="hover:bg-slate-50/60">
              <td className="break-words py-4 pl-4 pr-2 text-xs font-semibold leading-5 sm:pl-6 sm:text-sm">
                {row.nombre_emisor}
              </td>
              <td className="break-words py-4 text-right text-xs font-bold tabular-nums sm:text-sm">
                {format(row.monto)}
              </td>
              <td className="py-4 pl-1 pr-4 text-right sm:pr-6">
                <span
                  className={
                    "inline-block rounded-full px-2 py-1 text-[11px] font-semibold sm:min-w-24 sm:px-3 sm:py-1.5 sm:text-center sm:text-xs " +
                    statusStyle(label === "En revisión" ? "REVISION_MANUAL" : row.estado)
                  }
                >
                  {label}
                </span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default function MonitorPage() {
  const [section, setSection] = useState<Section>("recargas");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [filter, setFilter] = useState(filters);
  const [formKey, setFormKey] = useState(0);
  const [cancelling, setCancelling] = useState<Entry | null>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [report, setReport] = useState<Report>();
  const [checkedAt, setCheckedAt] = useState(0);
  const [page, setPage] = useState(1);
  const [reviewing, setReviewing] = useState<Entry | null>(null);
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
    if (!report || reviewing || busy || settingsOpen || cancelling || loading || error) return;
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
  }, [report, offset, reviewing, busy, settingsOpen, cancelling, loading, error, refresh]);

  useEffect(() => {
    if (cancelling || reviewing) modal.current?.showModal();
  }, [cancelling, reviewing]);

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
      if (modal.current?.open) modal.current.close();
      setLoading(true);
      setMessage(
        action === "aprobar"
          ? "Recarga aprobada y saldo acreditado."
          : action === "anular" && !cancelling
            ? "Anulación registrada sin modificar el saldo."
            : action === "anular"
              ? result.reversed
                ? "Recarga anulada y saldo descontado."
                : "Anulación registrada. El saldo sigue igual."
              : "Cambios guardados.",
      );
      refresh();
    } catch (err) {
      setError(errorText(err));
      if (action === "anular") modal.current?.close();
    } finally {
      setBusy(false);
    }
  }

  function navigate(tab: Section, values = { ...filters, date: daily(tab) ? "hoy" : "" }, index = 1) {
    setSection(tab);
    setFilter(daily(tab) && !values.date ? { ...values, date: "hoy" } : values);
    setPage(index);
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
                  Margen para avisos retrasados (minutos)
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
            {active.help && <p className="mt-1 text-sm text-slate-500">{active.help}</p>}
          </div>
          {report && section !== "banco" && (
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
          {section !== "banco" && stateOptions[section].length > 1 && (
            <select name="state" aria-label="Estado" defaultValue={filter.state} className={field + " max-w-full"}>
              <option value="">Estado (todos)</option>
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
            className={
              field + " max-w-full " + (section === "banco" || stateOptions[section].length === 1 ? "col-span-2" : "")
            }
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
        {section !== "banco" && (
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
        )}
        {report?.items.length === 0 && (
          <div className="grid justify-items-center gap-2 px-5 py-12 text-center">
            <Inbox size={32} className="text-slate-400" />
            <p className="font-semibold">Sin resultados en esta vista</p>
            <button className="text-sm font-semibold text-blue-700" onClick={() => navigate(section, filters)}>
              {section === "banco" ? "Ver transferencias de hoy" : "Ver todas las fechas"}
            </button>
          </div>
        )}
        {section === "banco" && report && report.items.length > 0 && <BankRows items={report.items} />}
        {section !== "banco" &&
          report?.items.map((row) => {
            const waiting = row.estado === "PENDIENTE" && row.solicitud;
            const available = section === "disponibles" && row.estado === "PENDIENTE" && row.evento && !row.solicitud;
            const review = section === "revision";
            const showStatus = section === "recargas" || section === "matches";
            const canVoid = section !== "recargas" && !["DESCARTADO", "VENCIDA"].includes(row.estado);
            return (
              <article
                key={row.id}
                className={
                  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-b border-slate-100 px-4 py-4 last:border-0 sm:px-6 md:gap-x-6 " +
                  (section === "recargas"
                    ? "md:grid-cols-[minmax(0,1fr)_22%_24%]"
                    : section === "matches"
                      ? "md:grid-cols-[minmax(0,1fr)_21%_22%_6rem]"
                      : review
                        ? "md:grid-cols-[minmax(0,1fr)_20%_13rem]"
                        : "md:grid-cols-[minmax(0,1fr)_24%_7rem]")
                }
              >
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold">{requestList ? row.titular : row.nombre_emisor}</p>
                  {row.cliente && <p className="mt-0.5 break-all text-xs text-slate-600">{row.cliente}</p>}
                  {section !== "buscando" && <p className="mt-1 text-xs text-slate-500">{date(row.fecha)}</p>}
                </div>
                <div className="text-right">
                  <strong className="block text-sm font-bold tabular-nums sm:text-base">{format(row.monto)}</strong>
                  {waiting && (
                    <span className="inline-flex items-center gap-1 text-xs font-bold text-blue-700">
                      <Clock3 size={12} />
                      <MatchCountdown deadline={row.vence} offset={offset} />
                    </span>
                  )}
                </div>
                {showStatus && (
                  <div className="md:text-right">
                    <span
                      className={
                        "inline-block rounded-full px-3 py-1.5 text-xs font-semibold " + statusStyle(row.estado)
                      }
                    >
                      {row.estado === "ACREDITADO" && <Check className="mr-1 inline" size={13} />}
                      {status(row)}
                    </span>
                  </div>
                )}
                {canVoid && (
                  <div className={"flex flex-wrap justify-end gap-2 " + (showStatus ? "" : "col-span-2 md:col-span-1")}>
                    {review && (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
                        disabled={busy || loading}
                        onClick={() => {
                          setError("");
                          setReviewing(row);
                        }}
                      >
                        <Check size={14} /> Aprobar
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy || loading}
                      onClick={() => {
                        if (available || review || waiting) void execute("anular", {
                      id: row.solicitud || row.evento, kind: row.solicitud ? "solicitud" : "banco", expected: row.estado,
                    });
                        else setCancelling(row);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-rose-100 px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                    >
                      <Ban size={14} /> Anular
                    </button>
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
        aria-labelledby={reviewing ? "review-title" : "void-title"}
        onClose={() => {
          setCancelling(null);
          setReviewing(null);
        }}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        {reviewing && (
          <>
            {error && (
              <p className="mb-3 text-sm text-rose-700" role="alert">
                {error}
              </p>
            )}
            <ApprovePayment row={reviewing} busy={busy} execute={execute} close={() => modal.current?.close()} />
          </>
        )}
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
