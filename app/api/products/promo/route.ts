import { NextResponse } from 'next/server';
import { z } from 'zod';
import { query, withTransaction } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { parseJson, jsonError } from '@/lib/validation/api';
import { audit } from '@/lib/audit/log';

export const dynamic = 'force-dynamic';

/** Date du jour en fuseau Paris (aaaa-mm-jj). */
function todayParis(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Paris' });
}

/**
 * Articles candidats à une opération commerciale (soldes, déstockage…) :
 * filtrés par catégorie et, par défaut, au stock de LA boutique demandée.
 * Remise, dates et ventes renvoyées SANS tenir compte de la fenêtre de dates
 * (contrairement à /api/products, consommé par la caisse) : cette page doit
 * pouvoir préparer une opération dont la période n'a pas encore commencé.
 */
export async function GET(req: Request) {
  const g = await requirePermission('products.read');
  if ('response' in g) return g.response;

  const url = new URL(req.url);
  const storeId = url.searchParams.get('store_id');
  const categoryId = url.searchParams.get('category_id');
  const inStockOnly = url.searchParams.get('in_stock_only') !== '0';
  if (!storeId) return jsonError('STORE_ID_REQUIRED', 400);

  const params: unknown[] = [g.user.organizationId, storeId];
  let where = `p.organization_id = $1 AND p.is_active = TRUE AND p.visible_in_pos = TRUE`;
  if (categoryId) {
    params.push(categoryId);
    where += ` AND p.category_id = $${params.length}`;
  }
  if (inStockOnly) {
    // Un article qui ne suit pas son stock n'a pas de quantité CONFIRMÉE —
    // on ne peut pas affirmer qu'il est en stock, donc on ne l'inclut pas
    // (l'inverse avait pour effet d'inviter à solder des articles pour
    // lesquels on ignore s'il en reste).
    where += ` AND EXISTS (
      SELECT 1 FROM stock_levels sl WHERE sl.store_id = $2 AND sl.product_id = p.id AND sl.quantity > 0
    )`;
  }

  const { rows: products } = await query<{
    id: string; name: string; barcode: string | null; sale_price_ttc: string; purchase_price_ht: string | null;
    tax_rate: string; track_stock: boolean; stock_qty: string | null;
    discount_type: string | null; discount_value: string | null;
    discount_starts_at: string | null; discount_ends_at: string | null;
  }>(
    `SELECT p.id, p.name, p.barcode, p.sale_price_ttc::text, p.purchase_price_ht::text,
            t.rate::text AS tax_rate, p.track_stock,
            CASE WHEN p.track_stock THEN
              (SELECT SUM(sl.quantity)::text FROM stock_levels sl WHERE sl.store_id = $2 AND sl.product_id = p.id)
            ELSE NULL END AS stock_qty,
            p.discount_type, p.discount_value::text AS discount_value,
            p.discount_starts_at::text AS discount_starts_at,
            p.discount_ends_at::text AS discount_ends_at
       FROM products p
       JOIN tax_rates t ON t.id = p.tax_rate_id
      WHERE ${where}
      ORDER BY p.name
      LIMIT 500`,
    params,
  );

  const ids = products.map((p) => p.id);
  const salesByProduct = new Map<string, { month: number; prev: number; total: number }>();
  if (ids.length > 0) {
    const { rows: sales } = await query<{ product_id: string; sales_month: string; sales_prev: string; sales_total: string }>(
      `SELECT sl.product_id,
              COALESCE(SUM(sl.quantity) FILTER (
                WHERE (s.validated_at AT TIME ZONE 'Europe/Paris')::date >= date_trunc('month', $3::date)
              ), 0)::text AS sales_month,
              COALESCE(SUM(sl.quantity) FILTER (
                WHERE (s.validated_at AT TIME ZONE 'Europe/Paris')::date >= date_trunc('month', $3::date - interval '1 month')
                  AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date <  date_trunc('month', $3::date)
              ), 0)::text AS sales_prev,
              COALESCE(SUM(sl.quantity), 0)::text AS sales_total
         FROM sale_lines sl
         JOIN sales s ON s.id = sl.sale_id
        WHERE s.organization_id = $1 AND s.status = 'validated' AND s.store_id = $2
          AND sl.product_id = ANY($4::uuid[])
        GROUP BY sl.product_id`,
      [g.user.organizationId, storeId, todayParis(), ids],
    );
    for (const r of sales) {
      salesByProduct.set(r.product_id, {
        month: Number(r.sales_month), prev: Number(r.sales_prev), total: Number(r.sales_total),
      });
    }
  }

  const items = products.map((p) => {
    const salePriceTtc = Number(p.sale_price_ttc);
    const taxRate = Number(p.tax_rate);
    const purchasePriceHt = p.purchase_price_ht != null ? Number(p.purchase_price_ht) : null;
    const salePriceHt = salePriceTtc / (1 + taxRate / 100);
    const marginPct = purchasePriceHt != null && purchasePriceHt > 0 && salePriceHt > 0
      ? ((salePriceHt - purchasePriceHt) / salePriceHt) * 100
      : null;
    const sales = salesByProduct.get(p.id) ?? { month: 0, prev: 0, total: 0 };
    return {
      id: p.id,
      name: p.name,
      barcode: p.barcode,
      sale_price_ttc: salePriceTtc,
      tax_rate: taxRate,
      purchase_price_ht: purchasePriceHt,
      margin_pct: marginPct,
      stock_qty: p.stock_qty != null ? Number(p.stock_qty) : null,
      discount_type: p.discount_type,
      discount_value: p.discount_value != null ? Number(p.discount_value) : null,
      discount_starts_at: p.discount_starts_at,
      discount_ends_at: p.discount_ends_at,
      sales_month: sales.month,
      sales_prev_month: sales.prev,
      sales_total: sales.total,
    };
  });

  return NextResponse.json({ items });
}

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const applySchema = z.object({
  store_id: z.string().uuid(),
  // Mot affiché dans le bandeau de l'étiquette (SOLDES, DÉSTOCKAGE…), saisi
  // sur la page — l'outil sert à toute opération commerciale.
  op_name: z.string().trim().min(1).max(40),
  starts_at: dateStr,
  ends_at: dateStr,
  items: z.array(z.object({
    product_id: z.string().uuid(),
    // Remise ligne par ligne, toujours en pourcentage. 0 = retire la remise.
    discount_pct: z.number().min(0).max(95),
  })).min(1).max(500),
}).refine((d) => d.starts_at <= d.ends_at, { message: 'DATE_RANGE_INVALID' });

