type ProductType = "simple" | "variable" | "composite";

export type Product = {
  id: string;
  name: string;
  description: string | null;
  price: number;
  stock: number;
  image_url: string | null;
  category: string | null;
  is_active: boolean;
  created_at?: string;
  sort_order?: number | null;
  product_type?: ProductType;
  fallback_to_general_licenses?: boolean;
  combo_stock?: number | null;
};

export type ProductVariant = {
  id: string;
  product_id: string;
  name: string;
  slug: string | null;
  description: string | null;
  price: number;
  stock: number;
  image_url?: string | null;
  is_active: boolean;
  sort_order: number;
};

export type ProductComponent = {
  id: string;
  product_id: string;
  child_product_id: string;
  child_variant_id: string | null;
  quantity: number;
  sort_order?: number | null;
};

export type CatalogItem = {
  product: Product;
  variant: ProductVariant | null;
  catalogId: string;
  displayName: string;
  displayDescription: string | null;
  displayPrice: number;
  displayStock: number;
  displayImageUrl: string | null;
};

export type CatalogRows = {
  products: Product[];
  variants: ProductVariant[];
  components: ProductComponent[];
};

export function mergeCatalog(current: CatalogRows, changed: CatalogRows, ids: string[]): CatalogRows {
  const replaced = new Set(ids);
  const products = [...current.products.filter((p) => !replaced.has(p.id)), ...changed.products];
  products.sort((a, b) => (a.sort_order ?? Infinity) - (b.sort_order ?? Infinity) ||
    (b.created_at ?? "").localeCompare(a.created_at ?? "") || a.id.localeCompare(b.id));
  return {
    products,
    variants: [...current.variants.filter((v) => !replaced.has(v.product_id)), ...changed.variants],
    components: [...current.components.filter((c) => !replaced.has(c.product_id)), ...changed.components],
  };
}

function getVariantStock(product: Product, variant: ProductVariant) {
  return (
    Number(variant.stock || 0) +
    (product.fallback_to_general_licenses === false ? 0 : Number(product.stock || 0))
  );
}

export function catalogItems({ products, variants, components }: CatalogRows): CatalogItem[] {
  const productsById = new Map(products.map((p) => [p.id, p]));
  const variantsById = new Map(variants.map((v) => [v.id, v]));
  const groups = new Map<string, ProductVariant[]>();
  for (const variant of variants) {
    const group = groups.get(variant.product_id) ?? [];
    group.push(variant);
    groups.set(variant.product_id, group);
  }

  function comboStock(combo: Product) {
    const parts = new Map<string, ProductComponent>();
    for (const part of components) {
      if (part.product_id === combo.id) parts.set(part.child_product_id + ":" + part.child_variant_id, part);
    }
    if (parts.size < 2) return 0;
    let available = combo.combo_stock ?? Infinity;
    for (const part of parts.values()) {
      const child = productsById.get(part.child_product_id);
      if (!child?.is_active || child.product_type === "composite") return 0;
      const variant = part.child_variant_id ? variantsById.get(part.child_variant_id) : undefined;
      if (part.child_variant_id && (!variant?.is_active || variant.product_id !== child.id)) return 0;
      available = Math.min(available, variant ? getVariantStock(child, variant) : Number(child.stock || 0));
    }
    return Math.max(0, available);
  }

  return products.flatMap((product): CatalogItem[] => {
    const options = product.product_type === "variable" ? groups.get(product.id) : null;
    return (options?.length ? options : [null]).map((variant) => ({
      product,
      variant,
      catalogId: variant ? product.id + "-" + variant.id : product.id,
      displayName: variant ? product.name + " - " + variant.name : product.name,
      displayDescription: variant?.description || product.description,
      displayPrice: Number((variant ? variant.price : product.price) || 0),
      displayStock: variant ? getVariantStock(product, variant)
        : product.product_type === "composite" ? comboStock(product) : Number(product.stock || 0),
      displayImageUrl: variant?.image_url || product.image_url,
    }));
  });
}
