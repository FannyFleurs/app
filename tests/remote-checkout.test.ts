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
 * La TVA n'est plus choisie directement : on choisit une CATÉGORIE (plus
 * naturel pour une caissière que de connaître les codes de taux), qui fixe
 * la TVA via son taux par défaut — sinon celui de la boutique, sinon celui
 * de l'organisation (même priorité que order-intake.ts).
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

describe.skipIf(!hasDb)('createRemoteCheckoutSale', () => {
  let organizationId: string;
  let storeId: string;
  let userId: string;
  let tva20Id: string;
  let tva10Id: string;
  let categoryNoTax: string; // sans TVA par défaut propre
  let categoryTva10: string; // TVA par défaut propre = 10 %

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
    const tva20 = await query<{ id: string }>(
      `INSERT INTO tax_rates (organization_id, code, label, rate, is_default, is_active)
       VALUES ($1, 'TVA20', '20%', 20, TRUE, TRUE) RETURNING id`,
      [organizationId],
    );
    tva20Id = tva20.rows[0]!.id;
    const tva10 = await query<{ id: string }>(
      `INSERT INTO tax_rates (organization_id, code, label, rate, is_default, is_active)
       VALUES ($1, 'TVA10', '10%', 10, FALSE, TRUE) RETURNING id`,
      [organizationId],
    );
    tva10Id = tva10.rows[0]!.id;

    const catNoTax = await query<{ id: string }>(
      `INSERT INTO product_categories (organization_id, name) VALUES ($1, 'Prestations') RETURNING id`,
      [organizationId],
    );
    categoryNoTax = catNoTax.rows[0]!.id;
    const catTva10 = await query<{ id: string }>(
      `INSERT INTO product_categories (organization_id, name, default_tax_rate_id) VALUES ($1, 'Fleurs coupées', $2) RETURNING id`,
      [organizationId, tva10Id],
    );
    categoryTva10 = catTva10.rows[0]!.id;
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
      categoryId: categoryTva10, method: 'transfer', reference: 'VIR-20261210-01',
    });
    expect(out.receiptNumber).toBeTruthy();

    const sale = await query<{
      status: string; customer_id: string | null; total_ttc: string; store_id: string;
    }>(`SELECT status, customer_id, total_ttc::text, store_id FROM sales WHERE id = $1`, [out.saleId]);
    expect(sale.rows[0]).toMatchObject({ status: 'validated', customer_id: null, total_ttc: '500.0000', store_id: storeId });

    const lines = await query<{ label: string; product_id: string | null; line_ttc: string; tax_rate: string; category_id: string }>(
      `SELECT label, product_id, line_ttc::text, tax_rate::text, category_id FROM sale_lines WHERE sale_id = $1`,
      [out.saleId],
    );
    expect(lines.rows).toMatchObject([{
      label: 'Acompte mariage Dupont', product_id: null, line_ttc: '500.0000',
      tax_rate: '10.000', category_id: categoryTva10,
    }]);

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

  it('une catégorie SANS taux par défaut propre retombe sur le taux par défaut de l\'ORGANISATION (20 %, aucun réglage boutique)', async () => {
    const out = await createRemoteCheckoutSale({
      organizationId, userId, storeId,
      label: 'Solde mariage Petit', amountTtc: 120, categoryId: categoryNoTax, method: 'transfer',
    });
    const line = await query<{ tax_rate: string }>(
      `SELECT tax_rate::text FROM sale_lines WHERE sale_id = $1`, [out.saleId],
    );
    expect(line.rows[0]!.tax_rate).toBe('20.000');
  });

  it('une catégorie SANS taux par défaut propre retombe sur le taux par défaut DE LA BOUTIQUE quand il est réglé', async () => {
    const store2 = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'C', 'Boutique C') RETURNING id`,
      [organizationId],
    );
    const storeId2 = store2.rows[0]!.id;
    await query(
      `INSERT INTO settings (organization_id, key, value) VALUES ($1, $2, $3::jsonb)`,
      [organizationId, `tax:${storeId2}`, JSON.stringify({ default_code: 'TVA10' })],
    );

    const out = await createRemoteCheckoutSale({
      organizationId, userId, storeId: storeId2,
      label: 'Acompte mariage Léger', amountTtc: 200, categoryId: categoryNoTax, method: 'transfer',
    });
    const line = await query<{ tax_rate: string }>(
      `SELECT tax_rate::text FROM sale_lines WHERE sale_id = $1`, [out.saleId],
    );
    expect(line.rows[0]!.tax_rate).toBe('10.000');
  });

  it('deux encaissements à distance pour la même boutique réutilisent la MÊME caisse virtuelle (idempotent)', async () => {
    const store2 = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'B', 'Boutique B') RETURNING id`,
      [organizationId],
    );
    const storeId2 = store2.rows[0]!.id;

    const out1 = await createRemoteCheckoutSale({
      organizationId, userId, storeId: storeId2,
      label: 'Acompte mariage Martin', amountTtc: 300, categoryId: categoryTva10, method: 'transfer',
    });
    const out2 = await createRemoteCheckoutSale({
      organizationId, userId, storeId: storeId2,
      label: 'Solde mariage Martin', amountTtc: 700, categoryId: categoryTva10, method: 'transfer',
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

  it('refuse un montant invalide, un libellé vide ou une catégorie inconnue, sans rien écrire', async () => {
    const before = await query(`SELECT COUNT(*)::int AS n FROM sales WHERE store_id = $1`, [storeId]);

    await expect(createRemoteCheckoutSale({
      organizationId, userId, storeId, label: '  ', amountTtc: 100, categoryId: categoryTva10, method: 'transfer',
    })).rejects.toThrow('LABEL_REQUIRED');

    await expect(createRemoteCheckoutSale({
      organizationId, userId, storeId, label: 'Acompte', amountTtc: 0, categoryId: categoryTva10, method: 'transfer',
    })).rejects.toThrow('AMOUNT_INVALID');

    await expect(createRemoteCheckoutSale({
      organizationId, userId, storeId, label: 'Acompte', amountTtc: -50, categoryId: categoryTva10, method: 'transfer',
    })).rejects.toThrow('AMOUNT_INVALID');

    await expect(createRemoteCheckoutSale({
      organizationId, userId, storeId, label: 'Acompte', amountTtc: 100, categoryId: randomUUID(), method: 'transfer',
    })).rejects.toThrow('CATEGORY_NOT_FOUND');

    const after = await query(`SELECT COUNT(*)::int AS n FROM sales WHERE store_id = $1`, [storeId]);
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
  });

  it('refuse une catégorie d\'une AUTRE organisation (jamais de fuite inter-organisation)', async () => {
    const otherOrg = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Remote Checkout Autre Org ${randomUUID()}`],
    );
    const otherCat = await query<{ id: string }>(
      `INSERT INTO product_categories (organization_id, name) VALUES ($1, 'Catégorie autre org') RETURNING id`,
      [otherOrg.rows[0]!.id],
    );
    await expect(createRemoteCheckoutSale({
      organizationId, userId, storeId, label: 'Acompte', amountTtc: 100, categoryId: otherCat.rows[0]!.id, method: 'transfer',
    })).rejects.toThrow('CATEGORY_NOT_FOUND');
  });
});
