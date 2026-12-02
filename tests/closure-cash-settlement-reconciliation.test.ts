// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';
import { SaleService } from '@/lib/services/sale-service';
import { CashSessionService } from '@/lib/services/cash-session-service';
import { InvoiceService } from '@/lib/services/invoice-service';
import { ClosingService } from '@/lib/services/closing-service';
import { computeClosurePreview } from '@/lib/services/closure-preview';
import { computeDayReport } from '@/lib/services/day-report';

/**
 * Bug remonté en production : à la clôture, la réconciliation des paiements
 * et le récapitulatif de validation affichaient un montant « espèces » qui
 * n'incluait PAS les comptes clients soldés en espèces (seulement les
 * ventes), alors que le comptage (partie droite, correct) les inclut déjà
 * via cash_in. Idem pour le « Prélèvement » : il n'affichait que le dépôt
 * RÉELLEMENT enregistré, jamais l'estimation que le ticket Z calcule déjà
 * pour les boutiques à fond de caisse fixe sans prélèvement explicite ce
 * jour-là — écran et ticket pouvaient donc diverger.
 *
 * Ce test reproduit le scénario exact signalé : boutique à fond de caisse
 * FIXE, une vente espèces + un compte client soldé en espèces, PAS de
 * prélèvement manuel enregistré ce jour — et vérifie que l'écran de clôture
 * (cash_breakdown) et le ticket Z (day-report.ts) s'accordent.
 */
const hasDb = !!process.env.DATABASE_URL;

