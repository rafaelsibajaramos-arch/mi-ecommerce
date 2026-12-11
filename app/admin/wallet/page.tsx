"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { adminFetch } from "../../../lib/adminFetch";
import { supabase } from "../../../lib/supabase";

type ProfileRow = {
  id: string;
  email: string | null;
  full_name: string | null;
  balance: number | null;
};

type FormattedTransaction = {
  reversible: boolean;
  id: string;
  user_id: string | null;
  email: string;
  full_name: string | null;
  type: string;
  amount: number;
  created_at: string;
  note?: string | null;
  description?: string | null;
  source: "manual" | "bank_transfer" | "wallet";
  reference?: string | null;
  wompi_transaction_id?: string | null;
  payment_method_type?: string | null;
};

type ClientWalletRow = {
  id: string;
  email: string;
  full_name: string | null;
  balance: number;
  totalSpent: number;
};

type TotalSpentRow = {
  user_id: string | null;
  total_spent: number | string | null;
};

type BannerState = {
  kind: "success" | "error";
  text: string;
} | null;

const PAGE_SIZE = 10;
const CLIENTS_PAGE_SIZE = 20;

// Genera la secuencia de páginas visible y agrega puntos suspensivos cuando la lista es larga.
function buildPagination(
  current: number,
  total: number
): Array<number | "..."> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }

  if (current <= 4) {
    return [1, 2, 3, 4, "...", total];
  }

  if (current >= total - 3) {
    return [1, "...", total - 3, total - 2, total - 1, total];
  }

  return [1, "...", current - 1, current, current + 1, "...", total];
}

// Formatea un valor numérico como dinero para mostrarlo en la interfaz.
function formatMoney(value: number) {
  return `$ ${Number(Math.abs(value || 0)).toLocaleString("es-CO")}`;
}

// Muestra un monto con signo positivo o negativo según el tipo de movimiento.
function formatSignedMoney(type: string, value: number) {
  const normalized = normalizeType(type);
  const prefix = normalized === "credit" ? "+" : "-";
  return `${prefix}${formatMoney(value)}`;
}

// Convierte una fecha técnica en un texto legible para la interfaz.
function formatDate(value: string) {
  try {
    return new Date(value).toLocaleString("es-CO", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return "Sin fecha";
  }
}

// Normaliza distintos nombres de movimientos en una clasificación común.
function normalizeType(type: string | null) {
  // Normaliza d para facilitar comparaciones.
  const normalized = (type || "").toLowerCase().trim();

  if (
    normalized === "credit" ||
    normalized === "deposit" ||
    normalized.includes("credito") ||
    normalized.includes("crédito") ||
    normalized.includes("recarga")
  ) {
    return "credit";
  }

  if (
    normalized === "debit" ||
    normalized === "purchase" ||
    normalized === "order" ||
    normalized.includes("debito") ||
    normalized.includes("débito") ||
    normalized.includes("compra")
  ) {
    return "debit";
  }

  return normalized || "movement";
}

// Devuelve la etiqueta legible del tipo de transacción.
function getTransactionLabel(type: string) {
  const normalized = normalizeType(type);

  if (normalized === "credit") return "Crédito";
  if (normalized === "debit") return "Débito";

  return "Movimiento";
}

// Devuelve las clases visuales asociadas al tipo de transacción.
function getTransactionClasses(type: string) {
  const normalized = normalizeType(type);

  if (normalized === "credit") {
    return "border border-emerald-200 bg-emerald-50 text-emerald-700";
  }

  if (normalized === "debit") {
    return "border border-rose-200 bg-rose-50 text-rose-700";
  }

  return "border border-slate-200 bg-slate-50 text-slate-700";
}

// Panel administrativo para gestionar saldo manual y revisar el historial de movimientos.
type HistoryPage = { rows: FormattedTransaction[]; total: number };
const emptyPage: HistoryPage = { rows: [], total: 0 };

function useWalletPage(credits: boolean, page: number, email: string, from: string, to: string, revision: number) {
  const [history, setHistory] = useState<HistoryPage>(emptyPage);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const enabled = credits || !!email.trim();

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError("");
      try {
        const result = await adminFetch<HistoryPage>("/api/admin/wallet/history",
          { credits, page, email, from, to }, signal);
        if (!signal.aborted) setHistory(result);
      } catch (err) {
        if (signal.aborted) return;
        setHistory(emptyPage);
        setError(err instanceof Error ? err.message : "Error al cargar movimientos.");
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }, email.trim() ? 350 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [credits, page, email, from, to, revision, enabled]);

  return { ...(enabled ? history : emptyPage), loading: enabled && loading, error: enabled ? error : "" };
}

