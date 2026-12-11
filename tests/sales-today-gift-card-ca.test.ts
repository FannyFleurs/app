// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Bug remonté en production : le CA affiché sur « Ma journée » (tuile « CA
 * TTC », courbe horaire) et sur le BO « Ventes » (sous-titre) sommait
 * sales.total_ttc — le ticket entier, émission de carte cadeau incluse — à
 * la différence du bouton œil, du dashboard et des rapports BO/CA, qui
 * excluent déjà cette émission (une dette envers le client, pas du CA tant
 * qu'elle n'est pas dépensée — voir lib/analytics/gift-card-ca.ts).
 *
 * /api/sales/today expose désormais, en plus de total_ttc/ht/tva (le ticket
 * tel que payé, pour l'affichage), ca_ttc/ca_ht/ca_tva (hors carte cadeau),
 * que MaJourneeClient.tsx et VentesAdmin.tsx somment pour tout cumul de CA.
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requireSession: async () => ({ user: currentUser }),
  requirePermission: async () => ({ user: currentUser }),
}));

const { GET: salesTodayGet } = await import('@/app/api/sales/today/route');

describe.skipIf(!hasDb)('/api/sales/today — ca_ttc exclut l\'émission de carte cadeau', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;
  let saleId: string;
  const DAY = '2026-10-10';

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Sales Today Gift Card ${randomUUID()}`],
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
      [organizationId, `stgc-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };

    // 1 produit réel (120€ TTC) + 1 carte cadeau (50€, hors CA) dans le même
    // ticket — total_ttc=170, CA réel attendu=120 (mêmes chiffres que
    // tests/gift-card-ca-exclusion.test.ts).
    const sale = await query<{ id: string }>(
      `INSERT INTO sales (organization_id, store_id, register_id, user_id, status,
         validated_at, total_ttc, total_ht, total_tva, receipt_number)
       VALUES ($1, $2, $3, $4, 'validated', $5, 170, 150, 20, 'R-STGC-0001') RETURNING id`,
      [organizationId, storeId, registerId, userId, `${DAY}T10:00:00Z`],
    );
    saleId = sale.rows[0]!.id;
    await query(
      `INSERT INTO sale_lines
         (organization_id, sale_id, line_index, label, unit_price_ttc, quantity,
          tax_rate, tax_rate_code, line_ht, line_tva, line_ttc)
       VALUES ($1, $2, 0, 'Bouquet', 120, 1, 20, 'TVA20', 100, 20, 120)`,
      [organizationId, saleId],
    );
    await query(
      `INSERT INTO sale_lines
         (organization_id, sale_id, line_index, label, unit_price_ttc, quantity,
          tax_rate, tax_rate_code, line_ht, line_tva, line_ttc, metadata)
       VALUES ($1, $2, 1, 'Carte cadeau', 50, 1, 0, 'CADEAU', 50, 0, 50, $3::jsonb)`,
      [organizationId, saleId, JSON.stringify({ gift_card: true, gift_card_ca_deferred: true })],
    );
    await query(
      `INSERT INTO payments (organization_id, sale_id, method, amount) VALUES ($1, $2, 'cash', 170)`,
      [organizationId, saleId],
    );
  });

  afterAll(async () => { await pool.end(); });

  it('ca_ttc/ca_ht/ca_tva excluent la carte cadeau, total_ttc reste le ticket complet', async () => {
    const res = await salesTodayGet(new Request(
      `https://x.test/api/sales/today?date=${DAY}&store_id=${storeId}`,
    ));
    expect(res.status).toBe(200);
    const body = await res.json() as {
      sales: { id: string; total_ttc: string; ca_ttc: string; ca_ht: string; ca_tva: string }[];
    };
    const row = body.sales.find((s) => s.id === saleId);
    expect(row).toBeDefined();
    expect(Number(row!.total_ttc)).toBe(170);
    expect(Number(row!.ca_ttc)).toBe(120);
    expect(Number(row!.ca_ht)).toBe(100);
    expect(Number(row!.ca_tva)).toBe(20);
  });
});
