import { NextResponse } from 'next/server';
import { z } from 'zod';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { parseJson, jsonError } from '@/lib/validation/api';
import { audit } from '@/lib/audit/log';
import { sendOrgEmail } from '@/lib/email/send';
import { buildInvoicePdf } from '@/lib/services/pdf-builders';
import { buildReminderEmail } from '@/lib/services/invoice-reminder';
import { loadInvoiceSignature } from '@/lib/settings/invoice-server';

const schema = z.object({
  email: z.string().email().optional(), // si omis, on prend l'email du client
});

/** Statuts d'une facture encore due (mêmes que la liste « en attente »). */
const REMINDABLE = new Set(['validated', 'sent', 'partially_paid', 'overdue']);

/**
 * Relance par email d'une facture impayée (bouton « Relancer » de la page
 * Facturation). Le message rappelle la date du premier envoi (à défaut, la
 * date d'émission) et joint à nouveau la facture en PDF.
 *
 * Contrairement à l'envoi simple, une relance qui n'est pas réellement
 * partie (email non configuré, erreur du fournisseur) renvoie une erreur :
 * on ne compte pas une relance que le client n'a pas reçue.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const g = await requirePermission('pos.use');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, schema);
  if ('response' in parsed) return parsed.response;

  const inv = await query<{
    id: string; number: string | null; customer_id: string | null; status: string;
    store_id: string | null; issue_date: string | null; sent_at: string | null;
    customer_email: string | null; customer_billing_email: string | null;
  }>(
    `SELECT i.id, i.number, i.customer_id, i.status, i.store_id,
            i.issue_date::text, i.sent_at::text,
            c.email AS customer_email, c.billing_email AS customer_billing_email
       FROM invoices i
       LEFT JOIN customers c ON c.id = i.customer_id
      WHERE i.id = $1 AND i.organization_id = $2`,
    [params.id, g.user.organizationId],
  );
  if (inv.rowCount === 0) return jsonError('NOT_FOUND', 404);
  const invoice = inv.rows[0]!;
  if (!REMINDABLE.has(invoice.status)) {
    return jsonError('NOT_REMINDABLE', 409, { message: 'Cette facture n\'est plus en attente de règlement.' });
  }

  // L'email saisi explicitement prime, sinon l'email de facturation du
  // client (s'il diffère de son email de contact), sinon son email de contact.
  const targetEmail = parsed.data.email?.trim().toLowerCase()
    ?? invoice.customer_billing_email?.toLowerCase()
    ?? invoice.customer_email?.toLowerCase()
    ?? null;
  if (!targetEmail) return jsonError('NO_EMAIL', 400, { message: 'Aucune adresse email pour ce client.' });

  // Adresse saisie pour un client qui n'en avait pas : enregistrée sur sa fiche.
  if (invoice.customer_id && !invoice.customer_email) {
    await query(
      `UPDATE customers SET email = $1, updated_at = now() WHERE id = $2`,
      [targetEmail, invoice.customer_id],
    );
  }

  const pdf = await buildInvoicePdf(invoice.id, g.user.organizationId);
  if (!pdf) return jsonError('NOT_FOUND', 404);

  // Signature personnelle (Réglages -> Factures), commune à toutes les
  // boutiques — prime sur le nom de la boutique émettrice, qui reste le
  // repli tant qu'aucune signature n'est configurée.
  const signature = await loadInvoiceSignature(g.user.organizationId);
  const { subject, html } = buildReminderEmail({
    number: invoice.number,
    sentAt: invoice.sent_at,
    issueDate: invoice.issue_date,
    shopName: signature || pdf.emitter_name,
  });
  const res = await sendOrgEmail({
    organizationId: g.user.organizationId,
    storeId: invoice.store_id,
    to: targetEmail,
    toName: pdf.customer_name ?? undefined,
    subject,
    html,
    attachments: [{ name: `facture-${invoice.number ?? invoice.id}.pdf`, content: pdf.buffer }],
  });

  await audit({
    organizationId: g.user.organizationId,
    userId: g.user.id,
    action: 'invoice.reminder_requested',
    entityType: 'invoice',
    entityId: invoice.id,
    payload: { number: invoice.number, email: targetEmail, delivered: res.ok, error: res.ok ? null : res.error },
  });

  if (!res.ok) {
    if (res.error === 'NOT_CONFIGURED' || res.error === 'DISABLED') {
      return jsonError('EMAIL_NOT_CONFIGURED', 400, { message: 'L\'envoi d\'emails n\'est pas configuré : réglez-le dans Paramètres > Envoi d\'emails (Brevo).' });
    }
    return jsonError('SEND_FAILED', 502, { message: 'L\'email de relance n\'a pas pu être envoyé. Réessayez dans un instant.' });
  }

  const upd = await query<{ last_reminder_at: string; reminder_count: number }>(
    `UPDATE invoices
        SET last_reminder_at = now(), reminder_count = reminder_count + 1
      WHERE id = $1
    RETURNING last_reminder_at::text, reminder_count`,
    [invoice.id],
  );

  return NextResponse.json({
    ok: true,
    email: targetEmail,
    last_reminder_at: upd.rows[0]?.last_reminder_at ?? null,
    reminder_count: upd.rows[0]?.reminder_count ?? null,
  });
}
