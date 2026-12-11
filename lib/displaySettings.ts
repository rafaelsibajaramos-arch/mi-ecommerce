type Settings = { enabled: boolean; faviconUrl: string | null };
let pending: Promise<Settings> | null = null;

// El icono y el permiso visual se consultan juntos al montar la tienda.
export function getDisplaySettings() {
  if (pending) return pending;
  const request = fetch("/api/public-browsing", { cache: "no-store", signal: AbortSignal.timeout(5000) })
    .then(async (response): Promise<Settings> => {
      if (!response.ok) throw new Error("Configuración temporalmente no disponible.");
      return response.json();
    })
    .finally(() => { if (pending === request) pending = null; });
  pending = request;
  return request;
}

export function forgetDisplaySettings() {
  pending = null;
}
