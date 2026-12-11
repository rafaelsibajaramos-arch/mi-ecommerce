// node --experimental-strip-types --test tests/catalog.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { catalogItems, mergeCatalog } from "../lib/catalog.ts";

const basic = { id: "a", name: "A", price: 5, stock: 4, sort_order: 1, is_active: true };
const plan = { ...basic, id: "b", name: "B", product_type: "variable", stock: 2, sort_order: 2 };
const variant = { id: "v", product_id: "b", name: "Mes", price: 12, stock: 1, is_active: true };
const combo = { ...basic, id: "c", product_type: "composite", combo_stock: 5, sort_order: 3 };
const rows = {
  products: [basic, plan, combo],
  variants: [variant],
  components: [
    { product_id: "c", child_product_id: "a", child_variant_id: null },
    { product_id: "c", child_product_id: "b", child_variant_id: "v" },
  ],
};
const stock = (data) => catalogItems(data).map((item) => item.displayStock);

test("la variante suma licencias generales y el combo respeta el componente limitante", () => {
  assert.deepEqual(stock(rows), [4, 3, 3]);
  const limited = { ...combo, combo_stock: 1 };
  assert.deepEqual(stock({ ...rows, products: [basic, plan, limited] }), [4, 3, 1]);
});

test("un aviso de inventario solo reemplaza el producto afectado y recalcula su combo", () => {
  const changed = { products: [{ ...plan, fallback_to_general_licenses: false }], variants: [variant], components: [] };
  const next = mergeCatalog(rows, changed, ["b"]);
  assert.deepEqual(stock(next), [4, 1, 1]);
  assert.deepEqual(stock(rows), [4, 3, 3]);
  assert.equal(next.products[0], basic);
  assert.equal(next.products[2], combo);
});

test("retirar un componente agota el combo y retira sus variantes", () => {
  const next = mergeCatalog(rows, { products: [], variants: [], components: [] }, ["b"]);
  assert.deepEqual(stock(next), [4, 0]);
  assert.deepEqual(next.variants, []);
  assert.equal(next.components.length, 2);
});
