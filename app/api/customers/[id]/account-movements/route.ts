import { NextResponse } from 'next/server';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { jsonError } from '@/lib/validation/api';

export const dynamic = 'force-dynamic';

/**
 * Historique complet (migration 0109) des mouvements du solde « en compte »
 * d'UN client — vente mise en compte, annulation, retour, règlement,
 * correction manuelle — le plus récent en premier.
 */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const g = await requirePermission('settings.read');
  if ('response' in g) return g.response;

  const cust = await query<{ id: string }>(
    `SELECT id FROM customers WHERE id = $1 AND organization_id = $2`,
    [params.id, g.user.organizationId],
  );
  if (cust.rowCount === 0) return jsonError('CUSTOMER_NOT_FOUND', 404);

  const { rows } = await query<{
    id: string; movement_type: string; amount_delta: string; balance_after: string;
    method: string | null; reference: string | null; reason: string | null;
    store: string | null; user_name: string | null; created_at: string;
    receipt_number: string | null; invoice_number: string | null;
  }>(
    `SELECT m.id, m.movement_type, m.amount_delta::text, m.balance_after::text,
            m.method, m.reference, m.reason,
            st.name AS store, u.full_name AS user_name, m.created_at::text,
            s.receipt_number, i.number AS invoice_number
       FROM customer_account_movements m
       LEFT JOIN stores st ON st.id = m.store_id
       LEFT JOIN users u ON u.id = m.user_id
       LEFT JOIN sales s ON s.id = m.sale_id
       LEFT JOIN invoices i ON i.id = m.invoice_id
      WHERE m.customer_id = $1 AND m.organization_id = $2
      ORDER BY m.created_at DESC
      LIMIT 500`,
    [params.id, g.user.organizationId],
  );

  return NextResponse.json({
    movements: rows.map((r) => ({
      id: r.id,
      movement_type: r.movement_type,
      amount_delta: Number(r.amount_delta),
      balance_after: Number(r.balance_after),
      method: r.method,
      reference: r.reference,
      reason: r.reason,
      store: r.store,
      user_name: r.user_name,
      created_at: r.created_at,
      receipt_number: r.receipt_number,
      invoice_number: r.invoice_number,
    })),
  });
}
