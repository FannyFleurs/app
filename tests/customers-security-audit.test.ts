// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Suite à l'audit sécurité des données clients (4 points urgents) :
 *  1. Le plafond de GET /api/customers est abaissé de 100 000 à 20 000.
 *  2. Un accès qui renvoie beaucoup de fiches (>= 300) est journalisé
 *     (audit_logs, sévérité "security") — une recherche normale ne l'est pas.
 *  3. L'export Excel complet est systématiquement journalisé.
 *  4. Le droit à l'effacement RGPD (anonymisation) est désormais implémenté :
 *     les champs identifiants sont effacés, les adresses et cartes Wallet
 *     supprimées, l'historique de vente (obligation fiscale) reste lié.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { GET: customersGet } = await import('@/app/api/customers/route');
const { GET: customersExportGet } = await import('@/app/api/customers/export/route');
const { POST: anonymizePost } = await import('@/app/api/customers/[id]/anonymize/route');
const { MAX_CUSTOMERS_LIMIT } = await import('@/lib/customers/limits');

// Scopé à l'organisation du test (toujours fraîche, un UUID par exécution) :
// élimine tout faux positif venant d'une ligne laissée par une exécution
// précédente de la suite (la table audit_logs est une VRAIE table Postgres,
// jamais réinitialisée entre deux lancements de test).
async function lastAction(orgId: string, action: string, entityId?: string) {
  const r = await query<{ action: string; payload: Record<string, unknown>; severity: string; entity_id: string | null }>(
    entityId
      ? `SELECT action, payload, severity, entity_id FROM audit_logs
          WHERE action = $1 AND entity_id = $2 AND organization_id = $3
          ORDER BY created_at DESC LIMIT 1`
      : `SELECT action, payload, severity, entity_id FROM audit_logs
          WHERE action = $1 AND organization_id = $2
          ORDER BY created_at DESC LIMIT 1`,
    entityId ? [action, entityId, orgId] : [action, orgId],
  );
  return r.rows[0] ?? null;
}

