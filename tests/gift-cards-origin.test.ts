// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';
import { GiftCardService } from '@/lib/services/gift-card-service';

/**
 * La liste des cartes cadeaux (Réglages -> Avoirs & cartes cadeaux) ne
 * distinguait pas leur origine : impossible de savoir, d'un coup d'œil, si
 * une carte a été vendue en boutique, achetée en ligne, ou ajoutée
 * manuellement (ex. fiche client -> Fidélité -> Ajouter, sans vente — voir
 * le diagnostic d'écart de caisse plus tôt dans ce fil : une telle carte est
 * de l'argent réel invisible du système s'il est détourné).
 *
 * Trois origines, mutuellement exclusives :
 *  - 'pos'    : gift_cards.sale_id posé par une vraie vente (SaleService.validate).
 *  - 'online' : référencée par online_gift_card_orders.gift_card_id
 *               (fulfillOnlineGiftCardCheckout).
 *  - 'manual' : ni l'un ni l'autre (GiftCardService.create appelé sans vente).
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { GET: giftCardsGet } = await import('@/app/api/gift-cards/route');

describe.skipIf(!hasDb)('/api/gift-cards — origine (boutique / en ligne / ajout manuel)', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Gift Card Origin ${randomUUID()}`],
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
      [organizationId, `gco-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };

    // 1) Boutique : une vente POS avec une ligne carte cadeau (même mécanisme
    // que SaleService.validate — on simplifie en insérant directement la
    // vente et la carte avec sale_id posé, sans repasser par tout le flux
    // caisse, pour isoler strictement ce qu'on teste ici : le calcul d'origine).
    const sale = await query<{ id: string }>(
      `INSERT INTO sales (organization_id, store_id, register_id, user_id, status, validated_at, total_ttc, total_ht, total_tva, receipt_number)
       VALUES ($1, $2, $3, $4, 'validated', now(), 50, 50, 0, 'R-GCO-0001') RETURNING id`,
      [organizationId, storeId, registerId, userId],
    );
    await query(
      `INSERT INTO gift_cards (organization_id, sale_id, code, initial_amount, balance, issued_at)
       VALUES ($1, $2, $3, 50, 50, now())`,
      [organizationId, sale.rows[0]!.id, randomUUID()],
    );

    // 2) En ligne : GiftCardService.create (comme fulfillOnlineGiftCardCheckout),
    // puis rattachée à une commande en ligne via online_gift_card_orders.
    const { id: onlineCardId } = await GiftCardService.create({
      organizationId, userId: null, amount: 30,
      buyer: { name: 'Acheteur en ligne', email: 'acheteur@example.test' },
    });
    await query(
      `INSERT INTO online_gift_card_orders
         (organization_id, public_reference, amount_cents, currency, buyer_name, buyer_email,
          recipient_name, recipient_email, status, gift_card_id, paid_at)
       VALUES ($1, $2, 3000, 'eur', 'Acheteur en ligne', 'acheteur@example.test',
               'Bénéficiaire', 'benef@example.test', 'issued', $3, now())`,
      [organizationId, `GC-${randomUUID().slice(0, 8).toUpperCase()}`, onlineCardId],
    );

    // 3) Ajout manuel : GiftCardService.create sans aucune commande en ligne.
    await GiftCardService.create({
      organizationId, userId, amount: 20,
      buyer: { name: 'Client fidèle' },
    });
  });

  afterAll(async () => { await pool.end(); });

  it('distingue correctement les trois origines', async () => {
    const res = await giftCardsGet(new Request('https://x.test/api/gift-cards'));
    expect(res.status).toBe(200);
    const body = await res.json() as { gift_cards: { code: string; initial_amount: string; origin: string }[] };

    const pos = body.gift_cards.find((c) => Number(c.initial_amount) === 50);
    const online = body.gift_cards.find((c) => Number(c.initial_amount) === 30);
    const manual = body.gift_cards.find((c) => Number(c.initial_amount) === 20);

    expect(pos?.origin).toBe('pos');
    expect(online?.origin).toBe('online');
    expect(manual?.origin).toBe('manual');
  });
});
