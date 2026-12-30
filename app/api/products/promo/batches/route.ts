import { NextResponse } from 'next/server';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { jsonError } from '@/lib/validation/api';

export const dynamic = 'force-dynamic';

/**
 * Lots d'opération commerciale EN ATTENTE d'impression pour une boutique —
 * repris depuis la caisse (page Étiquettes). Enregistrés depuis le
 * back-office (PATCH /api/products/promo), jamais imprimés depuis là-bas.
 *
 * Un lot peut mélanger plusieurs catégories (préparé en plusieurs fois, ou
 * sans filtre de catégorie) : l'impression se fait CATÉGORIE PAR CATÉGORIE
 * (migration 0113 — chaque article retient individuellement s'il a été
 * imprimé), pas tout le lot d'un coup. Un lot disparaît de cette liste une
 * fois tous ses articles imprimés, catégorie par catégorie.
 */
export async function GET(req: Request) {
  const g = await requirePermission('products.read');
  if ('response' in g) return g.response;

  const storeId = new URL(req.url).searchParams.get('store_id');
  if (!storeId) return jsonError('STORE_ID_REQUIRED', 400);

  const { rows: batches } = await query<{
    id: string; op_name: string; starts_at: string; ends_at: string; created_at: string;
  }>(
    `SELECT b.id, b.op_name, b.starts_at::text, b.ends_at::text, b.created_at::text
       FROM commercial_operation_batches b
      WHERE b.organization_id = $1 AND b.store_id = $2
        AND EXISTS (
          SELECT 1 FROM commercial_operation_batch_items i
           WHERE i.batch_id = b.id AND i.printed_at IS NULL
        )
      ORDER BY b.created_at DESC
      LIMIT 50`,
    [g.user.organizationId, storeId],
  );
  if (batches.length === 0) return NextResponse.json({ batches: [] });

  const { rows: cats } = await query<{
    batch_id: string; category_id: string | null; category_name: string | null; item_count: string;
  }>(
    `SELECT i.batch_id, p.category_id, c.name AS category_name, COUNT(*)::text AS item_count
       FROM commercial_operation_batch_items i
       JOIN products p ON p.id = i.product_id
       LEFT JOIN product_categories c ON c.id = p.category_id
      WHERE i.batch_id = ANY($1::uuid[]) AND i.printed_at IS NULL
      GROUP BY i.batch_id, p.category_id, c.name
      ORDER BY c.name NULLS LAST`,
    [batches.map((b) => b.id)],
  );

  return NextResponse.json({
    batches: batches.map((b) => ({
      ...b,
      categories: cats
        .filter((c) => c.batch_id === b.id)
        .map((c) => ({
          category_id: c.category_id,
          category_name: c.category_name ?? 'Sans catégorie',
          item_count: Number(c.item_count),
        })),
    })),
  });
}