describe.skipIf(!hasDb)('Clôture — espèces + comptes soldés en espèces (écran ET ticket)', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;
  let productId: string;
  const DAY = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Closure Cash Settlement ${randomUUID()}`],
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
      [organizationId, `ccs-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    const taxRate = await query<{ id: string }>(
      `INSERT INTO tax_rates (organization_id, code, label, rate) VALUES ($1, 'STD', '20%', 20) RETURNING id`,
      [organizationId],
    );
    const product = await query<{ id: string }>(
      `INSERT INTO products (organization_id, name, unit, tax_rate_id, sale_price_ttc)
       VALUES ($1, 'Bouquet test', 'unité', $2, 50) RETURNING id`,
      [organizationId, taxRate.rows[0]!.id],
    );
    productId = product.rows[0]!.id;

    await query(
      `INSERT INTO settings (organization_id, key, value) VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (organization_id, key) DO UPDATE SET value = EXCLUDED.value`,
      [organizationId, `opening_float:${storeId}`, JSON.stringify({ mode: 'fixed', amount: 100 })],
    );
  });

  afterAll(async () => { await pool.end(); });

  it("espèces encaissées (60) + compte client soldé en espèces (30) = 90, sans prélèvement manuel", async () => {
    await CashSessionService.open({ organizationId, storeId, registerId, userId, openingFloat: 100 });

    const draft = await SaleService.createDraft({ organizationId, storeId, registerId, userId });
    await SaleService.setLines(draft.id, organizationId, [{
      product_id: productId, label: 'Bouquet test', unit_price_ttc: 60, quantity: 1,
      tax_rate: 20, tax_rate_code: 'STD',
    }]);
    await SaleService.validate({
      saleId: draft.id, organizationId, userId,
      payments: [{ method: 'cash', amount: 60, label: 'Espèces' }],
    });

    const customer = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, first_name, last_name, account_balance)
       VALUES ($1,'Compte','Soldé', -30) RETURNING id`,
      [organizationId],
    );
    await InvoiceService.settleAccount({
      organizationId, userId, customerId: customer.rows[0]!.id, amount: 30, method: 'cash', storeId,
    });

    // 1. cash_breakdown : cash_sales (ventes seules) et cash_in (tout l'« in »,
    // y compris ce règlement) doivent rester distincts, mais leur somme donne
    // bien le total espèces réellement encaissé (sans le fond de caisse).
    const preview = await computeClosurePreview(storeId, DAY);
    expect(preview.cash_breakdown.cash_sales).toBe(60);
    expect(preview.cash_breakdown.cash_in).toBe(30);
    expect(preview.cash_breakdown.cash_sales + preview.cash_breakdown.cash_in).toBe(90);

    // 2. `payments` (utilisé par la réconciliation « Système ») exclut
    // toujours les règlements espèces par construction (évite le double
    // comptage avec cash_in) : p.total reste 60, c'est l'UI qui doit
    // recomposer p.total + cash_in pour l'affichage.
    const cashPayment = preview.payments.find((p) => p.method === 'cash');
    expect(cashPayment?.total).toBe(60);

    // 3. Fond fixe (100), aucun prélèvement manuel enregistré ce jour :
    // remise_banque doit être l'estimation implicite — tout ce qui dépasse
    // le fond fixe (190 - 100 = 90) — et surtout doit être calculée
    // EXACTEMENT comme le ticket Z.
    expect(preview.cash_breakdown.bank_deposits).toBe(0);
    const expectedCash = 100 /* fond */ + 60 /* ventes */ + 30 /* réglé */ - 0 /* sorties */;
    expect(preview.cash_breakdown.expected).toBe(expectedCash); // 190
    expect(preview.cash_breakdown.remise_banque).toBe(90);

    await ClosingService.sealDaily({ organizationId, storeId, userId, businessDate: DAY });

    const ticket = await computeDayReport({
      organizationId, storeId, businessDate: DAY, kind: 'Z', printedAt: new Date().toISOString(),
    });

    // 4. Écran et ticket s'accordent EXACTEMENT sur le prélèvement.
    expect(ticket.cash.remise_banque).toBe(preview.cash_breakdown.remise_banque);
  });

  it("fond fixe DÉPASSÉ (surplus réel), toujours sans prélèvement manuel : remise_banque estimée = surplus, identique au ticket", async () => {
    const store2 = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'B', 'Boutique B') RETURNING id`,
      [organizationId],
    );
    const storeId2 = store2.rows[0]!.id;
    const register2 = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1,$2,'R1','Caisse') RETURNING id`,
      [organizationId, storeId2],
    );
    const registerId2 = register2.rows[0]!.id;
    await query(
      `INSERT INTO settings (organization_id, key, value) VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (organization_id, key) DO UPDATE SET value = EXCLUDED.value`,
      [organizationId, `opening_float:${storeId2}`, JSON.stringify({ mode: 'fixed', amount: 100 })],
    );

    await CashSessionService.open({ organizationId, storeId: storeId2, registerId: registerId2, userId, openingFloat: 100 });

    const draft = await SaleService.createDraft({ organizationId, storeId: storeId2, registerId: registerId2, userId });
    await SaleService.setLines(draft.id, organizationId, [{
      product_id: productId, label: 'Bouquet test', unit_price_ttc: 120, quantity: 1,
      tax_rate: 20, tax_rate_code: 'STD',
    }]);
    await SaleService.validate({
      saleId: draft.id, organizationId, userId,
      payments: [{ method: 'cash', amount: 120, label: 'Espèces' }],
    });

    const customer = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, first_name, last_name, account_balance)
       VALUES ($1,'Compte','Soldé2', -50) RETURNING id`,
      [organizationId],
    );
    await InvoiceService.settleAccount({
      organizationId, userId, customerId: customer.rows[0]!.id, amount: 50, method: 'cash', storeId: storeId2,
    });

    const preview = await computeClosurePreview(storeId2, DAY);
    // Fond 100 + ventes 120 + réglé 50 = 270 attendu ; surplus = 170.
    expect(preview.cash_breakdown.expected).toBe(270);
    expect(preview.cash_breakdown.bank_deposits).toBe(0);
    expect(preview.cash_breakdown.remise_banque).toBe(170);

    await ClosingService.sealDaily({ organizationId, storeId: storeId2, userId, businessDate: DAY });
    const ticket = await computeDayReport({
      organizationId, storeId: storeId2, businessDate: DAY, kind: 'Z', printedAt: new Date().toISOString(),
    });
    expect(ticket.cash.remise_banque).toBe(170);
    expect(ticket.cash.remise_banque).toBe(preview.cash_breakdown.remise_banque);
  });
});
