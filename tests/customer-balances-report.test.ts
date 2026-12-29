// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Demande utilisateur : « je souhaite aussi une page de suivi des soldes des
 * comptes clients, pour conserver la trace » — rien n'existait jusqu'ici pour
 * voir, d'un coup d'œil, quels clients ont un solde « en compte » et pourquoi
 * (customer_account_movements, migration 0109).
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { GET: balancesRoute } = await import('@/app/api/reports/customer-balances/route');
const { GET: movementsRoute } = await import('@/app/api/customers/[id]/account-movements/route');

describe.skipIf(!hasDb)('/api/reports/customer-balances + /api/customers/[id]/account-movements', () => {
  let organizationId: string;
  let userId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Customer Balances Report ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `cbr-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
  });

  afterAll(async () => { await pool.end(); });

  it('liste les clients à solde non nul, exclut ceux à 0, classe par |solde| décroissant', async () => {
    const debtor = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, first_name, last_name, account_balance)
       VALUES ($1,'Doit','Beaucoup', -150) RETURNING id`,
      [organizationId],
    );
    await query(
      `INSERT INTO customers (organization_id, first_name, last_name, account_balance)
       VALUES ($1,'Doit','Peu', -10)`,
      [organizationId],
    );
    await query(
      `INSERT INTO customers (organization_id, first_name, last_name, account_balance)
       VALUES ($1,'Solde','Zero', 0)`,
      [organizationId],
    );
    await query(
      `INSERT INTO customers (organization_id, first_name, last_name, account_balance)
       VALUES ($1,'En','Credit', 25)`,
      [organizationId],
    );

    const res = await balancesRoute();
    expect(res.status).toBe(200);
    const body = await res.json() as { lines: { customer: string; balance: number }[]; totals: { count: number; owed: number; credit: number } };

    expect(body.lines.map((l) => l.customer)).toEqual(['Doit Beaucoup', 'En Credit', 'Doit Peu']);
    expect(body.lines[0]).toMatchObject({ customer: 'Doit Beaucoup', balance: -150 });
    expect(body.totals).toEqual({ count: 3, owed: -160, credit: 25 });

    // Vérifie aussi l'historique du débiteur principal (vide pour l'instant).
    const mvRes = await movementsRoute(new Request('https://x.test'), { params: { id: debtor.rows[0]!.id } });
    const mvBody = await mvRes.json() as { movements: unknown[] };
    expect(mvBody.movements).toEqual([]);
  });

  it("l'historique d'un client reprend ses mouvements, le plus récent d'abord", async () => {
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    const customer = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, first_name, last_name, account_balance)
       VALUES ($1,'Historique','Client', -30) RETURNING id`,
      [organizationId],
    );
    const customerId = customer.rows[0]!.id;
    await query(
      `INSERT INTO customer_account_movements
         (organization_id, customer_id, store_id, movement_type, amount_delta, balance_after, reason, user_id)
       VALUES ($1,$2,$3,'sale_deferred',-50,-50,NULL,$4)`,
      [organizationId, customerId, store.rows[0]!.id, userId],
    );
    await query(
      `INSERT INTO customer_account_movements
         (organization_id, customer_id, store_id, movement_type, amount_delta, balance_after, method, user_id)
       VALUES ($1,$2,$3,'settlement',20,-30,'cash',$4)`,
      [organizationId, customerId, store.rows[0]!.id, userId],
    );

    const res = await movementsRoute(new Request('https://x.test'), { params: { id: customerId } });
    const body = await res.json() as { movements: { movement_type: string; amount_delta: number }[] };
    expect(body.movements).toMatchObject([
      { movement_type: 'settlement', amount_delta: 20 },
      { movement_type: 'sale_deferred', amount_delta: -50 },
    ]);
  });

  it("l'historique d'un client d'une autre organisation renvoie 404", async () => {
    const other = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Other Org Balances ${randomUUID()}`],
    );
    const customer = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, first_name, last_name) VALUES ($1,'Autre','Org') RETURNING id`,
      [other.rows[0]!.id],
    );
    const res = await movementsRoute(new Request('https://x.test'), { params: { id: customer.rows[0]!.id } });
    expect(res.status).toBe(404);
  });
});
