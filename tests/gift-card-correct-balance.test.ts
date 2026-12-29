// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';
import { GiftCardService } from '@/lib/services/gift-card-service';

/**
 * Outil de correction manuelle du solde d'une carte cadeau (migration 0110).
 * Incident réel : un règlement de compte client par carte cadeau créditait
 * le compte sans débiter la carte — son solde restait faussé, sans aucun
 * moyen de le corriger depuis l'application avant cet outil.
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { PATCH: correctBalanceRoute } = await import('@/app/api/gift-cards/[id]/correct-balance/route');

describe.skipIf(!hasDb)('GiftCardService.correctBalance', () => {
  let organizationId: string;
  let userId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test GC Correct ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `gcc-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
  });

  afterAll(async () => { await pool.end(); });

  async function makeCard(balance: number, initial: number): Promise<string> {
    const gc = await query<{ id: string }>(
      `INSERT INTO gift_cards (organization_id, code, balance, initial_amount, status, issued_at)
       VALUES ($1, $2, $3, $4, 'active', now()) RETURNING id`,
      [organizationId, `GC-${randomUUID().slice(0, 8).toUpperCase()}`, balance, initial],
    );
    return gc.rows[0]!.id;
  }

  it('corrige le solde à 0, marque la carte "used", trace le mouvement', async () => {
    const gcId = await makeCard(28.10, 28.10);
    const out = await GiftCardService.correctBalance({
      organizationId, userId, giftCardId: gcId, newBalance: 0, reason: 'Réglage non débité (solde de compte)',
    });
    expect(out).toEqual({ balance: 0, status: 'used' });

    const row = await query<{ balance: string; status: string }>(
      `SELECT balance::text, status FROM gift_cards WHERE id = $1`, [gcId],
    );
    expect(row.rows[0]).toMatchObject({ balance: '0.0000', status: 'used' });

    const mv = await query<{ movement_type: string; amount_delta: string; balance_after: string; reason: string }>(
      `SELECT movement_type, amount_delta::text, balance_after::text, reason FROM gift_card_movements WHERE gift_card_id = $1`,
      [gcId],
    );
    expect(mv.rows).toMatchObject([{
      movement_type: 'correction', amount_delta: '-28.1000', balance_after: '0.0000',
      reason: 'Réglage non débité (solde de compte)',
    }]);
  });

  it('corrige vers une valeur intermédiaire -> "partially_used"', async () => {
    const gcId = await makeCard(50, 50);
    const out = await GiftCardService.correctBalance({
      organizationId, userId, giftCardId: gcId, newBalance: 20, reason: 'Correction partielle',
    });
    expect(out).toEqual({ balance: 20, status: 'partially_used' });
  });

  it('refuse un solde négatif', async () => {
    const gcId = await makeCard(10, 50);
    await expect(GiftCardService.correctBalance({
      organizationId, userId, giftCardId: gcId, newBalance: -5, reason: 'x',
    })).rejects.toThrow('INVALID_BALANCE');
  });

  it('refuse un solde supérieur au montant initial', async () => {
    const gcId = await makeCard(10, 50);
    await expect(GiftCardService.correctBalance({
      organizationId, userId, giftCardId: gcId, newBalance: 100, reason: 'x',
    })).rejects.toThrow('BALANCE_EXCEEDS_INITIAL');
  });

  it('route PATCH exige un motif non vide (422)', async () => {
    const gcId = await makeCard(28.10, 28.10);
    const res = await correctBalanceRoute(
      new Request('https://x.test', { method: 'PATCH', body: JSON.stringify({ new_balance: 0, reason: '  ' }) }),
      { params: { id: gcId } },
    );
    expect(res.status).toBe(422);
  });

  it('route PATCH renvoie 404 pour une carte d\'une autre organisation', async () => {
    const other = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test GC Other Org ${randomUUID()}`],
    );
    const gc = await query<{ id: string }>(
      `INSERT INTO gift_cards (organization_id, code, balance, initial_amount, status, issued_at)
       VALUES ($1, $2, 10, 10, 'active', now()) RETURNING id`,
      [other.rows[0]!.id, `GC-${randomUUID().slice(0, 8).toUpperCase()}`],
    );
    const res = await correctBalanceRoute(
      new Request('https://x.test', { method: 'PATCH', body: JSON.stringify({ new_balance: 0, reason: 'x' }) }),
      { params: { id: gc.rows[0]!.id } },
    );
    expect(res.status).toBe(404);
  });
});