/**
 * Applique (ou retire, si discount_pct = 0) la remise ligne par ligne aux
 * articles cochés sur la page. Les dates sont communes à tout le lot — seul
 * le taux varie par article (voir migration 0111 pour l'effet en caisse).
 *
 * Enregistre aussi un LOT (migration 0112) pour les articles effectivement
 * remisés : l'impression des étiquettes ne se fait pas ici, mais reprise
 * depuis la caisse de la boutique concernée (imprimante physique), comme la
 * page Étiquettes classique — jamais depuis l'ordinateur de back-office.
 */
export async function PATCH(req: Request) {
  const g = await requirePermission('products.write');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, applySchema);
  if ('response' in parsed) return parsed.response;
  const { store_id, op_name, starts_at, ends_at, items } = parsed.data;

  const ids = items.map((i) => i.product_id);
  const owned = await query<{ id: string }>(
    `SELECT id FROM products WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
    [g.user.organizationId, ids],
  );
  const allowed = new Set(owned.rows.map((r) => r.id));
  if (items.some((i) => !allowed.has(i.product_id))) return jsonError('PRODUCT_NOT_FOUND', 404);

  const store = await query<{ id: string }>(
    `SELECT id FROM stores WHERE organization_id = $1 AND id = $2`,
    [g.user.organizationId, store_id],
  );
  if (store.rowCount === 0) return jsonError('STORE_NOT_FOUND', 404);

  let batchId: string | null = null;
  await withTransaction(async (client) => {
    const discounted = items.filter((i) => i.discount_pct > 0);
    if (discounted.length > 0) {
      const batch = await client.query<{ id: string }>(
        `INSERT INTO commercial_operation_batches
           (organization_id, store_id, op_name, starts_at, ends_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [g.user.organizationId, store_id, op_name, starts_at, ends_at, g.user.id],
      );
      batchId = batch.rows[0]!.id;
      for (const item of discounted) {
        // Instantané du taux : l'historique doit rester fidèle à ce qui a
        // réellement été appliqué, même si le produit change ensuite.
        await client.query(
          `INSERT INTO commercial_operation_batch_items (batch_id, product_id, discount_pct) VALUES ($1, $2, $3)`,
          [batchId, item.product_id, item.discount_pct],
        );
      }
    }
    for (const item of items) {
      if (item.discount_pct <= 0) {
        await client.query(
          `UPDATE products
              SET discount_type = NULL, discount_value = NULL,
                  discount_starts_at = NULL, discount_ends_at = NULL
            WHERE id = $1 AND organization_id = $2`,
          [item.product_id, g.user.organizationId],
        );
      } else {
        await client.query(
          `UPDATE products
              SET discount_type = 'percent', discount_value = $3,
                  discount_starts_at = $4, discount_ends_at = $5
            WHERE id = $1 AND organization_id = $2`,
          [item.product_id, g.user.organizationId, item.discount_pct, starts_at, ends_at],
        );
      }
    }
  });

  await audit({
    organizationId: g.user.organizationId,
    userId: g.user.id,
    action: 'products.promo.apply',
    entityType: 'product',
    payload: { store_id, op_name, starts_at, ends_at, count: items.length, batch_id: batchId },
  });

  return NextResponse.json({ ok: true, count: items.length, batch_id: batchId });
}
