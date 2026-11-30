// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * « Stock à 0 » (purge de catalogue) ne proposait que les articles ayant
 * déjà une ligne stock_levels à 0 (ou négative) pour la boutique — un
 * article suivi et actif, jamais compté/réceptionné pour CETTE boutique,
 * n'a aucune ligne du tout et restait donc invisible de cet écran : jamais
 * sélectionnable, jamais archivable, tout en continuant de s'afficher
 * normalement en caisse. Confirmé sur un vrai catalogue plantes (centaines
 * d'articles créés sans jamais être comptés pour une boutique donnée).
 *
 * Intégration contre une VRAIE base Postgres.
 */
let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));
const { GET: getLevels } = await import('@/app/api/stock/levels/route');

describe('Stock à 0 — articles jamais comptés pour la boutique', () => {
  let organizationId: string;
  let storeId: string;
  let categoryId: string;
  let taxRateId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Never Counted ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    storeId = store.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `nevercounted-${randomUUID()}@example.test`],
    );
    currentUser = { id: user.rows[0]!.id, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
    const cat = await query<{ id: string }>(
      `INSERT INTO product_categories (organization_id, name) VALUES ($1, 'Plantes') RETURNING id`,
      [organizationId],
    );
    categoryId = cat.rows[0]!.id;
    const tax = await query<{ id: string }>(
      `INSERT INTO tax_rates (organization_id, label, rate, code) VALUES ($1, 'TVA 20%', 20, 'STD') RETURNING id`,
      [organizationId],
    );
    taxRateId = tax.rows[0]!.id;
  });

  afterAll(async () => { await pool.end(); });

  async function makeProduct(opts: { name: string; trackStock: boolean; active: boolean; storeIds: string[] }) {
    const r = await query<{ id: string }>(
      `INSERT INTO products (organization_id, name, category_id, tax_rate_id, sale_price_ttc, unit,
                              track_stock, is_active, visible_in_pos, store_ids)
       VALUES ($1,$2,$3,$4,10,'unité',$5,$6,$6,$7) RETURNING id`,
      [organizationId, opts.name, categoryId, taxRateId, opts.trackStock, opts.active, opts.storeIds],
    );
    return r.rows[0]!.id;
  }

  function req(qs: string): Request {
    return new Request(`https://x.test/api/stock/levels?${qs}`);
  }

  it(
    "sans include_never_counted : un article suivi jamais compté pour cette boutique n'apparaît pas",
    async () => {
      await makeProduct({ name: 'Monstera jamais compté', trackStock: true, active: true, storeIds: [storeId] });
      const res = await getLevels(req(`store_id=${storeId}`));
      const body = await res.json() as { levels: Array<{ product_name: string }> };
      expect(body.levels.some((l) => l.product_name === 'Monstera jamais compté')).toBe(false);
    },
  );

  it(
    "avec include_never_counted=1 : il apparaît, avec une quantité 0",
    async () => {
      const res = await getLevels(req(`store_id=${storeId}&include_never_counted=1`));
      const body = await res.json() as { levels: Array<{ product_name: string; quantity: string }> };
      const row = body.levels.find((l) => l.product_name === 'Monstera jamais compté');
      expect(row).toBeDefined();
      expect(Number(row!.quantity)).toBe(0);
    },
  );

  it('un article NON suivi (track_stock=false), jamais compté, ne doit PAS être proposé pour archivage automatique', async () => {
    await makeProduct({ name: 'Déco non suivie', trackStock: false, active: true, storeIds: [storeId] });
    const res = await getLevels(req(`store_id=${storeId}&include_never_counted=1`));
    const body = await res.json() as { levels: Array<{ product_name: string }> };
    expect(body.levels.some((l) => l.product_name === 'Déco non suivie')).toBe(false);
  });

  it('un article déjà archivé (is_active=false), jamais compté, ne doit pas apparaître', async () => {
    await makeProduct({ name: 'Archivé jamais compté', trackStock: true, active: false, storeIds: [storeId] });
    const res = await getLevels(req(`store_id=${storeId}&include_never_counted=1`));
    const body = await res.json() as { levels: Array<{ product_name: string }> };
    expect(body.levels.some((l) => l.product_name === 'Archivé jamais compté')).toBe(false);
  });

  it("un article réellement compté (ligne stock_levels existante, même à 0) n'apparaît qu'une seule fois", async () => {
    const productId = await makeProduct({ name: 'Déjà compté à 0', trackStock: true, active: true, storeIds: [storeId] });
    await query(
      `INSERT INTO stock_levels (organization_id, store_id, product_id, quantity) VALUES ($1,$2,$3,0)`,
      [organizationId, storeId, productId],
    );
    const res = await getLevels(req(`store_id=${storeId}&include_never_counted=1`));
    const body = await res.json() as { levels: Array<{ product_name: string }> };
    expect(body.levels.filter((l) => l.product_name === 'Déjà compté à 0')).toHaveLength(1);
  });

  it("un article scopé à une AUTRE boutique n'apparaît pas pour celle-ci", async () => {
    const otherStore = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'B', 'Boutique B') RETURNING id`,
      [organizationId],
    );
    await makeProduct({ name: 'Autre boutique', trackStock: true, active: true, storeIds: [otherStore.rows[0]!.id] });
    const res = await getLevels(req(`store_id=${storeId}&include_never_counted=1`));
    const body = await res.json() as { levels: Array<{ product_name: string }> };
    expect(body.levels.some((l) => l.product_name === 'Autre boutique')).toBe(false);
  });
});
