import { NextResponse } from 'next/server';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { resolveDeviceStoreId } from '@/lib/pos/current-store';

export const dynamic = 'force-dynamic';

/**
 * Quantité vendue de l'article sur la semaine EN COURS et le mois EN COURS —
 * tuile « Ventes » de la fiche article (onglet Détails, sous la tuile Stock).
 * Semaine = ISO (lundi), via date_trunc, comme le jour « Europe/Paris » déjà
 * utilisé par les rapports de vente.
 *
 * Isolation boutique : sur un poste de caisse appairé, limité à la boutique
 * du poste — même règle que /api/products/[id]/history (chaque boutique est
 * autonome). Null (back-office / poste non appairé) => toutes boutiques.
 */
export async function GET(
  _req: Request,
  { params }: { params: { id: string } },
) {
  const g = await requirePermission('products.read');
  if ('response' in g) return g.response;
  const org = g.user.organizationId;
  const productId = params.id;
  const storeId = await resolveDeviceStoreId(org);

  const row = await query<{ week_qty: string; month_qty: string }>(
    `SELECT
       COALESCE(SUM(sl.quantity) FILTER (
         WHERE date_trunc('week', (s.validated_at AT TIME ZONE 'Europe/Paris'))
             = date_trunc('week', (now() AT TIME ZONE 'Europe/Paris'))
       ), 0)::text AS week_qty,
       COALESCE(SUM(sl.quantity) FILTER (
         WHERE date_trunc('month', (s.validated_at AT TIME ZONE 'Europe/Paris'))
             = date_trunc('month', (now() AT TIME ZONE 'Europe/Paris'))
       ), 0)::text AS month_qty
     FROM sale_lines sl
     JOIN sales s ON s.id = sl.sale_id
    WHERE sl.product_id = $1
      AND s.organization_id = $2
      AND s.status = 'validated'
      AND ($3::uuid IS NULL OR s.store_id = $3)
      -- Borne large (couvre le mois en cours ET la semaine ISO en cours,
      -- même si celle-ci chevauche le mois précédent) : jamais exacte au
      -- premier du mois, seulement un filtre de performance sur l'index.
      AND s.validated_at >= (now() - INTERVAL '40 days')`,
    [productId, org, storeId],
  );

  const r = row.rows[0];
  return NextResponse.json({
    week: r ? Number(r.week_qty) : 0,
    month: r ? Number(r.month_qty) : 0,
  });
}
