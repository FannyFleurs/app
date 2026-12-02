// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { query, pool } from '@/lib/db/client';

/**
 * Complément d'adresse (ligne 2) sur la fiche client : le champ existait déjà
 * côté type/validation/stockage (address.line2), mais n'était ni saisissable
 * (CustomerFormModal) ni affiché (CustomersList, /customers/[id]) — une
 * saisie n'avait donc aucun moyen d'aboutir. Intégration contre une VRAIE
 * base Postgres pour le stockage, et vérification de câblage par lecture de
 * source pour l'UI (gros composants, pas de rendu complet en test).
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));
const { POST: customersPost, GET: customersGet } = await import('@/app/api/customers/route');

describe.skipIf(!hasDb)('Complément d\'adresse (line2) — stockage', () => {
  let organizationId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Address Line2 ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `addr2-${randomUUID()}@example.test`],
    );
    currentUser = { id: user.rows[0]!.id, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
  });

  afterAll(async () => { await pool.end(); });

  it('un client créé avec address.line2 le renvoie bien à la lecture', async () => {
    const res = await customersPost(new Request('https://x.test/api/customers', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'particulier', first_name: 'Jean', last_name: 'Dupont',
        address: { line1: '12 rue des Fleurs', line2: 'Bâtiment B, 3ᵉ étage', zip: '75001', city: 'Paris', country: 'FR' },
      }),
    }));
    expect(res.status).toBe(201);
    const { id } = await res.json() as { id: string };

    const list = await customersGet(new Request(`https://x.test/api/customers?q=${encodeURIComponent('Jean Dupont')}`));
    const body = await list.json() as { customers: Array<{ id: string; address: { line1?: string; line2?: string } }> };
    const row = body.customers.find((c) => c.id === id);
    expect(row?.address?.line2).toBe('Bâtiment B, 3ᵉ étage');
    expect(row?.address?.line1).toBe('12 rue des Fleurs');
  });
});

describe('Complément d\'adresse — câblage UI', () => {
  it('CustomerFormModal.tsx : saisie, envoyée dans le payload, affichée en édition', () => {
    const src = readFileSync('components/CustomerFormModal.tsx', 'utf8');
    expect(src).toMatch(/const \[line2, setLine2\] = useState\(customer\?\.address\?\.line2 \?\? ''\)/);
    expect(src).toMatch(/address: \{ line1: line1\.trim\(\), line2: line2\.trim\(\), zip: zip\.trim\(\), city: city\.trim\(\)/);
    expect(src).toMatch(/Complément d'adresse/);
  });

  it('CustomersList.tsx et /customers/[id] affichent la ligne 2 quand elle existe', () => {
    for (const f of ['app/(app)/customers/CustomersList.tsx', 'app/(app)/customers/[id]/page.tsx']) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).toMatch(/line2\?: string/);
      expect(src, f).toMatch(/c\.address\?\.line2 && <div>\{c\.address\.line2\}<\/div>/);
    }
  });
});
