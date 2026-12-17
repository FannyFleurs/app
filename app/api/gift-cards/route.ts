import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth/guards';
import { parseJson, jsonError } from '@/lib/validation/api';
import { GiftCardService } from '@/lib/services/gift-card-service';
import { audit } from '@/lib/audit/log';
import { query } from '@/lib/db/client';

const createSchema = z.object({
  amount: z.number().positive(),
  expires_at: z.string().optional().nullable(),
  buyer_id: z.string().uuid().optional().nullable(),
  buyer_name: z.string().max(160).optional(),
  buyer_phone: z.string().max(40).optional(),
  buyer_email: z.string().max(160).optional(),
  beneficiary_id: z.string().uuid().optional().nullable(),
  kind: z.enum(['gift_card', 'voucher']).optional(),
  // Code d'une carte/bon déjà existant à reprendre (sinon généré).
  code: z.string().trim().min(4).max(40).optional().nullable(),
});

export async function GET(req: Request) {
  const g = await requirePermission('pos.use');
  if ('response' in g) return g.response;
  const url = new URL(req.url);
  const q = url.searchParams.get('q');
  if (q) {
    const rows = await GiftCardService.search(g.user.organizationId, q, 50);
    return NextResponse.json({ gift_cards: rows });
  }
  // Détection runtime des colonnes optionnelles ajoutées par migrations.
  const colsRes = await query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
      WHERE table_name = 'gift_cards'`,
  );
  const cols = new Set(colsRes.rows.map((r) => r.column_name));
  const has = (c: string) => cols.has(c);

  // SELECT défensif : on n'utilise que les colonnes qui existent vraiment.
  // Préfixées `gc.` : online_gift_card_orders (jointe plus bas pour calculer
  // l'origine) a elle-même une colonne `buyer_name`, sans quoi la colonne
  // deviendrait ambiguë.
  const buyerCols = has('buyer_name')
    ? `gc.buyer_name, gc.buyer_phone, gc.buyer_email`
    : `NULL AS buyer_name, NULL AS buyer_phone, NULL AS buyer_email`;
  const benefCol = has('beneficiary_id') ? `gc.beneficiary_id` : `NULL AS beneficiary_id`;
  // Colonne `kind` (migration 0054) : bon d'achat vs carte cadeau. Défaut
  // 'gift_card' quand la migration n'est pas encore appliquée.
  const kindCol = has('kind') ? `gc.kind` : `'gift_card' AS kind`;

  let rows: Array<Record<string, unknown>> = [];
  try {
    const r = await query<Record<string, unknown>>(
      // Origine : gc.sale_id posé UNIQUEMENT par une vraie vente POS
      // (SaleService.validate, en SQL direct) ; une carte vendue en ligne
      // n'a jamais de sale_id (GiftCardService.create ne le renseigne pas)
      // mais est TOUJOURS référencée par online_gift_card_orders.gift_card_id
      // (fulfillOnlineGiftCardCheckout) ; ce qui n'est ni l'un ni l'autre a
      // été ajouté manuellement (ex. Fidélité -> Ajouter, GiftCardService
      // .create appelé directement, sans vente).
      `SELECT gc.id, gc.code, gc.initial_amount::text, gc.balance::text, gc.status,
              gc.issued_at, gc.expires_at,
              ${buyerCols},
              ${benefCol},
              ${kindCol},
              CASE
                WHEN gc.sale_id IS NOT NULL THEN 'pos'
                WHEN ogco.id IS NOT NULL THEN 'online'
                ELSE 'manual'
              END AS origin
         FROM gift_cards gc
         LEFT JOIN online_gift_card_orders ogco ON ogco.gift_card_id = gc.id
        WHERE gc.organization_id = $1
        ORDER BY gc.issued_at DESC
        LIMIT 200`,
      [g.user.organizationId],
    );
    rows = r.rows;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[gift_cards.list] SELECT échoué :', err);
    return NextResponse.json({ gift_cards: [], error: (err as Error).message }, { status: 200 });
  }

  // Enrichissement bénéficiaire : on récupère les clients liés dans une
  // 2e requête (plus robuste qu'un JOIN qui dépend du schéma).
  const beneficiaryIds = Array.from(
    new Set(rows.map((r) => r.beneficiary_id).filter(Boolean) as string[]),
  );
  if (beneficiaryIds.length > 0) {
    try {
      const custs = await query<{
        id: string; first_name: string | null; last_name: string | null;
        company_name: string | null; phone: string | null;
      }>(
        `SELECT id, first_name, last_name, company_name, phone
           FROM customers
          WHERE id = ANY($1::uuid[])`,
        [beneficiaryIds],
      );
      const byId = new Map(custs.rows.map((c) => [c.id, c]));
      rows = rows.map((r) => {
        const c = r.beneficiary_id ? byId.get(r.beneficiary_id as string) : undefined;
        if (!c) return r;
        const name = c.company_name
          || [c.first_name, c.last_name].filter(Boolean).join(' ').trim()
          || null;
        return { ...r, beneficiary_name: name, beneficiary_phone: c.phone };
      });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[gift_cards.list] enrichissement clients échoué :', err);
    }
  }

  return NextResponse.json({ gift_cards: rows });
}

export async function POST(req: Request) {
  const g = await requirePermission('pos.use');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, createSchema);
  if ('response' in parsed) return parsed.response;
  const d = parsed.data;
  try {
    const out = await GiftCardService.create({
      organizationId: g.user.organizationId,
      userId: g.user.id,
      amount: d.amount,
      expiresAt: d.expires_at,
      buyer: {
        id: d.buyer_id,
        name: d.buyer_name,
        phone: d.buyer_phone,
        email: d.buyer_email,
      },
      beneficiaryId: d.beneficiary_id,
      kind: d.kind,
      code: d.code,
    });
    await audit({
      organizationId: g.user.organizationId, userId: g.user.id,
      action: 'gift_cards.create', entityType: 'gift_card', entityId: out.id,
      payload: { amount: d.amount, code: out.code, kind: d.kind ?? 'gift_card' },
    });
    return NextResponse.json(out, { status: 201 });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[gift_cards.create]', err);
    const m = (err as Error).message ?? '';
    if (m === 'CODE_ALREADY_EXISTS') {
      return NextResponse.json(
        { error: 'CODE_ALREADY_EXISTS', message: 'Ce code existe déjà : reprenez un autre numéro.' },
        { status: 409 },
      );
    }
    const hint = m.includes('buyer_name') || m.includes('column')
      ? 'Migration manquante : exécutez `npm run db:migrate` (0006_gift_card_buyer.sql).'
      : m;
    return NextResponse.json({ error: 'INTERNAL_ERROR', message: hint }, { status: 500 });
  }
}
