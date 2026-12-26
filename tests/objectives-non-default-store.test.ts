// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Vérification ciblée pendant l'investigation d'un bug signalé en
 * production (total de juillet erroné « sur une boutique ») : confirme que
 * /api/analytics/objectives agrège correctement sur une boutique qui n'est
 * PAS la première (alphabétiquement) de l'organisation — storeId par défaut
 * résolu via `storesRes.rows[0]!.id` quand aucun store_id n'est transmis.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { GET: objectivesGet } = await import('@/app/api/analytics/objectives/route');

describe.skipIf(!hasDb)('/api/analytics/objectives — boutique non par défaut', () => {
  let organizationId: string;
  let storeBId: string;
  let registerId: string;
  let userId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Non Default Store ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    // Boutique Alpha existe aussi (1ère alphabétiquement, repli par défaut de
    // la route si store_id est omis) : volontairement sans aucune vente, pour
    // s'assurer qu'elle n'est jamais mêlée au calcul de la boutique B ciblée.
    await query(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique Alpha')`,
      [organizationId],
    );
    const storeB = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'B', 'Boutique Beta') RETURNING id`,
      [organizationId],
    );
    storeBId = storeB.rows[0]!.id;
    const register = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1,$2,'R1','Caisse B') RETURNING id`,
      [organizationId, storeBId],
    );
    registerId = register.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `nds-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
  });

  afterAll(async () => { await pool.end(); });

  async function makeSale(day: string, amount: number): Promise<void> {
    const sale = await query<{ id: string }>(
      `INSERT INTO sales (organization_id, store_id, register_id, user_id, status,
         total_ht, total_tva, total_ttc, tva_breakdown, validated_at, receipt_number)
       VALUES ($1,$2,$3,$4,'validated', $5, 0, $5, '[]'::jsonb, $6::timestamptz, $7)
       RETURNING id`,
      [organizationId, storeBId, registerId, userId, amount, `${day}T10:00:00+02:00`, `R-NDS-${randomUUID().slice(0, 8)}`],
    );
    await query(
      `INSERT INTO sale_lines (organization_id, sale_id, line_index, label, unit_price_ttc, quantity,
         discount_amount, tax_rate, tax_rate_code, line_ht, line_tva, line_ttc)
       VALUES ($1,$2,0,'Article',$3,1,0,0,'TVA0',$3,0,$3)`,
      [organizationId, sale.rows[0]!.id, amount],
    );
  }

  it('agrège correctement plusieurs jours de juillet pour une boutique qui n\'est pas la 1ère de l\'organisation', async () => {
    await makeSale('2026-07-04', 500);
    await makeSale('2026-07-17', 300);
    await makeSale('2026-07-31', 1);

    const res = await objectivesGet(new Request(
      `https://x.test/api/analytics/objectives?year=2026&month=7&store_id=${storeBId}`,
    ));
    const body = await res.json() as {
      store_id: string;
      realizedToDate: number;
      yearSeries: { month: number; realized: number }[];
    };
    expect(body.store_id).toBe(storeBId);
    expect(body.realizedToDate).toBeCloseTo(801, 2);
    expect(body.yearSeries.find((m) => m.month === 7)!.realized).toBeCloseTo(801, 2);
  });
});
