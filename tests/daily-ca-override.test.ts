// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Demande utilisateur : « Il faudrait que je puisse, sur objectif CA,
 * modifier au besoin une journée » — suite à un CA du jour visiblement faux
 * (ex. une vente mal saisie à 1 €) remontant jusque dans le total mensuel de
 * la page Objectifs. Migration 0108 : correction manuelle du CA d'un jour,
 * PRIORITÉ ABSOLUE sur le CA calculé depuis les ventes (contrairement à
 * revenue_history, simple repli).
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { GET: objectivesGet } = await import('@/app/api/analytics/objectives/route');
const { PUT: overridePut, DELETE: overrideDelete } = await import('@/app/api/analytics/objectives/day-override/route');
const { loadDailyOverrides, upsertDailyOverride, deleteDailyOverride } = await import('@/lib/analytics/objectives-server');

describe.skipIf(!hasDb)('Correction manuelle du CA d\'un jour (daily_ca_overrides)', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Daily CA Override ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    storeId = store.rows[0]!.id;
    const register = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1,$2,'R1','Caisse') RETURNING id`,
      [organizationId, storeId],
    );
    registerId = register.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `dco-${randomUUID()}@example.test`],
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
      [organizationId, storeId, registerId, userId, amount, `${day}T10:00:00+02:00`, `R-DCO-${randomUUID().slice(0, 8)}`],
    );
    await query(
      `INSERT INTO sale_lines (organization_id, sale_id, line_index, label, unit_price_ttc, quantity,
         discount_amount, tax_rate, tax_rate_code, line_ht, line_tva, line_ttc)
       VALUES ($1,$2,0,'Article',$3,1,0,0,'TVA0',$3,0,$3)`,
      [organizationId, sale.rows[0]!.id, amount],
    );
  }

  it('loadDailyOverrides / upsertDailyOverride / deleteDailyOverride — cycle complet', async () => {
    expect(await loadDailyOverrides(organizationId, storeId, '2026-07-01', '2026-07-31')).toEqual({});

    await upsertDailyOverride({
      organizationId, storeId, day: '2026-07-31', caTtc: 400, tickets: 5,
      reason: 'Vente mal saisie (1 €), corrigée', updatedBy: userId,
    });
    const after = await loadDailyOverrides(organizationId, storeId, '2026-07-01', '2026-07-31');
    expect(after['2026-07-31']).toEqual({
      day: '2026-07-31', ca_ttc: 400, tickets: 5, reason: 'Vente mal saisie (1 €), corrigée',
    });

    // Upsert : une seconde correction du MÊME jour remplace, ne duplique pas.
    await upsertDailyOverride({
      organizationId, storeId, day: '2026-07-31', caTtc: 450, tickets: null,
      reason: 'Ajustement', updatedBy: userId,
    });
    const after2 = await loadDailyOverrides(organizationId, storeId, '2026-07-01', '2026-07-31');
    expect(after2['2026-07-31']!.ca_ttc).toBe(450);
    expect(Object.keys(after2)).toHaveLength(1);

    await deleteDailyOverride(organizationId, storeId, '2026-07-31');
    expect(await loadDailyOverrides(organizationId, storeId, '2026-07-01', '2026-07-31')).toEqual({});
  });

  it(
    "/api/analytics/objectives — la correction prime sur le CA des ventes, pour le jour ET le total du mois",
    async () => {
      await makeSale('2026-07-31', 1); // vente réelle « visiblement fausse »
      await makeSale('2026-07-04', 1734.54);

      const reqBefore = new Request(`https://x.test/api/analytics/objectives?year=2026&month=7&store_id=${storeId}`);
      const resBefore = await objectivesGet(reqBefore);
      const bodyBefore = await resBefore.json() as {
        days: { date: string; realized: number }[]; realizedToDate: number;
        yearSeries: { month: number; realized: number }[]; overrides: Record<string, unknown>;
      };
      const dayBefore = bodyBefore.days.find((d) => d.date === '2026-07-31')!;
      expect(dayBefore.realized).toBe(1);
      expect(bodyBefore.overrides['2026-07-31']).toBeUndefined();
      const julyBefore = bodyBefore.yearSeries.find((m) => m.month === 7)!;
      expect(julyBefore.realized).toBeCloseTo(1735.54, 2); // 1 + 1734.54

      // Corrige le 31/07 : 1 € -> 400 €.
      const putRes = await overridePut(new Request('https://x.test/api/analytics/objectives/day-override', {
        method: 'PUT',
        body: JSON.stringify({ store_id: storeId, day: '2026-07-31', ca_ttc: 400, reason: 'Vente mal saisie (1 €)' }),
      }));
      expect(putRes.status).toBe(200);

      const resAfter = await objectivesGet(new Request(`https://x.test/api/analytics/objectives?year=2026&month=7&store_id=${storeId}`));
      const bodyAfter = await resAfter.json() as typeof bodyBefore;
      const dayAfter = bodyAfter.days.find((d) => d.date === '2026-07-31')!;
      expect(dayAfter.realized).toBe(400);
      expect(bodyAfter.overrides['2026-07-31']).toEqual({ ca_ttc: 400, reason: 'Vente mal saisie (1 €)' });
      // Mois : 1734.54 (4/07, inchangé) + 400 (corrigé) = 2134.54, pas 1735.54.
      const julyAfter = bodyAfter.yearSeries.find((m) => m.month === 7)!;
      expect(julyAfter.realized).toBeCloseTo(2134.54, 2);
      // realizedToDate (mois en cours affiché) suit la même correction.
      expect(bodyAfter.realizedToDate).toBeCloseTo(2134.54, 2);

      // Rétablit : DELETE -> retour au CA des ventes (1 €).
      const delRes = await overrideDelete(new Request('https://x.test/api/analytics/objectives/day-override', {
        method: 'DELETE',
        body: JSON.stringify({ store_id: storeId, day: '2026-07-31' }),
      }));
      expect(delRes.status).toBe(200);
      const resRestored = await objectivesGet(new Request(`https://x.test/api/analytics/objectives?year=2026&month=7&store_id=${storeId}`));
      const bodyRestored = await resRestored.json() as typeof bodyBefore;
      expect(bodyRestored.days.find((d) => d.date === '2026-07-31')!.realized).toBe(1);
      expect(bodyRestored.overrides['2026-07-31']).toBeUndefined();
    },
  );

  it('day-override PUT refuse une boutique hors organisation', async () => {
    const otherOrg = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Other Org ${randomUUID()}`],
    );
    const otherStore = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'B', 'Boutique B') RETURNING id`,
      [otherOrg.rows[0]!.id],
    );
    const res = await overridePut(new Request('https://x.test/api/analytics/objectives/day-override', {
      method: 'PUT',
      body: JSON.stringify({ store_id: otherStore.rows[0]!.id, day: '2026-07-31', ca_ttc: 100, reason: 'x' }),
    }));
    expect(res.status).toBe(404);
  });

  it('day-override PUT exige un motif non vide', async () => {
    const res = await overridePut(new Request('https://x.test/api/analytics/objectives/day-override', {
      method: 'PUT',
      body: JSON.stringify({ store_id: storeId, day: '2026-07-20', ca_ttc: 100, reason: '  ' }),
    }));
    expect(res.status).toBe(422);
  });
});
