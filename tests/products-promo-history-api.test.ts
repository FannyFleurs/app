// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Historique des opérations commerciales (migration 0115 — instantané du
 * taux par article) : GET /api/products/promo/history (tous statuts, pas
 * seulement en attente), DELETE .../[id] (supprimer un lot de l'historique),
 * PATCH .../[id] (modifier le taux d'UN article et le repasser en attente
 * d'impression — reprend à la caisse, jamais imprimé depuis le back-office).
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { PATCH: patchPromo } = await import('@/app/api/products/promo/route');
const { GET: getHistory } = await import('@/app/api/products/promo/history/route');
const { DELETE: deleteBatch, PATCH: patchItem } = await import('@/app/api/products/promo/history/[id]/route');
const { GET: getBatch, PATCH: patchBatch } = await import('@/app/api/products/promo/batches/[id]/route');

function daysFromToday(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

describe.skipIf(!hasDb)('Historique des opérations commerciales — API', () => {
  let organizationId: string;
  let categoryId: string;
  let taxRateId: string;
  let storeId: string;
  let productId: string;
  let batchId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Promo History ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `promo-hist-${randomUUID()}@example.test`],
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
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'T1', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    storeId = store.rows[0]!.id;
    const prod = await query<{ id: string }>(
      `INSERT INTO products (organization_id, category_id, name, tax_rate_id, sale_price_ttc, barcode, visible_in_pos, is_active)
       VALUES ($1, $2, 'Rosier test', $3, 20.00, '3701234500123', TRUE, TRUE) RETURNING id`,
      [organizationId, categoryId, taxRateId],
    );
    productId = prod.rows[0]!.id;
    await query(`INSERT INTO stock_levels (organization_id, store_id, product_id, quantity) VALUES ($1, $2, $3, 5)`,
      [organizationId, storeId, productId]);

    const res = await patchPromo(new Request('https://x.test/api/products/promo', {
      method: 'PATCH',
      body: JSON.stringify({
        store_id: storeId, op_name: 'SOLDES',
        starts_at: daysFromToday(-1), ends_at: daysFromToday(10),
        items: [{ product_id: productId, discount_pct: 25 }],
      }),
    }));
    batchId = (await res.json() as { batch_id: string }).batch_id;
  });

  afterAll(async () => {
    await pool.end();
  });

  it('GET history : le lot apparaît avec l\'instantané du taux (25%)', async () => {
    const res = await getHistory(new Request(`https://x.test/api/products/promo/history?store_id=${storeId}`));
    const { batches } = await res.json() as {
      batches: { id: string; op_name: string; status: string; items: { product_id: string; discount_pct: number; printed: boolean }[] }[];
    };
    const b = batches.find((x) => x.id === batchId)!;
    expect(b).toBeTruthy();
    expect(b.op_name).toBe('SOLDES');
    expect(b.status).toBe('pending');
    const item = b.items.find((i) => i.product_id === productId)!;
    expect(item.discount_pct).toBe(25);
    expect(item.printed).toBe(false);
  });

  it('GET history (sans store_id) : liste aussi tous les lots de l\'organisation', async () => {
    const res = await getHistory(new Request('https://x.test/api/products/promo/history'));
    const { batches } = await res.json() as { batches: { id: string }[] };
    expect(batches.some((b) => b.id === batchId)).toBe(true);
  });

  it('GET history?product_id=... : ne renvoie que les lots contenant cet article (fiche produit)', async () => {
    const autre = await query<{ id: string }>(
      `INSERT INTO products (organization_id, category_id, name, tax_rate_id, sale_price_ttc)
       VALUES ($1, $2, 'Autre article', $3, 9.90) RETURNING id`,
      [organizationId, categoryId, taxRateId],
    );
    const autreId = autre.rows[0]!.id;

    const avecLeBonArticle = await getHistory(new Request(`https://x.test/api/products/promo/history?product_id=${productId}`));
    const { batches: b1 } = await avecLeBonArticle.json() as { batches: { id: string }[] };
    expect(b1.some((b) => b.id === batchId)).toBe(true);

    const avecUnAutreArticle = await getHistory(new Request(`https://x.test/api/products/promo/history?product_id=${autreId}`));
    const { batches: b2 } = await avecUnAutreArticle.json() as { batches: { id: string }[] };
    expect(b2.some((b) => b.id === batchId)).toBe(false);
  });

  it('reste visible APRÈS impression (contrairement à la liste "en attente")', async () => {
    await patchBatch(new Request(`https://x.test/api/products/promo/batches/${batchId}`, {
      method: 'PATCH', body: JSON.stringify({ category_id: categoryId }),
    }), { params: { id: batchId } });

    const res = await getHistory(new Request(`https://x.test/api/products/promo/history?store_id=${storeId}`));
    const { batches } = await res.json() as { batches: { id: string; status: string; items: { printed: boolean }[] }[] };
    const b = batches.find((x) => x.id === batchId)!;
    expect(b).toBeTruthy();
    expect(b.status).toBe('printed');
    expect(b.items[0]!.printed).toBe(true);
  });

  it('PATCH .../[id] : modifie le taux ET repasse l\'article en attente (reprend à la caisse)', async () => {
    const res = await patchItem(new Request(`https://x.test/api/products/promo/history/${batchId}`, {
      method: 'PATCH', body: JSON.stringify({ product_id: productId, discount_pct: 40 }),
    }), { params: { id: batchId } });
    expect(res.status).toBe(200);

    // Le produit porte bien la nouvelle remise.
    const { rows } = await query<{ discount_value: string }>(
      `SELECT discount_value FROM products WHERE id = $1`, [productId],
    );
    expect(Number(rows[0]!.discount_value)).toBe(40);

    // Le lot redevient "en attente" et l'article réapparaît au détail (non imprimé).
    const detail = await getBatch(new Request(`https://x.test/api/products/promo/batches/${batchId}`), { params: { id: batchId } });
    const dj = await detail.json() as { batch: { status: string }; items: { id: string; discount_pct: number }[] };
    expect(dj.batch.status).toBe('pending');
    const it2 = dj.items.find((i) => i.id === productId)!;
    expect(it2.discount_pct).toBe(40);

    // L'historique reflète aussi le nouveau taux.
    const hist = await getHistory(new Request(`https://x.test/api/products/promo/history?store_id=${storeId}`));
    const { batches } = await hist.json() as { batches: { id: string; items: { discount_pct: number; printed: boolean }[] }[] };
    const b = batches.find((x) => x.id === batchId)!;
    expect(b.items[0]!.discount_pct).toBe(40);
    expect(b.items[0]!.printed).toBe(false);
  });

  it('PATCH .../[id] avec mark_printed:true : marque l\'article imprimé tout de suite (impression directe réussie)', async () => {
    const res = await patchItem(new Request(`https://x.test/api/products/promo/history/${batchId}`, {
      method: 'PATCH', body: JSON.stringify({ product_id: productId, discount_pct: 45, mark_printed: true }),
    }), { params: { id: batchId } });
    expect(res.status).toBe(200);

    // Seul article du lot, désormais imprimé => le lot bascule "printed".
    const detail = await getBatch(new Request(`https://x.test/api/products/promo/batches/${batchId}`), { params: { id: batchId } });
    const dj = await detail.json() as { batch: { status: string } };
    expect(dj.batch.status).toBe('printed');

    const hist = await getHistory(new Request(`https://x.test/api/products/promo/history?store_id=${storeId}`));
    const { batches } = await hist.json() as { batches: { id: string; status: string; items: { discount_pct: number; printed: boolean }[] }[] };
    const b = batches.find((x) => x.id === batchId)!;
    expect(b.status).toBe('printed');
    expect(b.items[0]!.discount_pct).toBe(45);
    expect(b.items[0]!.printed).toBe(true);
  });

  it('PATCH .../[id] : lot ou article inconnu renvoie 404', async () => {
    const res1 = await patchItem(new Request('https://x.test/api/products/promo/history/00000000-0000-0000-0000-000000000000', {
      method: 'PATCH', body: JSON.stringify({ product_id: productId, discount_pct: 10 }),
    }), { params: { id: '00000000-0000-0000-0000-000000000000' } });
    expect(res1.status).toBe(404);

    const res2 = await patchItem(new Request(`https://x.test/api/products/promo/history/${batchId}`, {
      method: 'PATCH', body: JSON.stringify({ product_id: '00000000-0000-0000-0000-000000000000', discount_pct: 10 }),
    }), { params: { id: batchId } });
    expect(res2.status).toBe(404);
  });

  it('DELETE .../[id] : supprime le lot de l\'historique (et ses articles)', async () => {
    const res = await deleteBatch(new Request(`https://x.test/api/products/promo/history/${batchId}`, { method: 'DELETE' }), { params: { id: batchId } });
    expect(res.status).toBe(200);

    const { rowCount } = await query(`SELECT id FROM commercial_operation_batches WHERE id = $1`, [batchId]);
    expect(rowCount).toBe(0);
    const items = await query(`SELECT id FROM commercial_operation_batch_items WHERE batch_id = $1`, [batchId]);
    expect(items.rowCount).toBe(0);

    const hist = await getHistory(new Request(`https://x.test/api/products/promo/history?store_id=${storeId}`));
    const { batches } = await hist.json() as { batches: { id: string }[] };
    expect(batches.some((b) => b.id === batchId)).toBe(false);
  });

  it('DELETE .../[id] : lot inconnu renvoie 404', async () => {
    const res = await deleteBatch(new Request('https://x.test/api/products/promo/history/00000000-0000-0000-0000-000000000000', { method: 'DELETE' }), { params: { id: '00000000-0000-0000-0000-000000000000' } });
    expect(res.status).toBe(404);
  });
});
