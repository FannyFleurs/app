// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { query, pool } from '@/lib/db/client';
import { effectiveSendAddress } from '@/lib/services/customer-address';

/**
 * Adresse d'envoi des factures (billing_address), distincte de l'adresse de
 * contact (address) — demande utilisateur : "fiche client, je souhaite avoir
 * une adresse de contact et une adresse d'envoi (pour les factures par
 * exemple)". Vide par défaut (identique à l'adresse de contact) ; les
 * documents (facture, avoir, e-facture) utilisent l'adresse d'envoi quand
 * elle est renseignée, sinon retombent sur l'adresse de contact —
 * voir lib/services/customer-address.ts::effectiveSendAddress.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));
const { POST: customersPost } = await import('@/app/api/customers/route');
const { GET: customerGet, PATCH: customerPatch } = await import('@/app/api/customers/[id]/route');

describe('effectiveSendAddress — adresse à utiliser pour un document', () => {
  const CONTACT = { line1: '12 rue des Fleurs', zip: '75001', city: 'Paris' };
  const BILLING = { line1: '1 rue du Siège', zip: '69000', city: 'Lyon' };

  it('renvoie l\'adresse de contact quand aucune adresse d\'envoi n\'est renseignée', () => {
    expect(effectiveSendAddress(CONTACT, null)).toEqual(CONTACT);
    expect(effectiveSendAddress(CONTACT, {})).toEqual(CONTACT);
    expect(effectiveSendAddress(CONTACT, { zip: '75001' })).toEqual(CONTACT); // line1 absent = pas une vraie adresse
  });

  it('renvoie l\'adresse d\'envoi quand elle est renseignée (prioritaire)', () => {
    expect(effectiveSendAddress(CONTACT, BILLING)).toEqual(BILLING);
  });

  it('renvoie null si aucune des deux adresses n\'existe', () => {
    expect(effectiveSendAddress(null, null)).toBeNull();
  });
});

describe.skipIf(!hasDb)('billing_address — stockage (intégration DB)', () => {
  let organizationId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Billing Address ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `billing-addr-${randomUUID()}@example.test`],
    );
    currentUser = { id: user.rows[0]!.id, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
  });

  afterAll(async () => { await pool.end(); });

  it('un client créé avec billing_address la renvoie bien à la lecture', async () => {
    const res = await customersPost(new Request('https://x.test/api/customers', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'professionnel', company_name: 'Fleurs du Siège SARL',
        address: { line1: '12 rue des Fleurs', zip: '75001', city: 'Paris', country: 'FR' },
        billing_address: { line1: '1 rue du Siège', zip: '69000', city: 'Lyon', country: 'FR' },
      }),
    }));
    expect(res.status).toBe(201);
    const { id } = await res.json() as { id: string };

    const get = await customerGet(new Request(`https://x.test/api/customers/${id}`), { params: { id } });
    const body = await get.json() as { customer: { address: { line1?: string }; billing_address: { line1?: string; city?: string } } };
    expect(body.customer.address.line1).toBe('12 rue des Fleurs');
    expect(body.customer.billing_address.line1).toBe('1 rue du Siège');
    expect(body.customer.billing_address.city).toBe('Lyon');
  });

  it('billing_address vide par défaut (pas renseignée à la création)', async () => {
    const res = await customersPost(new Request('https://x.test/api/customers', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'particulier', first_name: 'Marie', last_name: 'Curie' }),
    }));
    const { id } = await res.json() as { id: string };
    const get = await customerGet(new Request(`https://x.test/api/customers/${id}`), { params: { id } });
    const body = await get.json() as { customer: { billing_address: Record<string, unknown> } };
    expect(body.customer.billing_address).toEqual({});
  });

  it('PATCH met à jour billing_address indépendamment de address', async () => {
    const res = await customersPost(new Request('https://x.test/api/customers', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'particulier', first_name: 'Paul', last_name: 'Martin' }),
    }));
    const { id } = await res.json() as { id: string };

    await customerPatch(new Request(`https://x.test/api/customers/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'particulier', first_name: 'Paul', last_name: 'Martin',
        billing_address: { line1: '2 avenue de la Comptabilité', zip: '13000', city: 'Marseille', country: 'FR' },
      }),
    }), { params: { id } });

    const get = await customerGet(new Request(`https://x.test/api/customers/${id}`), { params: { id } });
    const body = await get.json() as { customer: { billing_address: { line1?: string } } };
    expect(body.customer.billing_address.line1).toBe('2 avenue de la Comptabilité');
  });
});

describe('billing_address — câblage UI (CustomerFormModal.tsx)', () => {
  const src = readFileSync('components/CustomerFormModal.tsx', 'utf8');

  it('case à cocher "Identique à l\'adresse de contact", décochée seulement si une adresse différente existe déjà', () => {
    expect(src).toMatch(/const \[sameBillingAddress, setSameBillingAddress\] = useState\(!customer\?\.billing_address\?\.line1\?\.trim\(\)\)/);
  });

  it('billing_address vide quand la case est cochée, sinon les champs saisis', () => {
    expect(src).toMatch(/billing_address: sameBillingAddress\s*\n\s*\? \{\}/);
  });

  it('affiche les champs d\'adresse d\'envoi seulement quand la case est décochée', () => {
    expect(src).toMatch(/\{!sameBillingAddress && \(/);
  });
});

describe('billing_address — câblage documents (facture, avoir, e-facture)', () => {
  const files = [
    'app/api/invoices/[id]/pdf/route.ts',
    'app/api/credit-notes/[id]/pdf/route.ts',
    'app/api/invoices/[id]/e-invoice/route.ts',
    'app/(app)/invoices/[id]/page.tsx',
  ];

  it('chaque générateur de document sélectionne billing_address et appelle effectiveSendAddress', () => {
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).toMatch(/billing_address AS customer_billing_address/);
      expect(src, f).toMatch(/effectiveSendAddress\(/);
    }
  });
});
