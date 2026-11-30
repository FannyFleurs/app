// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Détection de doublon à la création d'une fiche client (CustomerFormModal) :
 * téléphone identique OU nom (ou raison sociale) identique/proche à une
 * fiche existante — chaque indice suffit seul. Intégration contre une VRAIE
 * base Postgres (unaccent() et pg_trgm/similarity() sont des extensions
 * Postgres, pas testables par un mock).
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));
const { GET: duplicatesGet } = await import('@/app/api/customers/duplicates/route');

describe.skipIf(!hasDb)('GET /api/customers/duplicates', () => {
  let organizationId: string;
  let janeId: string;
  let archivedId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Customer Duplicates ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `cd-${randomUUID()}@example.test`],
    );
    currentUser = { id: user.rows[0]!.id, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };

    const jane = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, type, first_name, last_name, phone, email)
       VALUES ($1, 'particulier', 'Jean', 'Dupont', '06 12 34 56 78', 'jean@example.test') RETURNING id`,
      [organizationId],
    );
    janeId = jane.rows[0]!.id;
    await query(
      `INSERT INTO customers (organization_id, type, first_name, last_name, phone)
       VALUES ($1, 'particulier', 'Élodie', 'Lefèvre', '07 00 00 00 01')`,
      [organizationId],
    );
    await query(
      `INSERT INTO customers (organization_id, type, company_name, phone)
       VALUES ($1, 'professionnel', 'Fleurs du Marché', '01 02 03 04 05')`,
      [organizationId],
    );
    const archived = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, type, first_name, last_name, phone, archived_at)
       VALUES ($1, 'particulier', 'Jean', 'Dupont', '06 99 99 99 99', now()) RETURNING id`,
      [organizationId],
    );
    archivedId = archived.rows[0]!.id;
  });

  afterAll(async () => { await pool.end(); });

  async function dup(params: Record<string, string>): Promise<Array<{ id: string; display_name: string | null }>> {
    const qp = new URLSearchParams(params).toString();
    const res = await duplicatesGet(new Request(`https://x.test/api/customers/duplicates?${qp}`));
    const body = await res.json() as { customers: Array<{ id: string; display_name: string | null }> };
    return body.customers;
  }

  it('téléphone identique (format différent : espaces) retrouve la fiche, même avec un nom totalement différent', async () => {
    const r = await dup({ phone: '0612345678', name: 'Quelqu\'un Dautre' });
    expect(r.some((c) => c.id === janeId)).toBe(true);
  });

  it('nom exact (accents/casse ignorés), sans téléphone, retrouve la fiche', async () => {
    const r = await dup({ name: 'elodie lefevre' });
    expect(r.some((c) => c.display_name === 'Élodie Lefèvre')).toBe(true);
  });

  it('nom avec une faute de frappe (proche) retrouve quand même la fiche', async () => {
    const r = await dup({ name: 'Jean Dupond' }); // Dupont -> Dupond
    expect(r.some((c) => c.id === janeId)).toBe(true);
  });

  it('raison sociale proche retrouve une fiche professionnelle', async () => {
    const r = await dup({ name: 'Fleur du Marche' }); // sans accent, sans "s", faute
    expect(r.some((c) => c.display_name === 'Fleurs du Marché')).toBe(true);
  });

  it('un nom clairement différent, sans téléphone, ne retrouve rien', async () => {
    const r = await dup({ name: 'Xavier Boisrouvray' });
    expect(r).toEqual([]);
  });

  it('un numéro trop court (indicatif seul) ne déclenche rien tout seul', async () => {
    const r = await dup({ phone: '06', name: '' });
    expect(r).toEqual([]);
  });

  it('une fiche ARCHIVÉE n\'est jamais proposée comme doublon', async () => {
    const r = await dup({ phone: '0699999999' });
    expect(r.some((c) => c.id === archivedId)).toBe(false);
  });

  it('sans nom ni téléphone exploitable, ne fait aucune requête inutile (liste vide)', async () => {
    const r = await dup({});
    expect(r).toEqual([]);
  });

  it('téléphone ET nom corroborent la même fiche sans la lister deux fois', async () => {
    const r = await dup({ phone: '0612345678', name: 'Jean Dupont' });
    const matches = r.filter((c) => c.id === janeId);
    expect(matches).toHaveLength(1);
  });
});
