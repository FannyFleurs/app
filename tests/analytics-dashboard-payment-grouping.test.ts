// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Bug remonté en production : le tableau de bord BO affichait « Espèces »
 * deux fois dans la répartition des paiements, et un avoir ou une carte
 * cadeau dépensé(e) formait une ligne par encaissement individuel au lieu
 * d'un seul total « Avoir » / « Carte cadeau ».
 *
 * Deux causes distinctes, même symptôme (une ligne en double au lieu
 * d'une somme) :
 *  1. La requête groupait par (method, label) BRUT en base. Une vente
 *     antérieure à l'introduction de payments.label (label=NULL) et une
 *     vente plus récente (label='Espèces') formaient deux groupes SQL
 *     distincts, affichés tous deux comme « Espèces ».
 *  2. PaymentModal.tsx suffixe le libellé d'un avoir/d'une carte cadeau de
 *     sa référence (ex. « Avoir A3F821 ») pour que le TICKET identifie
 *     l'avoir exact — mais ce libellé, par nature propre à CHAQUE paiement,
 *     empêchait tout regroupement agrégé.
 *
 * Corrigé en regroupant via lib/services/payment-labels.ts
 * (paymentGroupLabel / mergePaymentRows), partagé avec
 * lib/services/day-report.ts.
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requireSession: async () => ({ user: currentUser }),
  requirePermission: async () => ({ user: currentUser }),
}));

const { GET: dashboardGet } = await import('@/app/api/analytics/dashboard/route');

describe.skipIf(!hasDb)('/api/analytics/dashboard — répartition des paiements regroupée', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;
  const DAY = '2026-11-10';

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Dashboard Payment Grouping ${randomUUID()}`],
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
      [organizationId, `adpg-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };

    async function makeSale(amount: number, receiptSuffix: string): Promise<string> {
      const sale = await query<{ id: string }>(
        `INSERT INTO sales (organization_id, store_id, register_id, user_id, status,
           validated_at, total_ttc, total_ht, total_tva, receipt_number)
         VALUES ($1, $2, $3, $4, 'validated', $5, $6, $6, 0, $7) RETURNING id`,
        [organizationId, storeId, registerId, userId, `${DAY}T10:00:00Z`, amount, `R-ADPG-${receiptSuffix}`],
      );
      const saleId = sale.rows[0]!.id;
      await query(
        `INSERT INTO sale_lines
           (organization_id, sale_id, line_index, label, unit_price_ttc, quantity,
            tax_rate, tax_rate_code, line_ht, line_tva, line_ttc)
         VALUES ($1, $2, 0, 'Bouquet', $3, 1, 0, 'TVA0', $3, 0, $3)`,
        [organizationId, saleId, amount],
      );
      return saleId;
    }

    // Cas 1 : "Espèces" en double — une vente label=NULL (ancienne, avant
    // migrations/0094_payments_label.sql), une vente label='Espèces'.
    const saleCash1 = await makeSale(30, '0001');
    await query(
      `INSERT INTO payments (organization_id, sale_id, method, amount, label) VALUES ($1, $2, 'cash', 30, NULL)`,
      [organizationId, saleCash1],
    );
    const saleCash2 = await makeSale(20, '0002');
    await query(
      `INSERT INTO payments (organization_id, sale_id, method, amount, label) VALUES ($1, $2, 'cash', 20, 'Espèces')`,
      [organizationId, saleCash2],
    );

    // Cas 2 : deux avoirs distincts, chacun avec un libellé propre à son
    // paiement (comme PaymentModal.tsx) — doivent se regrouper en UNE ligne.
    const saleCn1 = await makeSale(15, '0003');
    await query(
      `INSERT INTO payments (organization_id, sale_id, method, amount, label, reference)
       VALUES ($1, $2, 'credit_note', 15, 'Avoir A3F821', 'A3F821')`,
      [organizationId, saleCn1],
    );
    const saleCn2 = await makeSale(25, '0004');
    await query(
      `INSERT INTO payments (organization_id, sale_id, method, amount, label, reference)
       VALUES ($1, $2, 'credit_note', 25, 'Avoir B91C44', 'B91C44')`,
      [organizationId, saleCn2],
    );
  });

  afterAll(async () => { await pool.end(); });

  it('« Espèces » apparaît une seule fois, total cumulé', async () => {
    const res = await dashboardGet(new Request(
      `https://x.test/api/analytics/dashboard?from=${DAY}&to=${DAY}&store_id=${storeId}`,
    ));
    expect(res.status).toBe(200);
    const body = await res.json() as { payments: { method: string; label: string; amount: number }[] };
    const cashRows = body.payments.filter((p) => p.method === 'cash');
    expect(cashRows).toHaveLength(1);
    expect(cashRows[0]!.label).toBe('Espèces');
    expect(cashRows[0]!.amount).toBe(50);
  });

  it('les avoirs se regroupent sous un seul « Avoir », pas une ligne par référence', async () => {
    const res = await dashboardGet(new Request(
      `https://x.test/api/analytics/dashboard?from=${DAY}&to=${DAY}&store_id=${storeId}`,
    ));
    const body = await res.json() as { payments: { method: string; label: string; amount: number }[] };
    const creditNoteRows = body.payments.filter((p) => p.method === 'credit_note');
    expect(creditNoteRows).toHaveLength(1);
    expect(creditNoteRows[0]!.label).toBe('Avoir');
    expect(creditNoteRows[0]!.amount).toBe(40);
  });
});
