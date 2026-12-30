// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Nouvelle page "Opérations commerciales" : liste des articles candidats
 * (catégorie + stock) avec ventes/marge, et application en masse de la
 * remise (taux par ligne, dates communes).
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { GET: getPromo, PATCH: patchPromo } = await import('@/app/api/products/promo/route');

function daysFromToday(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

describe.skipIf(!hasDb)('Opérations commerciales — API', () => {
  let organizationId: string;
  let categoryId: string;
  let otherCategoryId: string;
  let taxRateId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;
  let inStockId: string;
  let outOfStockId: string;
  let untrackedId: string;
  let otherCategoryProductId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Promo API ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `promo-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };

    const tax = await query<{ id: string }>(
      `INSERT INTO tax_rates (organization_id, code, label, rate, is_default)
       VALUES ($1, 'TVA20', '20%', 20, TRUE) RETURNING id`,
      [organizationId],
    );
    taxRateId = tax.rows[0]!.id;
    const cat = await query<{ id: string }>(
      `INSERT INTO product_categories (organization_id, name) VALUES ($1, 'Vivaces') RETURNING id`,
      [organizationId],
    );
    categoryId = cat.rows[0]!.id;
    const otherCat = await query<{ id: string }>(
      `INSERT INTO product_categories (organization_id, name) VALUES ($1, 'Autre') RETURNING id`,
      [organizationId],
    );
    otherCategoryId = otherCat.rows[0]!.id;
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'T1', 'Boutique Test') RETURNING id`,
      [organizationId],
    );
    storeId = store.rows[0]!.id;
    const register = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1, $2, 'R1', 'Caisse') RETURNING id`,
      [organizationId, storeId],
    );
    registerId = register.rows[0]!.id;

    async function makeProduct(name: string, trackStock: boolean, priceTtc: number, costHt: number, catId: string): Promise<string> {
      const r = await query<{ id: string }>(
        `INSERT INTO products (organization_id, category_id, name, tax_rate_id, sale_price_ttc, purchase_price_ht, track_stock, visible_in_pos, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, TRUE) RETURNING id`,
        [organizationId, catId, name, taxRateId, priceTtc, costHt, trackStock],
      );
      return r.rows[0]!.id;
    }

    inStockId = await makeProduct('Rosier en stock', true, 24.00, 10.00, categoryId);
    await query(`INSERT INTO stock_levels (organization_id, store_id, product_id, quantity) VALUES ($1, $2, $3, 5)`,
      [organizationId, storeId, inStockId]);

    outOfStockId = await makeProduct('Rosier épuisé', true, 20.00, 8.00, categoryId);
    await query(`INSERT INTO stock_levels (organization_id, store_id, product_id, quantity) VALUES ($1, $2, $3, 0)`,
      [organizationId, storeId, outOfStockId]);

    untrackedId = await makeProduct('Service (sans stock)', false, 15.00, 5.00, categoryId);

    otherCategoryProductId = await makeProduct('Article autre catégorie', true, 30.00, 12.00, otherCategoryId);
    await query(`INSERT INTO stock_levels (organization_id, store_id, product_id, quantity) VALUES ($1, $2, $3, 3)`,
      [organizationId, storeId, otherCategoryProductId]);

    // Une vente validée ce mois-ci pour inStockId, qty 4.
    const sale = await query<{ id: string }>(
      `INSERT INTO sales (organization_id, store_id, register_id, user_id, status, validated_at, total_ttc, total_ht, total_tva, receipt_number)
       VALUES ($1, $2, $3, $4, 'validated', now(), 96.00, 80.00, 16.00, 'R-PROMO-1') RETURNING id`,
      [organizationId, storeId, registerId, userId],
    );
    await query(
      `INSERT INTO sale_lines (organization_id, sale_id, line_index, label, product_id, unit_price_ttc, quantity, tax_rate, tax_rate_code, line_ht, line_tva, line_ttc)
       VALUES ($1, $2, 0, 'Rosier en stock', $3, 24.00, 4, 20, 'TVA20', 80.00, 16.00, 96.00)`,
      [organizationId, sale.rows[0]!.id, inStockId],
    );
  });

  afterAll(async () => {
    await pool.end();
  });

  it('store_id manquant : 400', async () => {
    const res = await getPromo(new Request('https://x.test/api/products/promo'));
    expect(res.status).toBe(400);
  });

  it('filtre par catégorie : ne renvoie que les articles de la catégorie demandée', async () => {
    const res = await getPromo(new Request(`https://x.test/api/products/promo?store_id=${storeId}&category_id=${categoryId}`));
    const { items } = await res.json() as { items: { id: string }[] };
    expect(items.some((i) => i.id === otherCategoryProductId)).toBe(false);
    expect(items.some((i) => i.id === inStockId)).toBe(true);
  });

  it('en_stock_only=1 (défaut) : exclut l\'article à stock 0 ET l\'article non suivi (quantité non confirmée)', async () => {
    const res = await getPromo(new Request(`https://x.test/api/products/promo?store_id=${storeId}&category_id=${categoryId}`));
    const { items } = await res.json() as { items: { id: string }[] };
    expect(items.some((i) => i.id === outOfStockId)).toBe(false);
    expect(items.some((i) => i.id === untrackedId)).toBe(false);
    expect(items.some((i) => i.id === inStockId)).toBe(true);
  });

  it('in_stock_only=0 : inclut aussi l\'article épuisé et l\'article non suivi', async () => {
    const res = await getPromo(new Request(`https://x.test/api/products/promo?store_id=${storeId}&category_id=${categoryId}&in_stock_only=0`));
    const { items } = await res.json() as { items: { id: string }[] };
    expect(items.some((i) => i.id === untrackedId)).toBe(true);
    expect(items.some((i) => i.id === outOfStockId)).toBe(true);
  });

  it('calcule la marge HT (prix HT - coût) / prix HT', async () => {
    const res = await getPromo(new Request(`https://x.test/api/products/promo?store_id=${storeId}&category_id=${categoryId}`));
    const { items } = await res.json() as { items: { id: string; margin_pct: number }[] };
    const p = items.find((i) => i.id === inStockId)!;
    // 24 TTC / 1.20 = 20 HT ; (20-10)/20 = 50%.
    expect(p.margin_pct).toBeCloseTo(50, 1);
  });

  it('remonte les ventes du mois en cours et le total, 0 pour le mois précédent', async () => {
    const res = await getPromo(new Request(`https://x.test/api/products/promo?store_id=${storeId}&category_id=${categoryId}`));
    const { items } = await res.json() as { items: { id: string; sales_month: number; sales_prev_month: number; sales_total: number }[] };
    const p = items.find((i) => i.id === inStockId)!;
    expect(p.sales_month).toBe(4);
    expect(p.sales_prev_month).toBe(0);
    expect(p.sales_total).toBe(4);
  });

  it('applique la remise (taux par ligne, dates communes) et enregistre un lot d\'impression', async () => {
    const res = await patchPromo(new Request('https://x.test/api/products/promo', {
      method: 'PATCH',
      body: JSON.stringify({
        store_id: storeId, op_name: 'SOLDES',
        starts_at: daysFromToday(-1), ends_at: daysFromToday(10),
        items: [{ product_id: inStockId, discount_pct: 30 }],
      }),
    }));
    expect(res.status).toBe(200);
    const j = await res.json() as { batch_id: string };
    const { rows } = await query<{ discount_type: string; discount_value: string; discount_starts_at: string }>(
      `SELECT discount_type, discount_value::text, discount_starts_at::text FROM products WHERE id = $1`,
      [inStockId],
    );
    expect(rows[0]!.discount_type).toBe('percent');
    expect(Number(rows[0]!.discount_value)).toBe(30);

    const batch = await query<{ op_name: string; store_id: string; status: string }>(
      `SELECT op_name, store_id, status FROM commercial_operation_batches WHERE id = $1`, [j.batch_id],
    );
    expect(batch.rows[0]!.op_name).toBe('SOLDES');
    expect(batch.rows[0]!.store_id).toBe(storeId);
    expect(batch.rows[0]!.status).toBe('pending');
    const batchItems = await query<{ product_id: string }>(
      `SELECT product_id FROM commercial_operation_batch_items WHERE batch_id = $1`, [j.batch_id],
    );
    expect(batchItems.rows.map((r) => r.product_id)).toEqual([inStockId]);
  });

  it('discount_pct=0 retire la remise et ne crée pas de lot', async () => {
    const res = await patchPromo(new Request('https://x.test/api/products/promo', {
      method: 'PATCH',
      body: JSON.stringify({
        store_id: storeId, op_name: 'SOLDES',
        starts_at: daysFromToday(0), ends_at: daysFromToday(0),
        items: [{ product_id: inStockId, discount_pct: 0 }],
      }),
    }));
    const j = await res.json() as { batch_id: string | null };
    expect(j.batch_id).toBeNull();
    const { rows } = await query<{ discount_type: string | null }>(
      `SELECT discount_type FROM products WHERE id = $1`, [inStockId],
    );
    expect(rows[0]!.discount_type).toBeNull();
  });

  it('refuse les dates incohérentes (fin avant début)', async () => {
    const res = await patchPromo(new Request('https://x.test/api/products/promo', {
      method: 'PATCH',
      body: JSON.stringify({
        store_id: storeId, op_name: 'SOLDES',
        starts_at: daysFromToday(10), ends_at: daysFromToday(0),
        items: [{ product_id: inStockId, discount_pct: 20 }],
      }),
    }));
    expect(res.status).toBe(422);
  });

  it('refuse un produit d\'une autre organisation', async () => {
    const otherOrg = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Autre org ${randomUUID()}`],
    );
    const otherTax = await query<{ id: string }>(
      `INSERT INTO tax_rates (organization_id, code, label, rate, is_default) VALUES ($1, 'TVA20', '20%', 20, TRUE) RETURNING id`,
      [otherOrg.rows[0]!.id],
    );
    const otherCat2 = await query<{ id: string }>(
      `INSERT INTO product_categories (organization_id, name) VALUES ($1, 'X') RETURNING id`,
      [otherOrg.rows[0]!.id],
    );
    const foreign = await query<{ id: string }>(
      `INSERT INTO products (organization_id, category_id, name, tax_rate_id, sale_price_ttc, visible_in_pos, is_active)
       VALUES ($1, $2, 'Étranger', $3, 10, TRUE, TRUE) RETURNING id`,
      [otherOrg.rows[0]!.id, otherCat2.rows[0]!.id, otherTax.rows[0]!.id],
    );
    const res = await patchPromo(new Request('https://x.test/api/products/promo', {
      method: 'PATCH',
      body: JSON.stringify({
        store_id: storeId, op_name: 'SOLDES',
        starts_at: daysFromToday(0), ends_at: daysFromToday(1),
        items: [{ product_id: foreign.rows[0]!.id, discount_pct: 20 }],
      }),
    }));
    expect(res.status).toBe(404);
  });
});
