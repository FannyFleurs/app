// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';
import { SaleService } from '@/lib/services/sale-service';
import { CashSessionService } from '@/lib/services/cash-session-service';

/**
 * Rapport « Moyens de règlement » : demande explicite de l'utilisateur — un
 * moyen personnalisé (ex. « Carte Vitrine », une carte de fidélité
 * municipale remboursée par une association) n'apparaissait nulle part,
 * ventilé par jour et par boutique, pour vérifier qu'un remboursement reçu
 * correspond bien à ce qui a été encaissé.
 *
 * Deux sources d'argent réunies : les paiements de vente (`payments`) ET les
 * règlements différés d'un solde « en compte » (`account_settlement_payments`,
 * réglé plus tard, potentiellement par un autre moyen) — sans quoi une partie
 * des encaissements par un moyen personnalisé resterait invisible.
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));
const { GET: paymentMethodsGet } = await import('@/app/api/reports/payment-methods/route');

describe.skipIf(!hasDb)('Rapport Moyens de règlement', () => {
  let organizationId: string;
  let storeAId: string;
  let storeBId: string;
  let registerId: string;
  let registerBId: string;
  let userId: string;
  let productId: string;
  let customerId: string;
  // Les ventes se valident à l'instant présent (sales est append-only, pas de
  // retour en arrière possible après coup) : le jour de test suit l'horloge
  // réelle plutôt qu'une date fixée en dur.
  const DAY = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Payment Methods Report ${randomUUID()}`],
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
    const registerA = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1, $2, 'R1', 'Caisse A') RETURNING id`,
      [organizationId, storeAId],
    );
    registerId = registerA.rows[0]!.id;
    const registerB = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1, $2, 'R1', 'Caisse B') RETURNING id`,
      [organizationId, storeBId],
    );
    registerBId = registerB.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `pmr-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
    const taxRate = await query<{ id: string }>(
      `INSERT INTO tax_rates (organization_id, code, label, rate) VALUES ($1, 'STD', '20%', 20) RETURNING id`,
      [organizationId],
    );
    const product = await query<{ id: string }>(
      `INSERT INTO products (organization_id, name, unit, tax_rate_id, sale_price_ttc)
       VALUES ($1, 'Bouquet test', 'unité', $2, 30) RETURNING id`,
      [organizationId, taxRate.rows[0]!.id],
    );
    productId = product.rows[0]!.id;
    const customer = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, first_name, last_name) VALUES ($1, 'Jean', 'Dupont') RETURNING id`,
      [organizationId],
    );
    customerId = customer.rows[0]!.id;

    await CashSessionService.open({ organizationId, storeId: storeAId, registerId, userId, openingFloat: 0 });
    await CashSessionService.open({ organizationId, storeId: storeBId, registerId: registerBId, userId, openingFloat: 0 });
  });

  afterAll(async () => { await pool.end(); });

  function registerFor(storeId: string): string {
    return storeId === storeBId ? registerBId : registerId;
  }

  async function sale(
    storeId: string, amount: number,
    payment: { method: 'cash' | 'card' | 'other'; amount: number; label?: string },
  ) {
    const draft = await SaleService.createDraft({ organizationId, storeId, registerId: registerFor(storeId), userId });
    await SaleService.setLines(draft.id, organizationId, [{
      product_id: productId, label: 'Bouquet test', unit_price_ttc: amount, quantity: 1,
      tax_rate: 20, tax_rate_code: 'STD',
    }]);
    await SaleService.validate({ saleId: draft.id, organizationId, userId, payments: [payment] });
    return draft.id;
  }

  async function settlement(method: string, amount: number, createdAt: string, storeId: string, label?: string) {
    await query(
      `INSERT INTO account_settlement_payments
         (organization_id, customer_id, store_id, user_id, method, amount, label, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)`,
      [organizationId, customerId, storeId, userId, method, amount, label ?? null, createdAt],
    );
  }

  function req(qs: string): Request {
    return new Request(`https://x.test/api/reports/payment-methods?${qs}`);
  }

  it("un moyen personnalisé (« Carte Vitrine ») apparaît sous son propre libellé, pas noyé sous « Autre »", async () => {
    await sale(storeAId, 30, { method: 'other', amount: 30, label: 'Carte Vitrine' });
    const res = await paymentMethodsGet(req(`from=${DAY}&to=${DAY}&store_id=${storeAId}`));
    const body = await res.json() as { methodLabels: string[]; totals: { methods: Record<string, { amount: number; count: number }> } };
    expect(body.methodLabels).toContain('Carte Vitrine');
    expect(body.methodLabels).not.toContain('Autre');
    expect(body.totals.methods['Carte Vitrine']).toMatchObject({ amount: 30, count: 1 });
  });

  it("réunit le paiement de vente ET le règlement différé du même moyen personnalisé", async () => {
    await settlement('other', 15, `${DAY}T11:00:00Z`, storeAId, 'Carte Vitrine');
    const res = await paymentMethodsGet(req(`from=${DAY}&to=${DAY}&store_id=${storeAId}`));
    const body = await res.json() as { totals: { methods: Record<string, { amount: number; count: number }> } };
    // 30 (vente) + 15 (règlement différé) = 45.
    expect(body.totals.methods['Carte Vitrine']).toMatchObject({ amount: 45, count: 2 });
  });

  it('le filtre boutique exclut les encaissements des autres boutiques', async () => {
    await sale(storeBId, 50, { method: 'other', amount: 50, label: 'Carte Vitrine' });
    const resA = await paymentMethodsGet(req(`from=${DAY}&to=${DAY}&store_id=${storeAId}`));
    const bodyA = await resA.json() as { totals: { methods: Record<string, { amount: number }> } };
    expect(bodyA.totals.methods['Carte Vitrine']!.amount).toBe(45);

    const resB = await paymentMethodsGet(req(`from=${DAY}&to=${DAY}&store_id=${storeBId}`));
    const bodyB = await resB.json() as { totals: { methods: Record<string, { amount: number }> } };
    expect(bodyB.totals.methods['Carte Vitrine']).toMatchObject({ amount: 50, count: 1 });
  });

  it('la période exclut les encaissements hors plage', async () => {
    // Un règlement différé peut porter une date arbitraire (contrairement à
    // une vente, append-only — voir plus haut) : sert ici à vérifier le
    // filtre de période sans contourner l'immutabilité des ventes.
    await settlement('check', 999, '2025-01-01T09:00:00Z', storeAId);
    const res = await paymentMethodsGet(req(`from=${DAY}&to=${DAY}&store_id=${storeAId}`));
    const body = await res.json() as { totals: { amount: number } };
    expect(body.totals.amount).toBeLessThan(999);
  });

  it('un moyen générique (carte bancaire) garde son libellé générique, distinct du personnalisé', async () => {
    await sale(storeAId, 20, { method: 'card', amount: 20 });
    const res = await paymentMethodsGet(req(`from=${DAY}&to=${DAY}&store_id=${storeAId}`));
    const body = await res.json() as { methodLabels: string[]; totals: { methods: Record<string, { amount: number }> } };
    expect(body.methodLabels).toContain('Carte bancaire');
    expect(body.totals.methods['Carte bancaire']!.amount).toBe(20);
    expect(body.totals.methods['Carte Vitrine']!.amount).toBe(45); // inchangé
  });

  it('le détail jour par jour retrouve le même total que la pastille de synthèse', async () => {
    const res = await paymentMethodsGet(req(`from=${DAY}&to=${DAY}&store_id=${storeAId}`));
    const body = await res.json() as {
      days: Array<{ day: string; methods: Record<string, { amount: number }>; total: number }>;
      totals: { methods: Record<string, { amount: number }> };
    };
    const day = body.days.find((d) => d.day === DAY);
    expect(day).toBeTruthy();
    expect(day!.methods['Carte Vitrine']!.amount).toBe(45);
    expect(day!.methods['Carte bancaire']!.amount).toBe(20);
    expect(day!.total).toBe(65);
  });
});
