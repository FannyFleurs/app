// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';
import { createRemoteCheckoutSale } from '@/lib/services/remote-checkout';
import { computeDayReport } from '@/lib/services/day-report';

/**
 * Bug remonté en production : une vente sans produit (encaissement à
 * distance, commande web/OGF — sale_lines.product_id NULL, category_id posé
 * directement sur la ligne) remontait correctement dans le BO ("Rapport par
 * catégorie") et sur l'app CA, mais tombait dans « Sans catégorie » sur « Ma
 * journée » (donc aussi sur le Z imprimé/PDF, qui partagent computeDayReport)
 * — la requête n'y résolvait la catégorie que via products.category_id, sans
 * repli sur sale_lines.category_id comme ailleurs.
 *
 * Second bug trouvé en vérifiant le même fichier : `by_vendor` et `by_mode`
 * sommaient sales.total_ttc (le ticket entier, carte cadeau incluse) au lieu
 * de sale_lines.line_ttc filtré — contrairement à `totals.ca_ttc` et
 * `by_category`, qui excluent déjà correctement l'émission de carte cadeau
 * (voir tests/gift-card-ca-exclusion.test.ts). Une vente de carte cadeau
 * gonflait donc le CA par vendeur/par mode sur « Ma journée », en
 * contradiction avec le CA affiché partout ailleurs (BO, app CA, bouton œil).
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

describe.skipIf(!hasDb)('computeDayReport — ventilation par catégorie des lignes sans produit', () => {
  let organizationId: string;
  let storeId: string;
  let userId: string;
  let categoryMariageId: string;
  let businessDate: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Day Report Category ${randomUUID()}`],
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
      [organizationId, `drcat-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    await query(
      `INSERT INTO tax_rates (organization_id, code, label, rate, is_default, is_active)
       VALUES ($1, 'TVA20', '20%', 20, TRUE, TRUE)`,
      [organizationId],
    );
    const cat = await query<{ id: string }>(
      `INSERT INTO product_categories (organization_id, name) VALUES ($1, 'Mariage') RETURNING id`,
      [organizationId],
    );
    categoryMariageId = cat.rows[0]!.id;

    businessDate = new Date().toISOString().slice(0, 10);
  });

  afterAll(async () => { await pool.end(); });

  it("un encaissement à distance (sans produit) ventile sous sa catégorie, pas sous « Sans catégorie »", async () => {
    await createRemoteCheckoutSale({
      organizationId, userId, storeId,
      label: 'Acompte mariage Martin', amountTtc: 800,
      categoryId: categoryMariageId, method: 'transfer', reference: 'VIR-TEST',
    });

    const report = await computeDayReport({
      organizationId, storeId, businessDate, kind: 'X', printedAt: new Date().toISOString(),
    });

    const mariage = report.by_category.find((c) => c.name === 'Mariage');
    const sansCategorie = report.by_category.find((c) => c.name === 'Sans catégorie');

    expect(mariage?.ca_ttc).toBe(800);
    expect(sansCategorie).toBeUndefined();
  });

  it("une vente de carte cadeau ne gonfle pas le CA « par vendeur » ni « par mode » (cohérent avec totals.ca_ttc)", async () => {
    // Boutique dédiée : isole cette vente de celle du test précédent (même
    // organisation/date), pour comparer totals.ca_ttc à une valeur exacte.
    const store2 = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'B', 'Boutique B') RETURNING id`,
      [organizationId],
    );
    const storeId2 = store2.rows[0]!.id;
    const register = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1, $2, 'R1', 'Caisse') RETURNING id`,
      [organizationId, storeId2],
    );
    const registerId = register.rows[0]!.id;

    // 1 produit réel (120€ TTC) + 1 carte cadeau (50€, hors CA) dans le MÊME
    // ticket, comme tests/gift-card-ca-exclusion.test.ts — total_ttc=170
    // alors que le CA réel attendu est 120.
    const sale = await query<{ id: string }>(
      `INSERT INTO sales (organization_id, store_id, register_id, user_id, status,
         validated_at, total_ttc, total_ht, total_tva, receipt_number)
       VALUES ($1, $2, $3, $4, 'validated', $5, 170, 150, 20, 'R-DRCAT-0001') RETURNING id`,
      [organizationId, storeId2, registerId, userId, `${businessDate}T10:00:00Z`],
    );
    const saleId = sale.rows[0]!.id;
    await query(
      `INSERT INTO sale_lines
         (organization_id, sale_id, line_index, label, unit_price_ttc, quantity,
          tax_rate, tax_rate_code, line_ht, line_tva, line_ttc)
       VALUES ($1, $2, 0, 'Bouquet', 120, 1, 20, 'TVA20', 100, 20, 120)`,
      [organizationId, saleId],
    );
    await query(
      `INSERT INTO sale_lines
         (organization_id, sale_id, line_index, label, unit_price_ttc, quantity,
          tax_rate, tax_rate_code, line_ht, line_tva, line_ttc, metadata)
       VALUES ($1, $2, 1, 'Carte cadeau', 50, 1, 0, 'CADEAU', 50, 0, 50, $3::jsonb)`,
      [organizationId, saleId, JSON.stringify({ gift_card: true, gift_card_ca_deferred: true })],
    );
    await query(
      `INSERT INTO payments (organization_id, sale_id, method, amount) VALUES ($1, $2, 'cash', 170)`,
      [organizationId, saleId],
    );

    const report = await computeDayReport({
      organizationId, storeId: storeId2, businessDate, kind: 'X', printedAt: new Date().toISOString(),
    });

    expect(report.totals.ca_ttc).toBe(120);
    const vendorTotal = report.by_vendor.reduce((s, v) => s + v.ca_ttc, 0);
    const modeTotal = report.by_mode.reduce((s, m) => s + m.ca_ttc, 0);
    expect(vendorTotal).toBe(120);
    expect(modeTotal).toBe(120);
  });
});
