import { NextResponse } from 'next/server';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { jsonError } from '@/lib/validation/api';

export const dynamic = 'force-dynamic';

/**
 * Lots d'opération commerciale EN ATTENTE d'impression pour une boutique —
 * repris depuis la caisse (page Étiquettes). Enregistrés depuis le
 * back-office (PATCH /api/products/promo), jamais imprimés depuis là-bas.
 */
export async function GET(req: Request) {
  const g = await requirePermission('products.read');
  if ('response' in g) return g.response;

  const storeId = new URL(req.url).searchParams.get('store_id');
  if (!storeId) return jsonError('STORE_ID_REQUIRED', 400);

  const { rows } = await query<{
    id: string; op_name: string; starts_at: string; ends_at: string;
    created_at: string; item_count: string;
  }>(
    `SELECT b.id, b.op_name, b.starts_at::text, b.ends_at::text, b.created_at::text,
            COUNT(i.id)::text AS item_count
       FROM commercial_operation_batches b
       LEFT JOIN commercial_operation_batch_items i ON i.batch_id = b.id
      WHERE b.organization_id = $1 AND b.store_id = $2 AND b.status = 'pending'
      GROUP BY b.id
      ORDER BY b.created_at DESC
      LIMIT 50`,
    [g.user.organizationId, storeId],
  );

  return NextResponse.json({
    batches: rows.map((r) => ({ ...r, item_count: Number(r.item_count) })),
  });
}
