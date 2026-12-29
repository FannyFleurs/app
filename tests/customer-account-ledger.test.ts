// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';
import { SaleService } from '@/lib/services/sale-service';
import { SaleCancelService } from '@/lib/services/sale-cancel-service';
import { ReturnService } from '@/lib/services/return-service';
import { CashSessionService } from '@/lib/services/cash-session-service';

/**
 * Journal des mouvements du solde « en compte » (migration 0109,
 * customer_account_movements) : jusqu'ici, account_balance n'était qu'une
 * valeur mutable sans trace du détail. Vérifie que CHAQUE point qui modifie
 * ce solde laisse une trace — vente mise en compte, annulation d'une telle
 * vente, retour réglé « en compte » (les 3 règlements de facture/compte
 * sont couverts ailleurs : invoice-settle-reconciliation.test.ts et
 * settle-account-reconciliation.test.ts).
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

describe.skipIf(!hasDb)('customer_account_movements — vente en compte, annulation, retour', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;
  let productId: string;
  let customerId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Account Ledger ${randomUUID()}`],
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
      [organizationId, `cal-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    const taxRate = await query<{ id: string }>(
      `INSERT INTO tax_rates (organization_id, code, label, rate) VALUES ($1, 'STD', '20%', 20) RETURNING id`,
      [organizationId],
    );
    const product = await query<{ id: string }>(
      `INSERT INTO products (organization_id, name, unit, tax_rate_id, sale_price_ttc)
       VALUES ($1, 'Bouquet test', 'unité', $2, 60) RETURNING id`,
      [organizationId, taxRate.rows[0]!.id],
    );
    productId = product.rows[0]!.id;
    const customer = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, first_name, last_name) VALUES ($1,'Nicole','Ledger') RETURNING id`,
      [organizationId],
    );
    customerId = customer.rows[0]!.id;
    await CashSessionService.open({ organizationId, storeId, registerId, userId, openingFloat: 100 });
  });

  afterAll(async () => { await pool.end(); });

  async function makeSale(): Promise<string> {
    const draft = await SaleService.createDraft({ organizationId, storeId, registerId, userId, customerId });
    await SaleService.setLines(draft.id, organizationId, [{
      product_id: productId, label: 'Bouquet test', unit_price_ttc: 60, quantity: 1,
      tax_rate: 20, tax_rate_code: 'STD',
    }]);
    return draft.id;
  }

  it('vente mise EN COMPTE : trace un mouvement sale_deferred négatif', async () => {
    const saleId = await makeSale();
    await SaleService.validate({
      saleId, organizationId, userId,
      payments: [{ method: 'deferred', amount: 60, label: 'En compte' }],
    });

    const mv = await query<{ movement_type: string; amount_delta: string; balance_after: string; sale_id: string }>(
      `SELECT movement_type, amount_delta::text, balance_after::text, sale_id FROM customer_account_movements
        WHERE customer_id = $1`,
      [customerId],
    );
    expect(mv.rows).toMatchObject([{ movement_type: 'sale_deferred', amount_delta: '-60.00', balance_after: '-60.00', sale_id: saleId }]);
  });

  it('annulation de cette vente : trace un mouvement sale_cancel qui efface la dette', async () => {
    const saleId = await makeSale();
    await SaleService.validate({
      saleId, organizationId, userId,
      payments: [{ method: 'deferred', amount: 60, label: 'En compte' }],
    });
    await SaleCancelService.cancelSale({ organizationId, userId, saleId, reason: 'Erreur de saisie' });

    const mv = await query<{ movement_type: string; amount_delta: string; balance_after: string }>(
      `SELECT movement_type, amount_delta::text, balance_after::text FROM customer_account_movements
        WHERE customer_id = $1 AND sale_id = $2 ORDER BY created_at`,
      [customerId, saleId],
    );
    expect(mv.rows).toMatchObject([
      { movement_type: 'sale_deferred', amount_delta: '-60.00' },
      { movement_type: 'sale_cancel', amount_delta: '60.00' },
    ]);
  });

  it('retour réglé EN COMPTE (crédit client) : trace un mouvement return', async () => {
    const saleId = await makeSale();
    await SaleService.validate({
      saleId, organizationId, userId,
      payments: [{ method: 'cash', amount: 60, label: 'Espèces' }],
    });

    await ReturnService.createCreditNote({
      organizationId, userId, saleId,
      lines: [{ line_index: 0, quantity: 1 }],
      reason: 'Article abîmé', refundMethod: 'on_account',
    });

    const mv = await query<{ movement_type: string; amount_delta: string; sale_id: string }>(
      `SELECT movement_type, amount_delta::text, sale_id FROM customer_account_movements
        WHERE customer_id = $1 AND movement_type = 'return'`,
      [customerId],
    );
    expect(mv.rows).toMatchObject([{ movement_type: 'return', amount_delta: '60.00', sale_id: saleId }]);
  });
});
