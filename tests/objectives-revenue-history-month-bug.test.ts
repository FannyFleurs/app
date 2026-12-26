// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Bug réel signalé en production : le total mensuel de juillet, dans la vue
 * Annuel ("Détail par mois") de la page Objectifs, ne reprenait qu'UNE seule
 * vente réelle (1 €) au lieu du CA complet du mois. Cause trouvée via le
 * diagnostic en production : tout le mois était en réalité un historique
 * importé (revenue_history) sauf UN jour avec une vente réelle isolée — le
 * repli "historique importé SEULEMENT si le mois n'a AUCUNE vente réelle"
 * (ancien code) ratait tout l'historique dès qu'UN SEUL jour du mois avait
 * une vente réelle, alors que la vue Mensuel (jour par jour) restait, elle,
 * correcte (repli par JOUR, pas par mois).
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { GET: objectivesGet } = await import('@/app/api/analytics/objectives/route');
const { PUT: overridePut } = await import('@/app/api/analytics/objectives/day-override/route');

describe.skipIf(!hasDb)('Détail par mois — historique importé + une vente réelle isolée dans le même mois', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Revenue History Month Bug ${randomUUID()}`],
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
      [organizationId, `rhmb-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
  });

  afterAll(async () => { await pool.end(); });

  it(
    "le CA du mois (vue Annuel) additionne l'historique importé des autres jours, même avec une vente réelle isolée dans le mois",
    async () => {
      // Historique importé pour 2 jours de juillet (non additif, défaut).
      await query(
        `INSERT INTO revenue_history (organization_id, store_id, day, ca_ttc)
         VALUES ($1,$2,'2026-07-04', 500), ($1,$2,'2026-07-17', 300)`,
        [organizationId, storeId],
      );
      // UNE vente réelle isolée (1 €, "visiblement fausse") sur un AUTRE jour du même mois.
      const sale = await query<{ id: string }>(
        `INSERT INTO sales (organization_id, store_id, register_id, user_id, status,
           total_ht, total_tva, total_ttc, tva_breakdown, validated_at, receipt_number)
         VALUES ($1,$2,$3,$4,'validated', 1, 0, 1, '[]'::jsonb, '2026-07-31T10:00:00+02:00', $5)
         RETURNING id`,
        [organizationId, storeId, registerId, userId, `R-RHMB-${randomUUID().slice(0, 8)}`],
      );
      await query(
        `INSERT INTO sale_lines (organization_id, sale_id, line_index, label, unit_price_ttc, quantity,
           discount_amount, tax_rate, tax_rate_code, line_ht, line_tva, line_ttc)
         VALUES ($1,$2,0,'Article',1,1,0,0,'TVA0',1,0,1)`,
        [organizationId, sale.rows[0]!.id],
      );

      const res = await objectivesGet(new Request(
        `https://x.test/api/analytics/objectives?year=2026&month=7&store_id=${storeId}`,
      ));
      const body = await res.json() as {
        yearSeries: { month: number; realized: number }[];
        days: { date: string; realized: number }[];
      };
      // AVANT la correction : 500 (historique 04/07) + 300 (historique 17/07) + 1 (vente réelle 31/07) = 801.
      expect(body.yearSeries.find((m) => m.month === 7)!.realized).toBeCloseTo(801, 2);
      // La vue Mensuel (jour par jour) était déjà correcte avant ce correctif.
      expect(body.days.find((d) => d.date === '2026-07-31')!.realized).toBe(1);
      expect(body.days.find((d) => d.date === '2026-07-04')!.realized).toBe(500);

      // Corrige le 31/07 (1 € -> 400 €) : le total du mois doit s'ajuster par
      // le delta, SANS perdre l'historique des autres jours (801 - 1 + 400 = 1200).
      const putRes = await overridePut(new Request('https://x.test/api/analytics/objectives/day-override', {
        method: 'PUT',
        body: JSON.stringify({ store_id: storeId, day: '2026-07-31', ca_ttc: 400, reason: 'Vente mal saisie (1 €)' }),
      }));
      expect(putRes.status).toBe(200);

      const res2 = await objectivesGet(new Request(
        `https://x.test/api/analytics/objectives?year=2026&month=7&store_id=${storeId}`,
      ));
      const body2 = await res2.json() as { yearSeries: { month: number; realized: number }[] };
      expect(body2.yearSeries.find((m) => m.month === 7)!.realized).toBeCloseTo(1200, 2);
    },
  );
});
