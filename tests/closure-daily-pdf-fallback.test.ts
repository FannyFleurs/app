// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';
import { SaleService } from '@/lib/services/sale-service';
import { CashSessionService } from '@/lib/services/cash-session-service';

/**
 * Demande utilisateur : les boutiques en imprimante IP native (pas de
 * CloudPRNT) n'avaient AUCUN moyen d'imprimer le Z ou le ticket de
 * prélèvement automatique à la clôture — contrairement au ticket de vente
 * classique, qui bascule déjà vers l'app native. Le mécanisme de repli PDF
 * côté client (window.open(), intercepté nativement — HelloPosNativePrintScript.swift,
 * déjà présent dans le build installé) existait pour le prélèvement
 * automatique (`withdrawal_needs_fallback`) mais pas pour le Z : ajoute le
 * même signal `z_needs_fallback` côté /api/closures/daily, et réactive les
 * deux `window.open()` côté ClosuresAdmin.tsx (désactivés en attendant un
 * build natif à jour, maintenant confirmé installé).
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { POST: closuresDailyPost } = await import('@/app/api/closures/daily/route');

describe.skipIf(!hasDb)('/api/closures/daily — repli PDF (z_needs_fallback)', () => {
  let organizationId: string;
  let userId: string;
  let productId: string;
  let businessDate: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Closure PDF Fallback ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `cdpf-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };

    const taxRate = await query<{ id: string }>(
      `INSERT INTO tax_rates (organization_id, code, label, rate) VALUES ($1, 'STD', '20%', 20) RETURNING id`,
      [organizationId],
    );
    const product = await query<{ id: string }>(
      `INSERT INTO products (organization_id, name, unit, tax_rate_id, sale_price_ttc)
       VALUES ($1, 'Bouquet test', 'unité', $2, 50) RETURNING id`,
      [organizationId, taxRate.rows[0]!.id],
    );
    productId = product.rows[0]!.id;
    businessDate = new Date().toISOString().slice(0, 10);
  });

  afterAll(async () => { await pool.end(); });

  async function makeStore(name: string): Promise<{ storeId: string; registerId: string }> {
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, $2, $2) RETURNING id`,
      [organizationId, name],
    );
    const register = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1, $2, 'R1', 'Caisse') RETURNING id`,
      [organizationId, store.rows[0]!.id],
    );
    return { storeId: store.rows[0]!.id, registerId: register.rows[0]!.id };
  }

  async function setSetting(key: string, storeId: string, value: unknown): Promise<void> {
    await query(
      `INSERT INTO settings (organization_id, key, value) VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (organization_id, key) DO UPDATE SET value = EXCLUDED.value`,
      [organizationId, `${key}:${storeId}`, JSON.stringify(value)],
    );
  }

  async function sealWithSale(storeId: string, registerId: string): Promise<Response> {
    await CashSessionService.open({ organizationId, storeId, registerId, userId, openingFloat: 100 });
    const draft = await SaleService.createDraft({ organizationId, storeId, registerId, userId });
    await SaleService.setLines(draft.id, organizationId, [{
      product_id: productId, label: 'Bouquet test', unit_price_ttc: 70, quantity: 1,
      tax_rate: 20, tax_rate_code: 'STD',
    }]);
    await SaleService.validate({
      saleId: draft.id, organizationId, userId,
      payments: [{ method: 'cash', amount: 70, label: 'Espèces' }],
    });
    return closuresDailyPost(new Request('https://x.test/api/closures/daily', {
      method: 'POST',
      body: JSON.stringify({ store_id: storeId, business_date: businessDate }),
    }));
  }

  it('auto_print_z activé, pas d\'imprimante CloudPRNT -> z_needs_fallback: true', async () => {
    const { storeId, registerId } = await makeStore('IP1');
    await setSetting('receipt', storeId, { auto_print_z: true });
    const res = await sealWithSale(storeId, registerId);
    expect(res.status).toBe(201);
    const body = await res.json() as { z_printed: boolean; z_needs_fallback: boolean };
    expect(body.z_printed).toBe(false);
    expect(body.z_needs_fallback).toBe(true);
  });

  it('auto_print_z désactivé -> pas de repli (z_needs_fallback: false)', async () => {
    const { storeId, registerId } = await makeStore('IP2');
    await setSetting('receipt', storeId, { auto_print_z: false });
    const res = await sealWithSale(storeId, registerId);
    expect(res.status).toBe(201);
    const body = await res.json() as { z_printed: boolean; z_needs_fallback: boolean };
    expect(body.z_printed).toBe(false);
    expect(body.z_needs_fallback).toBe(false);
  });

  it('auto_print_z activé ET imprimante CloudPRNT présente -> imprimé, pas de repli', async () => {
    const { storeId, registerId } = await makeStore('IP3');
    await setSetting('receipt', storeId, { auto_print_z: true });
    await query(
      `INSERT INTO cloudprnt_printers (organization_id, store_id, mac, label, role)
       VALUES ($1, $2, $3, 'Imprimante ticket', 'receipt')`,
      [organizationId, storeId, `aa:bb:cc:${randomUUID().slice(0, 8)}`],
    );
    const res = await sealWithSale(storeId, registerId);
    expect(res.status).toBe(201);
    const body = await res.json() as { z_printed: boolean; z_needs_fallback: boolean };
    expect(body.z_printed).toBe(true);
    expect(body.z_needs_fallback).toBe(false);
  });
});
