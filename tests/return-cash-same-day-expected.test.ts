import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';
import { CashSessionService } from '@/lib/services/cash-session-service';
import { ReturnService } from '@/lib/services/return-service';
import { computeDayReport } from '@/lib/services/day-report';
import { computeClosurePreview } from '@/lib/services/closure-preview';

/**
 * Bug remonté en production : un retour TOTAL réglé en espèces LE JOUR MÊME
 * que la vente (bouton « Retour produit » → avoir → remboursement espèces)
 * faisait retomber « Espèces attendues » SOUS le fond de caisse, exactement
 * du montant remboursé — alors qu'un retour total le jour même (argent
 * entré, puis ressorti) doit ramener exactement au fond de caisse, rien n'a
 * changé.
 *
 * Cause : ReturnService.createCreditNote écrivait TOUJOURS un mouvement de
 * caisse 'out' pour un remboursement espèces, quel que soit le jour de la
 * vente d'origine. Pour un retour TOTAL (la vente passe en
 * 'cancelled_by_credit_note', donc déjà exclue de la somme des ventes
 * espèces du jour — computeClosurePreview/computeDayReport/ClosingService
 * ne comptent que les ventes 'validated'), cette sortie était une SECONDE
 * soustraction. Même bug, même cause et même correction que
 * SaleCancelService (voir sale-cancel-cash-expected.test.ts) : pour un
 * retour TOTAL en espèces LE JOUR MÊME, aucune sortie de caisse n'est
 * écrite, l'exclusion suffit à elle seule. Pour un retour PARTIEL (la vente
 * reste 'validated', jamais exclue — voir day-report-refunds-and-modes
 * .test.ts) ou un retour d'une vente d'un AUTRE jour, la sortie reste
 * nécessaire et inchangée.
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

describe.skipIf(!hasDb)('ReturnService — « Espèces attendues » après un retour TOTAL espèces', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let storeId2: string;
  let registerId2: string;
  let userId: string;
  const today = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Return Cash Same Day ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    storeId = store.rows[0]!.id;
    const store2 = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'B', 'Boutique B') RETURNING id`,
      [organizationId],
    );
    storeId2 = store2.rows[0]!.id;
    const register = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1,$2,'R1','Caisse') RETURNING id`,
      [organizationId, storeId],
    );
    registerId = register.rows[0]!.id;
    const register2 = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1,$2,'R1','Caisse') RETURNING id`,
      [organizationId, storeId2],
    );
    registerId2 = register2.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `rcsd-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
  });

  afterAll(async () => { await pool.end(); });

  async function insertCashSale(amount: number, validatedAt: string, store: string, register: string): Promise<string> {
    const sale = await query<{ id: string }>(
      `INSERT INTO sales
         (organization_id, store_id, register_id, user_id, status, validated_at,
          total_ht, total_tva, total_ttc, receipt_number)
       VALUES ($1,$2,$3,$4,'validated',$5,$6,$7,$8,$9) RETURNING id`,
      [
        organizationId, store, register, userId, validatedAt,
        round2(amount / 1.2), round2(amount - amount / 1.2), amount,
        `T-TEST-${randomUUID().slice(0, 8)}`,
      ],
    );
    const saleId = sale.rows[0]!.id;
    await query(
      `INSERT INTO sale_lines
         (organization_id, sale_id, line_index, label, unit_price_ttc, quantity,
          tax_rate, tax_rate_code, line_ht, line_tva, line_ttc)
       VALUES ($1,$2,0,'Bouquet',$3,1,20,'TVA20',$4,$5,$3)`,
      [organizationId, saleId, amount, round2(amount / 1.2), round2(amount - amount / 1.2)],
    );
    await query(
      `INSERT INTO payments (organization_id, sale_id, method, amount, user_id)
       VALUES ($1,$2,'cash',$3,$4)`,
      [organizationId, saleId, amount, userId],
    );
    return saleId;
  }

  function round2(n: number): number {
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  it('retour TOTAL en espèces LE JOUR MÊME : aucun mouvement de caisse créé, "Espèces attendues" = fond de caisse exact (ticket Z ET écran de comptage)', async () => {
    const session = await CashSessionService.open({
      organizationId, storeId, registerId, userId, openingFloat: 200,
    });
    const saleId = await insertCashSale(75, new Date().toISOString(), storeId, registerId);

    const result = await ReturnService.createCreditNote({
      organizationId, userId, saleId,
      lines: [{ line_index: 0, quantity: 1 }],
      reason: 'Article abîmé', refundMethod: 'cash',
    });
    expect(result.is_full_return).toBe(true);

    const movements = await query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM cash_movements
        WHERE cash_session_id = $1 AND reason LIKE 'Remboursement espèces%'`,
      [session.id],
    );
    expect(Number(movements.rows[0]!.count)).toBe(0);

    const report = await computeDayReport({
      organizationId, storeId, businessDate: today, kind: 'X', printedAt: new Date().toISOString(),
    });
    expect(report.cash.total_espece_fermeture).toBe(200);

    // L'écran de comptage en direct (avant scellement) doit afficher EXACTEMENT
    // le même montant que le ticket Z — sinon la caissière voit un chiffre au
    // comptage et un autre une fois la journée scellée.
    const preview = await computeClosurePreview(storeId, today);
    expect(preview.cash_breakdown.expected).toBe(200);

    await CashSessionService.close({ organizationId, sessionId: session.id, userId, countedCash: 200 });
  });

  it('retour TOTAL en espèces d\'une vente D\'UN AUTRE JOUR : la sortie de caisse reste nécessaire (remboursement physique aujourd\'hui)', async () => {
    const session = await CashSessionService.open({
      organizationId, storeId: storeId2, registerId: registerId2, userId, openingFloat: 200,
    });
    const yesterday = new Date(Date.now() - 86400000).toISOString();
    const saleId = await insertCashSale(50, yesterday, storeId2, registerId2);

    const result = await ReturnService.createCreditNote({
      organizationId, userId, saleId,
      lines: [{ line_index: 0, quantity: 1 }],
      reason: 'Article abîmé, retour différé', refundMethod: 'cash',
    });
    expect(result.is_full_return).toBe(true);

    const movements = await query<{ count: string; total: string }>(
      `SELECT COUNT(*)::text AS count, COALESCE(SUM(amount),0)::text AS total FROM cash_movements
        WHERE cash_session_id = $1 AND movement_type = 'out' AND reason LIKE 'Remboursement espèces%'`,
      [session.id],
    );
    expect(Number(movements.rows[0]!.count)).toBe(1);
    expect(Number(movements.rows[0]!.total)).toBe(50);

    const report = await computeDayReport({
      organizationId, storeId: storeId2, businessDate: today, kind: 'X', printedAt: new Date().toISOString(),
    });
    // Le remboursement sort bien du fond de caisse AUJOURD'HUI : 200 - 50 = 150.
    expect(report.cash.total_espece_fermeture).toBe(150);

    await CashSessionService.close({ organizationId, sessionId: session.id, userId, countedCash: 150 });
  });
});
