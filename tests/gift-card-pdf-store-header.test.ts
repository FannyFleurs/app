// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Bug remonté en production : le PDF carte cadeau (téléchargement manuel
 * depuis le back-office) affichait en en-tête l'organisation ("SAS Fanny
 * Fleurs") au lieu de la boutique concernée — contrairement au ticket
 * imprimé (cloudprnt/print-gift-card.ts) et à l'email carte cadeau en ligne
 * (online-gift-card-delivery.ts), qui résolvent déjà correctement le nom de
 * la boutique. La requête de app/api/gift-cards/[id]/pdf/route.ts ne
 * joignait jamais `stores`.
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const renderGiftCardPdf = vi.fn(async (..._args: unknown[]) => Buffer.from('%PDF-FAKE'));
vi.mock('@/lib/services/gift-card-pdf', () => ({ renderGiftCardPdf: (...args: unknown[]) => renderGiftCardPdf(...args) }));

const { GET: pdfGet } = await import('@/app/api/gift-cards/[id]/pdf/route');

describe.skipIf(!hasDb)('/api/gift-cards/[id]/pdf — en-tête boutique, pas organisation', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, 'SAS Fanny Fleurs') RETURNING id`,
      [`Test Gift Card PDF Header ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'BA', 'Boutique Bastille') RETURNING id`,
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
      [organizationId, `gcph-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
  });

  afterAll(async () => { await pool.end(); });

  it("une carte vendue en boutique affiche le nom de LA BOUTIQUE, pas celui de l'organisation", async () => {
    const sale = await query<{ id: string }>(
      `INSERT INTO sales (organization_id, store_id, register_id, user_id, status, validated_at, total_ttc, total_ht, total_tva, receipt_number)
       VALUES ($1, $2, $3, $4, 'validated', now(), 50, 50, 0, 'R-GCPH-0001') RETURNING id`,
      [organizationId, storeId, registerId, userId],
    );
    const gc = await query<{ id: string }>(
      `INSERT INTO gift_cards (organization_id, sale_id, code, initial_amount, balance, issued_at)
       VALUES ($1, $2, $3, 50, 50, now()) RETURNING id`,
      [organizationId, sale.rows[0]!.id, randomUUID()],
    );

    renderGiftCardPdf.mockClear();
    const res = await pdfGet(new Request(`https://x.test/api/gift-cards/${gc.rows[0]!.id}/pdf`), { params: { id: gc.rows[0]!.id } });
    expect(res.status).toBe(200);
    expect(renderGiftCardPdf).toHaveBeenCalledTimes(1);
    const orgArg = renderGiftCardPdf.mock.calls[0]![1] as { name: string; legal_name: string };
    expect(orgArg.name).toBe('Boutique Bastille');
    expect(orgArg.legal_name).toBe('SAS Fanny Fleurs');
  });

  it("une carte sans vente/boutique associée retombe sur le nom de l'organisation (pas de crash)", async () => {
    const gc = await query<{ id: string }>(
      `INSERT INTO gift_cards (organization_id, sale_id, code, initial_amount, balance, issued_at)
       VALUES ($1, NULL, $2, 30, 30, now()) RETURNING id`,
      [organizationId, randomUUID()],
    );

    renderGiftCardPdf.mockClear();
    const res = await pdfGet(new Request(`https://x.test/api/gift-cards/${gc.rows[0]!.id}/pdf`), { params: { id: gc.rows[0]!.id } });
    expect(res.status).toBe(200);
    const orgArg = renderGiftCardPdf.mock.calls[0]![1] as { name: string };
    expect(orgArg.name).toMatch(/^Test Gift Card PDF Header/);
  });
});
