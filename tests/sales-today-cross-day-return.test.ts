// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';
import { ReturnService } from '@/lib/services/return-service';
import { SaleService } from '@/lib/services/sale-service';
import { CashSessionService } from '@/lib/services/cash-session-service';

/**
 * Bug remonté en production : un retour TOTAL d'une vente d'une journée
 * PASSÉE (avoir émis aujourd'hui), suivi d'une nouvelle vente aujourd'hui
 * réglée avec cet avoir, faisait disparaître le CA de cette nouvelle vente
 * sur « Ma journée » / le BO « Ventes » (toutes deux basées sur
 * /api/sales/today) — alors que le bouton œil, l'app CA et les rapports BO
 * l'affichaient correctement.
 *
 * Cause : `returns_total` (que MaJourneeClient.tsx et VentesAdmin.tsx
 * défalquent de la somme du jour) sommait TOUT avoir émis AUJOURD'HUI, quel
 * que soit le jour de validation de sa vente d'origine. Pour un avoir
 * cross-jour, la vente d'origine n'apparaît PAS dans la liste du jour où
 * l'avoir est émis (elle est sur sa propre journée, déjà comptée là-bas en
 * totalité) — rien, ici, à compenser : soustraire son montant annulait donc
 * à tort le CA d'une vente du jour totalement différente (ici, la nouvelle
 * vente réglée par cet avoir).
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

describe.skipIf(!hasDb)('/api/sales/today — un avoir cross-jour ne défalque pas le CA d\'un AUTRE jour', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;
  const today = new Date().toISOString().slice(0, 10);
  const twoDaysAgo = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Sales Today Cross Day Return ${randomUUID()}`],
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
      [organizationId, `stcdr-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };

    // D-2 : vente validée de 100€.
    const sale = await query<{ id: string }>(
      `INSERT INTO sales (organization_id, store_id, register_id, user_id, status,
         validated_at, total_ttc, total_ht, total_tva, receipt_number)
       VALUES ($1, $2, $3, $4, 'validated', now() - interval '2 days', 100, 83.33, 16.67, 'R-STCDR-0001') RETURNING id`,
      [organizationId, storeId, registerId, userId],
    );
    const saleId = sale.rows[0]!.id;
    await query(
      `INSERT INTO sale_lines
         (organization_id, sale_id, line_index, label, unit_price_ttc, quantity,
          tax_rate, tax_rate_code, line_ht, line_tva, line_ttc)
       VALUES ($1, $2, 0, 'Bouquet ancien', 100, 1, 20, 'TVA20', 83.33, 16.67, 100)`,
      [organizationId, saleId],
    );
    await query(
      `INSERT INTO payments (organization_id, sale_id, method, amount) VALUES ($1, $2, 'card', 100)`,
      [organizationId, saleId],
    );

    // Aujourd'hui : retour TOTAL de la vente de D-2, avoir émis.
    const cn = await ReturnService.createCreditNote({
      organizationId, userId, saleId,
      lines: [{ line_index: 0, quantity: 1 }],
      reason: 'Retour total différé', refundMethod: 'credit_note',
    });

    // Aujourd'hui : une nouvelle vente, réglée avec cet avoir.
    const session = await CashSessionService.open({
      organizationId, storeId, registerId, userId, openingFloat: 0,
    });
    const draft = await SaleService.createDraft({ organizationId, storeId, registerId, userId });
    await SaleService.setLines(draft.id, organizationId, [{
      label: 'Bouquet nouveau', unit_price_ttc: 100, quantity: 1, tax_rate: 20, tax_rate_code: 'TVA20',
    }]);
    await SaleService.validate({
      saleId: draft.id, organizationId, userId,
      payments: [{ method: 'credit_note', amount: 100, reference: cn.number }],
    });
    await CashSessionService.close({ organizationId, sessionId: session.id, userId, countedCash: 0 });
  });

  afterAll(async () => { await pool.end(); });

  it("aujourd'hui : returns_total = 0 (l'avoir n'a pas de vente du jour à compenser), la nouvelle vente compte en plein", async () => {
    const res = await salesTodayGet(new Request(
      `https://x.test/api/sales/today?date=${today}&store_id=${storeId}`,
    ));
    expect(res.status).toBe(200);
    const body = await res.json() as {
      sales: { ca_ttc: string; status: string }[]; returns_total: number; returns_count: number;
    };
    expect(body.returns_total).toBe(0);
    expect(body.returns_count).toBe(1); // l'avoir reste compté comme document émis aujourd'hui
    const ttc = body.sales.reduce((s, v) => s + Number(v.ca_ttc), 0);
    expect(ttc - body.returns_total).toBe(100);
  });

  it('journée D-2 : returns_total = 0 aussi (l\'avoir a été émis aujourd\'hui, pas ce jour-là)', async () => {
    const res = await salesTodayGet(new Request(
      `https://x.test/api/sales/today?date=${twoDaysAgo}&store_id=${storeId}`,
    ));
    expect(res.status).toBe(200);
    const body = await res.json() as { returns_total: number; returns_count: number };
    expect(body.returns_total).toBe(0);
    expect(body.returns_count).toBe(0);
  });
});
