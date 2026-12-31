import { NextResponse } from 'next/server';
import { z } from 'zod';
import { query, withTransaction } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { parseJson, jsonError } from '@/lib/validation/api';
import { audit } from '@/lib/audit/log';

const patchSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  short_description: z.string().max(500).nullable().optional(),
  long_description: z.string().max(5000).nullable().optional(),
  category_id: z.string().uuid().nullable().optional(),
  supplier_id: z.string().uuid().nullable().optional(),
  discount_type: z.enum(['percent', 'amount']).nullable().optional(),
  discount_value: z.number().min(0).nullable().optional(),
  discount_starts_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  discount_ends_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  sku: z.string().max(80).nullable().optional(),
  barcode: z.string().max(80).nullable().optional(),
  extra_barcodes: z.array(z.string().max(80)).max(50).optional(),
  image_url: z.string().max(500).nullable().optional(),
  unit: z.string().max(20).optional(),
  tax_rate_id: z.string().uuid().optional(),
  sale_price_ttc: z.number().min(0).optional(),
  purchase_price_ht: z.number().min(0).nullable().optional(),
  transport_cost_ht: z.number().min(0).nullable().optional(),
  price_change_reason: z.string().max(200).optional(),
  price_is_free: z.boolean().optional(),
  track_stock: z.boolean().optional(),
  is_seasonal: z.boolean().optional(),
  is_top_product: z.boolean().optional(),
  no_discount: z.boolean().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  is_customizable: z.boolean().optional(),
  visible_in_pos: z.boolean().optional(),
  is_active: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  store_ids: z.array(z.string().uuid()).optional(),
}).refine(
  (d) => !d.discount_starts_at || !d.discount_ends_at || d.discount_starts_at <= d.discount_ends_at,
  { message: 'DATE_RANGE_INVALID', path: ['discount_ends_at'] },
);

