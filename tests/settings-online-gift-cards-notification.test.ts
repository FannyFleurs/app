// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Notification à la boutique (Réglages -> Cartes cadeaux en ligne) : une
 * adresse email avertie à chaque carte cadeau vendue en ligne. N'existait
 * pas avant — aucune vente en ligne ne se signalait à la boutique.
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { GET, PATCH } = await import('@/app/api/settings/online-gift-cards/route');

describe.skipIf(!hasDb)('Réglage cartes cadeaux en ligne — notification_email', () => {
  let organizationId: string;
  let storeId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test OGC Notification ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    storeId = store.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `ogcn-${randomUUID()}@example.test`],
    );
    currentUser = { id: user.rows[0]!.id, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
  });

  afterAll(async () => { await pool.end(); });

  function patchReq(body: Record<string, unknown>) {
    return PATCH(new Request('https://x.test', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }));
  }

  it('absent par défaut', async () => {
    const r = await GET(new Request(`https://x.test?store_id=${storeId}`));
    const { settings } = await r.json();
    expect(settings.notification_email).toBeNull();
  });

  it('une adresse mal formée est rejetée (422), rien de persisté', async () => {
    const res = await patchReq({ store_id: storeId, notification_email: 'pas-un-email' });
    expect(res.status).toBe(422);
    const r = await GET(new Request(`https://x.test?store_id=${storeId}`));
    expect((await r.json()).settings.notification_email).toBeNull();
  });

  it('acceptée et persistée, propre à CETTE boutique', async () => {
    const res = await patchReq({ store_id: storeId, notification_email: 'boutique-a@example.test' });
    expect(res.status).toBe(200);
    expect((await res.json()).settings.notification_email).toBe('boutique-a@example.test');

    const r = await GET(new Request(`https://x.test?store_id=${storeId}`));
    expect((await r.json()).settings.notification_email).toBe('boutique-a@example.test');

    // Pas de fuite vers le réglage organisation (sans store_id).
    const rOrg = await GET(new Request('https://x.test'));
    expect((await rOrg.json()).settings.notification_email).toBeNull();
  });

  it('peut être retirée (repasse à null)', async () => {
    await patchReq({ store_id: storeId, notification_email: null });
    const r = await GET(new Request(`https://x.test?store_id=${storeId}`));
    expect((await r.json()).settings.notification_email).toBeNull();
  });
});
