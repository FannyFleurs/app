import { NextResponse } from 'next/server';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';

export async function GET(req: Request) {
  const g = await requirePermission('products.read');
  if ('response' in g) return g.response;

  const url = new URL(req.url);
  const storeId = url.searchParams.get('store_id') || undefined;
  const productId = url.searchParams.get('product_id') || undefined;
  // « Stock à 0 » (purge de catalogue) : un article suivi, actif et rattaché à
  // cette boutique, mais qui n'a JAMAIS reçu la moindre entrée/comptage pour
  // elle, n'a pas de ligne stock_levels du tout — il restait donc invisible de
  // cet écran, jamais sélectionnable, jamais archivable, alors qu'il continue
  // de s'afficher en caisse comme n'importe quel article en stock. On le
  // traite comme une quantité 0 (synthétique, sans ligne réelle) uniquement
  // quand ce mode est demandé ET qu'une boutique précise est ciblée — « 0 »
  // ici ne veut pas dire « jamais compté » pour la vue stock normale, qui
  // continue de ne montrer que ce qui a réellement une ligne.
  const includeNeverCounted = url.searchParams.get('include_never_counted') === '1' && !!storeId;

  const params: unknown[] = [g.user.organizationId];
  // Un article archivé n'est plus en vente : le laisser dans la valorisation du
  // stock ferait compter deux fois ce qu'on a justement décidé de sortir.
  let where = `p.organization_id = $1 AND p.is_active = TRUE`;
  if (storeId) { params.push(storeId); where += ` AND sl.store_id = $${params.length}`; }
  if (productId) { params.push(productId); where += ` AND sl.product_id = $${params.length}`; }

  const neverCountedUnion = includeNeverCounted
    ? `UNION ALL
       SELECT p.id AS product_id, p.name AS product_name, p.sku AS product_sku,
              p.unit, p.min_stock::text, p.max_stock::text,
              p.purchase_price_ht::text, p.sale_price_ttc::text,
              p.category_id, c.name AS category_name,
              st.id AS store_id, st.name AS store_name,
              '0' AS quantity
         FROM products p
         JOIN stores st ON st.id = $2
         LEFT JOIN product_categories c ON c.id = p.category_id
        WHERE p.organization_id = $1 AND p.is_active = TRUE AND p.track_stock = TRUE
          AND (COALESCE(array_length(p.store_ids, 1), 0) = 0 OR p.store_ids @> ARRAY[$2]::uuid[])
          AND NOT EXISTS (
            SELECT 1 FROM stock_levels sl3 WHERE sl3.product_id = p.id AND sl3.store_id = $2
          )`
    : '';

  const { rows } = await query(
    `SELECT product_id, product_name, product_sku, unit, min_stock, max_stock,
            purchase_price_ht, sale_price_ttc, category_id, category_name,
            store_id, store_name, quantity
       FROM (
         SELECT p.id AS product_id, p.name AS product_name, p.sku AS product_sku,
                p.unit, p.min_stock::text, p.max_stock::text,
                p.purchase_price_ht::text, p.sale_price_ttc::text,
                p.category_id, c.name AS category_name,
                st.id AS store_id, st.name AS store_name,
                sl.quantity::text
           FROM stock_levels sl
           JOIN products p ON p.id = sl.product_id
           JOIN stores st ON st.id = sl.store_id
           LEFT JOIN product_categories c ON c.id = p.category_id
          WHERE ${where}
         ${neverCountedUnion}
       ) combined
      ORDER BY product_name, store_name`,
    params,
  );
  return NextResponse.json({ levels: rows });
}
