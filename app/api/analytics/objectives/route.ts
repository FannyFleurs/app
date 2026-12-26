import { NextResponse } from 'next/server';
import { z } from 'zod';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { jsonError } from '@/lib/validation/api';
import { monthBreakdown } from '@/lib/analytics/objectives';
import { loadSchedules, scheduleFor, loadDailyOverrides } from '@/lib/analytics/objectives-server';
import { hasTargetsTable, hasRevenueHistoryTable, monthBounds } from '@/lib/analytics/targets-server';
import { EXCLUDE_GIFT_CARD_ISSUANCE_SQL } from '@/lib/analytics/gift-card-ca';
import { importOnlyCaByMonth } from '@/lib/analytics/revenue-blend';

export const dynamic = 'force-dynamic';

const schema = z.object({
  year: z.coerce.number().int().min(2000).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  store_id: z.string().uuid().optional().nullable(),
  // Diagnostic TEMPORAIRE (bug signalé : total annuel d'un mois ne reprenant
  // que le dernier jour) — à retirer une fois la cause trouvée. Inclut les
  // lignes brutes des requêtes d'agrégation dans la réponse.
  debug: z.coerce.boolean().optional(),
});

/** Date du jour en fuseau Paris (aaaa-mm-jj). */
function todayParis(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Paris' });
}

/**
 * Cockpit des objectifs : pour une boutique, un mois donné, la répartition
 * journalière de l'objectif (semaine-type pondérée), le réalisé par jour, les
 * agrégats (théorique à date, avance/retard, projection, taux d'atteinte) et la
 * série des 12 mois (réel vs objectif).
 */
