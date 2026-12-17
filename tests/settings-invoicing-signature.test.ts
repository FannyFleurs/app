// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Signature des relances de facture (Réglages -> Factures) : commune à
 * toutes les boutiques, contrairement au reste du paramétrage facturation
 * (RIB, conditions de règlement) qui est propre à chaque boutique.
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { GET, PATCH } = await import('@/app/api/settings/invoicing/route');

describe.skipIf(!hasDb)('Réglages facturation — signature des relances (commune à toutes les boutiques)', () => {
  let organizationId: string;
  let storeAId: string;
  let storeBId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Signature Facturation ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const storeA = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    storeAId = storeA.rows[0]!.id;
    const storeB = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'B', 'Boutique B') RETURNING id`,
      [organizationId],
    );
    storeBId = storeB.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `sig-${randomUUID()}@example.test`],
    );
    currentUser = { id: user.rows[0]!.id, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
  });

  afterAll(async () => { await pool.end(); });

  function patchReq(body: Record<string, unknown>) {
    return PATCH(new Request('https://x.test', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }));
  }

  it('vide par défaut', async () => {
    const r = await GET(new Request(`https://x.test?store_id=${storeAId}`));
    expect((await r.json()).settings.signature).toBe('');
  });

  it('enregistrée depuis une boutique, visible depuis toutes les autres boutiques et sans store_id', async () => {
    const res = await patchReq({ store_id: storeAId, signature: 'Fanny Dupont' });
    expect(res.status).toBe(200);
    expect((await res.json()).settings.signature).toBe('Fanny Dupont');

    const rA = await GET(new Request(`https://x.test?store_id=${storeAId}`));
    expect((await rA.json()).settings.signature).toBe('Fanny Dupont');

    const rB = await GET(new Request(`https://x.test?store_id=${storeBId}`));
    expect((await rB.json()).settings.signature).toBe('Fanny Dupont');

    const rOrg = await GET(new Request('https://x.test'));
    expect((await rOrg.json()).settings.signature).toBe('Fanny Dupont');
  });

  it('un enregistrement de boutique qui ne touche pas à la signature ne l\'efface pas', async () => {
    const res = await patchReq({ store_id: storeBId, bank_holder: 'Boutique B SARL' });
    expect(res.status).toBe(200);
    expect((await res.json()).settings.signature).toBe('Fanny Dupont');

    const rA = await GET(new Request(`https://x.test?store_id=${storeAId}`));
    expect((await rA.json()).settings.signature).toBe('Fanny Dupont');
  });

  it('accepte plusieurs lignes', async () => {
    const res = await patchReq({ store_id: storeAId, signature: 'Fanny Dupont\nFleuriste' });
    expect(res.status).toBe(200);
    expect((await res.json()).settings.signature).toBe('Fanny Dupont\nFleuriste');

    const r = await GET(new Request(`https://x.test?store_id=${storeBId}`));
    expect((await r.json()).settings.signature).toBe('Fanny Dupont\nFleuriste');
  });

  it('peut être effacée (repasse à vide), partout', async () => {
    const res = await patchReq({ store_id: storeAId, signature: '' });
    expect(res.status).toBe(200);
    expect((await res.json()).settings.signature).toBe('');

    const rB = await GET(new Request(`https://x.test?store_id=${storeBId}`));
    expect((await rB.json()).settings.signature).toBe('');
  });
});
