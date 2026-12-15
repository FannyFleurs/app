import { NextResponse } from 'next/server';
import { query } from '@/lib/db/client';
import { resolveOrgByWidgetToken } from '@/lib/settings/widget-token-server';
import { EXCLUDE_GIFT_CARD_ISSUANCE_SQL } from '@/lib/analytics/gift-card-ca';

export const dynamic = 'force-dynamic';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

/**
 * Résumé en lecture seule du CA TTC du jour par boutique, pour un widget
 * d'écran d'accueil (ex. créé via l'app Claude) — voir lib/settings/
 * widget-token.ts pour le modèle de sécurité (jeton opaque, read-only,
 * limité au jour même, hors session).
 *
 * Même formule que /api/ca/summary (bouton œil) : sale_lines des ventes
 * validées du jour, carte cadeau exclue, avoirs du jour défalqués (sauf
 * retour TOTAL, déjà hors du calcul via le statut de la vente — voir
 * lib/services/day-report.ts pour le raisonnement complet).
 */
export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get('token') ?? '';
  const organizationId = await resolveOrgByWidgetToken(token);
  if (!organizationId) {
    return NextResponse.json({ error: 'INVALID_TOKEN' }, { status: 401, headers: CORS_HEADERS });
  }

  const stores = await query<{ id: string; name: string }>(
    `SELECT id, name FROM stores WHERE organization_id = $1 AND is_active = TRUE ORDER BY name`,
    [organizationId],
  );

  const ca = await query<{ store_id: string; ca_ttc: string }>(
    `SELECT s.store_id, COALESCE(SUM(sl.line_ttc) FILTER (WHERE ${EXCLUDE_GIFT_CARD_ISSUANCE_SQL}), 0)::text AS ca_ttc
       FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id
      WHERE s.organization_id = $1 AND s.status = 'validated'
        AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date = (now() AT TIME ZONE 'Europe/Paris')::date
      GROUP BY s.store_id`,
    [organizationId],
  );
  const caByStore = new Map(ca.rows.map((r) => [r.store_id, Number(r.ca_ttc)]));

  // Avoirs émis aujourd'hui, à défalquer — uniquement ceux d'un retour
  // PARTIEL (voir day-report.ts : un retour total exclut déjà sa vente du
  // calcul ci-dessus via son statut, le déduire aussi soustrairait deux fois).
  const credits = await query<{ store_id: string; total: string }>(
    `SELECT s2.store_id, COALESCE(SUM(cn.amount), 0)::text AS total
       FROM credit_notes cn JOIN sales s2 ON s2.id = cn.sale_id
      WHERE cn.organization_id = $1
        AND cn.status <> 'cancelled'
        AND s2.status <> 'cancelled_by_credit_note'
        AND (cn.created_at AT TIME ZONE 'Europe/Paris')::date = (now() AT TIME ZONE 'Europe/Paris')::date
      GROUP BY s2.store_id`,
    [organizationId],
  );
  const creditsByStore = new Map(credits.rows.map((r) => [r.store_id, Number(r.total)]));

  const result = stores.rows.map((s) => ({
    store_id: s.id,
    name: s.name,
    ca_ttc: Number(((caByStore.get(s.id) ?? 0) - (creditsByStore.get(s.id) ?? 0)).toFixed(2)),
  }));

  return NextResponse.json(
    { stores: result, generated_at: new Date().toISOString() },
    { headers: CORS_HEADERS },
  );
}
