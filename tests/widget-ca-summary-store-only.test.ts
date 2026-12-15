// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Bouton filtre « CA boutique uniquement » du widget mobile — même
 * mécanisme que l'app CA / le tableau de bord (Réglages -> Exclusions du CA
 * boutique), configurable : PAS de nom de client ou de catégorie codé en
 * dur (voir l'incident order-intake.ts sur "OGF Services Financiers" ->
 * "OGF Services Funéraires", qui a motivé ce choix). Le widget reçoit les
 * DEUX chiffres dans la même réponse (ca_ttc et ca_ttc_store_only) : il n'a
 * qu'à basculer l'affichage localement au clic du bouton filtre, sans
 * second appel réseau.
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { PATCH: tokenPatch } = await import('@/app/api/settings/widget-token/route');
const { GET: widgetGet } = await import('@/app/api/widget/ca-summary/route');

describe.skipIf(!hasDb)('Widget CA mobile — ca_ttc_store_only (filtre OGF / catégorie exclue)', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;
  let rawToken: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Widget Store Only ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    storeId = store.rows[0]!.id;
    const register = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1, $2, 'R1', 'Caisse') RETURNING id`,
      [organizationId, storeId],
    );
    registerId = register.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `wso-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };

    const t = await tokenPatch(new Request('https://x.test', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ regenerate: true }),
    }));
    rawToken = (await t.json()).token;

    // Catégorie "Deuil", à exclure.
    const category = await query<{ id: string }>(
      `INSERT INTO product_categories (organization_id, name) VALUES ($1, 'Deuil') RETURNING id`,
      [organizationId],
    );
    const categoryId = category.rows[0]!.id;

    // Client OGF, à exclure.
    const customer = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, type, company_name) VALUES ($1, 'professionnel', 'OGF Services Funéraires') RETURNING id`,
      [organizationId],
    );
    const customerId = customer.rows[0]!.id;

    async function sale(amount: number, suffix: string, opts: { customerId?: string; categoryId?: string } = {}) {
      const s = await query<{ id: string }>(
        `INSERT INTO sales (organization_id, store_id, register_id, user_id, customer_id, status,
           validated_at, total_ttc, total_ht, total_tva, receipt_number)
         VALUES ($1, $2, $3, $4, $5, 'validated', now(), $6, $6, 0, $7) RETURNING id`,
        [organizationId, storeId, registerId, userId, opts.customerId ?? null, amount, `R-WSO-${suffix}`],
      );
      await query(
        `INSERT INTO sale_lines
           (organization_id, sale_id, line_index, label, unit_price_ttc, quantity,
            tax_rate, tax_rate_code, line_ht, line_tva, line_ttc, category_id)
         VALUES ($1, $2, 0, 'Composition', $3, 1, 0, 'TVA0', $3, 0, $3, $4)`,
        [organizationId, s.rows[0]!.id, amount, opts.categoryId ?? null],
      );
    }

    // 1) Vente "normale" : 100€, compte dans les deux chiffres.
    await sale(100, '0001');
    // 2) Vente du client OGF : 50€, exclue du "boutique uniquement".
    await sale(50, '0002', { customerId });
    // 3) Vente catégorie Deuil (client normal) : 30€, exclue aussi.
    await sale(30, '0003', { categoryId });

    // Configure les exclusions (Réglages -> Exclusions du CA boutique).
    await query(
      `INSERT INTO settings (organization_id, key, value) VALUES ($1, 'ca_exclusions', $2::jsonb)`,
      [organizationId, JSON.stringify({
        entries: [
          { type: 'customer', id: customerId, label: 'OGF Services Funéraires' },
          { type: 'category', id: categoryId, label: 'Deuil' },
        ],
      })],
    );
  });

  afterAll(async () => { await pool.end(); });

  it('ca_ttc (brut) = 180€, ca_ttc_store_only = 100€ (OGF + Deuil retirés)', async () => {
    const res = await widgetGet(new Request(`https://x.test/api/widget/ca-summary?token=${rawToken}`));
    expect(res.status).toBe(200);
    const body = await res.json() as { stores: { store_id: string; ca_ttc: number; ca_ttc_store_only: number }[] };
    const a = body.stores.find((s) => s.store_id === storeId);
    expect(a?.ca_ttc).toBe(180);
    expect(a?.ca_ttc_store_only).toBe(100);
  });
});
