// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Remise article (products.discount_type/discount_value, migration 0039) :
 * avec une période renseignée (migration 0111 — page Opérations
 * commerciales), elle ne doit être exposée (donc appliquée en caisse,
 * CashRegister.tsx addProduct, et sur les étiquettes, label-print-core.ts)
 * QUE si la date du jour y est comprise. Sans période : comportement
 * historique inchangé, toujours active.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { GET: getProducts } = await import('@/app/api/products/route');

function daysFromToday(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

describe.skipIf(!hasDb)('Remise article — fenêtre de dates', () => {
  let organizationId: string;
  let categoryId: string;
  let taxRateId: string;
  let noDatesId: string;
  let activeNowId: string;
  let pastId: string;
  let futureId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Discount Dates ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `pdd-${randomUUID()}@example.test`],
    );
    currentUser = { id: user.rows[0]!.id, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };

    const tax = await query<{ id: string }>(
      `INSERT INTO tax_rates (organization_id, code, label, rate, is_default)
       VALUES ($1, 'TVA20', '20%', 20, TRUE) RETURNING id`,
      [organizationId],
    );
    taxRateId = tax.rows[0]!.id;
    const cat = await query<{ id: string }>(
      `INSERT INTO product_categories (organization_id, name) VALUES ($1, 'Fleurs') RETURNING id`,
      [organizationId],
    );
    categoryId = cat.rows[0]!.id;

    async function makeProduct(name: string, starts: string | null, ends: string | null): Promise<string> {
      const r = await query<{ id: string }>(
        `INSERT INTO products
           (organization_id, category_id, name, tax_rate_id, sale_price_ttc,
            discount_type, discount_value, discount_starts_at, discount_ends_at)
         VALUES ($1, $2, $3, $4, 20.00, 'percent', 30, $5, $6) RETURNING id`,
        [organizationId, categoryId, name, taxRateId, starts, ends],
      );
      return r.rows[0]!.id;
    }

    noDatesId = await makeProduct('Sans période', null, null);
    activeNowId = await makeProduct('Période couvrant aujourd\'hui', daysFromToday(-5), daysFromToday(5));
    pastId = await makeProduct('Période déjà terminée', daysFromToday(-20), daysFromToday(-1));
    futureId = await makeProduct('Période pas encore commencée', daysFromToday(1), daysFromToday(20));
  });

  // Un seul afterAll(pool.end()) pour tout le fichier (voir le second describe
  // plus bas) : vitest exécute les describe d'un même fichier en série, et un
  // pool déjà fermé casse le describe suivant.

  it('sans période : toujours active (comportement historique)', async () => {
    const res = await getProducts(new Request('https://x.test/api/products'));
    const { products } = await res.json() as { products: { id: string; discount_type: string | null; discount_value: number | null }[] };
    const p = products.find((x) => x.id === noDatesId)!;
    expect(p.discount_type).toBe('percent');
    expect(Number(p.discount_value)).toBe(30);
  });

  it('période couvrant aujourd\'hui : active', async () => {
    const res = await getProducts(new Request('https://x.test/api/products'));
    const { products } = await res.json() as { products: { id: string; discount_type: string | null; discount_value: number | null }[] };
    const p = products.find((x) => x.id === activeNowId)!;
    expect(p.discount_type).toBe('percent');
    expect(Number(p.discount_value)).toBe(30);
  });

  it('période déjà terminée : inactive (discount_type/value nuls)', async () => {
    const res = await getProducts(new Request('https://x.test/api/products'));
    const { products } = await res.json() as { products: { id: string; discount_type: string | null; discount_value: number | null }[] };
    const p = products.find((x) => x.id === pastId)!;
    expect(p.discount_type).toBeNull();
    expect(p.discount_value).toBeNull();
  });

  it('période pas encore commencée : inactive (discount_type/value nuls)', async () => {
    const res = await getProducts(new Request('https://x.test/api/products'));
    const { products } = await res.json() as { products: { id: string; discount_type: string | null; discount_value: number | null }[] };
    const p = products.find((x) => x.id === futureId)!;
    expect(p.discount_type).toBeNull();
    expect(p.discount_value).toBeNull();
  });
});

describe.skipIf(!hasDb)('Remise article — raw_discount=1 (fiche produit)', () => {
  let organizationId: string;
  let categoryId: string;
  let taxRateId: string;
  let pastId: string;
  let futureId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Raw Discount ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `pdd-raw-${randomUUID()}@example.test`],
    );
    currentUser = { id: user.rows[0]!.id, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };

    const tax = await query<{ id: string }>(
      `INSERT INTO tax_rates (organization_id, code, label, rate, is_default)
       VALUES ($1, 'TVA20', '20%', 20, TRUE) RETURNING id`,
      [organizationId],
    );
    taxRateId = tax.rows[0]!.id;
    const cat = await query<{ id: string }>(
      `INSERT INTO product_categories (organization_id, name) VALUES ($1, 'Fleurs') RETURNING id`,
      [organizationId],
    );
    categoryId = cat.rows[0]!.id;

    async function makeProduct(name: string, starts: string, ends: string): Promise<string> {
      const r = await query<{ id: string }>(
        `INSERT INTO products
           (organization_id, category_id, name, tax_rate_id, sale_price_ttc,
            discount_type, discount_value, discount_starts_at, discount_ends_at)
         VALUES ($1, $2, $3, $4, 20.00, 'percent', 30, $5, $6) RETURNING id`,
        [organizationId, categoryId, name, taxRateId, starts, ends],
      );
      return r.rows[0]!.id;
    }

    pastId = await makeProduct('Période déjà terminée (raw)', daysFromToday(-20), daysFromToday(-1));
    futureId = await makeProduct('Période pas encore commencée (raw)', daysFromToday(1), daysFromToday(20));
  });

  afterAll(async () => {
    await pool.end();
  });

  it('sans raw_discount : toujours filtré par date (comportement par défaut inchangé, caisse/étiquettes)', async () => {
    const res = await getProducts(new Request('https://x.test/api/products'));
    const { products } = await res.json() as { products: { id: string; discount_type: string | null }[] };
    expect(products.find((x) => x.id === pastId)!.discount_type).toBeNull();
    expect(products.find((x) => x.id === futureId)!.discount_type).toBeNull();
  });

  it('avec raw_discount=1 : la fiche produit voit la remise réelle, même programmée ou expirée', async () => {
    const res = await getProducts(new Request('https://x.test/api/products?raw_discount=1'));
    const { products } = await res.json() as {
      products: { id: string; discount_type: string | null; discount_value: number | null; discount_starts_at: string | null; discount_ends_at: string | null }[];
    };
    const past = products.find((x) => x.id === pastId)!;
    const future = products.find((x) => x.id === futureId)!;
    expect(past.discount_type).toBe('percent');
    expect(Number(past.discount_value)).toBe(30);
    expect(past.discount_starts_at).toBe(daysFromToday(-20));
    expect(past.discount_ends_at).toBe(daysFromToday(-1));
    expect(future.discount_type).toBe('percent');
    expect(future.discount_starts_at).toBe(daysFromToday(1));
  });
});
