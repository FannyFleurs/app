import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';
import { createIncomingOrder } from '@/lib/services/order-intake';

/**
 * Incident production : la fiche client "OGF Services Financiers" a été
 * renommée en "OGF Services Funéraires" — order-intake.ts la recherchait par
 * nom EXACT en dur, donc plus aucune commande OGF n'y était rattachée (perte
 * du règlement "en compte" -> DEFERRED_REQUIRES_CUSTOMER, encaissement
 * automatique en échec).
 *
 * Corrigé en rendant ce rattachement configurable (Réglages -> Modes de
 * règlement -> Commandes automatiques -> "Client « compte » rattaché aux
 * commandes OGF", réglage order_auto_checkout.ogf_customer_id, résolu par ID
 * — stable face à un renommage) plutôt que codé en dur, avec repli sur
 * l'ancien nom en dur pour une organisation qui n'a jamais migré ce réglage.
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

describe.skipIf(!hasDb)('order-intake — client OGF configurable (pas de nom en dur)', () => {
  let organizationId: string;
  let storeId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test OGF Customer Setting ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    storeId = store.rows[0]!.id;
    await query(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1, $2, 'R1', 'Caisse')`,
      [organizationId, storeId],
    );
    await query(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner')`,
      [organizationId, `ogfcs-${randomUUID()}@example.test`],
    );
    await query(
      `INSERT INTO tax_rates (organization_id, code, label, rate, is_default)
       VALUES ($1, 'TVA20', '20%', 20, TRUE)`,
      [organizationId],
    );
  });

  afterAll(async () => { await pool.end(); });

  it("une fiche renommée (plus de correspondance avec l'ancien nom en dur) n'est PAS rattachée sans le réglage", async () => {
    const customer = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, type, company_name, default_discount_pct)
       VALUES ($1, 'professionnel', 'OGF Services Funéraires', 20) RETURNING id`,
      [organizationId],
    );

    const res = await createIncomingOrder({
      organizationId, storeId, externalRef: `ref-${randomUUID()}`,
      boutiqueLabel: 'Boutique A', source: 'OGF', subtype: 'ogf',
      lines: [{ label: 'Composition', amount_ttc: 50 }],
    });
    const sale = await query<{ customer_id: string | null }>(`SELECT customer_id FROM sales WHERE id = $1`, [res.id]);
    expect(sale.rows[0]!.customer_id).toBeNull();
    expect(sale.rows[0]!.customer_id).not.toBe(customer.rows[0]!.id);
  });

  it("une fois le réglage ogf_customer_id pointé sur la fiche renommée, le rattachement et la remise fonctionnent à nouveau", async () => {
    const customer = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, type, company_name, default_discount_pct)
       VALUES ($1, 'professionnel', 'OGF Services Funéraires (bis)', 15) RETURNING id`,
      [organizationId],
    );
    await query(
      `INSERT INTO settings (organization_id, key, value) VALUES ($1, 'order_auto_checkout', $2::jsonb)
       ON CONFLICT (organization_id, key) DO UPDATE SET value = EXCLUDED.value`,
      [organizationId, JSON.stringify({
        enabled: false, web_payment_method_id: null, ogf_payment_method_id: null,
        ogf_customer_id: customer.rows[0]!.id,
      })],
    );

    const res = await createIncomingOrder({
      organizationId, storeId, externalRef: `ref-${randomUUID()}`,
      boutiqueLabel: 'Boutique A', source: 'OGF', subtype: 'ogf',
      lines: [{ label: 'Composition', amount_ttc: 50 }],
    });
    const sale = await query<{ customer_id: string | null }>(`SELECT customer_id FROM sales WHERE id = $1`, [res.id]);
    expect(sale.rows[0]!.customer_id).toBe(customer.rows[0]!.id);

    const lines = await query<{ discount_amount: string }>(
      `SELECT discount_amount FROM sale_lines WHERE sale_id = $1 ORDER BY line_index`, [res.id],
    );
    // 50 * 1 * 15% = 7.5.
    expect(Number(lines.rows[0]!.discount_amount)).toBe(7.5);
  });
});
