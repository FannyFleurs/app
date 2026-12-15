// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Widget CA mobile : un lien opaque (hors session) renvoie le CA TTC du jour
 * par boutique, pour un widget d'écran d'accueil (ex. créé via l'app Claude)
 * qui ne peut pas se connecter à la place de l'utilisateur.
 *
 * Mêmes règles de CA que le reste de l'app : carte cadeau exclue, avoirs du
 * jour défalqués (sauf retour total, déjà hors calcul via le statut de la
 * vente) — voir /api/ca/summary et lib/services/day-report.ts.
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { PATCH: tokenPatch } = await import('@/app/api/settings/widget-token/route');
const { GET: widgetGet } = await import('@/app/api/widget/ca-summary/route');

describe.skipIf(!hasDb)('Widget CA mobile — /api/widget/ca-summary', () => {
  let organizationId: string;
  let storeA: string;
  let storeB: string;
  let registerA: string;
  let userId: string;
  let rawToken: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Widget CA ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const sA = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    storeA = sA.rows[0]!.id;
    const sB = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'B', 'Boutique B') RETURNING id`,
      [organizationId],
    );
    storeB = sB.rows[0]!.id;
    const reg = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1, $2, 'R1', 'Caisse') RETURNING id`,
      [organizationId, storeA],
    );
    registerA = reg.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `wca-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };

    // Génère un jeton réel via l'API de réglage (pas une insertion directe) :
    // exerce aussi le hash/hint.
    const r = await tokenPatch(new Request('https://x.test', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ regenerate: true }),
    }));
    expect(r.status).toBe(200);
    rawToken = (await r.json()).token;
    expect(rawToken).toBeTruthy();

    // Boutique A : 1 vente réelle (100€) + 1 carte cadeau (50€, hors CA),
    // même fixture que tests/gift-card-ca-exclusion.test.ts.
    const sale = await query<{ id: string }>(
      `INSERT INTO sales (organization_id, store_id, register_id, user_id, status,
         validated_at, total_ttc, total_ht, total_tva, receipt_number)
       VALUES ($1, $2, $3, $4, 'validated', now(), 170, 150, 20, 'R-WCA-0001') RETURNING id`,
      [organizationId, storeA, registerA, userId],
    );
    const saleId = sale.rows[0]!.id;
    await query(
      `INSERT INTO sale_lines
         (organization_id, sale_id, line_index, label, unit_price_ttc, quantity,
          tax_rate, tax_rate_code, line_ht, line_tva, line_ttc)
       VALUES ($1, $2, 0, 'Bouquet', 120, 1, 20, 'TVA20', 100, 20, 120)`,
      [organizationId, saleId],
    );
    await query(
      `INSERT INTO sale_lines
         (organization_id, sale_id, line_index, label, unit_price_ttc, quantity,
          tax_rate, tax_rate_code, line_ht, line_tva, line_ttc, metadata)
       VALUES ($1, $2, 1, 'Carte cadeau', 50, 1, 0, 'CADEAU', 50, 0, 50, $3::jsonb)`,
      [organizationId, saleId, JSON.stringify({ gift_card: true, gift_card_ca_deferred: true })],
    );
    await query(
      `INSERT INTO payments (organization_id, sale_id, method, amount) VALUES ($1, $2, 'cash', 170)`,
      [organizationId, saleId],
    );
    // Boutique B : aucune vente aujourd'hui — doit apparaître à 0€, pas absente.
  });

  afterAll(async () => { await pool.end(); });

  it('un jeton valide renvoie le CA TTC du jour par boutique, carte cadeau exclue', async () => {
    const res = await widgetGet(new Request(`https://x.test/api/widget/ca-summary?token=${rawToken}`));
    expect(res.status).toBe(200);
    const body = await res.json() as { stores: { store_id: string; name: string; ca_ttc: number }[] };
    const a = body.stores.find((s) => s.store_id === storeA);
    const b = body.stores.find((s) => s.store_id === storeB);
    expect(a?.ca_ttc).toBe(120);
    expect(a?.name).toBe('Boutique A');
    expect(b?.ca_ttc).toBe(0);
  });

  it('un jeton invalide est refusé (401), sans fuite d\'information', async () => {
    const res = await widgetGet(new Request(`https://x.test/api/widget/ca-summary?token=hpw_totally_wrong`));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('INVALID_TOKEN');
  });

  it('un jeton désactivé est refusé (401)', async () => {
    const off = await tokenPatch(new Request('https://x.test', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    }));
    expect(off.status).toBe(200);

    const res = await widgetGet(new Request(`https://x.test/api/widget/ca-summary?token=${rawToken}`));
    expect(res.status).toBe(401);

    // Réactiver avec le MÊME jeton (pas de régénération) doit suffire : le
    // hash n'a pas changé.
    const on = await tokenPatch(new Request('https://x.test', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    }));
    expect(on.status).toBe(200);
    const res2 = await widgetGet(new Request(`https://x.test/api/widget/ca-summary?token=${rawToken}`));
    expect(res2.status).toBe(200);
  });

  it('régénérer le jeton invalide immédiatement l\'ancien', async () => {
    const regen = await tokenPatch(new Request('https://x.test', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ regenerate: true }),
    }));
    const newToken = (await regen.json()).token as string;
    expect(newToken).not.toBe(rawToken);

    const oldRes = await widgetGet(new Request(`https://x.test/api/widget/ca-summary?token=${rawToken}`));
    expect(oldRes.status).toBe(401);

    const newRes = await widgetGet(new Request(`https://x.test/api/widget/ca-summary?token=${newToken}`));
    expect(newRes.status).toBe(200);
  });
});
