// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Bug remonté en production, en DEUX temps :
 *
 * 1. Le PDF carte cadeau (téléchargement manuel depuis le back-office)
 *    affichait en en-tête l'organisation ("SAS Fanny Fleurs") au lieu de la
 *    boutique concernée — contrairement au ticket imprimé
 *    (cloudprnt/print-gift-card.ts) et à l'email carte cadeau en ligne
 *    (online-gift-card-delivery.ts), qui résolvent déjà correctement le nom
 *    de la boutique. La requête de app/api/gift-cards/[id]/pdf/route.ts ne
 *    joignait jamais `stores`. Corrigé : le NOM affichait déjà la boutique.
 *
 * 2. Mais l'adresse/SIRET/téléphone ET le nom légal (legal_name) restaient
 *    ceux de l'ORGANISATION (toujours joints depuis `organizations`) — l'en-
 *    tête affichait donc quand même "SAS Fanny Fleurs" (legal_name) sous le
 *    nom de la boutique, avec l'adresse de l'organisation. Corrigé ici :
 *    adresse/SIRET/téléphone viennent désormais du paramétrage TICKET propre
 *    à la boutique (Réglages → Ticket, `loadReceiptSettings`, même source
 *    que cloudprnt/print-gift-card.ts), jamais de l'organisation ; plus
 *    aucun `legal_name` d'organisation n'est transmis.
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
      `INSERT INTO organizations (name, legal_name, siret, address)
       VALUES ($1, 'SAS Fanny Fleurs', '111222333', '{"line1":"1 rue du Siège","zip":"75001","city":"Paris"}')
       RETURNING id`,
      [`Test Gift Card PDF Header ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'BA', 'Boutique Bastille') RETURNING id`,
      [organizationId],
    );
    storeId = store.rows[0]!.id;
    await query(
      `INSERT INTO settings (organization_id, key, value)
       VALUES ($1, $2, $3::jsonb)`,
      [
        organizationId, `receipt:${storeId}`,
        JSON.stringify({ address_line1: '12 rue de Bastille', address_zip_city: '75011 Paris', siret: '98765432100012', phone: '0102030405' }),
      ],
    );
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
    const orgArg = renderGiftCardPdf.mock.calls[0]![1] as {
      name: string; legal_name?: string;
      address: { line1?: string; zip?: string; city?: string } | null;
      siret: string | null; phone: string | null;
    };
    expect(orgArg.name).toBe('Boutique Bastille');
    // Ni le nom légal, ni l'adresse/SIRET de l'ORGANISATION : seulement le
    // paramétrage ticket de LA BOUTIQUE (settings['receipt:<storeId>']).
    expect(orgArg.legal_name).toBeUndefined();
    expect(orgArg.address).toEqual({ line1: '12 rue de Bastille', zip: '', city: '75011 Paris' });
    expect(orgArg.siret).toBe('98765432100012');
    expect(orgArg.phone).toBe('0102030405');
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
    const orgArg = renderGiftCardPdf.mock.calls[0]![1] as {
      name: string; address: unknown; siret: string | null; phone: string | null;
    };
    expect(orgArg.name).toMatch(/^Test Gift Card PDF Header/);
    // Toujours pas l'adresse/SIRET de l'organisation, même dans ce repli.
    expect(orgArg.address).toBeNull();
    expect(orgArg.siret).toBeNull();
    expect(orgArg.phone).toBeNull();
  });
});