/**
 * Suppression d'un article.
 * - S'il a déjà été vendu (sale_lines) ou est référencé ailleurs (commandes,
 *   avoirs…), on l'ARCHIVE (is_active = false) : l'historique fiscal reste
 *   intact et l'article disparaît des listes.
 * - Sinon, suppression définitive.
 */
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const g = await requirePermission('products.write');
  if ('response' in g) return g.response;

  const exists = await query(
    `SELECT id FROM products WHERE id = $1 AND organization_id = $2`,
    [params.id, g.user.organizationId],
  );
  if (exists.rowCount === 0) return jsonError('NOT_FOUND', 404);

  // Vendu ? → archivage (jamais de suppression dure : sale_lines est en
  // ON DELETE CASCADE, ce qui effacerait des lignes de vente fiscales).
  const sold = await query(
    `SELECT 1 FROM sale_lines WHERE product_id = $1 LIMIT 1`,
    [params.id],
  );
  if (sold.rowCount && sold.rowCount > 0) {
    await query(
      `UPDATE products SET is_active = FALSE, visible_in_pos = FALSE, updated_at = now()
        WHERE id = $1 AND organization_id = $2`,
      [params.id, g.user.organizationId],
    );
    await audit({
      organizationId: g.user.organizationId, userId: g.user.id,
      action: 'products.archive', entityType: 'product', entityId: params.id,
      payload: { reason: 'has_sales' },
    });
    return NextResponse.json({ archived: true });
  }

  // Jamais vendu : suppression définitive. Si une autre référence RESTRICT
  // bloque (commande, avoir…), on retombe sur l'archivage.
  try {
    await query(`DELETE FROM products WHERE id = $1 AND organization_id = $2`, [params.id, g.user.organizationId]);
    await audit({
      organizationId: g.user.organizationId, userId: g.user.id,
      action: 'products.delete', entityType: 'product', entityId: params.id,
      payload: {},
    });
    return NextResponse.json({ deleted: true });
  } catch (e) {
    if ((e as { code?: string }).code === '23503') {
      await query(
        `UPDATE products SET is_active = FALSE, visible_in_pos = FALSE, updated_at = now()
          WHERE id = $1 AND organization_id = $2`,
        [params.id, g.user.organizationId],
      );
      await audit({
        organizationId: g.user.organizationId, userId: g.user.id,
        action: 'products.archive', entityType: 'product', entityId: params.id,
        payload: { reason: 'referenced' },
      });
      return NextResponse.json({ archived: true });
    }
    throw e;
  }
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const g = await requirePermission('products.write');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, patchSchema);
  if ('response' in parsed) return parsed.response;
  const patch = parsed.data;

  await withTransaction(async (client) => {
    const cur = await client.query<{
      id: string; sale_price_ttc: string;
    }>(
      `SELECT id, sale_price_ttc FROM products
        WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
      [params.id, g.user.organizationId],
    );
    if (cur.rowCount === 0) {
      throw Object.assign(new Error('NOT_FOUND'), { status: 404 });
    }

    if (
      patch.sale_price_ttc != null &&
      Number(cur.rows[0]!.sale_price_ttc) !== patch.sale_price_ttc
    ) {
      await client.query(
        `INSERT INTO product_price_history
          (organization_id, product_id, old_price_ttc, new_price_ttc, reason, user_id)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          g.user.organizationId,
          params.id,
          Number(cur.rows[0]!.sale_price_ttc),
          patch.sale_price_ttc,
          patch.price_change_reason ?? null,
          g.user.id,
        ],
      );
    }

    // Détection runtime des colonnes optionnelles ajoutées par migrations
    // ultérieures (0008 is_top_product, 0012 no_discount). On les ignore
    // silencieusement si la migration n'a pas encore été appliquée.
    let hasTopCol = true;
    let hasNdCol = true;
    let hasColorCol = true;
    let hasStoreIdsCol = true;
    let hasSupplierCol = true;
    let hasDiscountCol = true;
    let hasDiscountDatesCol = true;
    let hasTransportCol = true;
    let hasExtraBarcodesCol = true;
    if (patch.is_top_product != null || patch.no_discount != null
        || patch.color !== undefined || patch.store_ids !== undefined
        || patch.supplier_id !== undefined
        || patch.transport_cost_ht !== undefined
        || patch.extra_barcodes !== undefined
        || patch.discount_type !== undefined || patch.discount_value !== undefined
        || patch.discount_starts_at !== undefined || patch.discount_ends_at !== undefined) {
      const colCheck = await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_name = 'products'
            AND column_name IN ('is_top_product','no_discount','color','store_ids','supplier_id','discount_type','discount_value','discount_starts_at','transport_cost_ht','extra_barcodes')`,
      );
      const set = new Set(colCheck.rows.map((r) => r.column_name));
      hasTopCol = set.has('is_top_product');
      hasNdCol = set.has('no_discount');
      hasColorCol = set.has('color');
      hasStoreIdsCol = set.has('store_ids');
      hasSupplierCol = set.has('supplier_id');
      hasDiscountCol = set.has('discount_type');
      hasDiscountDatesCol = set.has('discount_starts_at');
      hasTransportCol = set.has('transport_cost_ht');
      hasExtraBarcodesCol = set.has('extra_barcodes');
    }

    const setParts: string[] = ['updated_by = $1', 'updated_at = now()'];
    const values: unknown[] = [g.user.id];
    let i = 2;
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'price_change_reason') continue;
      if (k === 'is_top_product' && !hasTopCol) continue;
      if (k === 'no_discount' && !hasNdCol) continue;
      if (k === 'color' && !hasColorCol) continue;
      if (k === 'store_ids' && !hasStoreIdsCol) continue;
      if (k === 'transport_cost_ht' && !hasTransportCol) continue;
      if (k === 'supplier_id' && !hasSupplierCol) continue;
      if ((k === 'discount_type' || k === 'discount_value') && !hasDiscountCol) continue;
      if ((k === 'discount_starts_at' || k === 'discount_ends_at') && !hasDiscountDatesCol) continue;
      if (k === 'extra_barcodes') {
        if (!hasExtraBarcodesCol) continue;
        // Nettoyage : trim, retrait des vides, dédoublonnage, exclusion du code
        // principal (barcode) présent dans ce même patch ou en base.
        const main = (patch.barcode ?? '').trim();
        const seen = new Set<string>();
        const cleaned: string[] = [];
        for (const raw of (v as string[])) {
          const c = (raw ?? '').trim();
          if (!c || (main && c === main) || seen.has(c)) continue;
          seen.add(c); cleaned.push(c);
        }
        setParts.push(`extra_barcodes = $${i++}`);
        values.push(cleaned);
        continue;
      }
      setParts.push(`${k} = $${i++}`);
      values.push(v);
    }
    values.push(params.id, g.user.organizationId);
    await client.query(
      `UPDATE products SET ${setParts.join(', ')}
        WHERE id = $${i++} AND organization_id = $${i}`,
      values,
    );
  });

  await audit({
    organizationId: g.user.organizationId, userId: g.user.id,
    action: 'products.update', entityType: 'product', entityId: params.id,
    payload: patch,
  });

  return NextResponse.json({ ok: true });
}
