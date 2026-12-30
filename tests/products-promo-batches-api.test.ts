// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Lots d'impression (migration 0112) : enregistrés depuis le back-office
 * (PATCH /api/products/promo), repris et imprimés depuis la caisse —
 * GET /api/products/promo/batches (liste en attente d'une boutique),
 * GET /api/products/promo/batches/[id] (données fraîches pour imprimer),
 * PATCH .../[id] (marque imprimé).
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { PATCH: patchPromo } = await import('@/app/api/products/promo/route');
const { GET: listBatches } = await import('@/app/api/products/promo/batches/route');
const { GET: getBatch, PATCH: patchBatch } = await import('@/app/api/products/promo/batches/[id]/route');

function daysFromToday(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

describe.skipIf(!hasDb)('Lots d\'impression — API', () => {
  let organizationId: string;
  let categoryId: string;
  let taxRateId: string;
  let storeAId: string;
  let storeBId: string;
  let productId: string;
  let batchId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Batches ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `batch-${randomUUID()}@example.test`],
    );
    currentUser = { id: user.rows[0]!.id, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };

    const tax = await query<{ id: string }>(
      `INSERT INTO tax_rates (organization_id, code, label, rate, is_default) VALUES ($1, 'TVA20', '20%', 20, TRUE) RETURNING id`,
      [organizationId],
    );
    taxRateId = tax.rows[0]!.id;
    const cat = await query<{ id: string }>(
      `INSERT INTO product_categories (organization_id, name) VALUES ($1, 'Fleurs') RETURNING id`,
      [organizationId],
    );
    categoryId = cat.rows[0]!.id;
    const storeA = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'T1', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    storeAId = storeA.rows[0]!.id;
    const storeB = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'T2', 'Boutique B') RETURNING id`,
      [organizationId],
    );
    storeBId = storeB.rows[0]!.id;
    const prod = await query<{ id: string }>(
      `INSERT INTO products (organization_id, category_id, name, tax_rate_id, sale_price_ttc, barcode, visible_in_pos, is_active)
       VALUES ($1, $2, 'Rosier test', $3, 20.00, '3701234500009', TRUE, TRUE) RETURNING id`,
      [organizationId, categoryId, taxRateId],
    );
    productId = prod.rows[0]!.id;
    await query(`INSERT INTO stock_levels (organization_id, store_id, product_id, quantity) VALUES ($1, $2, $3, 7)`,
      [organizationId, storeAId, productId]);

    const res = await patchPromo(new Request('https://x.test/api/products/promo', {
      method: 'PATCH',
      body: JSON.stringify({
        store_id: storeAId, op_name: 'SOLDES',
        starts_at: daysFromToday(-1), ends_at: daysFromToday(10),
        items: [{ product_id: productId, discount_pct: 25 }],
      }),
    }));
    batchId = (await res.json() as { batch_id: string }).batch_id;
  });

  afterAll(async () => {
    await pool.end();
  });

  it('store_id manquant : 400', async () => {
    const res = await listBatches(new Request('https://x.test/api/products/promo/batches'));
    expect(res.status).toBe(400);
  });

  it('liste le lot en attente pour SA boutique', async () => {
    const res = await listBatches(new Request(`https://x.test/api/products/promo/batches?store_id=${storeAId}`));
    const { batches } = await res.json() as { batches: { id: string; op_name: string; item_count: number }[] };
    const found = batches.find((b) => b.id === batchId);
    expect(found).toBeTruthy();
    expect(found!.op_name).toBe('SOLDES');
    expect(found!.item_count).toBe(1);
  });

  it('n\'apparaît PAS pour une autre boutique', async () => {
    const res = await listBatches(new Request(`https://x.test/api/products/promo/batches?store_id=${storeBId}`));
    const { batches } = await res.json() as { batches: { id: string }[] };
    expect(batches.some((b) => b.id === batchId)).toBe(false);
  });

  it('le détail relit stock et remise à jour', async () => {
    // Le stock bouge après l'enregistrement du lot (vente, réassort…).
    await query(`UPDATE stock_levels SET quantity = 2 WHERE store_id = $1 AND product_id = $2`, [storeAId, productId]);
    const res = await getBatch(new Request(`https://x.test/api/products/promo/batches/${batchId}`), { params: { id: batchId } });
    expect(res.status).toBe(200);
    const j = await res.json() as { batch: { op_name: string }; items: { id: string; stock_qty: number; discount_pct: number; barcode: string }[] };
    expect(j.batch.op_name).toBe('SOLDES');
    const item = j.items.find((i) => i.id === productId)!;
    expect(item.stock_qty).toBe(2);
    expect(item.discount_pct).toBe(25);
    expect(item.barcode).toBe('3701234500009');
  });

  it('lot inconnu : 404', async () => {
    const res = await getBatch(new Request('https://x.test/api/products/promo/batches/00000000-0000-0000-0000-000000000000'), { params: { id: '00000000-0000-0000-0000-000000000000' } });
    expect(res.status).toBe(404);
  });

  it('marque le lot imprimé, qui disparaît alors de la liste en attente', async () => {
    const res = await patchBatch(new Request(`https://x.test/api/products/promo/batches/${batchId}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'printed' }),
    }), { params: { id: batchId } });
    expect(res.status).toBe(200);

    const list = await listBatches(new Request(`https://x.test/api/products/promo/batches?store_id=${storeAId}`));
    const { batches } = await list.json() as { batches: { id: string }[] };
    expect(batches.some((b) => b.id === batchId)).toBe(false);
  });

  it('un lot déjà imprimé ne peut pas être remarqué (404)', async () => {
    const res = await patchBatch(new Request(`https://x.test/api/products/promo/batches/${batchId}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'printed' }),
    }), { params: { id: batchId } });
    expect(res.status).toBe(404);
  });
});