export async function GET(req: Request) {
  const g = await requirePermission('settings.read');
  if ('response' in g) return g.response;
  const org = g.user.organizationId;

  const url = new URL(req.url);
  const parsed = schema.safeParse({
    year: url.searchParams.get('year'),
    month: url.searchParams.get('month'),
    store_id: url.searchParams.get('store_id') || undefined,
    debug: url.searchParams.get('debug') || undefined,
  });
  if (!parsed.success) return jsonError('INVALID_PARAMS', 400);
  const { year, month, debug } = parsed.data;

  const storesRes = await query<{ id: string; name: string }>(
    `SELECT id, name FROM stores WHERE organization_id = $1 AND is_active = TRUE ORDER BY name`,
    [org],
  );
  if (storesRes.rows.length === 0) return jsonError('NO_STORE', 404);
  const storeId = parsed.data.store_id && storesRes.rows.some((s) => s.id === parsed.data.store_id)
    ? parsed.data.store_id
    : storesRes.rows[0]!.id;

  const hasTable = await hasTargetsTable();
  const schedules = await loadSchedules(org);
  const weights = scheduleFor(schedules, storeId);

  // Objectif du mois.
  let objectiveMonth = 0;
  if (hasTable) {
    const t = await query<{ target_ttc: string }>(
      `SELECT target_ttc::text FROM revenue_targets
        WHERE organization_id = $1 AND store_id = $2 AND year = $3 AND month = $4`,
      [org, storeId, year, month],
    );
    objectiveMonth = Number(t.rows[0]?.target_ttc ?? 0);
  }

  // Réalisé par jour du mois (CA TTC + nb tickets). CA TTC exclut les lignes
  // d'émission de carte cadeau (dette, pas du CA — gift-card-ca.ts) ; LEFT
  // JOIN (pas INNER) pour qu'un ticket 100% carte cadeau reste compté dans
  // `n` même avec un CA nul une fois exclu.
  const { start, end } = monthBounds(year, month);
  const dayRes = await query<{ d: string; ttc: string; n: number }>(
    `SELECT (s.validated_at AT TIME ZONE 'Europe/Paris')::date::text AS d,
            COALESCE(SUM(sl.line_ttc) FILTER (WHERE ${EXCLUDE_GIFT_CARD_ISSUANCE_SQL}), 0)::text AS ttc,
            COUNT(DISTINCT s.id)::int AS n
       FROM sales s
       LEFT JOIN sale_lines sl ON sl.sale_id = s.id
      WHERE s.organization_id = $1 AND s.store_id = $2 AND s.status = 'validated'
        AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date BETWEEN $3::date AND $4::date
      GROUP BY 1`,
    [org, storeId, start, end],
  );
  const realized: Record<string, { ca: number; tickets: number }> = {};
  for (const r of dayRes.rows) realized[r.d] = { ca: Number(r.ttc), tickets: Number(r.n) };

  // CA importé (revenue_history) comme réel là où il n'y a PAS de vente POS
  // (mois antérieurs au déploiement). Les ventes réelles restent prioritaires.
  if (await hasRevenueHistoryTable()) {
    const hist = await query<{ d: string; ttc: string; tickets: string | null }>(
      `SELECT day::text AS d, ca_ttc::text AS ttc, tickets::text AS tickets
         FROM revenue_history
        WHERE organization_id = $1 AND store_id = $2 AND day BETWEEN $3::date AND $4::date`,
      [org, storeId, start, end],
    );
    for (const h of hist.rows) {
      if (!realized[h.d]) realized[h.d] = { ca: Number(h.ttc), tickets: Number(h.tickets ?? 0) };
    }
  }

  // Corrections manuelles (migration 0108) — PRIORITÉ ABSOLUE, même sur une
  // vente réelle existante (contrairement à revenue_history ci-dessus) :
  // sert à corriger une anomalie ponctuelle (ex. CA du jour visiblement faux)
  // sans toucher la vente d'origine, souvent déjà figée.
  const overrides = await loadDailyOverrides(org, storeId, start, end);
  for (const [d, o] of Object.entries(overrides)) {
    realized[d] = { ca: o.ca_ttc, tickets: o.tickets ?? realized[d]?.tickets ?? 0 };
  }

  const breakdown = monthBreakdown({ year, month, objectiveMonth, weights, todayIso: todayParis(), realized });

  // Série 12 mois de l'année : objectif + réalisé par mois.
  const yObjRows = hasTable
    ? (await query<{ month: number; target_ttc: string }>(
        `SELECT month, target_ttc::text FROM revenue_targets
          WHERE organization_id = $1 AND store_id = $2 AND year = $3`,
        [org, storeId, year],
      )).rows
    : [];
  const yRealRows = (await query<{ m: number; ttc: string }>(
    `SELECT EXTRACT(MONTH FROM (s.validated_at AT TIME ZONE 'Europe/Paris'))::int AS m,
            COALESCE(SUM(sl.line_ttc) FILTER (WHERE ${EXCLUDE_GIFT_CARD_ISSUANCE_SQL}), 0)::text AS ttc
       FROM sales s
       LEFT JOIN sale_lines sl ON sl.sale_id = s.id
      WHERE s.organization_id = $1 AND s.store_id = $2 AND s.status = 'validated'
        AND EXTRACT(YEAR FROM (s.validated_at AT TIME ZONE 'Europe/Paris'))::int = $3
      GROUP BY 1`,
    [org, storeId, year],
  )).rows;
  const objByMonth = new Map(yObjRows.map((r) => [Number(r.month), Number(r.target_ttc)]));
  const realByMonth = new Map(yRealRows.map((r) => [Number(r.m), Number(r.ttc)]));

  // Historique importé (revenue-blend.ts) : ADDITIONNÉ jour par jour, jamais
  // en tout-ou-rien par mois — contrairement à un simple repli "si le mois
  // n'a aucune vente réelle", qui ratait tout l'historique d'un mois dès
  // qu'UN SEUL jour de ce mois avait une vente réelle (ex. une vente isolée
  // mal saisie), alors que les AUTRES jours du mois en avaient besoin.
  if (await hasRevenueHistoryTable()) {
    const importByMonth = await importOnlyCaByMonth({ organizationId: org, storeId, year });
    for (const [m, ttc] of importByMonth) {
      realByMonth.set(m, (realByMonth.get(m) ?? 0) + ttc);
    }
  }

  // Corrections manuelles sur l'ANNÉE entière (pas seulement le mois affiché) :
  // ajuste le total du mois concerné par le delta (valeur corrigée − valeur
  // déjà comptée pour ce jour précis, vente réelle OU historique importé,
  // selon celle qui s'applique déjà pour ce jour — même priorité que pour le
  // mois affiché ci-dessus), pour que yearSeries reflète la correction
  // plutôt que la valeur déjà comptée de ce jour.
  const yearOverrides = await loadDailyOverrides(org, storeId, `${year}-01-01`, `${year}-12-31`);
  const overrideDates = Object.keys(yearOverrides);
  if (overrideDates.length > 0) {
    const origRes = await query<{ d: string; ttc: string; n: number }>(
      `SELECT (s.validated_at AT TIME ZONE 'Europe/Paris')::date::text AS d,
              COALESCE(SUM(sl.line_ttc) FILTER (WHERE ${EXCLUDE_GIFT_CARD_ISSUANCE_SQL}), 0)::text AS ttc,
              COUNT(DISTINCT s.id)::int AS n
         FROM sales s
         LEFT JOIN sale_lines sl ON sl.sale_id = s.id
        WHERE s.organization_id = $1 AND s.store_id = $2 AND s.status = 'validated'
          AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date = ANY($3::date[])
        GROUP BY 1`,
      [org, storeId, overrideDates],
    );
    const originalSalesByDay = new Map(origRes.rows.map((r) => [r.d, { ttc: Number(r.ttc), n: r.n }]));
    const originalHistoryByDay = new Map<string, number>();
    if (await hasRevenueHistoryTable()) {
      const histRes = await query<{ d: string; ttc: string }>(
        `SELECT day::text AS d, ca_ttc::text AS ttc
           FROM revenue_history
          WHERE organization_id = $1 AND store_id = $2 AND day = ANY($3::date[])`,
        [org, storeId, overrideDates],
      );
      for (const h of histRes.rows) originalHistoryByDay.set(h.d, Number(h.ttc));
    }
    for (const d of overrideDates) {
      const m = Number(d.slice(5, 7));
      const sale = originalSalesByDay.get(d);
      const original = sale && sale.n > 0 ? sale.ttc : (originalHistoryByDay.get(d) ?? 0);
      const delta = yearOverrides[d]!.ca_ttc - original;
      realByMonth.set(m, (realByMonth.get(m) ?? 0) + delta);
    }
  }

  const yearSeries = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1,
    objective: objByMonth.get(i + 1) ?? 0,
    realized: realByMonth.get(i + 1) ?? 0,
  }));
  const yearObjective = yearSeries.reduce((a, m) => a + m.objective, 0);
  const yearRealized = yearSeries.reduce((a, m) => a + m.realized, 0);

  return NextResponse.json({
    store_id: storeId,
    stores: storesRes.rows.map((s) => ({ store_id: s.id, store: s.name })),
    weights,
    ...breakdown,
    // Jours du mois affiché corrigés manuellement (date -> motif) : permet à
    // l'UI d'afficher un repère visuel et de pré-remplir la modale d'édition.
    overrides: Object.fromEntries(
      Object.entries(overrides).map(([d, o]) => [d, { ca_ttc: o.ca_ttc, reason: o.reason }]),
    ),
    yearSeries,
    yearObjective: Number(yearObjective.toFixed(2)),
    yearRealized: Number(yearRealized.toFixed(2)),
    ...(debug ? {
      _debug: {
        hasRevenueHistoryTable: await hasRevenueHistoryTable(),
        dayResRows: dayRes.rows,
        yRealRowsRaw: yRealRows,
        realByMonthJuly: realByMonth.get(month) ?? null,
        yearOverridesRaw: yearOverrides,
        overrideDatesRaw: overrideDates,
      },
    } : {}),
  });
}
