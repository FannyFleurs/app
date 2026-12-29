import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth/guards';
import { parseJson, jsonError } from '@/lib/validation/api';
import { GiftCardService } from '@/lib/services/gift-card-service';
import { audit } from '@/lib/audit/log';

const schema = z.object({
  new_balance: z.number().min(0),
  reason: z.string().trim().min(1).max(500),
});

const ERR: Record<string, { status: number; message: string }> = {
  GIFT_CARD_NOT_FOUND: { status: 404, message: 'Carte cadeau introuvable.' },
  INVALID_BALANCE: { status: 400, message: 'Montant invalide.' },
  BALANCE_EXCEEDS_INITIAL: { status: 400, message: 'Le solde corrigé ne peut pas dépasser le montant initial de la carte.' },
};

/**
 * Correction manuelle du solde d'une carte cadeau (migration 0110) — motif
 * obligatoire, mouvement tracé (gift_card_movements, append-only).
 */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const g = await requirePermission('gift_cards.correct_balance');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, schema);
  if ('response' in parsed) return parsed.response;

  try {
    const out = await GiftCardService.correctBalance({
      organizationId: g.user.organizationId,
      userId: g.user.id,
      giftCardId: params.id,
      newBalance: parsed.data.new_balance,
      reason: parsed.data.reason,
    });

    await audit({
      organizationId: g.user.organizationId, userId: g.user.id,
      action: 'gift_card.correct_balance', entityType: 'gift_card', entityId: params.id,
      payload: { new_balance: parsed.data.new_balance, reason: parsed.data.reason },
    });

    return NextResponse.json(out);
  } catch (e) {
    const code = (e as Error).message;
    const mapped = ERR[code];
    if (mapped) return jsonError(code, mapped.status, { message: mapped.message });
    // eslint-disable-next-line no-console
    console.error('[gift-cards.correct-balance] échec :', e);
    return jsonError('INTERNAL', 500);
  }
}
