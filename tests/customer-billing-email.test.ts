// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { query, pool } from '@/lib/db/client';

/**
 * Email d'envoi des factures (billing_email), distinct de l'email de
 * contact — demande utilisateur : "pour l'adresse, je parlais d'adresse
 * mail... pas papier" (corrige un malentendu : la version précédente de
 * cette fonctionnalité portait sur une ADRESSE POSTALE, retirée en
 * migration 0107). Vide par défaut (identique à l'email de contact) ; les
 * envois de facture (email simple, relance, auto-envoi) utilisent l'email
 * de facturation quand il est renseigné, sinon retombent sur l'email de
 * contact.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));
const { POST: customersPost } = await import('@/app/api/customers/route');
const { GET: customerGet, PATCH: customerPatch } = await import('@/app/api/customers/[id]/route');

describe.skipIf(!hasDb)('billing_email — stockage (intégration DB)', () => {
  let organizationId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Billing Email ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `billing-email-${randomUUID()}@example.test`],
    );
    currentUser = { id: user.rows[0]!.id, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
  });

  afterAll(async () => { await pool.end(); });

  it('un client créé avec billing_email le renvoie bien à la lecture', async () => {
    const res = await customersPost(new Request('https://x.test/api/customers', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'professionnel', company_name: 'Fleurs du Siège SARL',
        email: 'contact@fleurs.test',
        billing_email: 'compta@fleurs.test',
      }),
    }));
    expect(res.status).toBe(201);
    const { id } = await res.json() as { id: string };

    const get = await customerGet(new Request(`https://x.test/api/customers/${id}`), { params: { id } });
    const body = await get.json() as { customer: { email: string; billing_email: string | null } };
    expect(body.customer.email).toBe('contact@fleurs.test');
    expect(body.customer.billing_email).toBe('compta@fleurs.test');
  });

  it('billing_email vide (null) par défaut (pas renseigné à la création)', async () => {
    const res = await customersPost(new Request('https://x.test/api/customers', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'particulier', first_name: 'Marie', last_name: 'Curie' }),
    }));
    const { id } = await res.json() as { id: string };
    const get = await customerGet(new Request(`https://x.test/api/customers/${id}`), { params: { id } });
    const body = await get.json() as { customer: { billing_email: string | null } };
    expect(body.customer.billing_email).toBeNull();
  });

  it('PATCH met à jour billing_email indépendamment de email', async () => {
    const res = await customersPost(new Request('https://x.test/api/customers', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'particulier', first_name: 'Paul', last_name: 'Martin', email: 'paul@example.test' }),
    }));
    const { id } = await res.json() as { id: string };

    await customerPatch(new Request(`https://x.test/api/customers/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'particulier', first_name: 'Paul', last_name: 'Martin', email: 'paul@example.test',
        billing_email: 'facturation@example.test',
      }),
    }), { params: { id } });

    const get = await customerGet(new Request(`https://x.test/api/customers/${id}`), { params: { id } });
    const body = await get.json() as { customer: { email: string; billing_email: string | null } };
    expect(body.customer.email).toBe('paul@example.test');
    expect(body.customer.billing_email).toBe('facturation@example.test');
  });
});

describe('billing_email — câblage UI (CustomerFormModal.tsx)', () => {
  const src = readFileSync('components/CustomerFormModal.tsx', 'utf8');

  it('champ "Email de facturation" juste à côté du champ Email', () => {
    const emailIdx = src.indexOf('<Field label="Email">');
    const billingIdx = src.indexOf('Email de facturation');
    const phoneIdx = src.indexOf('<Field label="Téléphone">');
    expect(emailIdx).toBeGreaterThan(-1);
    expect(billingIdx).toBeGreaterThan(-1);
    expect(phoneIdx).toBeGreaterThan(-1);
    expect(billingIdx).toBeGreaterThan(emailIdx);
    expect(billingIdx).toBeLessThan(phoneIdx);
  });

  it('envoyé dans le payload (billing_email)', () => {
    expect(src).toMatch(/billing_email: billingEmail\.trim\(\) \|\| null/);
  });

  it("plus de champ d'adresse postale d'envoi (retiré)", () => {
    expect(src).not.toMatch(/sameBillingAddress/);
    expect(src).not.toMatch(/billing_address/);
  });
});

describe('billing_email — câblage envoi (email simple, relance, auto-envoi)', () => {
  it('email simple et relance : priorité saisie > email de facturation > email de contact', () => {
    for (const f of ['app/api/invoices/[id]/email/route.ts', 'app/api/invoices/[id]/reminder/route.ts']) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).toMatch(/billing_email AS customer_billing_email/);
      expect(src, f).toMatch(
        /parsed\.data\.email\?\.trim\(\)\.toLowerCase\(\)\s*\n\s*\?\? invoice\.customer_billing_email\?\.toLowerCase\(\)\s*\n\s*\?\? invoice\.customer_email\?\.toLowerCase\(\)/,
      );
    }
  });

  it("auto-envoi d'une facture générée : préfère l'email de facturation", () => {
    const src = readFileSync('lib/services/pdf-builders.ts', 'utf8');
    expect(src).toMatch(/billing_email AS customer_billing_email/);
    expect(src).toMatch(/customer_email: r\.customer_billing_email \?\? r\.customer_email/);
  });
});
