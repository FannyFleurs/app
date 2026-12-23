import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth/guards';
import { parseJson, jsonError } from '@/lib/validation/api';
import { InvoiceService } from '@/lib/services/invoice-service';
import { audit } from '@/lib/audit/log';

const schema = z.object({
  // Motif obligatoire (traçabilité) — ex. "Générée par erreur (facturation
  // mensuelle mobile)".
  reason: z.string().min(1).max(500),
});

const ERR: Record<string, { status: number; message: string }> = {
  INVOICE_NOT_FOUND: { status: 404, message: 'Facture introuvable.' },
  NOT_A_PERIOD_INVOICE: { status: 400, message: 'Seules les factures de période (facturation mensuelle) peuvent être annulées ici — pour une facture liée à une vente, annulez la vente depuis Ma journée/les tickets.' },
  INVOICE_ALREADY_CANCELLED: { status: 409, message: 'Cette facture est déjà annulée.' },
  INVOICE_ALREADY_SETTLED: { status: 409, message: 'Cette facture est déjà réglée (totalement ou partiellement) : contactez le support pour un avoir.' },
  REASON_REQUIRED: { status: 400, message: 'Indiquez un motif d\'annulation.' },
};

/**
 * Annule une facture de période (générée par la facturation mensuelle),
 * typiquement après une génération par erreur. Voir
 * InvoiceService.cancelPeriodInvoice pour les règles exactes.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const g = await requirePermission('invoices.create');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, schema);
  if ('response' in parsed) return parsed.response;

  try {
    const out = await InvoiceService.cancelPeriodInvoice({
      organizationId: g.user.organizationId,
      userId: g.user.id,
      invoiceId: params.id,
      reason: parsed.data.reason,
    });
    await audit({
      organizationId: g.user.organizationId, userId: g.user.id,
      action: 'invoice.cancel', entityType: 'invoice', entityId: params.id,
      payload: { number: out.number, released_sale_count: out.released_sale_count, reason: parsed.data.reason },
    });
    return NextResponse.json(out);
  } catch (e) {
    const code = (e as Error).message;
    const mapped = ERR[code];
    if (mapped) return jsonError(code, mapped.status, { message: mapped.message });
    // eslint-disable-next-line no-console
    console.error('[invoices.cancel] échec :', e);
    return jsonError('INTERNAL', 500);
  }
}
