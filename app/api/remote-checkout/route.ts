import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth/guards';
import { storeInOrg } from '@/lib/auth/stores-server';
import { parseJson, jsonError } from '@/lib/validation/api';
import { createRemoteCheckoutSale } from '@/lib/services/remote-checkout';

const schema = z.object({
  store_id: z.string().uuid(),
  label: z.string().trim().min(1).max(200),
  amount_ttc: z.number().positive().max(100000),
  category_id: z.string().uuid(),
  method: z.enum(['card', 'check', 'transfer', 'other']),
  reference: z.string().trim().max(200).optional(),
});

const ERR: Record<string, { status: number; message: string }> = {
  LABEL_REQUIRED: { status: 400, message: 'Libellé requis.' },
  AMOUNT_INVALID: { status: 400, message: 'Montant invalide.' },
  CATEGORY_NOT_FOUND: { status: 400, message: 'Catégorie introuvable ou inactive.' },
  TAX_RATE_NOT_FOUND: { status: 400, message: 'Aucun taux de TVA actif configuré pour cette organisation.' },
  STORE_NOT_FOUND: { status: 404, message: 'Boutique introuvable.' },
};

/**
 * Encaissement à distance (back-office) : acompte/solde de prestation
 * (ex. fleurissement mariage) réglé par virement, sans se connecter à la
 * caisse de la boutique concernée — voir lib/services/remote-checkout.ts.
 */
export async function POST(req: Request) {
  const g = await requirePermission('invoices.create');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, schema);
  if ('response' in parsed) return parsed.response;
  const d = parsed.data;

  if (!(await storeInOrg(d.store_id, g.user.organizationId))) {
    return jsonError('STORE_NOT_FOUND', 404, { message: ERR.STORE_NOT_FOUND!.message });
  }

  try {
    const out = await createRemoteCheckoutSale({
      organizationId: g.user.organizationId,
      userId: g.user.id,
      storeId: d.store_id,
      label: d.label,
      amountTtc: d.amount_ttc,
      categoryId: d.category_id,
      method: d.method,
      reference: d.reference,
    });
    return NextResponse.json({ sale_id: out.saleId, receipt_number: out.receiptNumber }, { status: 201 });
  } catch (err) {
    const code = (err as Error).message;
    const mapped = ERR[code];
    if (mapped) return jsonError(code, mapped.status, { message: mapped.message });
    // eslint-disable-next-line no-console
    console.error('[remote_checkout.create]', err);
    return jsonError('INTERNAL_ERROR', 500, { message: 'Échec de l’encaissement.' });
  }
}
