// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Route POST /api/remote-checkout — câblage permission + validations,
 * voir tests/remote-checkout.test.ts pour le service lui-même (dont la
 * résolution de la TVA à partir de la catégorie choisie).
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));
const { POST } = await import('@/app/api/remote-checkout/route');

function post(body: Record<string, unknown>) {
  return POST(new Request('https://x.test/api/remote-checkout', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
}

describe.skipIf(!hasDb)('POST /api/remote-checkout', () => {
  let organizationId: string;
  let storeId: string;
  let otherOrgStoreId: string;
  let categoryId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Remote Checkout Route ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    storeId = store.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeuse', 'owner') RETURNING id`,
      [organizationId, `rcr-${randomUUID()}@example.test`],
    );
    currentUser = { id: user.rows[0]!.id, organizationId, email: 'x', fullName: 'Testeuse', role: 'owner' };
    await query(
      `INSERT INTO tax_rates (organization_id, code, label, rate, is_default, is_active)
       VALUES ($1, 'TVA20', '20%', 20, TRUE, TRUE)`,
      [organizationId],
    );
    const cat = await query<{ id: string }>(
      `INSERT INTO product_categories (organization_id, name) VALUES ($1, 'Prestations mariage') RETURNING id`,
      [organizationId],
    );
    categoryId = cat.rows[0]!.id;

    const otherOrg = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Remote Checkout Route Autre Org ${randomUUID()}`],
    );
    const otherStore = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique autre org') RETURNING id`,
      [otherOrg.rows[0]!.id],
    );
    otherOrgStoreId = otherStore.rows[0]!.id;
  });

  afterAll(async () => { await pool.end(); });

  it('201 : crée la vente et renvoie sale_id + receipt_number', async () => {
    const res = await post({
      store_id: storeId, label: 'Acompte mariage', amount_ttc: 500,
      category_id: categoryId, method: 'transfer', reference: 'VIR-01',
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.sale_id).toBeTruthy();
    expect(body.receipt_number).toBeTruthy();
  });

  it('404 : refuse une boutique d\'une autre organisation', async () => {
    const res = await post({
      store_id: otherOrgStoreId, label: 'Acompte', amount_ttc: 100, category_id: categoryId, method: 'transfer',
    });
    expect(res.status).toBe(404);
  });

  it('422 : rejette un montant négatif (validation Zod, avant le service)', async () => {
    const res = await post({
      store_id: storeId, label: 'Acompte', amount_ttc: -10, category_id: categoryId, method: 'transfer',
    });
    expect(res.status).toBe(422);
  });

  it('422 : rejette un mode de règlement espèces (pas de tiroir sur une caisse virtuelle)', async () => {
    const res = await post({
      store_id: storeId, label: 'Acompte', amount_ttc: 100, category_id: categoryId, method: 'cash',
    });
    expect(res.status).toBe(422);
  });

  it('400 : catégorie inconnue renvoyée proprement, pas une 500', async () => {
    const res = await post({
      store_id: storeId, label: 'Acompte', amount_ttc: 100, category_id: randomUUID(), method: 'transfer',
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('CATEGORY_NOT_FOUND');
  });
});
