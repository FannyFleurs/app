import { NextResponse } from 'next/server';
import { resolveOrgByWidgetToken } from '@/lib/settings/widget-token-server';
import { computeWidgetCaSummary } from '@/lib/analytics/widget-ca-summary';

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

  const stores = await computeWidgetCaSummary(organizationId);

  return NextResponse.json(
    { stores, generated_at: new Date().toISOString() },
    { headers: CORS_HEADERS },
  );
}
