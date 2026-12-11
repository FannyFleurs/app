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
});
