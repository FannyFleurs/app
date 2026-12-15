import { query } from '@/lib/db/client';
import { EXCLUDE_GIFT_CARD_ISSUANCE_SQL } from '@/lib/analytics/gift-card-ca';
import { loadCaExclusions, excludeNonStoreSalesSql, hasExclusions, type ResolvedCaExclusions } from '@/lib/analytics/store-ca-exclusions';

export interface WidgetStoreCa {
  store_id: string;
  name: string;
  ca_ttc: number;
  /**
   * CA « boutique uniquement » : mêmes exclusions que le bouton filtre de
   * l'app CA / du tableau de bord (Réglages -> Exclusions du CA boutique —
   * ex. client OGF, catégorie Deuil). Identique à `ca_ttc` si aucune
   * exclusion n'est configurée pour l'organisation.
   */
  ca_ttc_store_only: number;
}

async function sumCaByStore(
  organizationId: string, exclusions: ResolvedCaExclusions | null,
): Promise<Map<string, number>> {
  const args: unknown[] = [organizationId];
  const excludeSql = exclusions ? excludeNonStoreSalesSql(exclusions, args, { alias: 's' }) : '';
  const rows = await query<{ store_id: string; ca_ttc: string }>(
    `SELECT s.store_id, COALESCE(SUM(sl.line_ttc) FILTER (WHERE ${EXCLUDE_GIFT_CARD_ISSUANCE_SQL}), 0)::text AS ca_ttc
       FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id
      WHERE s.organization_id = $1 AND s.status = 'validated'
        AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date = (now() AT TIME ZONE 'Europe/Paris')::date
        ${excludeSql}
      GROUP BY s.store_id`,
    args,
  );
  return new Map(rows.rows.map((r) => [r.store_id, Number(r.ca_ttc)]));
}

async function sumCreditsByStore(
  organizationId: string, exclusions: ResolvedCaExclusions | null,
): Promise<Map<string, number>> {
  const args: unknown[] = [organizationId];
  const excludeSql = exclusions ? excludeNonStoreSalesSql(exclusions, args, { alias: 's2' }) : '';
  const rows = await query<{ store_id: string; total: string }>(
    `SELECT s2.store_id, COALESCE(SUM(cn.amount), 0)::text AS total
       FROM credit_notes cn JOIN sales s2 ON s2.id = cn.sale_id
      WHERE cn.organization_id = $1
        AND cn.status <> 'cancelled'
        AND s2.status <> 'cancelled_by_credit_note'
        AND (cn.created_at AT TIME ZONE 'Europe/Paris')::date = (now() AT TIME ZONE 'Europe/Paris')::date
        ${excludeSql}
      GROUP BY s2.store_id`,
    args,
  );
  return new Map(rows.rows.map((r) => [r.store_id, Number(r.total)]));
}

/**
 * CA TTC du jour par boutique active d'une organisation, en entier ET en
 * « boutique uniquement » — même formule que /api/ca/summary (bouton œil) :
 * sale_lines des ventes validées du jour, carte cadeau exclue, avoirs du
 * jour défalqués (sauf retour TOTAL, déjà hors du calcul via le statut de
 * la vente — voir lib/services/day-report.ts pour le raisonnement complet).
 * La version « boutique uniquement » retire en plus les clients/règlements/
 * catégories exclus (Réglages -> Exclusions du CA boutique) — même filtre
 * que le bouton de l'app CA / du tableau de bord, configurable, jamais codé
 * en dur (un client ou une catégorie renommé·e ne casse donc rien, voir
 * l'incident sur le nom en dur de order-intake.ts).
 *
 * Partagée par les endpoints widget privé (jeton) et public (opt-in, sans
 * protection).
 */
export async function computeWidgetCaSummary(organizationId: string): Promise<WidgetStoreCa[]> {
  const stores = await query<{ id: string; name: string }>(
    `SELECT id, name FROM stores WHERE organization_id = $1 AND is_active = TRUE ORDER BY name`,
    [organizationId],
  );

  const exclusions = await loadCaExclusions(organizationId);
  const needsExclusion = hasExclusions(exclusions);

  const [caFull, caStoreOnly, creditsFull, creditsStoreOnly] = await Promise.all([
    sumCaByStore(organizationId, null),
    needsExclusion ? sumCaByStore(organizationId, exclusions) : Promise.resolve(null),
    sumCreditsByStore(organizationId, null),
    needsExclusion ? sumCreditsByStore(organizationId, exclusions) : Promise.resolve(null),
  ]);

  return stores.rows.map((s) => {
    const full = Number(((caFull.get(s.id) ?? 0) - (creditsFull.get(s.id) ?? 0)).toFixed(2));
    const storeOnly = needsExclusion
      ? Number(((caStoreOnly!.get(s.id) ?? 0) - (creditsStoreOnly!.get(s.id) ?? 0)).toFixed(2))
      : full;
    return { store_id: s.id, name: s.name, ca_ttc: full, ca_ttc_store_only: storeOnly };
  });
}