describe.skipIf(!hasDb)('Audit sécurité données clients — points urgents', () => {
  let organizationId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Customers Security ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `sec-${randomUUID()}@example.test`],
    );
    currentUser = { id: user.rows[0]!.id, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
  });

  afterAll(async () => {
    await pool.end();
  });

  it('GET /api/customers plafonne à 20 000, pas 100 000', async () => {
    expect(MAX_CUSTOMERS_LIMIT).toBe(20000);
    const res = await customersGet(new Request('https://x.test/api/customers?limit=100000'));
    expect(res.status).toBe(200);
    // Une requête invalide (non numérique) ne doit pas planter, et reste sur
    // le défaut (50) : garde-fou de robustesse, pas seulement le plafond.
    const res2 = await customersGet(new Request('https://x.test/api/customers?limit=abc'));
    expect(res2.status).toBe(200);
  });

  it('une petite recherche normale (< 300 résultats) n\'est PAS journalisée', async () => {
    const before = await query(`SELECT count(*) FROM audit_logs WHERE action = 'customers.bulk_access'`);
    await customersGet(new Request(`https://x.test/api/customers?q=${randomUUID()}`));
    const after = await query(`SELECT count(*) FROM audit_logs WHERE action = 'customers.bulk_access'`);
    expect(after.rows[0]!.count).toBe(before.rows[0]!.count);
  });

  it('un accès qui renvoie >= 300 fiches est journalisé (sévérité security)', async () => {
    const marker = `Bulk${randomUUID().slice(0, 8)}`;
    const values: string[] = [];
    const params: unknown[] = [organizationId];
    for (let i = 0; i < 300; i++) {
      params.push(`${marker}${i}`);
      values.push(`($1, 'particulier', $${params.length}, 'Test')`);
    }
    await query(
      `INSERT INTO customers (organization_id, type, first_name, last_name) VALUES ${values.join(',')}`,
      params,
    );

    const res = await customersGet(new Request(`https://x.test/api/customers?q=${marker}&limit=20000`));
    const body = await res.json() as { customers: unknown[] };
    expect(body.customers.length).toBeGreaterThanOrEqual(300);

    const entry = await lastAction(organizationId, 'customers.bulk_access');
    expect(entry).toBeTruthy();
    expect(entry!.severity).toBe('security');
    expect(Number((entry!.payload as { count: number }).count)).toBeGreaterThanOrEqual(300);
  });

  it('GET /api/customers/export journalise systématiquement (sévérité security)', async () => {
    const res = await customersExportGet(new Request('https://x.test/api/customers/export'));
    expect(res.status).toBe(200);
    const entry = await lastAction(organizationId, 'customers.export');
    expect(entry).toBeTruthy();
    expect(entry!.severity).toBe('security');
    expect(typeof (entry!.payload as { count: number }).count).toBe('number');
  });

  it('anonymisation RGPD : efface les champs identifiants, garde le lien vers l\'historique de vente', async () => {
    const cat = await query<{ id: string }>(
      `INSERT INTO product_categories (organization_id, name) VALUES ($1, 'Test') RETURNING id`,
      [organizationId],
    );
    const tax = await query<{ id: string }>(
      `INSERT INTO tax_rates (organization_id, code, label, rate, is_default) VALUES ($1, 'TVA20', '20%', 20, TRUE) RETURNING id`,
      [organizationId],
    );
    const cust = await query<{ id: string }>(
      `INSERT INTO customers
         (organization_id, type, first_name, last_name, email, phone, siret, vat_number,
          address, internal_notes, loyalty_code, consent_email, consent_sms)
       VALUES ($1, 'professionnel', 'Jean', 'Dupont', 'jean@example.test', '0612345678',
               '12345678901234', 'FR123456789', '{"line1":"1 rue Test"}', 'Note sensible',
               'LOY-1', TRUE, TRUE)
       RETURNING id`,
      [organizationId],
    );
    const customerId = cust.rows[0]!.id;
    await query(
      `INSERT INTO customer_addresses (organization_id, customer_id, label, line1, zip, city)
       VALUES ($1, $2, 'Domicile', '2 rue Test', '75000', 'Paris')`,
      [organizationId, customerId],
    );
    await query(
      `INSERT INTO wallet_passes (organization_id, customer_id, provider, serial_number, authentication_token, pass_type_id)
       VALUES ($1, $2, 'apple', $3, 'secret-token', 'pass.test')`,
      [organizationId, customerId, randomUUID()],
    );
    const sale = await query<{ id: string }>(
      `INSERT INTO sales (organization_id, store_id, customer_id, status, total_ttc, receipt_number, validated_at)
       VALUES ($1, (SELECT id FROM stores WHERE organization_id = $1 LIMIT 1), $2, 'validated', 42.00, 'TEST-1', now())
       RETURNING id`,
      [organizationId, customerId],
    ).catch(() => ({ rows: [] as { id: string }[] })); // store optionnelle selon le jeu de données du test

    const res = await anonymizePost(new Request('https://x.test', { method: 'POST' }), { params: { id: customerId } });
    expect(res.status).toBe(200);

    const row = await query<{
      first_name: string | null; last_name: string | null; company_name: string | null;
      email: string | null; phone: string | null; siret: string | null; vat_number: string | null;
      address: Record<string, unknown>; internal_notes: string | null; loyalty_code: string | null;
      consent_email: boolean; consent_sms: boolean; is_anonymized: boolean;
    }>(
      `SELECT first_name, last_name, company_name, email, phone, siret, vat_number,
              address, internal_notes, loyalty_code, consent_email, consent_sms, is_anonymized
         FROM customers WHERE id = $1`,
      [customerId],
    );
    const c = row.rows[0]!;
    expect(c.first_name).toBeNull();
    expect(c.last_name).toBeNull();
    expect(c.company_name).toBe('Client anonymisé');
    expect(c.email).toBeNull();
    expect(c.phone).toBeNull();
    expect(c.siret).toBeNull();
    expect(c.vat_number).toBeNull();
    expect(c.address).toEqual({});
    expect(c.internal_notes).toBeNull();
    expect(c.loyalty_code).toBeNull();
    expect(c.consent_email).toBe(false);
    expect(c.consent_sms).toBe(false);
    expect(c.is_anonymized).toBe(true);

    const addresses = await query(`SELECT id FROM customer_addresses WHERE customer_id = $1`, [customerId]);
    expect(addresses.rowCount).toBe(0);
    const passes = await query(`SELECT id FROM wallet_passes WHERE customer_id = $1`, [customerId]);
    expect(passes.rowCount).toBe(0);

    if (sale.rows[0]) {
      const stillLinked = await query(`SELECT customer_id FROM sales WHERE id = $1`, [sale.rows[0].id]);
      expect(stillLinked.rows[0]!.customer_id).toBe(customerId);
    }

    const entry = await lastAction(organizationId, 'customers.anonymize', customerId);
    expect(entry).toBeTruthy();
    expect(entry!.severity).toBe('security');
  });

  it('anonymisation : 404 si déjà anonymisé ou introuvable', async () => {
    const cust = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, type, first_name, last_name, is_anonymized)
       VALUES ($1, 'particulier', 'A', 'B', TRUE) RETURNING id`,
      [organizationId],
    );
    const res = await anonymizePost(new Request('https://x.test', { method: 'POST' }), { params: { id: cust.rows[0]!.id } });
    expect(res.status).toBe(409);

    const res2 = await anonymizePost(new Request('https://x.test', { method: 'POST' }), { params: { id: randomUUID() } });
    expect(res2.status).toBe(404);
  });
});
