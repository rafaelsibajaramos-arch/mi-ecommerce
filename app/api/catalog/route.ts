import { catalogItems, type CatalogRows, type Product, type ProductVariant, type ProductComponent } from "@/lib/catalog";
import { isUuid } from "@/lib/adminRequest";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { PUBLIC_BROWSING_UNAVAILABLE, publicBrowsingEnabled } from '@/lib/publicBrowsing';
import { createClient as createServerClient } from '@/lib/supabase/server';

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type CategoryItem = { name: string; count: number };

function requireEnv(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Falta la variable ${name}.`);
  return value;
}

function getSupabase() {
  return createClient(
    requireEnv("NEXT_PUBLIC_SUPABASE_URL"),
    requireEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
    { auth: { persistSession: false, autoRefreshToken: false } }
  );
}

async function loadCatalogRows(ids?: string[]): Promise<CatalogRows> {
  const supabase = getSupabase();
  const signal = AbortSignal.timeout(8_000);

  const query = supabase
    .from("products")
    .select(
      "id, name, description, price, stock, image_url, category, is_active, created_at, sort_order, product_type, fallback_to_general_licenses, combo_stock"
    )
    .eq("is_active", true)
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: false })
    .order("id");
  if (ids) query.in("id", ids);
  const { data: productsData, error: productsError } = await query.abortSignal(signal);

  if (productsError) throw new Error(productsError.message);

  const products = (productsData || []) as Product[];
  const variableIds = products
    .filter((product) => product.product_type === "variable")
    .map((product) => product.id);
  const compositeIds = products
    .filter((product) => product.product_type === "composite")
    .map((product) => product.id);

  const [variantsResult, componentsResult] = await Promise.all([
    variableIds.length
      ? supabase
          .from("product_variants")
          .select("id, product_id, name, slug, description, price, stock, image_url, is_active, sort_order")
          .in("product_id", variableIds)
          .eq("is_active", true)
          .order("sort_order", { ascending: true })
          .order("created_at", { ascending: true })
          .abortSignal(signal)
      : Promise.resolve({ data: [], error: null }),
    compositeIds.length
      ? supabase
          .from("product_components")
          .select("id, product_id, child_product_id, child_variant_id, quantity, sort_order")
          .in("product_id", compositeIds)
          .order("sort_order", { ascending: true })
          .abortSignal(signal)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (variantsResult.error) throw new Error(variantsResult.error.message);
  if (componentsResult.error) throw new Error(componentsResult.error.message);

  const variants = (variantsResult.data || []) as ProductVariant[];
  const components = (componentsResult.data || []) as ProductComponent[];
  return { products, variants, components };
}

// Solo compartir la promesa en curso. Las solicitudes posteriores leen el inventario actual.
const pending = new Map<string, Promise<CatalogRows>>();
function getCatalogRows(ids?: string[]) {
  const key = ids?.join(",") || "all";
  const existing = pending.get(key);
  if (existing) return existing;
  const result = loadCatalogRows(ids).finally(() => pending.delete(key));
  pending.set(key, result);
  return result;
}

export async function GET(request: NextRequest) {
  try {
    const enabled = await publicBrowsingEnabled().catch(() => null);
    if (enabled === null) {
      return NextResponse.json({ ok: false, error: PUBLIC_BROWSING_UNAVAILABLE }, {
        status: 503,
        headers: { 'Cache-Control': 'no-store' },
      });
    }
    if (!enabled) {
      const auth = await createServerClient();
      const { data, error } = await auth.auth.getUser();
      if (error || !data.user) return NextResponse.json({ error: 'Inicia sesión para consultar el catálogo.' }, { status: 401 });
    }
    const params = request.nextUrl.searchParams;
    const page = Math.max(1, Number(params.get("page") || 1));
    const pageSize = params.get("view") === "storefront"
      ? 2_000
      : Math.max(1, Math.min(100, Number(params.get("pageSize") || 12)));
    const category = (params.get("category") || "Todas").trim();
    const search = (params.get("search") || "").trim().toLowerCase();

    const rowsOnly = params.get("view") === "rows";
    const ids = rowsOnly && params.has("ids") ? Array.from(new Set(params.get("ids")!.split(","))).sort() : undefined;
    if (ids && (ids.length > 50 || !ids.every(isUuid))) {
      return NextResponse.json({ error: "Filtro de catálogo inválido." }, { status: 400 });
    }
    const snapshot = await getCatalogRows(ids).catch(() => null);
    if (!snapshot) {
      return NextResponse.json({ ok: false, error: 'El catálogo no está disponible temporalmente.' }, {
        status: 503,
        headers: { 'Cache-Control': 'no-store' },
      });
    }
    if (rowsOnly) {
      return NextResponse.json({ ok: true, rows: snapshot }, { headers: { "Cache-Control": "private, no-store" } });
    }
    const allItems = catalogItems(snapshot);
    const counts = new Map<string, number>();
    for (const item of allItems) {
      const name = item.product.category?.trim();
      if (name) counts.set(name, (counts.get(name) || 0) + 1);
    }
    const categories: CategoryItem[] = [
      { name: "Todas", count: allItems.length },
      ...Array.from(counts).sort(([a], [b]) => a.localeCompare(b, "es", { sensitivity: "base" }))
        .map(([name, count]) => ({ name, count })),
    ];
    const filtered = allItems.filter((item) => {
      if (category !== "Todas" && (item.product.category || "") !== category) return false;
      if (!search) return true;
      return [item.displayName, item.displayDescription, item.product.category]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(search));
    });

    const from = (page - 1) * pageSize;
    const items = filtered.slice(from, from + pageSize);

    return NextResponse.json(
      {
        ok: true,
        items,
        categories,
        comboChildProductIds: Array.from(new Set(snapshot.components.map((c) => c.child_product_id))),
        comboChildVariantIds: Array.from(new Set(snapshot.components.map((c) => c.child_variant_id).filter(Boolean))),
        total: filtered.length,
        page,
        pageSize,
      },
      {
        headers: {
          // El stock forma parte de esta respuesta: nunca debe quedar guardado
          // en el navegador, Next.js ni el CDN entre una compra y otra.
          "Cache-Control": "no-store, max-age=0",
          "CDN-Cache-Control": "no-store",
          "Vercel-CDN-Cache-Control": "no-store",
        },
      }
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "No se pudo cargar el catálogo." },
      { status: 500 }
    );
  }
}
