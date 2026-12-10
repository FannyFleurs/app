// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';
import { createRemoteCheckoutSale } from '@/lib/services/remote-checkout';

/**
 * Encaissement à distance (back-office) : acompte/solde d'une prestation
 * (ex. fleurissement mariage) réglé par virement, SANS se connecter à la
 * caisse de la boutique concernée — demandé explicitement SANS fiche client
 * (mariages anonymes) et SANS dette posée à l'avance (un acompte peut être
 * validé jusqu'à 2 ans avant l'événement : poser la dette dès la réservation
 * aurait signifié des mois de solde négatif).
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

describe.skipIf(!hasDb)('createRemoteCheckoutSale', () => {
  let organizationId: string;
  let storeId: string;
  let taxRateCode: string;
  let userId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Remote Checkout ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    storeId = store.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeuse', 'owner') RETURNING id`,
      [organizationId, `rco-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    const tax = await query<{ id: string }>(
      `INSERT INTO tax_rates (organization_id, code, label, rate, is_default, is_active)
       VALUES ($1, 'TVA20', '20%', 20, TRUE, TRUE) RETURNING id`,
      [organizationId],
    );
    void tax;
    taxRateCode = 'TVA20';
  });

  afterAll(async () => { await pool.end(); });

  it('crée une vente scellée, SANS client, sur la caisse virtuelle de la boutique — aucune session physique requise', async () => {
    // Aucune session de caisse PHYSIQUE ouverte pour cette boutique : si
    // l'encaissement en dépendait, il échouerait ici.
    const openSessions = await query(
      `SELECT 1 FROM cash_sessions WHERE store_id = $1 AND status = 'open'`,
      [storeId],
    );
    expect(openSessions.rowCount).toBe(0);

    const out = await createRemoteCheckoutSale({
      organizationId, userId, storeId,
      label: 'Acompte mariage Dupont', amountTtc: 500,
      taxRateCode, method: 'transfer', reference: 'VIR-20261210-01',
    });
    expect(out.receiptNumber).toBeTruthy();

    const sale = await query<{
      status: string; customer_id: string | null; total_ttc: string; store_id: string;
    }>(`SELECT status, customer_id, total_ttc::text, store_id FROM sales WHERE id = $1`, [out.saleId]);
    expect(sale.rows[0]).toMatchObject({ status: 'validated', customer_id: null, total_ttc: '500.0000', store_id: storeId });

    const lines = await query<{ label: string; product_id: string | null; line_ttc: string }>(
      `SELECT label, product_id, line_ttc::text FROM sale_lines WHERE sale_id = $1`,
      [out.saleId],
    );
    expect(lines.rows).toMatchObject([{ label: 'Acompte mariage Dupont', product_id: null, line_ttc: '500.0000' }]);

    const payments = await query<{ method: string; amount: string; reference: string | null }>(
      `SELECT method, amount::text, reference FROM payments WHERE sale_id = $1`,
      [out.saleId],
    );
    expect(payments.rows).toMatchObject([{ method: 'transfer', amount: '500.0000', reference: 'VIR-20261210-01' }]);

    // La vente est bien rattachée à une caisse VIRTUELLE (pas un poste physique).
    const register = await query<{ is_virtual: boolean; store_id: string }>(
      `SELECT r.is_virtual, r.store_id FROM sales s JOIN registers r ON r.id = s.register_id WHERE s.id = $1`,
      [out.saleId],
    );
    expect(register.rows[0]).toMatchObject({ is_virtual: true, store_id: storeId });
  });

  it('deux encaissements à distance pour la même boutique réutilisent la MÊME caisse virtuelle (idempotent)', async () => {
    const store2 = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'B', 'Boutique B') RETURNING id`,
      [organizationId],
    );
    const storeId2 = store2.rows[0]!.id;

    const out1 = await createRemoteCheckoutSale({
      organizationId, userId, storeId: storeId2,
      label: 'Acompte mariage Martin', amountTtc: 300, taxRateCode, method: 'transfer',
    });
    const out2 = await createRemoteCheckoutSale({
      organizationId, userId, storeId: storeId2,
      label: 'Solde mariage Martin', amountTtc: 700, taxRateCode, method: 'transfer',
    });

    const registers = await query<{ register_id: string }>(
      `SELECT register_id FROM sales WHERE id = ANY($1::uuid[])`,
      [[out1.saleId, out2.saleId]],
    );
    expect(registers.rows[0]!.register_id).toBe(registers.rows[1]!.register_id);

    const virtualRegisters = await query(
      `SELECT COUNT(*)::int AS n FROM registers WHERE store_id = $1 AND is_virtual = TRUE`,
      [storeId2],
    );
    expect(virtualRegisters.rows[0]!.n).toBe(1);
  });

  it('refuse un montant invalide ou un libellé vide, sans rien écrire', async () => {
    const before = await query(`SELECT COUNT(*)::int AS n FROM sales WHERE store_id = $1`, [storeId]);

    await expect(createRemoteCheckoutSale({
      organizationId, userId, storeId, label: '  ', amountTtc: 100, taxRateCode, method: 'transfer',
    })).rejects.toThrow('LABEL_REQUIRED');

    await expect(createRemoteCheckoutSale({
      organizationId, userId, storeId, label: 'Acompte', amountTtc: 0, taxRateCode, method: 'transfer',
    })).rejects.toThrow('AMOUNT_INVALID');

    await expect(createRemoteCheckoutSale({
      organizationId, userId, storeId, label: 'Acompte', amountTtc: -50, taxRateCode, method: 'transfer',
    })).rejects.toThrow('AMOUNT_INVALID');

    await expect(createRemoteCheckoutSale({
      organizationId, userId, storeId, label: 'Acompte', amountTtc: 100, taxRateCode: 'INEXISTANT', method: 'transfer',
    })).rejects.toThrow('TAX_RATE_NOT_FOUND');

    const after = await query(`SELECT COUNT(*)::int AS n FROM sales WHERE store_id = $1`, [storeId]);
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
  });
});
