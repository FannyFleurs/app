// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';
import { InvoiceService } from '@/lib/services/invoice-service';

/**
 * Retour utilisateur : le bouton « Générer les factures mensuelles » (trop
 * présent sur mobile, voir tests/billing-monthly-button-hidden-mobile.test.ts)
 * a été cliqué par erreur, générant 3 factures de période à tort, non
 * réglées. Aucun moyen d'annuler une facture n'existait — ajouté ici
 * (InvoiceService.cancelPeriodInvoice) : passe la facture en « cancelled »
 * (jamais supprimée — la numérotation séquentielle reste intacte,
 * fn_protect_validated_invoice l'exige), trace un événement fiscal
 * INVOICE_CANCELLED (type déjà prévu dans FISCAL_EVENT_TYPES mais jamais
 * câblé), et libère les tickets regroupés (account_invoice_id → NULL)
 * pour qu'ils redeviennent facturables correctement.
 */
const hasDb = !!process.env.DATABASE_URL;

describe.skipIf(!hasDb)('InvoiceService.cancelPeriodInvoice', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;
  let customerId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Cancel Invoice ${randomUUID()}`],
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
      [organizationId, `cancel-inv-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    await query(
      `INSERT INTO tax_rates (organization_id, code, label, rate, is_default)
       VALUES ($1, 'TVA20', '20%', 20, TRUE)`,
      [organizationId],
    );
    const customer = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, company_name) VALUES ($1, 'OGF Services test') RETURNING id`,
      [organizationId],
    );
    customerId = customer.rows[0]!.id;
  });

  afterAll(async () => { await pool.end(); });

  async function makeDeferredSale(amount = 100): Promise<string> {
    const ht = Number((amount / 1.2).toFixed(2));
    const tva = Number((amount - ht).toFixed(2));
    const sale = await query<{ id: string }>(
      `INSERT INTO sales (organization_id, store_id, register_id, user_id, customer_id, status,
         total_ht, total_tva, total_ttc, tva_breakdown, validated_at, receipt_number)
       VALUES ($1,$2,$3,$4,$5,'validated', $6, $7, $8, $9, now(), $10) RETURNING id`,
      [
        organizationId, storeId, registerId, userId, customerId,
        ht, tva, amount,
        JSON.stringify([{ rate: 20, base_ht: ht, tva, ttc: amount }]),
        `R-${randomUUID().slice(0, 8)}`,
      ],
    );
    const saleId = sale.rows[0]!.id;
    await query(
      `INSERT INTO sale_lines (organization_id, sale_id, line_index, label, unit_price_ttc, quantity,
         discount_amount, tax_rate, tax_rate_code, line_ht, line_tva, line_ttc)
       VALUES ($1,$2,0,'Composition florale',$3,1,0,20,'TVA20',$4,$5,$3)`,
      [organizationId, saleId, amount, ht, tva],
    );
    await query(
      `INSERT INTO payments (organization_id, sale_id, method, amount) VALUES ($1,$2,'deferred',$3)`,
      [organizationId, saleId, amount],
    );
    return saleId;
  }

  it('annule une facture de période générée par erreur : statut cancelled, ticket redevient facturable', async () => {
    const saleId = await makeDeferredSale(100);
    const inv = await InvoiceService.createFromAccountSales({ organizationId, userId, customerId, saleIds: [saleId] });

    const before = await query<{ status: string; account_invoice_id: string | null }>(
      `SELECT (SELECT status FROM invoices WHERE id = $1) AS status,
              (SELECT account_invoice_id FROM sales WHERE id = $2) AS account_invoice_id`,
      [inv.invoice_id, saleId],
    );
    expect(before.rows[0]!.status).toBe('sent');
    expect(before.rows[0]!.account_invoice_id).toBe(inv.invoice_id);

    const out = await InvoiceService.cancelPeriodInvoice({
      organizationId, userId, invoiceId: inv.invoice_id, reason: 'Générée par erreur (test)',
    });
    expect(out.released_sale_count).toBe(1);

    const after = await query<{ status: string; account_invoice_id: string | null }>(
      `SELECT (SELECT status FROM invoices WHERE id = $1) AS status,
              (SELECT account_invoice_id FROM sales WHERE id = $2) AS account_invoice_id`,
      [inv.invoice_id, saleId],
    );
    expect(after.rows[0]!.status).toBe('cancelled');
    expect(after.rows[0]!.account_invoice_id).toBeNull();

    // Le ticket redevient réellement regroupable (plus bloqué par account_invoice_id).
    const reinvoiced = await InvoiceService.createFromAccountSales({
      organizationId, userId, customerId, saleIds: [saleId],
    });
    expect(reinvoiced.total_ttc).toBe(100);
  });

  it('trace un événement fiscal INVOICE_CANCELLED sans toucher invoices.fiscal_hash (immutabilité)', async () => {
    const saleId = await makeDeferredSale(50);
    const inv = await InvoiceService.createFromAccountSales({ organizationId, userId, customerId, saleIds: [saleId] });
    const hashBefore = (await query<{ fiscal_hash: string }>(
      `SELECT fiscal_hash FROM invoices WHERE id = $1`, [inv.invoice_id],
    )).rows[0]!.fiscal_hash;
    expect(hashBefore).toBeTruthy();

    await InvoiceService.cancelPeriodInvoice({
      organizationId, userId, invoiceId: inv.invoice_id, reason: 'Test traçabilité',
    });

    const row = await query<{ fiscal_hash: string }>(
      `SELECT fiscal_hash FROM invoices WHERE id = $1`, [inv.invoice_id],
    );
    expect(row.rows[0]!.fiscal_hash).toBe(hashBefore); // inchangé

    const event = await query<{ event_type: string; payload: { reason?: string } }>(
      `SELECT event_type, payload FROM fiscal_events
        WHERE organization_id = $1 AND entity_type = 'invoice' AND entity_id = $2 AND event_type = 'INVOICE_CANCELLED'`,
      [organizationId, inv.invoice_id],
    );
    expect(event.rowCount).toBe(1);
    expect(event.rows[0]!.payload.reason).toBe('Test traçabilité');
  });

  it('refuse une facture déjà annulée', async () => {
    const saleId = await makeDeferredSale(30);
    const inv = await InvoiceService.createFromAccountSales({ organizationId, userId, customerId, saleIds: [saleId] });
    await InvoiceService.cancelPeriodInvoice({ organizationId, userId, invoiceId: inv.invoice_id, reason: 'x' });

    await expect(
      InvoiceService.cancelPeriodInvoice({ organizationId, userId, invoiceId: inv.invoice_id, reason: 'y' }),
    ).rejects.toThrow('INVOICE_ALREADY_CANCELLED');
  });

  it('refuse une facture déjà réglée (paid)', async () => {
    const saleId = await makeDeferredSale(40);
    const inv = await InvoiceService.createFromAccountSales({ organizationId, userId, customerId, saleIds: [saleId] });
    await query(`UPDATE invoices SET status = 'paid' WHERE id = $1`, [inv.invoice_id]);

    await expect(
      InvoiceService.cancelPeriodInvoice({ organizationId, userId, invoiceId: inv.invoice_id, reason: 'x' }),
    ).rejects.toThrow('INVOICE_ALREADY_SETTLED');
  });

  it("refuse une facture MONO-vente (créée depuis createFromSale, pas une facture de période)", async () => {
    const saleId = await makeDeferredSale(60);
    const inv = await InvoiceService.createFromSale({ organizationId, userId, saleId, customerId });

    await expect(
      InvoiceService.cancelPeriodInvoice({ organizationId, userId, invoiceId: inv.invoice_id, reason: 'x' }),
    ).rejects.toThrow('NOT_A_PERIOD_INVOICE');
  });

  it('exige un motif', async () => {
    const saleId = await makeDeferredSale(20);
    const inv = await InvoiceService.createFromAccountSales({ organizationId, userId, customerId, saleIds: [saleId] });

    await expect(
      InvoiceService.cancelPeriodInvoice({ organizationId, userId, invoiceId: inv.invoice_id, reason: '  ' }),
    ).rejects.toThrow('REASON_REQUIRED');
  });
});
