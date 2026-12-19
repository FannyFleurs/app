import { NextResponse } from 'next/server';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { reportRange, localDay } from '@/lib/reports/range';
import { mergePaymentRows, paymentMethodLabel } from '@/lib/services/payment-labels';

export const dynamic = 'force-dynamic';

/**
 * Rapport des moyens de règlement, jour par jour.
 *
 * Réunit les DEUX flux d'argent qui passent par un moyen de règlement :
 * les paiements de vente (`payments`) et les règlements différés d'un solde
 * client « en compte » (`account_settlement_payments`, réglé plus tard,
 * potentiellement par un autre moyen que la vente d'origine). Sans cette
 * réunion, un moyen personnalisé (ex. « Carte Vitrine », remboursée par une
 * association) ne remontait que partiellement : son réglement en différé
 * disparaissait du rapport.
 *
 * Un moyen personnalisé (table payment_methods, kind générique 'other')
 * est distingué par son LIBELLÉ figé au paiement (payments.label /
 * account_settlement_payments.label — voir migration 0094) plutôt que son
 * seul `method`, qui ne dit que « autre ». Le regroupement final (deux
 * libellés personnalisés différents ne doivent jamais fusionner, un avoir
 * ou une carte cadeau doivent toujours retomber sur leur libellé générique)
 * est délégué à `mergePaymentRows`, partagée avec le tableau de bord.
 */
export async function GET(req: Request) {
  const g = await requirePermission('settings.read');
  if ('response' in g) return g.response;

  const range = reportRange(req, g.user.organizationId);
  if ('response' in range) return range.response;
  const { from, to, storeId, args } = range;

  const saleStoreFilter = storeId ? 'AND s.store_id = $4' : '';
  const saleDay = localDay('s.validated_at');
  const salePayments = await query<{ day: string; method: string; label: string | null; cnt: string; total: string }>(
    `SELECT ${saleDay}::text AS day, p.method, p.label, COUNT(*)::text AS cnt, SUM(p.amount)::text AS total
       FROM payments p
       JOIN sales s ON s.id = p.sale_id
      WHERE s.organization_id = $1
        AND s.status = 'validated'
        AND ${saleDay} BETWEEN $2::date AND $3::date
        ${saleStoreFilter}
      GROUP BY 1, p.method, p.label`,
    args,
  );

  const settlementStoreFilter = storeId ? 'AND asp.store_id = $4' : '';
  const settlementDay = localDay('asp.created_at');
  const settlementPayments = await query<{ day: string; method: string; label: string | null; cnt: string; total: string }>(
    `SELECT ${settlementDay}::text AS day, asp.method, asp.label, COUNT(*)::text AS cnt, SUM(asp.amount)::text AS total
       FROM account_settlement_payments asp
      WHERE asp.organization_id = $1
        AND ${settlementDay} BETWEEN $2::date AND $3::date
        ${settlementStoreFilter}
      GROUP BY 1, asp.method, asp.label`,
    args,
  );

  const allRows = [...salePayments.rows, ...settlementPayments.rows];

  const byDayRaw = new Map<string, typeof allRows>();
  for (const r of allRows) {
    const bucket = byDayRaw.get(r.day);
    if (bucket) bucket.push(r); else byDayRaw.set(r.day, [r]);
  }

  const displayLabel = (m: { method: string; label: string | null }) => m.label ?? paymentMethodLabel(m.method);

  const days = [...byDayRaw.entries()]
    .map(([day, rows]) => {
      const merged = mergePaymentRows(rows);
      const methods: Record<string, { amount: number; count: number }> = {};
      let total = 0;
      for (const m of merged) {
        methods[displayLabel(m)] = { amount: m.amount, count: m.count };
        total += m.amount;
      }
      return { day, methods, total: round(total) };
    })
    .sort((a, b) => (a.day < b.day ? 1 : -1));

  const totalsMerged = mergePaymentRows(allRows);
  const methodLabels = totalsMerged.map(displayLabel);
  const totals = {
    count: totalsMerged.reduce((s, m) => s + m.count, 0),
    amount: round(totalsMerged.reduce((s, m) => s + m.amount, 0)),
    methods: Object.fromEntries(totalsMerged.map((m) => [displayLabel(m), { amount: round(m.amount), count: m.count }])),
  };

  return NextResponse.json({ days, methodLabels, totals, from, to, store_id: storeId });
}

function round(v: number): number {
  return Number(v.toFixed(2));
}
