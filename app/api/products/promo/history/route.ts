import { NextResponse } from 'next/server';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';

export const dynamic = 'force-dynamic';

/**
 * Historique des opérations commerciales (soldes, déstockage…) — TOUS les
 * lots de l'organisation (ou d'une boutique précise), quel que soit leur
 * statut (en attente, imprimés en partie, entièrement imprimés). Contraire
 * de GET /api/products/promo/batches (lots EN ATTENTE pour la caisse) : ici
 * on veut tout revoir, y compris ce qui a déjà été imprimé.
 *
 * Le taux de remise affiché par article est l'INSTANTANÉ figé au moment du
 * lot (commercial_operation_batch_items.discount_pct, migration 0115), pas
 * la remise actuelle du produit — qui a pu changer depuis.
 *
 * `product_id` : ne renvoie que les lots contenant CET article — utilisé par
 * la fiche produit (tuile Remise et promotion) pour retrouver si la remise
 * en cours provient d'une opération commerciale, et proposer de la
 * réimprimer (voir PATCH .../history/[id]), sans dupliquer cette logique.
 */
export async function GET(req: Request) {
  const g = await requirePermission('products.write');
  if ('response' in g) return g.response;

  const url = new URL(req.url);
  const storeId = url.searchParams.get('store_id') || null;
  const productId = url.searchParams.get('product_id') || null;

  const { rows: batches } = await query<{
    id: string; op_name: string; starts_at: string; ends_at: string; status: string;
    created_at: string; printed_at: string | null;
    store_id: string; store_name: string;
  }>(
    `SELECT b.id, b.op_name, b.starts_at::text, b.ends_at::text, b.status,
            b.created_at::text, b.printed_at::text,
            b.store_id, s.name AS store_name
       FROM commercial_operation_batches b
       JOIN stores s ON s.id = b.store_id
      WHERE b.organization_id = $1
        AND ($2::uuid IS NULL OR b.store_id = $2::uuid)
        AND ($3::uuid IS NULL OR EXISTS (
              SELECT 1 FROM commercial_operation_batch_items i
               WHERE i.batch_id = b.id AND i.product_id = $3::uuid
            ))
      ORDER BY b.created_at DESC
      LIMIT 100`,
    [g.user.organizationId, storeId, productId],
  );
  if (batches.length === 0) return NextResponse.json({ batches: [] });

  const { rows: items } = await query<{
    batch_id: string; id: string; product_id: string; name: string; barcode: string | null;
    sale_price_ttc: string; discount_pct: string | null; printed_at: string | null;
    current_discount_type: string | null; current_discount_value: string | null;
  }>(
    `SELECT i.batch_id, i.id, i.product_id, p.name, p.barcode, p.sale_price_ttc::text,
            i.discount_pct::text, i.printed_at::text,
            p.discount_type AS current_discount_type, p.discount_value::text AS current_discount_value
       FROM commercial_operation_batch_items i
       JOIN products p ON p.id = i.product_id
      WHERE i.batch_id = ANY($1::uuid[])
      ORDER BY p.name`,
    [batches.map((b) => b.id)],
  );

  return NextResponse.json({
    batches: batches.map((b) => ({
      ...b,
      items: items.filter((it) => it.batch_id === b.id).map((it) => ({
        id: it.id,
        product_id: it.product_id,
        name: it.name,
        barcode: it.barcode,
        sale_price_ttc: Number(it.sale_price_ttc),
        discount_pct: it.discount_pct != null ? Number(it.discount_pct) : null,
        printed: it.printed_at != null,
        current_discount_type: it.current_discount_type,
        current_discount_value: it.current_discount_value != null ? Number(it.current_discount_value) : null,
      })),
    })),
  });
}