export default function AdminWalletPage() {
  const clientSectionRef = useRef<HTMLDivElement | null>(null);
  const rechargeSectionRef = useRef<HTMLDivElement | null>(null);
  const transactionSectionRef = useRef<HTMLDivElement | null>(null);

  const [movementType, setMovementType] = useState<"credit" | "debit">(
    "credit"
  );
  const [amount, setAmount] = useState("");
  const [banner, setBanner] = useState<BannerState>(null);

  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [historicalSpentByUser, setHistoricalSpentByUser] = useState<
    Record<string, number>
  >({});
  const [loadingClients, setLoadingClients] = useState(true);
  const [selectedClient, setSelectedClient] = useState<ProfileRow | null>(null);
  const [clientSearch, setClientSearch] = useState("");
  const [clientPage, setClientPage] = useState(1);

  const [revision, setRevision] = useState(0);
  const loadTransactions = () => setRevision((value) => value + 1);
  const [submitting, setSubmitting] = useState(false);
  const [revertingId, setRevertingId] = useState<string | null>(null);

  const [searchEmail, setSearchEmail] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");

  const [transactionSearchEmail, setTransactionSearchEmail] = useState("");
  const [transactionStartDate, setTransactionStartDate] = useState("");
  const [transactionEndDate, setTransactionEndDate] = useState("");

  const [rechargePage, setRechargePage] = useState(1);
  const [transactionPage, setTransactionPage] = useState(1);

  const loadProfiles = useCallback(async () => {
    setLoadingClients(true);

    const [profilesResult, totalsResult] = await Promise.all([
      supabase
        .from("profiles")
        .select("id, email, full_name, balance"),
      supabase.rpc("admin_wallet_total_spent_by_user"),
    ]);

    if (profilesResult.error) {
      setProfiles([]);
      setHistoricalSpentByUser({});
      setLoadingClients(false);
      return;
    }

    setProfiles((profilesResult.data as ProfileRow[]) || []);

    if (totalsResult.error) {
      setHistoricalSpentByUser({});
      setBanner({
        kind: "error",
        text: "No se pudo cargar el Total Spent histórico. Ejecuta el archivo SQL incluido en Supabase.",
      });
    } else {
      const totalsMap: Record<string, number> = {};

      for (const row of (totalsResult.data as TotalSpentRow[] | null) || []) {
        if (!row.user_id) continue;
        totalsMap[row.user_id] = Number(row.total_spent || 0);
      }

      setHistoricalSpentByUser(totalsMap);
    }

    setLoadingClients(false);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadProfiles(); }, 0);
    return () => window.clearTimeout(timer);
  }, [loadProfiles]);

  useEffect(() => {
    if (!banner) return;

    const timer = setTimeout(() => {
      setBanner(null);
    }, 5000);

    return () => clearTimeout(timer);
  }, [banner]);

  // Cambia la página del listado de clientes y hace scroll a la sección.
  function handleClientPageChange(page: number) {
    setClientPage(page);
    clientSectionRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }

  // Cambia la página del historial de recargas y vuelve al inicio de la sección.
  function handleRechargePageChange(page: number) {
    setRechargePage(page);
    rechargeSectionRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }

  // Cambia la página del historial filtrado de transacciones y reposiciona la vista.
  function handleTransactionPageChange(page: number) {
    setTransactionPage(page);
    transactionSectionRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }

  const clientWalletRows = useMemo<ClientWalletRow[]>(() => {
    const term = clientSearch.trim().toLowerCase();

    return profiles
      .map((profile) => ({
        id: profile.id,
        email: (profile.email || "Sin correo").trim(),
        full_name: profile.full_name || null,
        balance: Number(profile.balance || 0),
        totalSpent: historicalSpentByUser[profile.id] || 0,
      }))
      .filter((profile) => {
        if (!term) return true;
        return profile.email.toLowerCase().includes(term);
      })
      .sort((a, b) => {
        if (b.balance !== a.balance) {
          return b.balance - a.balance;
        }

        return a.email.localeCompare(b.email, "es", { sensitivity: "base" });
      });
  }, [profiles, historicalSpentByUser, clientSearch]);

  const clientTotalPages = useMemo(() => {
    return Math.max(1, Math.ceil(clientWalletRows.length / CLIENTS_PAGE_SIZE));
  }, [clientWalletRows.length]);

  const effectiveClientPage = Math.min(clientPage, clientTotalPages);

  const paginatedClientWalletRows = useMemo(() => {
    const start = (effectiveClientPage - 1) * CLIENTS_PAGE_SIZE;
    const end = start + CLIENTS_PAGE_SIZE;
    return clientWalletRows.slice(start, end);
  }, [clientWalletRows, effectiveClientPage]);

  const clientPaginationItems = useMemo(() => {
    return buildPagination(effectiveClientPage, clientTotalPages);
  }, [effectiveClientPage, clientTotalPages]);

  const clientPageStart =
    clientWalletRows.length === 0
      ? 0
      : (effectiveClientPage - 1) * CLIENTS_PAGE_SIZE + 1;

  const clientPageEnd = Math.min(
    effectiveClientPage * CLIENTS_PAGE_SIZE,
    clientWalletRows.length
  );

  const hasTransactionSearch = transactionSearchEmail.trim().length > 0;
  const recharge = useWalletPage(true, rechargePage, searchEmail, startDate, endDate, revision);
  const movements = useWalletPage(false, transactionPage, transactionSearchEmail, transactionStartDate, transactionEndDate, revision);
  const rechargeTotalPages = Math.max(1, Math.ceil(recharge.total / PAGE_SIZE));
  const transactionTotalPages = Math.max(1, Math.ceil(movements.total / PAGE_SIZE));
  const effectiveRechargePage = Math.min(rechargePage, rechargeTotalPages);
  const effectiveTransactionPage = Math.min(transactionPage, transactionTotalPages);

  const rechargePaginationItems = useMemo(() => {
    return buildPagination(effectiveRechargePage, rechargeTotalPages);
  }, [effectiveRechargePage, rechargeTotalPages]);

  const transactionPaginationItems = useMemo(() => {
    return buildPagination(effectiveTransactionPage, transactionTotalPages);
  }, [effectiveTransactionPage, transactionTotalPages]);

  const rechargePageStart =
    recharge.total === 0
      ? 0
      : (effectiveRechargePage - 1) * PAGE_SIZE + 1;

  const rechargePageEnd = Math.min(
    effectiveRechargePage * PAGE_SIZE,
    recharge.total
  );

  const transactionPageStart =
    movements.total === 0
      ? 0
      : (effectiveTransactionPage - 1) * PAGE_SIZE + 1;

  const transactionPageEnd = Math.min(
    effectiveTransactionPage * PAGE_SIZE,
    movements.total
  );

  // Aplica manualmente un crédito o un débito al cliente seleccionado.
  async function handleMovement(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setBanner(null);

    if (!selectedClient?.id) {
      setBanner({
        kind: "error",
        text: "Selecciona un cliente.",
      });
      setSubmitting(false);
      return;
    }

    const numericAmount = Number(amount);

    if (!numericAmount || numericAmount <= 0) {
      setBanner({
        kind: "error",
        text: "Ingresa un monto mayor a cero.",
      });
      setSubmitting(false);
      return;
    }

    const profile = selectedClient;
    try {
      await adminFetch("/api/admin/wallet/manual", {
        userId: profile.id, type: movementType, amount: numericAmount,
      });
    } catch (error) {
      setBanner({ kind: "error", text: error instanceof Error ? error.message : "Error al registrar el movimiento." });
      setSubmitting(false);
      return;
    }

    setBanner({
      kind: "success",
      text:
        movementType === "credit"
          ? `Se acreditó ${formatMoney(numericAmount)} al correo ${profile.email || "sin correo"
          }.`
          : `Se descontó ${formatMoney(numericAmount)} al correo ${profile.email || "sin correo"
          }.`,
    });

    setSelectedClient(null);
    setAmount("");
    setMovementType("credit");

    loadTransactions();
    await loadProfiles();
    setSubmitting(false);
  }

  // Revierte una recarga manual descontando saldo y registrando el movimiento inverso.
  async function handleReverseRecharge(transaction: FormattedTransaction) {
    if (!transaction.user_id) {
      setBanner({
        kind: "error",
        text: "No se pudo identificar el usuario de esta recarga.",
      });
      return;
    }

    if (!transaction.reversible || revertingId) return;
    if (!window.confirm(`¿Descontar ${formatMoney(transaction.amount)} a ${transaction.email} por esta recarga manual?`)) return;
    setRevertingId(transaction.id);
    setBanner(null);
    try {
      await adminFetch("/api/admin/wallet/manual", {
        userId: transaction.user_id, type: "debit", reverseId: transaction.id,
      });
    } catch (error) {
      setBanner({ kind: "error", text: error instanceof Error ? error.message : "Error al revertir la recarga." });
      setRevertingId(null);
      return;
    }
    const rechargeAmount = transaction.amount;

    setBanner({
      kind: "success",
      text: `Se descontó ${formatMoney(rechargeAmount)} al correo ${transaction.email}.`,
    });

    loadTransactions();
    await loadProfiles();
    setRevertingId(null);
  }

  return (
    <section className="space-y-6 pb-6 text-slate-900">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">
          Admin Wallet
        </p>
        <h1 className="mt-2 text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl">
          Gestión manual de saldo
        </h1>
        <p className="mt-2 text-sm text-slate-600 sm:text-base">
          Acredita o descuenta saldo, revisa recargas y consulta transacciones
          por correo.
        </p>
      </div>

      {banner && (
        <div
          className={`rounded-2xl border px-4 py-3 text-sm font-semibold shadow-sm ${banner.kind === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-700"
              : "border-rose-200 bg-rose-50 text-rose-700"
            }`}
        >
          {banner.text}
        </div>
      )}

      <div
        ref={clientSectionRef}
        className="rounded-[28px] border border-slate-200 bg-white p-5 shadow-sm sm:p-6"
      >
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <h2 className="text-2xl font-extrabold text-slate-900">
              Control de saldo por cliente
            </h2>
            <p className="mt-2 text-sm text-slate-500">
              Los clientes con más saldo aparecen primero. Busca por email y
              administra saldo desde el modal.
            </p>
          </div>

          <div className="w-full md:max-w-sm">
            <label className="mb-2 block text-sm font-semibold text-slate-700">
              Buscar por email
            </label>
            <input
              type="text"
              value={clientSearch}
              onChange={(e) => {
                setClientSearch(e.target.value);
                setClientPage(1);
              }}
              placeholder="cliente@email.com"
              className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-slate-400 focus:bg-white"
            />
          </div>
        </div>

        <div className="mt-6 overflow-hidden rounded-[24px] border border-slate-200 bg-white">
          {loadingClients ? (
            <div className="px-5 py-8 text-sm text-slate-500">
              Cargando clientes...
            </div>
          ) : clientWalletRows.length === 0 ? (
            <div className="px-5 py-8 text-sm text-slate-500">
              No se encontraron clientes para ese email.
            </div>
          ) : (
            <>
              <div className="hidden grid-cols-[1fr_1.25fr_0.8fr_0.8fr_0.7fr] gap-4 border-b border-slate-200 px-6 py-4 text-sm font-semibold text-slate-500 md:grid">
                <span>Nombre de usuario</span>
                <span>Correo electrónico</span>
                <span>Total Spent</span>
                <span>Saldo restante</span>
                <span className="text-right">Recargar</span>
              </div>

              <div className="divide-y divide-slate-200">
                {paginatedClientWalletRows.map((client) => (
                  <div key={client.id} className="px-4 py-4 md:px-6 md:py-5">
                    <div className="md:hidden">
                      <div className="grid grid-cols-[1.15fr_0.85fr] gap-4">
                        <div className="min-w-0">
                          <div>
                            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-400">
                              Nombre de usuario
                            </p>
                            <p className="mt-1 text-sm font-semibold leading-snug text-slate-900">
                              {client.full_name || "Sin nombre"}
                            </p>
                          </div>

                          <div className="mt-4">
                            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-400">
                              Correo electrónico
                            </p>
                            <p className="mt-1 break-all text-sm leading-snug text-slate-700">
                              {client.email}
                            </p>
                          </div>
                        </div>

                        <div className="border-l border-slate-200 pl-4">
                          <div>
                            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-400">
                              Total Spent
                            </p>
                            <p className="mt-1 text-sm font-bold text-slate-900">
                              {formatMoney(client.totalSpent)}
                            </p>
                          </div>

                          <div className="mt-4">
                            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-400">
                              Saldo restante
                            </p>
                            <p className="mt-1 text-sm font-bold text-emerald-600">
                              {formatMoney(client.balance)}
                            </p>
                          </div>
                        </div>
                      </div>

                      <div className="mt-4 flex justify-start">
                        <button
                          type="button"
                          onClick={() => {
                            const profile =
                              profiles.find((p) => p.id === client.id) || null;
                            setSelectedClient(profile);
                            setMovementType("credit");
                            setAmount("");
                          }}
                          className="inline-flex items-center justify-center rounded-2xl bg-[#050816] px-4 py-2.5 text-sm font-semibold text-white transition hover:opacity-95"
                        >
                          Recargar
                        </button>
                      </div>
                    </div>

                    <div className="hidden gap-4 md:grid md:grid-cols-[1fr_1.25fr_0.8fr_0.8fr_0.7fr] md:items-center">
                      <div>
                        <p className="text-sm font-semibold text-slate-900">
                          {client.full_name || "Sin nombre"}
                        </p>
                      </div>

                      <div>
                        <p className="break-all text-sm text-slate-700">
                          {client.email}
                        </p>
                      </div>

                      <div>
                        <p className="text-sm font-bold text-slate-900">
                          {formatMoney(client.totalSpent)}
                        </p>
                      </div>

                      <div>
                        <p className="text-sm font-bold text-emerald-600">
                          {formatMoney(client.balance)}
                        </p>
                      </div>

                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => {
                            const profile =
                              profiles.find((p) => p.id === client.id) || null;
                            setSelectedClient(profile);
                            setMovementType("credit");
                            setAmount("");
                          }}
                          className="inline-flex items-center justify-center rounded-2xl bg-[#050816] px-4 py-2.5 text-sm font-semibold text-white transition hover:opacity-95"
                        >
                          Recargar
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        {!loadingClients && clientWalletRows.length > 0 && (
          <div className="mt-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <p className="text-sm text-slate-600">
              Mostrando <span className="font-semibold">{clientPageStart}</span>{" "}
              - <span className="font-semibold">{clientPageEnd}</span> de{" "}
              <span className="font-semibold">{clientWalletRows.length}</span>{" "}
              clientes
            </p>

            {clientTotalPages > 1 && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    handleClientPageChange(Math.max(effectiveClientPage - 1, 1))
                  }
                  disabled={effectiveClientPage === 1}
                  className="flex h-11 min-w-[44px] items-center justify-center rounded-2xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  ‹
                </button>

                {clientPaginationItems.map((item, index) =>
                  item === "..." ? (
                    <span
                      key={`client-ellipsis-${index}`}
                      className="flex h-11 min-w-[44px] items-center justify-center rounded-2xl border border-transparent px-3 text-sm font-semibold text-slate-400"
                    >
                      ...
                    </span>
                  ) : (
                    <button
                      key={item}
                      type="button"
                      onClick={() => handleClientPageChange(item)}
                      className={`flex h-11 min-w-[44px] items-center justify-center rounded-2xl border px-3 text-sm font-semibold transition ${effectiveClientPage === item
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                        }`}
                    >
                      {item}
                    </button>
                  )
                )}

                <button
                  type="button"
                  onClick={() =>
                    handleClientPageChange(
                      Math.min(effectiveClientPage + 1, clientTotalPages)
                    )
                  }
                  disabled={effectiveClientPage === clientTotalPages}
                  className="flex h-11 min-w-[44px] items-center justify-center rounded-2xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  ›
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div
        ref={rechargeSectionRef}
        className="rounded-[28px] border border-slate-200 bg-white p-5 shadow-sm sm:p-6"
      >
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <h3 className="text-2xl font-extrabold text-slate-900">
              Historial de recargas
            </h3>
            <p className="mt-2 text-sm text-slate-500">
              Aquí solo se muestran recargas y reversas manuales. Las automáticas Bre-B / Llaves se gestionan aparte en /admin/recargas-automaticas.
            </p>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <button
              type="button"
              onClick={loadTransactions}
              className="inline-flex items-center justify-center rounded-2xl border border-slate-200 px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              Recargar historial
            </button>
          </div>
        </div>

        <div className="mt-6 grid gap-4 md:grid-cols-3">
          <div>
            <label className="mb-2 block text-sm font-semibold text-slate-700">
              Buscar por correo
            </label>
            <input
              type="text"
              value={searchEmail}
              onChange={(e) => {
                setSearchEmail(e.target.value);
                setRechargePage(1);
              }}
              placeholder="cliente@email.com"
              className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-slate-400 focus:bg-white"
            />
          </div>

          <div>
            <label className="mb-2 block text-sm font-semibold text-slate-700">
              Desde
            </label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => {
                setStartDate(e.target.value);
                setRechargePage(1);
              }}
              className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-slate-400 focus:bg-white"
            />
          </div>

          <div>
            <label className="mb-2 block text-sm font-semibold text-slate-700">
              Hasta
            </label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => {
                setEndDate(e.target.value);
                setRechargePage(1);
              }}
              className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-slate-400 focus:bg-white"
            />
          </div>
        </div>

        <div className="mt-6 overflow-hidden rounded-[24px] border border-slate-200 bg-white">
          {recharge.error ? <p role="alert">{recharge.error}</p> : recharge.loading ? (
            <div className="px-5 py-8 text-sm text-slate-500">
              Cargando recargas...
            </div>
          ) : recharge.total === 0 ? (
            <div className="px-5 py-8 text-sm text-slate-500">
              No se encontraron recargas con ese filtro.
            </div>
          ) : (
            <>
              <div className="hidden grid-cols-[1.2fr_0.8fr_1fr_0.9fr] gap-4 border-b border-slate-200 px-6 py-4 text-sm font-semibold text-slate-500 md:grid">
                <span>Usuario</span>
                <span>Monto</span>
                <span>Fecha</span>
                <span className="text-right">Acción</span>
              </div>

              <div className="divide-y divide-slate-200">
                {recharge.rows.map((transaction) => (
                  <div key={transaction.id} className="px-5 py-5 md:px-6">
                    <div className="grid gap-4 md:grid-cols-[1.2fr_0.8fr_1fr_0.9fr] md:items-center">
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400 md:hidden">
                          Usuario
                        </p>
                        <p className="break-all text-sm font-semibold text-slate-900">
                          {transaction.email}
                        </p>
                        {transaction.full_name && (
                          <p className="mt-1 text-xs text-slate-500">
                            {transaction.full_name}
                          </p>
                        )}
                        {transaction.source === "bank_transfer" && (
                          <p className="mt-2 inline-flex rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-blue-700">
                            Banco
                          </p>
                        )}
                      </div>

                      <div>
                        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400 md:hidden">
                          Monto
                        </p>
                        <p className="text-sm font-bold text-slate-900">
                          {formatMoney(transaction.amount)}
                        </p>
                      </div>

                      <div>
                        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400 md:hidden">
                          Fecha
                        </p>
                        <p className="text-sm text-slate-700">
                          {formatDate(transaction.created_at)}
                        </p>
                      </div>

                      <div className="flex justify-start md:justify-end">
                        {!transaction.reversible ? (
                          <span className="inline-flex items-center justify-center rounded-2xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-semibold text-blue-700">
                            Sin reversa manual
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleReverseRecharge(transaction)}
                            disabled={revertingId === transaction.id}
                            className="inline-flex items-center justify-center rounded-2xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-60"
                          >
                            {revertingId === transaction.id
                              ? "Debitando..."
                              : "Debitar"}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        {!recharge.loading && recharge.total > 0 && (
          <div className="mt-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <p className="text-sm text-slate-600">
              Mostrando <span className="font-semibold">{rechargePageStart}</span>{" "}
              - <span className="font-semibold">{rechargePageEnd}</span> de{" "}
              <span className="font-semibold">
                {recharge.total}
              </span>{" "}
              recargas
            </p>

            {rechargeTotalPages > 1 && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    handleRechargePageChange(Math.max(effectiveRechargePage - 1, 1))
                  }
                  disabled={effectiveRechargePage === 1}
                  className="flex h-11 min-w-[44px] items-center justify-center rounded-2xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  ‹
                </button>

                {rechargePaginationItems.map((item, index) =>
                  item === "..." ? (
                    <span
                      key={`recharge-ellipsis-${index}`}
                      className="flex h-11 min-w-[44px] items-center justify-center rounded-2xl border border-transparent px-3 text-sm font-semibold text-slate-400"
                    >
                      ...
                    </span>
                  ) : (
                    <button
                      key={item}
                      type="button"
                      onClick={() => handleRechargePageChange(item)}
                      className={`flex h-11 min-w-[44px] items-center justify-center rounded-2xl border px-3 text-sm font-semibold transition ${effectiveRechargePage === item
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                        }`}
                    >
                      {item}
                    </button>
                  )
                )}

                <button
                  type="button"
                  onClick={() =>
                    handleRechargePageChange(
                      Math.min(effectiveRechargePage + 1, rechargeTotalPages)
                    )
                  }
                  disabled={effectiveRechargePage === rechargeTotalPages}
                  className="flex h-11 min-w-[44px] items-center justify-center rounded-2xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  ›
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div
        ref={transactionSectionRef}
        className="rounded-[28px] border border-slate-200 bg-white p-5 shadow-sm sm:p-6"
      >
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <h3 className="text-2xl font-extrabold text-slate-900">
              Historial de transacciones
            </h3>
            <p className="mt-2 text-sm text-slate-500">
              Aquí verás créditos y débitos en orden. Solo se muestra cuando
              buscas por correo.
            </p>
          </div>

          <button
            type="button"
            onClick={loadTransactions}
            className="inline-flex items-center justify-center rounded-2xl border border-slate-200 px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            Actualizar transacciones
          </button>
        </div>

        <div className="mt-6 grid gap-4 md:grid-cols-3">
          <div>
            <label className="mb-2 block text-sm font-semibold text-slate-700">
              Buscar por correo
            </label>
            <input
              type="text"
              value={transactionSearchEmail}
              onChange={(e) => {
                setTransactionSearchEmail(e.target.value);
                setTransactionPage(1);
              }}
              placeholder="cliente@email.com"
              className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-slate-400 focus:bg-white"
            />
          </div>

          <div>
            <label className="mb-2 block text-sm font-semibold text-slate-700">
              Desde
            </label>
            <input
              type="date"
              value={transactionStartDate}
              onChange={(e) => {
                setTransactionStartDate(e.target.value);
                setTransactionPage(1);
              }}
              className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-slate-400 focus:bg-white"
            />
          </div>

          <div>
            <label className="mb-2 block text-sm font-semibold text-slate-700">
              Hasta
            </label>
            <input
              type="date"
              value={transactionEndDate}
              onChange={(e) => {
                setTransactionEndDate(e.target.value);
                setTransactionPage(1);
              }}
              className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-slate-400 focus:bg-white"
            />
          </div>
        </div>

        <div className="mt-6 overflow-hidden rounded-[24px] border border-slate-200 bg-white">
          {movements.error ? <p role="alert">{movements.error}</p> : movements.loading ? (
            <div className="px-5 py-8 text-sm text-slate-500">
              Cargando transacciones...
            </div>
          ) : !hasTransactionSearch ? (
            <div className="px-5 py-8 text-sm text-slate-500">
              Escribe el correo del cliente para ver su historial de
              transacciones.
            </div>
          ) : movements.total === 0 ? (
            <div className="px-5 py-8 text-sm text-slate-500">
              No se encontraron transacciones para ese correo con ese rango de
              fechas.
            </div>
          ) : (
            <>
              <div className="hidden grid-cols-[1.2fr_0.8fr_0.8fr_1fr] gap-4 border-b border-slate-200 px-6 py-4 text-sm font-semibold text-slate-500 md:grid">
                <span>Usuario</span>
                <span>Tipo</span>
                <span>Monto</span>
                <span>Fecha</span>
              </div>

              <div className="divide-y divide-slate-200">
                {movements.rows.map((transaction) => (
                  <div key={transaction.id} className="px-5 py-5 md:px-6">
                    <div className="grid gap-4 md:grid-cols-[1.2fr_0.8fr_0.8fr_1fr] md:items-center">
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400 md:hidden">
                          Usuario
                        </p>
                        <p className="break-all text-sm font-semibold text-slate-900">
                          {transaction.email}
                        </p>
                        {transaction.full_name && (
                          <p className="mt-1 text-xs text-slate-500">
                            {transaction.full_name}
                          </p>
                        )}
                      </div>

                      <div>
                        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400 md:hidden">
                          Tipo
                        </p>
                        <span
                          className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ${getTransactionClasses(
                            transaction.type
                          )}`}
                        >
                          {getTransactionLabel(transaction.type)}
                        </span>
                      </div>

                      <div>
                        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400 md:hidden">
                          Monto
                        </p>
                        <p
                          className={`text-sm font-bold ${normalizeType(transaction.type) === "credit"
                              ? "text-emerald-600"
                              : "text-rose-600"
                            }`}
                        >
                          {formatSignedMoney(transaction.type, transaction.amount)}
                        </p>
                      </div>

                      <div>
                        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400 md:hidden">
                          Fecha
                        </p>
                        <p className="text-sm text-slate-700">
                          {formatDate(transaction.created_at)}
                        </p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        {!movements.loading &&
          hasTransactionSearch &&
          movements.total > 0 && (
            <div className="mt-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
              <p className="text-sm text-slate-600">
                Mostrando{" "}
                <span className="font-semibold">{transactionPageStart}</span> -{" "}
                <span className="font-semibold">{transactionPageEnd}</span> de{" "}
                <span className="font-semibold">
                  {movements.total}
                </span>{" "}
                transacciones
              </p>

              {transactionTotalPages > 1 && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      handleTransactionPageChange(
                        Math.max(effectiveTransactionPage - 1, 1)
                      )
                    }
                    disabled={effectiveTransactionPage === 1}
                    className="flex h-11 min-w-[44px] items-center justify-center rounded-2xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    ‹
                  </button>

                  {transactionPaginationItems.map((item, index) =>
                    item === "..." ? (
                      <span
                        key={`transaction-ellipsis-${index}`}
                        className="flex h-11 min-w-[44px] items-center justify-center rounded-2xl border border-transparent px-3 text-sm font-semibold text-slate-400"
                      >
                        ...
                      </span>
                    ) : (
                      <button
                        key={item}
                        type="button"
                        onClick={() => handleTransactionPageChange(item)}
                        className={`flex h-11 min-w-[44px] items-center justify-center rounded-2xl border px-3 text-sm font-semibold transition ${effectiveTransactionPage === item
                            ? "border-slate-900 bg-slate-900 text-white"
                            : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                          }`}
                      >
                        {item}
                      </button>
                    )
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      handleTransactionPageChange(
                        Math.min(effectiveTransactionPage + 1, transactionTotalPages)
                      )
                    }
                    disabled={effectiveTransactionPage === transactionTotalPages}
                    className="flex h-11 min-w-[44px] items-center justify-center rounded-2xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    ›
                  </button>
                </div>
              )}
            </div>
          )}
      </div>

      {selectedClient && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            aria-label="Cerrar modal"
            onClick={() => {
              setSelectedClient(null);
              setAmount("");
              setMovementType("credit");
            }}
            className="absolute inset-0 bg-slate-950/55 backdrop-blur-sm"
          />

          <div className="relative z-10 w-full max-w-md overflow-hidden rounded-[28px] border border-slate-200 bg-white shadow-2xl">
            <div className="border-b border-slate-200 px-5 py-5 sm:px-6">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">
                    Gestión de saldo
                  </p>
                  <h3 className="mt-2 text-2xl font-extrabold text-slate-900">
                    {selectedClient.full_name || "Cliente"}
                  </h3>
                  <p className="mt-1 break-all text-sm text-slate-500">
                    {selectedClient.email || "Sin correo"}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setSelectedClient(null);
                    setAmount("");
                    setMovementType("credit");
                  }}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-slate-200 text-slate-600 transition hover:bg-slate-50"
                >
                  ✕
                </button>
              </div>
            </div>

            <form onSubmit={handleMovement} className="space-y-5 p-5 sm:p-6">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">
                  Saldo actual
                </p>
                <p className="mt-2 text-2xl font-extrabold text-emerald-600">
                  {formatMoney(Number(selectedClient.balance || 0))}
                </p>
              </div>

              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-700">
                  Tipo de movimiento
                </label>

                <div className="grid gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setMovementType("credit")}
                    className={`rounded-2xl border px-4 py-3 text-sm font-semibold transition ${movementType === "credit"
                        ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                        : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-white"
                      }`}
                  >
                    Recargar
                  </button>

                  <button
                    type="button"
                    onClick={() => setMovementType("debit")}
                    className={`rounded-2xl border px-4 py-3 text-sm font-semibold transition ${movementType === "debit"
                        ? "border-rose-300 bg-rose-50 text-rose-700"
                        : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-white"
                      }`}
                  >
                    Debitar
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-700">
                  Monto
                </label>
                <input
                  type="number"
                  placeholder="50000"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3.5 text-slate-900 outline-none transition focus:border-slate-400 focus:bg-white"
                />
              </div>

              <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedClient(null);
                    setAmount("");
                    setMovementType("credit");
                  }}
                  className="inline-flex items-center justify-center rounded-2xl border border-slate-200 px-5 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  Cancelar
                </button>

                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center justify-center rounded-2xl bg-[#050816] px-5 py-3 text-sm font-semibold text-white transition hover:opacity-95 disabled:opacity-60"
                >
                  {submitting
                    ? "Procesando..."
                    : movementType === "credit"
                      ? "Confirmar recarga"
                      : "Confirmar débito"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}