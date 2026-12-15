// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Adresse PUBLIQUE du CA du jour (voir lib/settings/public-ca-widget.ts) :
 * seule option restante pour un widget d'écran d'accueil qui ne peut
 * recevoir aucun jeton (l'adresse doit être écrite en dur dans son code à
 * la création, sans rien de secret dedans). Désactivée par défaut — n'est
 * JAMAIS exposée tant que l'organisation ne l'a pas explicitement activée.
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { PATCH: publicPatch } = await import('@/app/api/settings/public-ca-widget/route');
const { GET: publicGet } = await import('@/app/api/widget/ca-summary-public/route');

describe.skipIf(!hasDb)('Adresse publique CA (/api/widget/ca-summary-public)', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Public Widget ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    storeId = store.rows[0]!.id;
    const register = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1, $2, 'R1', 'Caisse') RETURNING id`,
      [organizationId, storeId],
    );
    registerId = register.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `pwc-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };

    const sale = await query<{ id: string }>(
      `INSERT INTO sales (organization_id, store_id, register_id, user_id, status,
         validated_at, total_ttc, total_ht, total_tva, receipt_number)
       VALUES ($1, $2, $3, $4, 'validated', now(), 100, 83.33, 16.67, 'R-PWC-0001') RETURNING id`,
      [organizationId, storeId, registerId, userId],
    );
    await query(
      `INSERT INTO sale_lines
         (organization_id, sale_id, line_index, label, unit_price_ttc, quantity,
          tax_rate, tax_rate_code, line_ht, line_tva, line_ttc)
       VALUES ($1, $2, 0, 'Bouquet', 100, 1, 20, 'TVA20', 83.33, 16.67, 100)`,
      [organizationId, sale.rows[0]!.id],
    );
    await query(
      `INSERT INTO payments (organization_id, sale_id, method, amount) VALUES ($1, $2, 'card', 100)`,
      [organizationId, sale.rows[0]!.id],
    );
  });

  afterAll(async () => { await pool.end(); });

  it('désactivée par défaut : 404, même pour une organisation réelle avec des ventes', async () => {
    const res = await publicGet(new Request(`https://x.test/api/widget/ca-summary-public?org=${organizationId}`));
    expect(res.status).toBe(404);
  });

  it('un org_id absent ou mal formé renvoie 404 (pas de fuite de format)', async () => {
    const res1 = await publicGet(new Request(`https://x.test/api/widget/ca-summary-public`));
    expect(res1.status).toBe(404);
    const res2 = await publicGet(new Request(`https://x.test/api/widget/ca-summary-public?org=not-a-uuid`));
    expect(res2.status).toBe(404);
  });

  it("une fois activée, renvoie le CA du jour SANS AUCUNE authentification", async () => {
    const patch = await publicPatch(new Request('https://x.test', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    }));
    expect(patch.status).toBe(200);

    const res = await publicGet(new Request(`https://x.test/api/widget/ca-summary-public?org=${organizationId}`));
    expect(res.status).toBe(200);
    const body = await res.json() as { stores: { store_id: string; name: string; ca_ttc: number }[] };
    const a = body.stores.find((s) => s.store_id === storeId);
    expect(a?.ca_ttc).toBe(100);
    expect(a?.name).toBe('Boutique A');
  });

  it('une fois désactivée à nouveau, redevient 404', async () => {
    await publicPatch(new Request('https://x.test', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    }));
    const res = await publicGet(new Request(`https://x.test/api/widget/ca-summary-public?org=${organizationId}`));
    expect(res.status).toBe(404);
  });
});
