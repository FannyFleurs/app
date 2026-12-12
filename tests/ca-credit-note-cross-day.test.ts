// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';
import { ReturnService } from '@/lib/services/return-service';
import { SaleService } from '@/lib/services/sale-service';
import { CashSessionService } from '@/lib/services/cash-session-service';
import { computeDayReport } from '@/lib/services/day-report';

/**
 * Bug remonté en production (CA incohérent entre « Ma journée », le bouton
 * œil, l'app CA et le BO après un avoir réutilisé) — enquête empirique :
 *
 * Un retour TOTAL fait basculer la vente d'origine en
 * 'cancelled_by_credit_note' QUEL QUE SOIT SON JOUR DE VALIDATION (voir
 * ReturnService.createCreditNote) : elle sort donc déjà, toute seule, des
 * sommes filtrées sur status='validated' que /api/ca/summary,
 * /api/analytics/dashboard, /api/reports/sales et day-report.ts utilisent
 * toutes. Pour CE cas précis (retour TOTAL, avoir réutilisé sur une
 * nouvelle vente), ces quatre endpoints calculaient déjà le bon total avant
 * ce correctif — vérifié ci-dessous (describe « retour TOTAL »), pour
 * empêcher une régression future.
 *
 * Le vrai trou, découvert en vérifiant empiriquement ce scénario : un
 * retour PARTIEL (la vente d'origine reste 'validated', donc son montant
 * d'origine COMPLET continue de compter) n'était défalqué NULLE PART sauf
 * sur « Ma journée » (MaJourneeClient.tsx, par un mécanisme séparé et
 * étroit — soustraction de returns_total côté client, qui ne couvre que la
 * query sur une seule journée). Une requête sur une période qui englobe le
 * jour de la vente d'origine ET le jour du retour partiel comptait donc le
 * montant retourné EN PLUS, ailleurs que sur Ma journée — exactement la
 * description du bug (describe « retour PARTIEL » ci-dessous).
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requireSession: async () => ({ user: currentUser }),
  requirePermission: async () => ({ user: currentUser }),
}));

const { GET: caSummaryGet } = await import('@/app/api/ca/summary/route');
const { GET: dashboardGet } = await import('@/app/api/analytics/dashboard/route');
const { GET: reportsSalesGet } = await import('@/app/api/reports/sales/route');

describe.skipIf(!hasDb)('retour TOTAL d\'une vente passée, avoir recyclé en nouvelle vente (déjà correct)', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;
  const today = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test CA Avoir Cross Day ${randomUUID()}`],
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
      [organizationId, `cncd-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };

    // D1, une semaine avant aujourd'hui : vente validée de 100€ (carte bancaire).
    const sale = await query<{ id: string }>(
      `INSERT INTO sales (organization_id, store_id, register_id, user_id, status,
         validated_at, total_ttc, total_ht, total_tva, receipt_number)
       VALUES ($1, $2, $3, $4, 'validated', now() - interval '7 days', 100, 83.33, 16.67, 'R-CNCD-0001') RETURNING id`,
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

    // Aujourd'hui : retour TOTAL de cette vente, avoir (pas de remboursement
    // cash) — comme l'exige le scénario ("annule un CA d'une journée passée").
    const cn = await ReturnService.createCreditNote({
      organizationId, userId, saleId,
      lines: [{ line_index: 0, quantity: 1 }],
      reason: 'Retour différé, échange', refundMethod: 'credit_note',
    });
    expect(cn.is_full_return).toBe(true);

    // Aujourd'hui : l'avoir est dépensé sur une nouvelle vente de 100€
    // (un autre produit) — "repasse sur une nouvelle vente suite à l'avoir".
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

  it('bouton œil (/api/ca/summary) : 100€, pas 200€', async () => {
    const res = await caSummaryGet(new Request(
      `https://x.test/api/ca/summary?store_id=${storeId}&from=${today}&to=${today}`,
    ));
    expect(res.status).toBe(200);
    const body = await res.json() as { ca_ttc: number };
    expect(body.ca_ttc).toBe(100);
  });

  it('app CA (/api/analytics/dashboard) : summary.current.ca_ttc = 100€, pas 200€', async () => {
    const res = await dashboardGet(new Request(
      `https://x.test/api/analytics/dashboard?from=${today}&to=${today}&store_id=${storeId}`,
    ));
    expect(res.status).toBe(200);
    const body = await res.json() as { summary: { current: { ca_ttc: number } } };
    expect(body.summary.current.ca_ttc).toBe(100);
  });

  it('BO (/api/reports/sales) : totals.ttc = 100€, pas 200€', async () => {
    const res = await reportsSalesGet(new Request(
      `https://x.test/api/reports/sales?from=${today}&to=${today}&store_id=${storeId}`,
    ));
    expect(res.status).toBe(200);
    const body = await res.json() as { totals: { ttc: number } };
    expect(body.totals.ttc).toBe(100);
  });

  it('Ma journée / Z (computeDayReport) : totals.ca_ttc = 100€, pas 200€', async () => {
    const report = await computeDayReport({
      organizationId, storeId, businessDate: today, kind: 'X', printedAt: new Date().toISOString(),
    });
    expect(report.totals.ca_ttc).toBe(100);
  });
});

describe.skipIf(!hasDb)('retour PARTIEL d\'une vente passée : le trou réel (corrigé)', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;
  const today = new Date().toISOString().slice(0, 10);
  const weekAgo = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test CA Avoir Partiel ${randomUUID()}`],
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
      [organizationId, `cncdp-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };

    // D1, une semaine avant aujourd'hui : vente validée de 2 articles, 50€ chacun.
    const sale = await query<{ id: string }>(
      `INSERT INTO sales (organization_id, store_id, register_id, user_id, status,
         validated_at, total_ttc, total_ht, total_tva, receipt_number)
       VALUES ($1, $2, $3, $4, 'validated', now() - interval '7 days', 100, 83.33, 16.67, 'R-CNCDP-0001') RETURNING id`,
      [organizationId, storeId, registerId, userId],
    );
    const saleId = sale.rows[0]!.id;
    await query(
      `INSERT INTO sale_lines
         (organization_id, sale_id, line_index, label, unit_price_ttc, quantity,
          tax_rate, tax_rate_code, line_ht, line_tva, line_ttc)
       VALUES ($1, $2, 0, 'Article A', 50, 1, 20, 'TVA20', 41.67, 8.33, 50),
              ($1, $2, 1, 'Article B', 50, 1, 20, 'TVA20', 41.67, 8.33, 50)`,
      [organizationId, saleId],
    );
    await query(
      `INSERT INTO payments (organization_id, sale_id, method, amount) VALUES ($1, $2, 'card', 100)`,
      [organizationId, saleId],
    );

    // Aujourd'hui : retour PARTIEL (un seul des deux articles), avoir émis.
    // La vente d'origine reste 'validated' (pas un retour total) : son
    // montant COMPLET (100€) continue de compter dans les sommes filtrées
    // sur status='validated' — seule la déduction de cet avoir ramène le
    // bon total (50€) sur une période qui englobe D1 ET aujourd'hui.
    await ReturnService.createCreditNote({
      organizationId, userId, saleId,
      lines: [{ line_index: 0, quantity: 1 }],
      reason: 'Article abîmé, retour différé', refundMethod: 'credit_note',
    });
  });

  afterAll(async () => { await pool.end(); });

  it('bouton œil (/api/ca/summary), période D1..aujourd\'hui : 50€, pas 100€', async () => {
    const res = await caSummaryGet(new Request(
      `https://x.test/api/ca/summary?store_id=${storeId}&from=${weekAgo}&to=${today}`,
    ));
    expect(res.status).toBe(200);
    const body = await res.json() as { ca_ttc: number };
    expect(body.ca_ttc).toBe(50);
  });

  it('app CA (/api/analytics/dashboard), période D1..aujourd\'hui : summary.current.ca_ttc = 50€, pas 100€', async () => {
    const res = await dashboardGet(new Request(
      `https://x.test/api/analytics/dashboard?from=${weekAgo}&to=${today}&store_id=${storeId}`,
    ));
    expect(res.status).toBe(200);
    const body = await res.json() as { summary: { current: { ca_ttc: number } } };
    expect(body.summary.current.ca_ttc).toBe(50);
  });

  it('BO (/api/reports/sales), période D1..aujourd\'hui : totals.ttc = 50€, pas 100€', async () => {
    const res = await reportsSalesGet(new Request(
      `https://x.test/api/reports/sales?from=${weekAgo}&to=${today}&store_id=${storeId}`,
    ));
    expect(res.status).toBe(200);
    const body = await res.json() as { totals: { ttc: number } };
    expect(body.totals.ttc).toBe(50);
  });

  it('Ma journée / Z (computeDayReport) du jour du retour : totals.ca_ttc = −50€ (aucune vente ce jour, l\'avoir seul)', async () => {
    const report = await computeDayReport({
      organizationId, storeId, businessDate: today, kind: 'X', printedAt: new Date().toISOString(),
    });
    expect(report.totals.ca_ttc).toBe(-50);
  });
});
