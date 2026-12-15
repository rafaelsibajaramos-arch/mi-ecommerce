"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Check, Copy, RefreshCw, Smartphone } from "lucide-react";
import { adminFetch as authenticatedFetch } from "@/lib/adminFetch";
import { MatchCountdown } from "@/components/nequi/MatchCountdown";

type Data = {
  ahora: string;
  cierre: string;
  settings: { destino: string | null; disponible: boolean; automatico: boolean; vigencia_minutos: number };
  items: { id: string; monto: number; estado: string; creado: string; vence: string; nombres: string; apellidos: string }[];
};
const endpoint = "/api/recargas/nequi/solicitudes";
const field = "mt-2 w-full rounded-2xl border border-white/15 bg-white/5 p-3.5 text-base text-white outline-none focus:border-red-400";
const states: Record<string, string> = {
  PENDIENTE: "Buscando pago", VERIFICADO: "Pago verificado", ACREDITADO: "Saldo acreditado",
  DESCARTADO: "Anulada", VENCIDA: "Vencida", COINCIDENCIA_ENCONTRADA: "Coincidencia en revisión",
};
const pesos = (n: number) => "$" + n.toLocaleString("es-CO");

export default function NequiRequest() {
  const [data, setData] = useState<Data>();
  const [offset, setOffset] = useState(0);
  const [sender, setSender] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  const [message, setMessage] = useState("");
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [amount, setAmount] = useState("");
  const [copied, setCopied] = useState(false);
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const inFlight = useRef(false);
  const load = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setRefreshing(true);
    try {
      const result = await authenticatedFetch<Data>(endpoint, { action: "listar" });
      setOffset(Date.parse(result.ahora) - Date.now());
      setData(result);
      setLoadError(false);
      setCopied(false);
    } catch { setLoadError(true); }
    finally { inFlight.current = false; setRefreshing(false); }
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    if (!data || busy || refreshing || loadError) return;
    const waits = data.items.filter(item => item.estado === "PENDIENTE")
      .map(item => Date.parse(item.vence) - offset - Date.now() + 200);
    if (!waits.length) return;
    const sync = () => { if (document.visibilityState === "visible") void load(); };
    const timer = setTimeout(sync, Math.max(1000, Math.min(20000, ...waits)));
    document.addEventListener("visibilitychange", sync);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", sync); };
  }, [data, busy, refreshing, loadError, load, offset]);

  useEffect(() => {
    if (!data?.cierre) return;
    const end = Date.parse(data.cierre) - offset;
    const clear = () => {
      if (Date.now() >= end) {
        setData(current => current === data ? { ...current, items: [], cierre: "" } : current);
        setMessage("");
      }
    };
    const timer = window.setTimeout(clear, Math.max(0, end - Date.now() + 50));
    document.addEventListener("visibilitychange", clear);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", clear); };
  }, [data, offset]);

  function restart(item: Data["items"][number]) {
    attempt.current = null;
    setSender([item.nombres, item.apellidos].filter(Boolean).join(" "));
    setAmount(String(item.monto));
    setMessage("Revisa los datos y pulsa Registrar solicitud. Si ya transferiste, no vuelvas a enviar el dinero.");
    formRef.current?.scrollIntoView({ behavior:"smooth", block:"center" });
    formRef.current?.querySelector("input")?.focus({ preventScroll:true });
  }

  const destination = !loadError && data?.settings.disponible ? data.settings.destino : null;
  async function copy() {
    if (!destination) return;
    try { await navigator.clipboard.writeText(destination); setCopied(true); }
    catch { setMessage("Selecciona y copia manualmente el número de destino."); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || inFlight.current || !destination) return;
    const words = sender.trim().split(/\s+/);
    if (words.length < 2) {
      setMessage("Escribe al menos un nombre y un apellido de quien transfirió.");
      return;
    }
    // Mantener el contrato de la API y conservar todas las palabras del titular.
    const split = words.length >= 4 ? 2 : words.length - 1;
    const payload = {
      given: words.slice(0,split).join(" "), family: words.slice(split).join(" "),
      amount: Number(amount),
    };
    if (!/^[1-9][0-9]{3,7}$/.test(amount)) {
      setMessage("Ingresa entre $1.000 y $99.999.999, sin puntos ni comas.");
      return;
    }
    const key = JSON.stringify(payload);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    try {
      const result = await authenticatedFetch<{ id: string }>(endpoint, { ...payload, attempt: attempt.current.id });
      attempt.current = null;
      setSender("");
      setAmount("");
      setMessage("Solicitud " + result.id.slice(0,8) + " registrada. Consulta su estado abajo. Evita repetir el pago.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Revisa el historial antes de reintentar.");
    } finally { await load(); setBusy(false); }
  }

  return <main className="mx-auto max-w-2xl space-y-5 px-4 py-8 text-white">
    <Link className="inline-flex items-center gap-2 text-sm text-white/75 hover:text-white" href="/account/wallet">
      <ArrowLeft size={16}/> Mi billetera
    </Link>
    <section className="rounded-3xl border border-white/10 bg-gradient-to-br from-[#30121c] via-[#16141e] to-[#0f111a] p-5 sm:p-7">
      <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.17em] text-red-300">
        <Smartphone size={17}/> Recarga de saldo · COP
      </p>
      <h1 className="mt-3 text-3xl font-black tracking-tight">De Nequi a Nequi</h1>
      {destination ? <>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-black/25 p-4">
          <div><p className="text-xs text-white/60">Celular de destino</p>
            <strong className="select-all text-2xl tracking-wide tabular-nums">{destination}</strong></div>
          <button type="button" onClick={copy} className="flex items-center gap-2 rounded-xl bg-white px-4 py-3 text-sm font-bold text-slate-950">
            {copied ? <Check size={16}/> : <Copy size={16}/>} {copied ? "Copiado" : "Copiar"}
          </button>
        </div>
        <p className="mt-4 text-sm leading-6 text-white/80">Después de enviar el dinero, solicita el saldo con el nombre del titular de la cuenta Nequi de origen y el monto exacto. {data?.settings.automatico ? "Si hay una coincidencia única, el saldo se acredita al instante." : "La acreditación automática está en pausa. El equipo revisará tu pago."}</p>
      </> : <p className="mt-3 text-sm leading-6 text-amber-200" role="status">
        {loadError ? "No pudimos consultar el servicio. Actualiza antes de enviar dinero." :
          data ? "Las nuevas recargas están en pausa. Espera a que aparezca el número de destino antes de transferir." :
          "Consultando disponibilidad…"}
      </p>}
    </section>
    {destination && <form ref={formRef} onSubmit={submit} className="space-y-4 rounded-3xl border border-white/10 bg-white/[0.035] p-5 sm:p-7">
      <h2 className="text-xl font-bold">Datos del envío</h2>
      <label className="block text-sm">Nombre completo de quien transfirió
        <input className={field} name="sender" value={sender} onChange={e=>setSender(e.target.value)}
          placeholder="Danna Gabriela Navarro" autoComplete="off" required maxLength={150} />
      </label>
      <label className="block text-sm">Monto exacto en pesos colombianos
        <input className={field} name="amount" inputMode="numeric" pattern="[1-9][0-9]{3,7}" maxLength={8}
          value={amount} onChange={(e) => setAmount(e.target.value)} title="De 1.000 a 99.999.999 pesos sin puntos ni comas" placeholder="10000" required />
      </label>
      <div className="flex flex-wrap gap-2">
        {[5000,10000,20000,50000,100000].map(n=><button key={n} type="button" aria-pressed={String(n)===amount}
          className="rounded-xl border border-white/15 px-3 py-2 text-sm hover:bg-white/10 aria-pressed:border-red-400 aria-pressed:bg-red-500/15"
          onClick={()=>setAmount(String(n))}>{pesos(n)}</button>)}
      </div>
      <button disabled={busy || refreshing} className="w-full rounded-2xl bg-red-600 py-3.5 font-bold hover:bg-red-500 disabled:opacity-50">
        {busy ? "Registrando…" : "Registrar solicitud"}
      </button>
    </form>}
    {message && <p role="status" className="rounded-2xl border border-white/10 bg-white/5 p-4 text-sm">{message}</p>}
    <div className="flex items-center justify-between gap-3">
      <h2 className="font-semibold">Mis últimas solicitudes</h2>
      <button className="flex items-center gap-2 text-sm text-white/80" disabled={busy || refreshing} onClick={load}>
        <RefreshCw size={15} className={refreshing ? "animate-spin" : ""}/> Actualizar
      </button>
    </div>
    {data?.items.length === 0 && <p className="text-sm text-white/60">Todavía no tienes solicitudes de Nequi directo.</p>}
    {data?.items.map((r) => <div className="space-y-3 rounded-2xl bg-white/5 p-4 text-sm" key={r.id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><strong>{pesos(r.monto)} COP</strong>
          <p className="mt-1 text-xs text-white/60">{new Date(r.creado).toLocaleString("es-CO",{timeZone:"America/Bogota"})} · {r.id.slice(0, 8)}</p>
        </div>
        <span className={r.estado==="ACREDITADO" ? "text-emerald-300" : "text-amber-200"}>
          {states[r.estado] || r.estado}
          {r.estado==="PENDIENTE" && <> · <MatchCountdown deadline={r.vence} offset={offset}/></>}
        </span>
      </div>
      {r.estado==="VENCIDA" && <div className="space-y-2 border-t border-white/10 pt-3">
        <p className="text-white/75">Pasaron los cinco minutos sin encontrar el pago. Crea otra solicitud. Si ya pagaste, no repitas la transferencia.</p>
        {destination && <button type="button" className="mr-4 rounded-xl border border-white/20 px-3 py-2 font-semibold hover:bg-white/10"
          disabled={busy || refreshing} onClick={()=>restart(r)}>Nueva solicitud</button>}
      </div>}
    </div>)}
  </main>;
}
