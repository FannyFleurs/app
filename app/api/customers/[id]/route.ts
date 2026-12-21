import { NextResponse } from 'next/server';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { parseJson, jsonError } from '@/lib/validation/api';
import { customerInputSchema } from '@/lib/validation/customer';
import { audit } from '@/lib/audit/log';

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const g = await requirePermission('customers.read');
  if ('response' in g) return g.response;

  const cust = await query(
    `SELECT id, type, first_name, last_name, company_name, email, billing_email, phone,
            siret, siren, vat_number, public_service_code, commitment_number,
            address, consent_email, consent_sms,
            internal_notes, loyalty_code, default_discount_pct, loyalty_enabled,
            payment_terms, billing_frequency, created_at, archived_at
       FROM customers WHERE id = $1 AND organization_id = $2`,
    [params.id, g.user.organizationId],
  );
  if (cust.rowCount === 0) return jsonError('NOT_FOUND', 404);

  const sales = await query(
    `SELECT id, receipt_number, total_ttc::text, validated_at
       FROM sales
      WHERE customer_id = $1 AND status = 'validated'
      ORDER BY validated_at DESC LIMIT 50`,
    [params.id],
  );

  // Total fidélité tous groupes (fidélité segmentée possible en Croissance+).
  const loyalty = await query<{ total: string | null }>(
    `SELECT SUM(points_balance)::text AS total FROM loyalty_accounts WHERE customer_id = $1`,
    [params.id],
  );

  // Boutique(s) où ce client a déjà acheté — un client est global à
  // l'organisation (aucune colonne store_id sur `customers`), c'est donc
  // purement constaté depuis son historique de ventes. Requête dédiée (pas
  // de LIMIT, contrairement à `sales` ci-dessus) : un client avec plus de 50
  // ventes au total ne doit jamais faire disparaître une boutique plus
  // ancienne de la liste.
  const stores = await query<{ id: string; name: string }>(
    `SELECT DISTINCT st.id, st.name
       FROM sales s
       JOIN stores st ON st.id = s.store_id
      WHERE s.customer_id = $1 AND s.status = 'validated'
      ORDER BY st.name`,
    [params.id],
  );

  return NextResponse.json({
    customer: cust.rows[0],
    sales: sales.rows,
    loyalty_points: loyalty.rows[0]?.total != null ? Number(loyalty.rows[0].total) : null,
    stores: stores.rows,
  });
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const g = await requirePermission('customers.write');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, customerInputSchema);
  if ('response' in parsed) return parsed.response;
  const c = parsed.data;

  const email = c.email && c.email.length > 0 ? c.email : null;
  const billingEmail = c.billing_email && c.billing_email.length > 0 ? c.billing_email : null;
  const res = await query(
    `UPDATE customers SET
       type = $3, first_name = initcap($4), last_name = initcap($5), company_name = $6,
       email = $7, billing_email = $8, phone = $9, siret = $10, siren = $11, vat_number = $12,
       public_service_code = $13, commitment_number = $14,
       address = $15, consent_email = $16, consent_sms = $17,
       internal_notes = $18, loyalty_code = $19,
       default_discount_pct = $20, loyalty_enabled = $21,
       payment_terms = $22, billing_frequency = $23,
       updated_by = $24, updated_at = now()
     WHERE id = $1 AND organization_id = $2`,
    [
      params.id, g.user.organizationId, c.type,
      c.first_name ?? null, c.last_name ?? null, c.company_name ?? null,
      email, billingEmail, c.phone ?? null, c.siret ?? null, c.siren ?? null, c.vat_number ?? null,
      c.public_service_code ?? null, c.commitment_number ?? null,
      JSON.stringify(c.address ?? {}),
      c.consent_email ?? false, c.consent_sms ?? false,
      c.internal_notes ?? null, c.loyalty_code ?? null,
      c.default_discount_pct ?? null, c.loyalty_enabled ?? true,
      c.payment_terms ?? null, c.billing_frequency ?? 'manual',
      g.user.id,
    ],
  );
  if (res.rowCount === 0) return jsonError('NOT_FOUND', 404);

  await audit({
    organizationId: g.user.organizationId, userId: g.user.id,
    action: 'customers.update', entityType: 'customer', entityId: params.id,
    payload: { type: c.type },
  });
  return NextResponse.json({ ok: true });
}
