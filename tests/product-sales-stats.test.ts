// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Demande utilisateur : sur la fiche article, une tuile « Ventes » (onglet
 * Détails, sous la tuile Stock) affiche la quantité vendue sur la SEMAINE EN
 * COURS, le MOIS EN COURS, et le TOTAL (toutes dates) — aide à anticiper le
 * réassort. Nouvelle route /api/products/[id]/sales-stats.
 *
 * (Une première version affichait un historique de 8 semaines/6 mois avec
 * bascule Semaine/Mois ; demande ensuite simplifiée à « en cours », cohérent
 * avec la tuile Stock (un seul chiffre) ; puis un troisième compteur Total,
 * toutes dates confondues, sans restriction de période.)
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));
// resolveDeviceStoreId appelle cookies() de next/headers, qui exige un
// contexte de requête réel (absent ici) — même chemin que le back-office
// (poste non appairé) : aucun device, toutes boutiques.
vi.mock('@/lib/pos/current-store', () => ({
  resolveDeviceStoreId: async () => null,
}));

const { GET: statsGet } = await import('@/app/api/products/[id]/sales-stats/route');

describe.skipIf(!hasDb)('/api/products/[id]/sales-stats — quantité vendue par semaine/mois', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;
  let productId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Product Sales Stats ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    storeId = store.rows[0]!.id;
    const register = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1,$2,'R1','Caisse') RETURNING id`,
      [organizationId, storeId],
    );
    registerId = register.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `pss-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
    const taxRate = await query<{ id: string }>(
      `INSERT INTO tax_rates (organization_id, code, label, rate, is_default)
       VALUES ($1, 'TVA20', '20%', 20, TRUE) RETURNING id`,
      [organizationId],
    );
    const product = await query<{ id: string }>(
      `INSERT INTO products (organization_id, name, sku, tax_rate_id, sale_price_ttc)
       VALUES ($1, 'Bouquet test', 'BQT-TEST', $2, 12) RETURNING id`,
      [organizationId, taxRate.rows[0]!.id],
    );
    productId = product.rows[0]!.id;
  });

  afterAll(async () => { await pool.end(); });

  async function makeSale(quantity: number, validatedAt: string): Promise<void> {
    const sale = await query<{ id: string }>(
      `INSERT INTO sales (organization_id, store_id, register_id, user_id, status,
         total_ht, total_tva, total_ttc, tva_breakdown, validated_at, receipt_number)
       VALUES ($1,$2,$3,$4,'validated', 10, 2, 12, '[]'::jsonb, $5, $6) RETURNING id`,
      [organizationId, storeId, registerId, userId, validatedAt, `R-PSS-${randomUUID().slice(0, 8)}`],
    );
    await query(
      `INSERT INTO sale_lines (organization_id, sale_id, line_index, label, product_id, unit_price_ttc, quantity,
         discount_amount, tax_rate, tax_rate_code, line_ht, line_tva, line_ttc)
       VALUES ($1,$2,0,'Bouquet test',$3,12,$4,0,20,'TVA20',10,2,12)`,
      [organizationId, sale.rows[0]!.id, productId, quantity],
    );
  }

  it('agrège la quantité vendue de la semaine en cours, du mois en cours et le total', async () => {
    const now = new Date();
    await makeSale(3, now.toISOString());
    await makeSale(2, now.toISOString());

    const res = await statsGet(new Request(`https://x.test/api/products/${productId}/sales-stats`), { params: { id: productId } });
    expect(res.status).toBe(200);
    const body = await res.json() as { week: number; month: number; total: number };
    expect(body.week).toBe(5);
    expect(body.month).toBe(5);
    expect(body.total).toBe(5);
  });

  it("une vente d'il y a plus de 40 jours n'entre ni dans la semaine ni dans le mois en cours, mais compte dans le total", async () => {
    const old = new Date();
    old.setDate(old.getDate() - 60);
    await makeSale(7, old.toISOString());

    const res = await statsGet(new Request(`https://x.test/api/products/${productId}/sales-stats`), { params: { id: productId } });
    const body = await res.json() as { week: number; month: number; total: number };
    // week/month toujours 5 (de la vente « en cours » du test précédent),
    // jamais +7 — mais le total, lui, n'a aucune restriction de date.
    expect(body.week).toBe(5);
    expect(body.month).toBe(5);
    expect(body.total).toBe(12);
  });

  it("n'inclut pas les ventes d'un AUTRE produit", async () => {
    const taxRate = await query<{ id: string }>(
      `SELECT id FROM tax_rates WHERE organization_id = $1 LIMIT 1`,
      [organizationId],
    );
    const other = await query<{ id: string }>(
      `INSERT INTO products (organization_id, name, sku, tax_rate_id, sale_price_ttc)
       VALUES ($1, 'Autre article', 'AUTRE-TEST', $2, 12) RETURNING id`,
      [organizationId, taxRate.rows[0]!.id],
    );
    const sale = await query<{ id: string }>(
      `INSERT INTO sales (organization_id, store_id, register_id, user_id, status,
         total_ht, total_tva, total_ttc, tva_breakdown, validated_at, receipt_number)
       VALUES ($1,$2,$3,$4,'validated', 10, 2, 12, '[]'::jsonb, now(), $5) RETURNING id`,
      [organizationId, storeId, registerId, userId, `R-PSS-OTHER-${randomUUID().slice(0, 8)}`],
    );
    await query(
      `INSERT INTO sale_lines (organization_id, sale_id, line_index, label, product_id, unit_price_ttc, quantity,
         discount_amount, tax_rate, tax_rate_code, line_ht, line_tva, line_ttc)
       VALUES ($1,$2,0,'Autre article',$3,12,99,0,20,'TVA20',10,2,12)`,
      [organizationId, sale.rows[0]!.id, other.rows[0]!.id],
    );

    const res = await statsGet(new Request(`https://x.test/api/products/${productId}/sales-stats`), { params: { id: productId } });
    const body = await res.json() as { week: number; total: number };
    // Toujours 5 / 12 (des ventes des tests précédents), jamais 99/104/111.
    expect(body.week).toBe(5);
    expect(body.total).toBe(12);
  });
});
