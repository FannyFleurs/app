import { NextResponse } from 'next/server';
import { query } from '@/lib/db/client';
import {
  PUBLIC_CA_WIDGET_KEY, mergePublicCaWidgetDefaults,
} from '@/lib/settings/public-ca-widget';
import { computeWidgetCaSummary } from '@/lib/analytics/widget-ca-summary';

export const dynamic = 'force-dynamic';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Même résumé que /api/widget/ca-summary, mais SANS AUCUNE PROTECTION —
 * voir lib/settings/public-ca-widget.ts pour pourquoi cette route existe et
 * ce qu'elle expose publiquement. Reste 404 tant que l'organisation ne l'a
 * pas explicitement activée (même réponse si `org` est absent/invalide ou
 * si l'organisation existe mais n'a pas activé ce réglage — aucune fuite
 * sur l'existence d'une organisation).
 */
export async function GET(req: Request) {
  const organizationId = new URL(req.url).searchParams.get('org') ?? '';
  if (!UUID_RE.test(organizationId)) {
    return NextResponse.json({ error: 'NOT_FOUND' }, { status: 404, headers: CORS_HEADERS });
  }

  const { rows } = await query<{ value: Partial<{ enabled: boolean }> }>(
    `SELECT value FROM settings WHERE organization_id = $1 AND key = $2`,
    [organizationId, PUBLIC_CA_WIDGET_KEY],
  );
  const settings = mergePublicCaWidgetDefaults(rows[0]?.value ?? null);
  if (!settings.enabled) {
    return NextResponse.json({ error: 'NOT_FOUND' }, { status: 404, headers: CORS_HEADERS });
  }

  const stores = await computeWidgetCaSummary(organizationId);
  return NextResponse.json(
    { stores, generated_at: new Date().toISOString() },
    { headers: CORS_HEADERS },
  );
}
