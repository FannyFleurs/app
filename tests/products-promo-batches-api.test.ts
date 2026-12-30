// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Lots d'impression (migration 0112/0113) : enregistrés depuis le
 * back-office (PATCH /api/products/promo), repris et imprimés depuis la
 * caisse CATÉGORIE PAR CATÉGORIE (retour terrain : pas tout le lot d'un
 * coup, pour coller les étiquettes rayon par rayon) —
 * GET /api/products/promo/batches (liste en attente d'une boutique, groupée
 * par catégorie), GET /api/products/promo/batches/[id] (articles pas encore
 * imprimés, avec leur catégorie), PATCH .../[id] (marque imprimée UNE
 * catégorie du lot).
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
  let categoryAId: string;
  let categoryBId: string;
  let taxRateId: string;
  let storeAId: string;
  let storeBId: string;
  let productAId: string; // catégorie A
  let productBId: string; // catégorie B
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
    const catA = await query<{ id: string }>(
      `INSERT INTO product_categories (organization_id, name) VALUES ($1, 'Fleurs') RETURNING id`,
      [organizationId],
    );
    categoryAId = catA.rows[0]!.id;
    const catB = await query<{ id: string }>(
      `INSERT INTO product_categories (organization_id, name) VALUES ($1, 'Bougies') RETURNING id`,
      [organizationId],
    );
    categoryBId = catB.rows[0]!.id;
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
    const prodA = await query<{ id: string }>(
      `INSERT INTO products (organization_id, category_id, name, tax_rate_id, sale_price_ttc, barcode, visible_in_pos, is_active)
       VALUES ($1, $2, 'Rosier test', $3, 20.00, '3701234500009', TRUE, TRUE) RETURNING id`,
      [organizationId, categoryAId, taxRateId],
    );
    productAId = prodA.rows[0]!.id;
    const prodB = await query<{ id: string }>(
      `INSERT INTO products (organization_id, category_id, name, tax_rate_id, sale_price_ttc, barcode, visible_in_pos, is_active)
       VALUES ($1, $2, 'Bougie test', $3, 15.00, '3701234500016', TRUE, TRUE) RETURNING id`,
      [organizationId, categoryBId, taxRateId],
    );
    productBId = prodB.rows[0]!.id;
    await query(`INSERT INTO stock_levels (organization_id, store_id, product_id, quantity) VALUES
       ($1, $2, $3, 7), ($1, $2, $4, 5)`,
      [organizationId, storeAId, productAId, productBId]);

    const res = await patchPromo(new Request('https://x.test/api/products/promo', {
      method: 'PATCH',
      body: JSON.stringify({
        store_id: storeAId, op_name: 'SOLDES',
        starts_at: daysFromToday(-1), ends_at: daysFromToday(10),
        items: [
          { product_id: productAId, discount_pct: 25 },
          { product_id: productBId, discount_pct: 40 },
        ],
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

  it('liste le lot en attente pour SA boutique, groupé par catégorie', async () => {
    const res = await listBatches(new Request(`https://x.test/api/products/promo/batches?store_id=${storeAId}`));
    const { batches } = await res.json() as {
      batches: { id: string; op_name: string; categories: { category_id: string | null; category_name: string; item_count: number }[] }[];
    };
    const found = batches.find((b) => b.id === batchId);
    expect(found).toBeTruthy();
    expect(found!.op_name).toBe('SOLDES');
    expect(found!.categories).toHaveLength(2);
    const fleurs = found!.categories.find((c) => c.category_id === categoryAId)!;
    const bougies = found!.categories.find((c) => c.category_id === categoryBId)!;
    expect(fleurs.item_count).toBe(1);
    expect(bougies.item_count).toBe(1);
  });

  it('n\'apparaît PAS pour une autre boutique', async () => {
    const res = await listBatches(new Request(`https://x.test/api/products/promo/batches?store_id=${storeBId}`));
    const { batches } = await res.json() as { batches: { id: string }[] };
    expect(batches.some((b) => b.id === batchId)).toBe(false);
  });

  it('le détail relit stock et remise à jour, avec la catégorie de chaque article', async () => {
    // Le stock bouge après l'enregistrement du lot (vente, réassort…).
    await query(`UPDATE stock_levels SET quantity = 2 WHERE store_id = $1 AND product_id = $2`, [storeAId, productAId]);
    const res = await getBatch(new Request(`https://x.test/api/products/promo/batches/${batchId}`), { params: { id: batchId } });
    expect(res.status).toBe(200);
    const j = await res.json() as {
      batch: { op_name: string };
      items: { id: string; stock_qty: number; discount_pct: number; barcode: string; category_id: string | null; category_name: string }[];
    };
    expect(j.batch.op_name).toBe('SOLDES');
    const item = j.items.find((i) => i.id === productAId)!;
    expect(item.stock_qty).toBe(2);
    expect(item.discount_pct).toBe(25);
    expect(item.barcode).toBe('3701234500009');
    expect(item.category_id).toBe(categoryAId);
    expect(item.category_name).toBe('Fleurs');
  });

  it('lot inconnu : 404', async () => {
    const res = await getBatch(new Request('https://x.test/api/products/promo/batches/00000000-0000-0000-0000-000000000000'), { params: { id: '00000000-0000-0000-0000-000000000000' } });
    expect(res.status).toBe(404);
  });

  it('marque imprimée UNE SEULE catégorie : l\'autre reste à imprimer', async () => {
    const res = await patchBatch(new Request(`https://x.test/api/products/promo/batches/${batchId}`, {
      method: 'PATCH', body: JSON.stringify({ category_id: categoryAId }),
    }), { params: { id: batchId } });
    expect(res.status).toBe(200);

    // Le lot reste dans la liste (il reste la catégorie Bougies à imprimer),
    // mais ne propose plus que celle-ci.
    const list = await listBatches(new Request(`https://x.test/api/products/promo/batches?store_id=${storeAId}`));
    const { batches } = await list.json() as { batches: { id: string; categories: { category_id: string | null }[] }[] };
    const found = batches.find((b) => b.id === batchId)!;
    expect(found).toBeTruthy();
    expect(found.categories).toHaveLength(1);
    expect(found.categories[0]!.category_id).toBe(categoryBId);

    // Le détail ne renvoie plus l'article déjà imprimé.
    const detail = await getBatch(new Request(`https://x.test/api/products/promo/batches/${batchId}`), { params: { id: batchId } });
    const dj = await detail.json() as { items: { id: string }[] };
    expect(dj.items.some((i) => i.id === productAId)).toBe(false);
    expect(dj.items.some((i) => i.id === productBId)).toBe(true);
  });

  it('une catégorie déjà entièrement imprimée : 409 (rien à imprimer)', async () => {
    const res = await patchBatch(new Request(`https://x.test/api/products/promo/batches/${batchId}`, {
      method: 'PATCH', body: JSON.stringify({ category_id: categoryAId }),
    }), { params: { id: batchId } });
    expect(res.status).toBe(409);
  });

  it('la dernière catégorie imprimée fait disparaître le lot de la liste', async () => {
    const res = await patchBatch(new Request(`https://x.test/api/products/promo/batches/${batchId}`, {
      method: 'PATCH', body: JSON.stringify({ category_id: categoryBId }),
    }), { params: { id: batchId } });
    expect(res.status).toBe(200);

    const list = await listBatches(new Request(`https://x.test/api/products/promo/batches?store_id=${storeAId}`));
    const { batches } = await list.json() as { batches: { id: string }[] };
    expect(batches.some((b) => b.id === batchId)).toBe(false);

    const { rows } = await query<{ status: string }>(
      `SELECT status FROM commercial_operation_batches WHERE id = $1`, [batchId],
    );
    expect(rows[0]!.status).toBe('printed');
  });
});
