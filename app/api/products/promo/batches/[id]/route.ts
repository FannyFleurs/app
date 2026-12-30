import { NextResponse } from 'next/server';
import { z } from 'zod';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { parseJson, jsonError } from '@/lib/validation/api';
import { audit } from '@/lib/audit/log';

export const dynamic = 'force-dynamic';

/**
 * Données d'impression d'un lot — relit les articles À L'INSTANT PRÉSENT
 * (prix, remise, stock), pas un instantané figé au moment de l'enregistrement
 * : le lot peut être repris plusieurs jours après, le stock a pu bouger.
 */
export async function GET(req: Request, { params }: { params: { id: string } }) {
  const g = await requirePermission('products.read');
  if ('response' in g) return g.response;

  const batch = await query<{
    id: string; store_id: string; op_name: string;
    starts_at: string; ends_at: string; status: string;
  }>(
    `SELECT id, store_id, op_name, starts_at::text, ends_at::text, status
       FROM commercial_operation_batches
      WHERE id = $1 AND organization_id = $2`,
    [params.id, g.user.organizationId],
  );
  if (batch.rowCount === 0) return jsonError('NOT_FOUND', 404);
  const b = batch.rows[0]!;

  const { rows: items } = await query<{
    id: string; name: string; barcode: string | null;
    sale_price_ttc: string; discount_value: string | null; stock_qty: string | null;
  }>(
    `SELECT p.id, p.name, p.barcode, p.sale_price_ttc::text, p.discount_value::text,
            (SELECT SUM(sl.quantity)::text FROM stock_levels sl
              WHERE sl.store_id = $2 AND sl.product_id = p.id) AS stock_qty
       FROM commercial_operation_batch_items i
       JOIN products p ON p.id = i.product_id
      WHERE i.batch_id = $1`,
    [b.id, b.store_id],
  );

  return NextResponse.json({
    batch: { id: b.id, op_name: b.op_name, starts_at: b.starts_at, ends_at: b.ends_at, status: b.status },
    items: items.map((it) => ({
      id: it.id,
      name: it.name,
      barcode: it.barcode,
      sale_price_ttc: Number(it.sale_price_ttc),
      discount_pct: it.discount_value != null ? Number(it.discount_value) : 0,
      stock_qty: it.stock_qty != null ? Number(it.stock_qty) : null,
    })),
  });
}

const patchSchema = z.object({ status: z.literal('printed') });

/** Marque le lot comme imprimé — appelé depuis la caisse juste après l'impression. */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const g = await requirePermission('products.read');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, patchSchema);
  if ('response' in parsed) return parsed.response;

  const r = await query(
    `UPDATE commercial_operation_batches
        SET status = 'printed', printed_at = now(), printed_by = $3
      WHERE id = $1 AND organization_id = $2 AND status = 'pending'`,
    [params.id, g.user.organizationId, g.user.id],
  );
  if (r.rowCount === 0) return jsonError('NOT_FOUND', 404);

  await audit({
    organizationId: g.user.organizationId,
    userId: g.user.id,
    action: 'products.promo.printed',
    entityType: 'commercial_operation_batch',
    entityId: params.id,
  });

  return NextResponse.json({ ok: true });
}
