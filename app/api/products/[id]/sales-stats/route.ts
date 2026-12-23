import { NextResponse } from 'next/server';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { resolveDeviceStoreId } from '@/lib/pos/current-store';

export const dynamic = 'force-dynamic';

const WEEKS = 8;
const MONTHS = 6;

/**
 * Quantité vendue de l'article, par semaine (8 dernières) et par mois (6
 * derniers) — fiche article, sous le bloc Stock. Périodes SANS vente
 * incluses (generate_series) à 0, pour voir la tendance en continu plutôt
 * que des trous silencieux. Semaine = ISO (lundi), via date_trunc, comme le
 * jour « Europe/Paris » déjà utilisé par les rapports de vente.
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

  const weekly = await query<{ period_start: string; qty: string }>(
    `SELECT gs.period_start::text,
            (SELECT COALESCE(SUM(sl.quantity), 0)
               FROM sale_lines sl
               JOIN sales s ON s.id = sl.sale_id
              WHERE sl.product_id = $1
                AND s.organization_id = $2
                AND s.status = 'validated'
                AND ($3::uuid IS NULL OR s.store_id = $3)
                AND date_trunc('week', (s.validated_at AT TIME ZONE 'Europe/Paris')) = gs.period_start
            )::text AS qty
       FROM generate_series(
              date_trunc('week', (now() AT TIME ZONE 'Europe/Paris')) - INTERVAL '${WEEKS - 1} weeks',
              date_trunc('week', (now() AT TIME ZONE 'Europe/Paris')),
              INTERVAL '1 week'
            ) AS gs(period_start)
      ORDER BY gs.period_start DESC`,
    [productId, org, storeId],
  );

  const monthly = await query<{ period_start: string; qty: string }>(
    `SELECT gs.period_start::text,
            (SELECT COALESCE(SUM(sl.quantity), 0)
               FROM sale_lines sl
               JOIN sales s ON s.id = sl.sale_id
              WHERE sl.product_id = $1
                AND s.organization_id = $2
                AND s.status = 'validated'
                AND ($3::uuid IS NULL OR s.store_id = $3)
                AND date_trunc('month', (s.validated_at AT TIME ZONE 'Europe/Paris')) = gs.period_start
            )::text AS qty
       FROM generate_series(
              date_trunc('month', (now() AT TIME ZONE 'Europe/Paris')) - INTERVAL '${MONTHS - 1} months',
              date_trunc('month', (now() AT TIME ZONE 'Europe/Paris')),
              INTERVAL '1 month'
            ) AS gs(period_start)
      ORDER BY gs.period_start DESC`,
    [productId, org, storeId],
  );

  return NextResponse.json({
    weekly: weekly.rows.map((r) => ({ period_start: r.period_start, quantity: Number(r.qty) })),
    monthly: monthly.rows.map((r) => ({ period_start: r.period_start, quantity: Number(r.qty) })),
  });
}
